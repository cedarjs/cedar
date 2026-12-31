import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, test } from 'node:test'
import { stripVTControlCharacters } from 'node:util'

import { getCatalogs } from '../tasks/catalogs.mts'

const fixturesPath = path.join(
  import.meta.dirname,
  '__fixtures__',
  '8.x-set-wrapper-props',
)

function runScript(projectName: string) {
  return runScriptIn(path.join(fixturesPath, projectName))
}

function runScriptIn(
  projectPath: string,
  scriptPath = path.join(import.meta.dirname, '8.x.ts'),
) {
  const result = spawnSync(process.execPath, [scriptPath], {
    env: {
      ...process.env,
      CEDAR_CWD: projectPath,
    },
    encoding: 'utf8',
  })

  return {
    status: result.status,
    stdout: stripVTControlCharacters(result.stdout),
    stderr: result.stderr,
  }
}

describe('8.x: Sets with props for their wrappers', () => {
  test('reports every Set with props in TS files and aborts', () => {
    const { status, stdout, stderr } = runScript('ts-project')

    assert.equal(stderr, '')
    assert.equal(status, 1)
    assert.match(stdout, /<Set> props for wrapper components/)

    const reported = stdout
      .split('\n')
      .filter((line) => /^ {2}\S/.test(line) || /^ {4}(wrap|props):/.test(line))

    assert.deepEqual(reported, [
      '  web/src/layouts/AdminRoutes.tsx:6 <Set>',
      '    wrap: AdminLayout',
      '    props: level',
      '  web/src/layouts/AdminRoutes.tsx:14 <Set>',
      '    wrap: AdminLayout',
      '    props: {...layoutProps}',
      '  web/src/Routes.tsx:13 <Set>',
      '    wrap: ScaffoldLayout',
      '    props: title, titleTo, buttonLabel, buttonTo',
      '  web/src/Routes.tsx:23 <Set>',
      '    wrap: [MainLayout, ThemeLayout]',
      '    props: theme',
      '  web/src/Routes.tsx:30 <PrivateSet>',
      '    wrap: MainLayout',
      '    props: section',
      '  web/src/Routes.tsx:38 <Private>',
      '    wrap: (none)',
      '    props: title',
    ])
    assert.match(stdout, /function PostsScaffoldLayout\(/)
  })

  test('reports Sets with props in JS files', () => {
    const { status, stdout } = runScript('js-project')

    assert.equal(status, 1)
    assert.match(
      stdout,
      / {2}web\/src\/Routes\.jsx:9 <Set>\n {4}wrap: ScaffoldLayout\n {4}props: title, titleTo\n/,
    )
    assert.doesNotMatch(stdout, /Routes\.jsx:12/)
  })

  test('does not report Sets that only use their own props', () => {
    const { status, stdout } = runScript('no-props-project')

    assert.equal(status, 0)
    assert.doesNotMatch(stdout, /<Set> props for wrapper components/)
  })

  test('warns about files with Sets that cannot be parsed', () => {
    // Created at runtime, because a file with a syntax error can't be
    // committed as a fixture without failing the repo's formatting checks
    const projectPath = fs.mkdtempSync(
      path.join(os.tmpdir(), 'cedar-8x-unparsable-'),
    )

    try {
      fs.writeFileSync(path.join(projectPath, 'cedar.toml'), '')
      fs.mkdirSync(path.join(projectPath, 'web', 'src'), { recursive: true })
      fs.writeFileSync(
        path.join(projectPath, 'web', 'src', 'Routes.tsx'),
        [
          "import { Router, Route, Set } from '@cedarjs/router'",
          '',
          'const Routes = () => (',
          '  <Router>',
          '    <Set wrap={ScaffoldLayout} title="Posts">',
          '      <Route path="/posts" page={PostsPage} name="posts" />',
          '    </Set',
          '  </Router>',
          ')',
        ].join('\n'),
      )

      const { status, stdout } = runScriptIn(projectPath)

      assert.equal(status, 0)
      assert.match(
        stdout,
        /Files with <Set> components that could not be checked/,
      )
      assert.match(stdout, / {2}web\/src\/Routes\.tsx\n/)
      assert.doesNotMatch(stdout, /<Set> props for wrapper components/)
    } finally {
      fs.rmSync(projectPath, { recursive: true, force: true })
    }
  })
})

describe('8.x: Prisma packages the project declares', () => {
  function createProject(
    rootPkg: Record<string, unknown>,
    apiPkg?: Record<string, unknown>,
  ) {
    const projectPath = fs.mkdtempSync(
      path.join(os.tmpdir(), 'cedar-8x-prisma-'),
    )

    fs.writeFileSync(path.join(projectPath, 'cedar.toml'), '')
    fs.writeFileSync(
      path.join(projectPath, 'package.json'),
      JSON.stringify(rootPkg),
    )

    if (apiPkg) {
      fs.mkdirSync(path.join(projectPath, 'api'))
      fs.writeFileSync(
        path.join(projectPath, 'api', 'package.json'),
        JSON.stringify(apiPkg),
      )
    }

    return projectPath
  }

  /**
   * The script reads the Prisma version from the `@cedarjs/project-config`
   * manifest it resolves. In the monorepo that is the workspace manifest,
   * which refers to the `prisma` catalog, while the published package has the
   * catalog resolved to a version. This copies the script next to a stand-in
   * for the published package so it runs the way it does for a user.
   */
  function createPackagedScript(supportedVersion: string) {
    const scriptDir = fs.mkdtempSync(
      path.join(import.meta.dirname, 'tmp-8x-packaged-'),
    )
    const packageDir = path.join(
      scriptDir,
      'node_modules',
      '@cedarjs',
      'project-config',
    )

    fs.mkdirSync(packageDir, { recursive: true })
    fs.copyFileSync(
      path.join(import.meta.dirname, '8.x.ts'),
      path.join(scriptDir, '8.x.ts'),
    )
    fs.writeFileSync(
      path.join(packageDir, 'package.json'),
      JSON.stringify({
        name: '@cedarjs/project-config',
        version: '0.0.0',
        type: 'module',
        main: 'index.js',
        dependencies: { '@prisma/internals': supportedVersion },
      }),
    )
    fs.writeFileSync(
      path.join(packageDir, 'index.js'),
      `export * from ${JSON.stringify(import.meta.resolve('@cedarjs/project-config'))}\n`,
    )

    return { scriptDir, scriptPath: path.join(scriptDir, '8.x.ts') }
  }

  test('aborts and lists the Prisma packages the project is missing', () => {
    const supportedVersion = getCatalogs().catalogs.prisma['@prisma/internals']
    const { scriptDir, scriptPath: packagedScriptPath } =
      createPackagedScript(supportedVersion)
    const projectPath = createProject(
      { devDependencies: { '@cedarjs/core': '7.2.0' } },
      { dependencies: { '@cedarjs/api': '7.1.0' } },
    )

    try {
      const { status, stdout } = runScriptIn(projectPath, packagedScriptPath)

      assert.equal(status, 1)
      assert.match(stdout, /Prisma packages your project needs to declare/)
      assert.match(stdout, / {2}prisma in the devDependencies of package\.json/)
      assert.match(
        stdout,
        / {2}@prisma\/client in the dependencies of api\/package\.json/,
      )
      assert.match(stdout, new RegExp(`Use version ${supportedVersion}`))
    } finally {
      fs.rmSync(projectPath, { recursive: true, force: true })
      fs.rmSync(scriptDir, { recursive: true, force: true })
    }
  })

  test('accepts prisma in the root dependencies', () => {
    const projectPath = createProject(
      { dependencies: { prisma: '7.10.1' } },
      { dependencies: { '@prisma/client': '7.10.1' } },
    )

    try {
      const { status, stdout } = runScriptIn(projectPath)

      assert.equal(status, 0)
      assert.doesNotMatch(stdout, /Prisma packages/)
    } finally {
      fs.rmSync(projectPath, { recursive: true, force: true })
    }
  })

  test('requires @prisma/client in the api dependencies', () => {
    const projectPath = createProject(
      { devDependencies: { prisma: '7.10.1' } },
      { devDependencies: { '@prisma/client': '7.10.1' } },
    )

    try {
      const { status, stdout } = runScriptIn(projectPath)

      assert.equal(status, 1)
      assert.match(
        stdout,
        / {2}@prisma\/client in the dependencies of api\/package\.json/,
      )
      assert.doesNotMatch(stdout, / {2}prisma in the/)
    } finally {
      fs.rmSync(projectPath, { recursive: true, force: true })
    }
  })

  test('skips projects without an api side', () => {
    const projectPath = createProject({
      devDependencies: { '@cedarjs/core': '7.2.0' },
    })

    try {
      const { status, stdout } = runScriptIn(projectPath)

      assert.equal(status, 0)
      assert.doesNotMatch(stdout, /Prisma packages/)
    } finally {
      fs.rmSync(projectPath, { recursive: true, force: true })
    }
  })
})

describe('8.x: Jest types in tsconfig and jsconfig', () => {
  function createProject(files: Record<string, string>) {
    const projectPath = fs.mkdtempSync(
      path.join(os.tmpdir(), 'cedar-8x-jest-types-'),
    )

    fs.writeFileSync(path.join(projectPath, 'cedar.toml'), '')

    for (const [file, content] of Object.entries(files)) {
      fs.mkdirSync(path.join(projectPath, path.dirname(file)), {
        recursive: true,
      })
      fs.writeFileSync(path.join(projectPath, file), content)
    }

    return projectPath
  }

  test('warns about configs that load Jest types without aborting', () => {
    // Real configs are JSON with comments and trailing commas
    const projectPath = createProject({
      'api/tsconfig.json': [
        '{',
        '  "compilerOptions": {',
        '    // Jest globals',
        '    "types": ["jest"],',
        '  },',
        '}',
      ].join('\n'),
      'web/tsconfig.json': [
        '{',
        '  "compilerOptions": {',
        '    "paths": { "types/*": ["./types/*"] },',
        '    "types": [',
        '      "jest",',
        '      "jest-dom",',
        '      "react/experimental"',
        '    ]',
        '  }',
        '}',
      ].join('\n'),
    })

    try {
      const { status, stdout, stderr } = runScriptIn(projectPath)

      assert.equal(stderr, '')
      assert.equal(status, 0)
      assert.match(stdout, /Test globals are typed by vitest\/globals/)
      assert.match(stdout, / {2}api\/tsconfig\.json\n/)
      assert.match(stdout, / {2}web\/tsconfig\.json\n/)
    } finally {
      fs.rmSync(projectPath, { recursive: true, force: true })
    }
  })

  test('checks jsconfig.json too', () => {
    const projectPath = createProject({
      'web/jsconfig.json':
        '{ "compilerOptions": { "types": ["jest", "jest-dom"] } }',
    })

    try {
      const { status, stdout } = runScriptIn(projectPath)

      assert.equal(status, 0)
      assert.match(stdout, / {2}web\/jsconfig\.json\n/)
    } finally {
      fs.rmSync(projectPath, { recursive: true, force: true })
    }
  })

  test('ignores configs that already use vitest/globals', () => {
    const projectPath = createProject({
      'api/tsconfig.json':
        '{ "compilerOptions": { "types": ["vitest/globals"] } }',
      'web/tsconfig.json':
        '{ "compilerOptions": { "types": ["vitest/globals", "@testing-library/jest-dom/vitest"] } }',
    })

    try {
      const { status, stdout } = runScriptIn(projectPath)

      assert.equal(status, 0)
      assert.doesNotMatch(stdout, /Test globals are typed by vitest/)
    } finally {
      fs.rmSync(projectPath, { recursive: true, force: true })
    }
  })

  test('ignores configs without a types array', () => {
    const projectPath = createProject({
      'api/tsconfig.json': '{ "compilerOptions": { "strict": true } }',
    })

    try {
      const { status, stdout } = runScriptIn(projectPath)

      assert.equal(status, 0)
      assert.doesNotMatch(stdout, /Test globals are typed by vitest/)
    } finally {
      fs.rmSync(projectPath, { recursive: true, force: true })
    }
  })
})

describe('8.x: Cedar packages hoisted by pnpm', () => {
  function createProject(files: Record<string, string>) {
    const projectPath = fs.mkdtempSync(
      path.join(os.tmpdir(), 'cedar-8x-pnpm-hoist-'),
    )

    fs.writeFileSync(path.join(projectPath, 'cedar.toml'), '')

    for (const [file, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(projectPath, file), content)
    }

    return projectPath
  }

  function run(files: Record<string, string>) {
    const projectPath = createProject(files)

    try {
      return runScriptIn(projectPath)
    } finally {
      fs.rmSync(projectPath, { recursive: true, force: true })
    }
  }

  test('warns without aborting when a pnpm project does not hoist them', () => {
    const { status, stdout, stderr } = run({
      'pnpm-workspace.yaml': 'packages:\n  - api\n  - web\n',
    })

    assert.equal(stderr, '')
    assert.equal(status, 0)
    assert.match(stdout, /Cedar packages are not hoisted by pnpm/)
    assert.match(stdout, /publicHoistPattern:/)
  })

  test('warns when the hoist pattern does not cover them', () => {
    const { stdout } = run({
      'pnpm-workspace.yaml':
        "publicHoistPattern:\n  - '*eslint*'\n\npackages:\n  - api\n",
    })

    assert.match(stdout, /Cedar packages are not hoisted by pnpm/)
  })

  test('accepts a workspace file that hoists @cedarjs/*', () => {
    const { stdout } = run({
      'pnpm-workspace.yaml':
        "packages:\n  - api\n\npublicHoistPattern:\n  - '@cedarjs/*'\n",
    })

    assert.doesNotMatch(stdout, /not hoisted by pnpm/)
  })

  test('accepts the pattern in .npmrc, and shamefully hoisting', () => {
    const fromNpmrc = run({
      'pnpm-workspace.yaml': 'packages:\n  - api\n',
      '.npmrc': 'public-hoist-pattern[]=@cedarjs/*\n',
    })
    const shamefully = run({
      'pnpm-workspace.yaml': 'shamefullyHoist: true\npackages:\n  - api\n',
    })

    assert.doesNotMatch(fromNpmrc.stdout, /not hoisted by pnpm/)
    assert.doesNotMatch(shamefully.stdout, /not hoisted by pnpm/)
  })

  test('ignores projects that do not use pnpm', () => {
    const { stdout } = run({})

    assert.doesNotMatch(stdout, /not hoisted by pnpm/)
  })
})

describe('8.x: upgrading from before CedarJS 7.2', () => {
  function run(files: Record<string, string>) {
    const projectPath = fs.mkdtempSync(
      path.join(os.tmpdir(), 'cedar-8x-from-version-'),
    )

    try {
      fs.writeFileSync(path.join(projectPath, 'cedar.toml'), '')

      for (const [file, content] of Object.entries(files)) {
        fs.mkdirSync(path.join(projectPath, path.dirname(file)), {
          recursive: true,
        })
        fs.writeFileSync(path.join(projectPath, file), content)
      }

      return runScriptIn(projectPath)
    } finally {
      fs.rmSync(projectPath, { recursive: true, force: true })
    }
  }

  function installed(version: string) {
    return {
      'node_modules/@cedarjs/core/package.json': JSON.stringify({
        name: '@cedarjs/core',
        version,
      }),
    }
  }

  function declared(version: string) {
    return {
      'package.json': JSON.stringify({
        devDependencies: { '@cedarjs/core': version },
      }),
    }
  }

  test('aborts when the installed CedarJS is older than 7.2', () => {
    const { status, stdout, stderr } = run(installed('7.1.0'))

    assert.equal(stderr, '')
    assert.equal(status, 1)
    assert.match(stdout, /Upgrade to CedarJS 7\.2 first/)
    assert.match(stdout, /Your project is on CedarJS 7\.1\./)
    assert.match(stdout, /yarn cedar upgrade -t 7\.2\.0/)
  })

  test('aborts for older majors', () => {
    const { status, stdout } = run(installed('6.0.2'))

    assert.equal(status, 1)
    assert.match(stdout, /Your project is on CedarJS 6\.0\./)
  })

  test('accepts 7.2 and later, including prereleases', () => {
    for (const version of [
      '7.2.0',
      '7.2.0-rc.33',
      '7.3.1',
      '8.0.0-canary.3711',
    ]) {
      const { status, stdout } = run(installed(version))

      assert.equal(status, 0, version)
      assert.doesNotMatch(stdout, /Upgrade to CedarJS 7\.2 first/, version)
    }
  })

  test('prefers the installed version over the declared one', () => {
    const { status } = run({ ...declared('7.1.0'), ...installed('7.2.0') })

    assert.equal(status, 0)
  })

  test('uses the declared version when CedarJS is not installed', () => {
    const { status, stdout } = run(declared('^7.1.0'))

    assert.equal(status, 1)
    assert.match(stdout, /Upgrade to CedarJS 7\.2 first/)
  })

  test('skips the check when the version is unknown', () => {
    const { status, stdout } = run(declared('latest'))

    assert.equal(status, 0)
    assert.doesNotMatch(stdout, /Upgrade to CedarJS 7\.2 first/)
  })
})

describe('8.x: CommonJS ecosystem.config.js', () => {
  function run(files: Record<string, string>) {
    const projectPath = fs.mkdtempSync(
      path.join(os.tmpdir(), 'cedar-8x-ecosystem-'),
    )

    fs.writeFileSync(path.join(projectPath, 'cedar.toml'), '')

    for (const [file, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(projectPath, file), content)
    }

    try {
      return runScriptIn(projectPath)
    } finally {
      fs.rmSync(projectPath, { recursive: true, force: true })
    }
  }

  test('warns without aborting when the file uses module.exports', () => {
    const { status, stdout, stderr } = run({
      'package.json': '{ "type": "module" }',
      'ecosystem.config.js':
        "module.exports = {\n  apps: [{ name: 'serve' }],\n}\n",
    })

    assert.equal(stderr, '')
    assert.equal(status, 0)
    assert.match(
      stdout,
      /Rename ecosystem\.config\.js to ecosystem\.config\.cjs/,
    )
    assert.match(stdout, /git mv ecosystem\.config\.js ecosystem\.config\.cjs/)
  })

  test('ignores an ecosystem.config.js that is an ES module', () => {
    const { stdout } = run({
      'ecosystem.config.js':
        "export default {\n  apps: [{ name: 'serve' }],\n}\n",
    })

    assert.doesNotMatch(stdout, /Rename ecosystem\.config\.js/)
  })

  test('ignores projects with an ecosystem.config.cjs', () => {
    const { stdout } = run({
      'ecosystem.config.cjs':
        "module.exports = {\n  apps: [{ name: 'serve' }],\n}\n",
    })

    assert.doesNotMatch(stdout, /Rename ecosystem\.config\.js/)
  })
})

describe('8.x: @clerk/clerk-react', () => {
  function run(files: Record<string, string>) {
    const projectPath = fs.mkdtempSync(
      path.join(os.tmpdir(), 'cedar-8x-clerk-'),
    )

    fs.writeFileSync(path.join(projectPath, 'cedar.toml'), '')

    for (const [file, content] of Object.entries(files)) {
      const filePath = path.join(projectPath, file)
      fs.mkdirSync(path.dirname(filePath), { recursive: true })
      fs.writeFileSync(filePath, content)
    }

    try {
      return runScriptIn(projectPath)
    } finally {
      fs.rmSync(projectPath, { recursive: true, force: true })
    }
  }

  test('lists the files that import it, without aborting', () => {
    const { status, stdout, stderr } = run({
      'web/package.json': '{ "dependencies": { "@clerk/clerk-react": "^5" } }',
      'web/src/auth.tsx':
        "import { ClerkProvider, useUser } from '@clerk/clerk-react'\n",
      'web/src/pages/HomePage/HomePage.tsx':
        "import { SignedIn } from '@clerk/clerk-react'\n",
      'web/src/pages/AboutPage/AboutPage.tsx':
        "import { useAuth } from 'src/auth'\n",
    })

    assert.equal(stderr, '')
    assert.equal(status, 0)
    assert.match(stdout, /Replace @clerk\/clerk-react with @clerk\/react/)
    assert.match(
      stdout,
      / {4}web\/src\/auth\.tsx\n {4}web\/src\/pages\/HomePage\/HomePage\.tsx\n/,
    )
    assert.doesNotMatch(stdout, /AboutPage/)
  })

  test('warns when only package.json has it', () => {
    const { stdout } = run({
      'web/package.json': '{ "dependencies": { "@clerk/clerk-react": "^5" } }',
    })

    assert.match(stdout, /Replace @clerk\/clerk-react with @clerk\/react/)
  })

  test('ignores projects that use @clerk/react', () => {
    const { stdout } = run({
      'web/package.json': '{ "dependencies": { "@clerk/react": "^6" } }',
      'web/src/auth.tsx':
        "import { ClerkProvider, useUser } from '@clerk/react'\n",
    })

    assert.doesNotMatch(stdout, /@clerk\/clerk-react/)
  })
})

describe('8.x: @cedarjs/web/ssr-middleware imports', () => {
  function run(files: Record<string, string>) {
    const projectPath = fs.mkdtempSync(
      path.join(os.tmpdir(), 'cedar-8x-ssr-middleware-'),
    )

    fs.writeFileSync(path.join(projectPath, 'cedar.toml'), '')

    for (const [file, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(projectPath, file)), {
        recursive: true,
      })
      fs.writeFileSync(path.join(projectPath, file), content)
    }

    try {
      return {
        ...runScriptIn(projectPath),
        files: Object.fromEntries(
          Object.keys(files).map((file) => [
            file,
            fs.readFileSync(path.join(projectPath, file), 'utf8'),
          ]),
        ),
      }
    } finally {
      fs.rmSync(projectPath, { recursive: true, force: true })
    }
  }

  test('lists the files to update without aborting or changing them', () => {
    const projectFiles = {
      'web/src/entry.server.tsx':
        "import type { TagDescriptor } from '@cedarjs/web/htmlTags'\n" +
        "import type { Middleware } from '@cedarjs/web/middleware'\n" +
        'import { MiddlewareResponse } from "@cedarjs/web/middleware"\n',
      'web/src/middleware/self.mts':
        'import type {\n' +
        '  MiddlewareRequest,\n' +
        "} from '@cedarjs/web/dist/server/middleware'\n",
      'web/src/middleware/lazy.js':
        'const mod = await import(`@cedarjs/web/middleware`)\n',
      'api/src/lib/middleware.test.ts':
        "vi.mock('@cedarjs/web/middleware')\n" +
        "const { MiddlewareRequest } = require('@cedarjs/web/middleware')\n",
      'web/src/App.tsx': "import { FatalErrorBoundary } from '@cedarjs/web'\n",
    }

    const { status, stdout, stderr, files } = run(projectFiles)

    assert.equal(stderr, '')
    assert.equal(status, 0)
    assert.deepEqual(files, projectFiles)
    assert.match(stdout, /New import path: @cedarjs\/web\/ssr-middleware/)
    assert.match(
      stdout,
      /change the import path in those files to\n`@cedarjs\/web\/ssr-middleware`/,
    )

    const reported = stdout.split('\n').filter((line) => /^ {2}\S/.test(line))

    assert.deepEqual(reported, [
      '  api/src/lib/middleware.test.ts',
      '  web/src/entry.server.tsx',
      '  web/src/middleware/lazy.js',
      '  web/src/middleware/self.mts',
    ])
  })

  test('reports nothing when no file imports the old paths', () => {
    const { status, stdout } = run({
      'web/src/entry.server.tsx':
        "import { MiddlewareResponse } from '@cedarjs/web/ssr-middleware'\n" +
        "import OgImageMiddleware from '@cedarjs/ogimage-gen/middleware'\n" +
        "import { helper } from '@cedarjs/web/middleware-helpers'\n" +
        "import { local } from 'src/web/middleware'\n",
    })

    assert.equal(status, 0)
    assert.doesNotMatch(stdout, /New import path/)
  })

  test('reports the files when another check aborts the upgrade', () => {
    const { status, stdout } = run({
      'web/src/Routes.tsx':
        "import { Router, Route, Set } from '@cedarjs/router'\n\n" +
        'const Routes = () => (\n' +
        '  <Router>\n' +
        '    <Set wrap={MainLayout} title="Posts">\n' +
        '      <Route path="/" page={HomePage} name="home" />\n' +
        '    </Set>\n' +
        '  </Router>\n' +
        ')\n\n' +
        'export default Routes\n',
      'web/src/middleware/self.ts':
        "import type { Middleware } from '@cedarjs/web/middleware'\n",
    })

    assert.equal(status, 1)
    assert.match(stdout, /New import path: @cedarjs\/web\/ssr-middleware/)
    assert.match(stdout, /^ {2}web\/src\/middleware\/self\.ts$/m)
  })
})

// Runs the script in a project that only has these files
function runWithFiles(files: Record<string, string>) {
  const projectPath = fs.mkdtempSync(path.join(os.tmpdir(), 'cedar-8x-dbauth-'))

  fs.writeFileSync(path.join(projectPath, 'cedar.toml'), '')

  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(projectPath, file)), {
      recursive: true,
    })
    fs.writeFileSync(path.join(projectPath, file), content)
  }

  try {
    return runScriptIn(projectPath)
  } finally {
    fs.rmSync(projectPath, { recursive: true, force: true })
  }
}

describe('8.x: the dbAuth webAuthn cookie', () => {
  const authFunction = (webAuthn: string, login = 'expires: 60') =>
    'export const handler = async (event, context) => {\n' +
    '  const authHandler = new DbAuthHandler(event, context, {\n' +
    '    changePassword: { enabled: false },\n' +
    `    login: { ${login} },\n` +
    `    webAuthn: { ${webAuthn} },\n` +
    '  })\n\n' +
    '  return await authHandler.invoke()\n' +
    '}\n'

  test('reports isEnabled() and webAuthn.expires without aborting', () => {
    const { status, stdout, stderr } = runWithFiles({
      'web/src/pages/LoginPage/LoginPage.tsx':
        "import { useAuth } from 'src/auth'\n\n" +
        'const LoginPage = () => {\n' +
        '  const { client: webAuthn } = useAuth()\n' +
        '  return <p>{String(webAuthn?.isEnabled())}</p>\n' +
        '}\n',
      'api/src/functions/auth.ts': authFunction(
        'enabled: true, expires: 60 * 60',
      ),
    })

    assert.equal(stderr, '')
    assert.equal(status, 0)
    assert.match(stdout, /Removed from the dbAuth WebAuthn client: isEnabled/)
    assert.match(stdout, /^ {2}web\/src\/pages\/LoginPage\/LoginPage\.tsx$/m)
    assert.match(
      stdout,
      /Found `webAuthn\.expires` in: api\/src\/functions\/auth\.ts/,
    )
  })

  test('reports nothing for other expires options and isEnabled functions', () => {
    const { status, stdout } = runWithFiles({
      'web/src/lib/flags.ts':
        'export const showBeta = () => flags.isEnabled("beta")\n',
      'api/src/functions/auth.ts': authFunction('enabled: true'),
      'api/src/lib/other.ts':
        'export const options = { webAuthn: { expires: 1 } }\n',
    })

    assert.equal(status, 0)
    assert.doesNotMatch(stdout, /isEnabled/)
    assert.doesNotMatch(stdout, /webAuthn\.expires/)
  })
})

describe('8.x: the dbAuth names for passkeys', () => {
  const TITLE = /Renamed in dbAuth: webAuthn is called passkeys/

  test('reports the files that use the old names', () => {
    const { status, stdout, stderr } = runWithFiles({
      'api/src/functions/auth.ts':
        'const authHandler = new DbAuthHandler(event, context, {\n' +
        "  credentialModelAccessor: 'userCredential', webAuthn: { enabled: true },\n" +
        '})\n',
      'web/src/auth.ts':
        "import WebAuthnClient from '@cedarjs/auth-dbauth-web/webAuthn'\n",
      'web/src/pages/LoginPage/LoginPage.tsx':
        "const isUnknown = (e) => e.name === 'WebAuthnDeviceNotFoundError'\n",
    })

    assert.equal(stderr, '')
    assert.equal(status, 0)
    assert.match(stdout, TITLE)
    assert.match(stdout, /^ {2}api\/src\/functions\/auth\.ts$/m)
    assert.match(stdout, /^ {2}web\/src\/auth\.ts$/m)
    assert.match(stdout, /^ {2}web\/src\/pages\/LoginPage\/LoginPage\.tsx$/m)
  })

  test('reports nothing for the new names and database fields', () => {
    const { status, stdout } = runWithFiles({
      'api/src/functions/auth.ts':
        'const authHandler = new DbAuthHandler(event, context, {\n' +
        "  authFields: { challenge: 'webAuthnChallenge' },\n" +
        '  passkeys: { enabled: true },\n' +
        '})\n',
      'web/src/auth.ts':
        "import PasskeyClient from '@cedarjs/auth-dbauth-web/passkeys'\n",
    })

    assert.equal(status, 0)
    assert.doesNotMatch(stdout, TITLE)
  })
})

describe('8.x: the dbAuth login.enabled option', () => {
  const TITLE = /Removed dbAuth option: login\.enabled/

  const authFunction = (login: string, before = '') =>
    'export const handler = async (event, context) => {\n' +
    `  ${before}\n` +
    '  const authHandler = new DbAuthHandler(event, context, {\n' +
    '    changePassword: { enabled: false },\n' +
    `    login: ${login},\n` +
    '  })\n\n' +
    '  return await authHandler.invoke()\n' +
    '}\n'

  test('reports it in the options and in a variable', () => {
    const { status, stdout, stderr } = runWithFiles({
      'api/src/functions/auth.ts': authFunction('{ enabled: false }'),
      'api/src/functions/auth2.ts': authFunction(
        'loginOptions',
        "const loginOptions: DbAuthHandlerOptions['login'] = { enabled: false }",
      ),
    })

    assert.equal(stderr, '')
    assert.equal(status, 0)
    assert.match(stdout, TITLE)
    assert.match(
      stdout,
      /in: api\/src\/functions\/auth\.ts, api\/src\/functions\/auth2\.ts/,
    )
  })

  test('reports nothing for the other options that have enabled', () => {
    const { status, stdout } = runWithFiles({
      'api/src/functions/auth.ts': authFunction(
        'loginOptions',
        'const loginOptions = { expires: 60 }\n' +
          '  const signupOptions = { enabled: false }',
      ),
      'api/src/lib/other.ts':
        'export const options = { login: { enabled: false } }\n',
    })

    assert.equal(status, 0)
    assert.doesNotMatch(stdout, TITLE)
  })
})

describe('8.x: confirming who the user is for dbAuth', () => {
  const TITLE = /dbAuth users have to confirm who they are to add a passkey/

  test('reports code that adds passkeys', () => {
    const { status, stdout, stderr } = runWithFiles({
      'web/src/pages/PasskeysPage/PasskeysPage.tsx':
        'const add = async () => {\n  await client?.register()\n}\n',
    })

    assert.equal(stderr, '')
    assert.equal(status, 0)
    assert.match(stdout, TITLE)
    assert.match(
      stdout,
      /^ {2}web\/src\/pages\/PasskeysPage\/PasskeysPage\.tsx$/m,
    )
  })

  test('reports nothing for other register functions', () => {
    const { status, stdout } = runWithFiles({
      'web/src/components/Field/Field.tsx':
        "const field = formMethods.register('name')\n",
    })

    assert.equal(status, 0)
    assert.doesNotMatch(stdout, TITLE)
  })
})

describe('8.x: live query record keys', () => {
  const TITLE = /Live queries miss changes to nested records/

  const listener = (name: string, recordKey: string) =>
    'function getKeysToInvalidate({ table, recordId }: Args) {\n' +
    `  const ${name} = table.charAt(0).toLowerCase() + table.slice(1)\n\n` +
    '  const keys = [\n' +
    `    \`Query.\${${name}}\`,\n` +
    `    \`Query.\${pluralize(${name})}\`,\n` +
    `    ${recordKey},\n` +
    '  ]\n\n' +
    '  return keys\n' +
    '}\n'

  test('reports a record key with a lowercase first letter', () => {
    const { status, stdout, stderr } = runWithFiles({
      'api/src/lib/liveQueriesListener.ts': listener(
        'typeName',
        '`${typeName}:${recordId}`',
      ),
    })

    assert.equal(stderr, '')
    assert.equal(status, 0)
    assert.match(stdout, TITLE)
    assert.match(stdout, /^ {2}api\/src\/lib\/liveQueriesListener\.ts$/m)
    assert.match(
      stdout,
      /^ {4}if \(recordId != null\) \{\n {6}keys\.push\(`\$\{table\}:\$\{recordId\}`\)\n {4}\}$/m,
    )
    assert.match(stdout, /If a model uses `@@map`/)
  })

  test('reports nothing when the record key uses the table name', () => {
    for (const name of ['typeName', 'fieldName']) {
      const { status, stdout } = runWithFiles({
        'api/src/lib/liveQueriesListener.ts': listener(
          name,
          '`${table}:${recordId}`',
        ),
      })

      assert.equal(status, 0)
      assert.doesNotMatch(stdout, TITLE)
    }
  })

  test('reports nothing for apps without live queries', () => {
    const { status, stdout } = runWithFiles({
      'api/src/lib/logger.ts': 'export const logger = {}\n',
    })

    assert.equal(status, 0)
    assert.doesNotMatch(stdout, TITLE)
  })
})

describe('8.x: Byte fields in GraphQL', () => {
  const TITLE = /Byte fields are sent as base64/

  const sdl = (fields: string) =>
    `export const schema = gql\`\n  type File {\n${fields}\n  }\n\`\n`

  test('reports the files that use Byte without aborting', () => {
    const { status, stdout, stderr } = runWithFiles({
      'api/src/graphql/files.sdl.ts': sdl('    id: Int!\n    data: Byte!'),
      'api/src/graphql/chunks.sdl.js': sdl('    chunks: [Byte!]!'),
      'api/src/subscriptions/upload/upload.ts': sdl(
        '    part(hash: Byte): String',
      ),
      'api/src/graphql/posts.sdl.ts': sdl('    id: Int!'),
    })

    assert.equal(stderr, '')
    assert.equal(status, 0)
    assert.match(stdout, TITLE)
    assert.match(
      stdout,
      /^ {2}api\/src\/graphql\/chunks\.sdl\.js\n {2}api\/src\/graphql\/files\.sdl\.ts\n {2}api\/src\/subscriptions\/upload\/upload\.ts$/m,
    )
    assert.doesNotMatch(stdout, /posts\.sdl\.ts/)
  })

  test('reports nothing for comments, other types and TypeScript code', () => {
    const { status, stdout } = runWithFiles({
      'api/src/graphql/files.sdl.ts': sdl(
        '    # data: Byte!\n    size: Bytes\n    byte: Int',
      ),
      'api/src/lib/bytes.ts':
        'export const toHex = (byte: Byte) => `${byte}`\n',
    })

    assert.equal(status, 0)
    assert.doesNotMatch(stdout, TITLE)
  })
})

describe('8.x: async hashPassword()', () => {
  const TITLE = /dbAuth's hashPassword\(\) is async/
  const importLine =
    "import { hashPassword } from '@cedarjs/auth-dbauth-api'\n\n"

  test('reports calls without await', () => {
    const { status, stdout, stderr } = runWithFiles({
      'scripts/seed.ts':
        importLine +
        'const [hashedPassword, salt] = hashPassword(user.password)\n',
      'api/src/services/users/users.ts':
        importLine + 'const [loginToken, salt] = hashPassword(token)\n',
      'api/src/services/admins/admins.ts':
        importLine + 'const [hash, salt] = await hashPassword(password)\n',
    })

    assert.equal(stderr, '')
    assert.equal(status, 0)
    assert.match(stdout, TITLE)
    assert.match(
      stdout,
      /^ {2}api\/src\/services\/users\/users\.ts\n {2}scripts\/seed\.ts$/m,
    )
    assert.doesNotMatch(stdout, /admins\.ts/)
  })

  test('reports nothing for comments and other hashPassword functions', () => {
    const { status, stdout } = runWithFiles({
      'scripts/seed.ts':
        "//   import { hashPassword } from '@cedarjs/auth-dbauth-api'\n" +
        '//     const [hash, salt] = hashPassword(user.password)\n',
      'api/src/lib/passwords.ts':
        "import { hashPassword } from 'src/lib/bcrypt'\n\n" +
        'export const hash = hashPassword(password)\n',
    })

    assert.equal(status, 0)
    assert.doesNotMatch(stdout, TITLE)
  })
})

describe('8.x: dbAuth sessions in the database', () => {
  const TITLE = /Recommended for dbAuth: save sessions in your database/

  const authFunction = (options: string) => {
    return `
      const authHandler = new DbAuthHandler(event, context, {
        changePassword: { enabled: false },
        ${options}
      })
    `
  }

  test('recommends the sessions option without aborting', () => {
    const { status, stdout, stderr } = runWithFiles({
      'api/src/functions/auth.ts': authFunction('login: loginOptions,'),
    })

    assert.equal(stderr, '')
    assert.equal(status, 0)
    assert.match(stdout, TITLE)
    assert.match(stdout, /api\/src\/functions\/auth\.ts/)
  })

  test('says nothing to apps that have it, or that do not use dbAuth', () => {
    const { status, stdout } = runWithFiles({
      'api/src/functions/auth.ts': authFunction('sessions,'),
      'api/src/functions/hello.ts': 'export const handler = () => {}',
    })

    assert.equal(status, 0)
    assert.doesNotMatch(stdout, TITLE)
  })
})

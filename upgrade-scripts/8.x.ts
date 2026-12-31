// @dependency: oxc-parser@0.144.0
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import util from 'node:util'

import { parseSync, Visitor } from 'oxc-parser'
import type { ObjectExpression } from 'oxc-parser'

import { getPaths } from '@cedarjs/project-config'

const projectPaths = getPaths()

// Auth functions live in api/src/functions, either directly or in a
// directory of their own
const apiFunctionPatterns = ['**/*.{js,ts}']

const apiSourcePatterns = ['**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}']

const exclude = ['**/node_modules/**', '**/dist/**']

/**
 * Reports a problem that blocks the upgrade. Callers must also set
 * `shouldAbort`, which makes the script exit non-zero.
 *
 * Writes to stdout, even though this is an error. The CLI reads a failed
 * script's stdout into the message it shows the user and only surfaces stderr
 * under `--verbose`, so anything written to stderr here would be invisible in
 * the default output.
 */
function fail(title: string, lines: string[]) {
  console.log(util.styleText('red', title) + '\n')

  for (const line of lines) {
    console.log(line + '\n')
  }
}

/**
 * Reports a breaking change that the user has to act on, without aborting the
 * upgrade
 */
function warn(title: string, lines: string[]) {
  console.log(util.styleText('yellow', title) + '\n')

  for (const line of lines) {
    console.log(line + '\n')
  }
}

/**
 * Like `warn`, but for things that don't break anything and that the user can
 * safely ignore. Deliberately not colored, so it doesn't compete with the
 * warnings and failures above it for attention
 */
function info(title: string, lines: string[]) {
  console.log(title + '\n')

  for (const line of lines) {
    console.log(line + '\n')
  }
}

/**
 * Returns `undefined` for projects that don't use Tailwind CSS v3. For projects
 * that do, returns the path to their Tailwind config file, relative to the
 * project root, or `null` if only index.css shows that they use v3
 */
function findTailwindCssV3Config() {
  const indexCssPath = path.join(projectPaths.web.src, 'index.css')
  const indexCss = fs.existsSync(indexCssPath)
    ? fs.readFileSync(indexCssPath, 'utf8')
    : ''

  // Tailwind CSS v4 projects import Tailwind in their CSS, even when they keep
  // a JavaScript config file around through `@config`
  if (/@import\s+['"]tailwindcss['"]/.test(indexCss)) {
    return undefined
  }

  const tailwindConfigPath = ['cjs', 'js', 'mjs', 'ts']
    .map((ext) => path.join(projectPaths.web.config, `tailwind.config.${ext}`))
    .find((configPath) => fs.existsSync(configPath))

  if (tailwindConfigPath) {
    return path
      .relative(projectPaths.base, tailwindConfigPath)
      .split(path.sep)
      .join('/')
  }

  return indexCss.includes('@tailwind ') ? null : undefined
}

// The props <Set>, <PrivateSet> and <Private> use themselves. Wrapper
// components only get `children`
const setOwnProps = [
  'wrap',
  'private',
  'unauthenticated',
  'roles',
  'prerender',
  'whileLoadingAuth',
  'whileLoadingPage',
  'children',
  'key',
]

const setComponents = ['Set', 'PrivateSet', 'Private']

// Routes live in web/src/Routes.{jsx,tsx}, but Sets can be written in other
// files too
const webSrcPatterns = ['**/*.{js,jsx,ts,tsx}']

interface SetWithWrapperProps {
  file: string
  line: number
  setName: string
  wrappers: string
  props: string[]
}

/**
 * Finds every <Set>, <PrivateSet> and <Private> in `code` that has props other
 * than the Set's own props. Returns `null` when `code` can't be parsed
 */
function findSetsWithWrapperPropsInFile(
  filePath: string,
  code: string,
): Omit<SetWithWrapperProps, 'file'>[] | null {
  const sets: Omit<SetWithWrapperProps, 'file'>[] = []

  try {
    const { program, errors } = parseSync(filePath, code)

    if (errors.length > 0) {
      return null
    }

    const visitor = new Visitor({
      JSXOpeningElement(node) {
        if (
          node.name.type !== 'JSXIdentifier' ||
          !setComponents.includes(node.name.name)
        ) {
          return
        }

        let wrappers = '(none)'
        const props: string[] = []

        for (const attribute of node.attributes) {
          // A spread can carry props for the wrappers, and which props it
          // holds isn't known statically, so it's always reported
          if (attribute.type === 'JSXSpreadAttribute') {
            props.push(
              `{...${code.slice(attribute.argument.start, attribute.argument.end)}}`,
            )
            continue
          }

          if (
            attribute.type !== 'JSXAttribute' ||
            attribute.name.type !== 'JSXIdentifier'
          ) {
            continue
          }

          if (attribute.name.name === 'wrap') {
            const value = attribute.value

            wrappers =
              value?.type === 'JSXExpressionContainer'
                ? code.slice(value.expression.start, value.expression.end)
                : '(unknown)'
          } else if (!setOwnProps.includes(attribute.name.name)) {
            props.push(attribute.name.name)
          }
        }

        if (props.length > 0) {
          sets.push({
            line: code.slice(0, node.start).split('\n').length,
            setName: node.name.name,
            wrappers,
            props,
          })
        }
      },
    })

    visitor.visit(program)
  } catch {
    return null
  }

  return sets
}

async function findSetsWithWrapperProps() {
  const sets: SetWithWrapperProps[] = []
  // Files with a Set that couldn't be parsed, so they couldn't be checked
  const unparsedFiles: string[] = []

  if (!fs.existsSync(projectPaths.web.src)) {
    return { sets, unparsedFiles }
  }

  for await (const file of fs.promises.glob(webSrcPatterns, {
    cwd: projectPaths.web.src,
    exclude,
  })) {
    const filePath = path.join(projectPaths.web.src, file)
    const code = await fs.promises.readFile(filePath, 'utf8')

    if (!/<(Set|PrivateSet|Private)\b/.test(code)) {
      continue
    }

    const relativePath = path
      .relative(projectPaths.base, filePath)
      .split(path.sep)
      .join('/')
    const setsInFile = findSetsWithWrapperPropsInFile(filePath, code)

    if (setsInFile === null) {
      unparsedFiles.push(relativePath)
      continue
    }

    for (const set of setsInFile) {
      sets.push({ file: relativePath, ...set })
    }
  }

  return {
    sets: sets.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line),
    unparsedFiles: unparsedFiles.sort(),
  }
}

/**
 * Returns the Prisma version the CedarJS release being upgraded to supports.
 * The upgrade installs `@cedarjs/project-config` at that release's version to
 * run this script, and its `@prisma/internals` dependency is always on the
 * same version as the `prisma` peer dependency of `@cedarjs/cli`.
 */
function findSupportedPrismaVersion() {
  let dir = path.dirname(
    fileURLToPath(import.meta.resolve('@cedarjs/project-config')),
  )

  while (dir !== path.dirname(dir)) {
    const pkgJsonPath = path.join(dir, 'package.json')

    if (fs.existsSync(pkgJsonPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'))

      if (pkg.name === '@cedarjs/project-config') {
        const version = pkg.dependencies?.['@prisma/internals']
        return typeof version === 'string' ? version : undefined
      }
    }

    dir = path.dirname(dir)
  }

  return undefined
}

/**
 * Returns the Prisma packages the project has to declare itself, as lines like
 * "prisma in the devDependencies of package.json", for the ones it doesn't
 * declare. `prisma` can be in either section. `@prisma/client` must be in the
 * api side's `dependencies`, because the api side imports the generated client
 * at runtime and production installs leave out `devDependencies`. Projects
 * without an api side don't need either.
 */
function findMissingPrismaPackages() {
  const apiPkgJsonPath = path.join(projectPaths.api.base, 'package.json')

  if (!fs.existsSync(apiPkgJsonPath)) {
    return []
  }

  const required = [
    {
      pkgJsonPath: path.join(projectPaths.base, 'package.json'),
      field: 'devDependencies',
      depName: 'prisma',
      onlyInField: false,
    },
    {
      pkgJsonPath: apiPkgJsonPath,
      field: 'dependencies',
      depName: '@prisma/client',
      onlyInField: true,
    },
  ]

  return required
    .filter(({ pkgJsonPath, field, depName, onlyInField }) => {
      const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'))

      if (onlyInField) {
        return !pkg[field]?.[depName]
      }

      return !pkg.dependencies?.[depName] && !pkg.devDependencies?.[depName]
    })
    .map(
      ({ pkgJsonPath, field, depName }) =>
        `${depName} in the ${field} of ` +
        path.relative(projectPaths.base, pkgJsonPath).split(path.sep).join('/'),
    )
}

/**
 * Returns the TypeScript and JavaScript config files on the api and web sides
 * that load Jest's global types through `compilerOptions.types`, instead of
 * `vitest/globals`.
 *
 * Reads the `types` array with a regular expression rather than by parsing
 * the file, because these config files are JSON with comments and trailing
 * commas, which `JSON.parse` rejects.
 */
function findJestTypesConfigs() {
  const configs: string[] = []

  for (const side of ['api', 'web'] as const) {
    for (const name of ['tsconfig.json', 'jsconfig.json']) {
      const configPath = path.join(projectPaths[side].base, name)

      if (!fs.existsSync(configPath)) {
        continue
      }

      const typesArray = /"types"\s*:\s*\[([^\]]*)\]/.exec(
        fs.readFileSync(configPath, 'utf8'),
      )
      const types = Array.from(
        typesArray?.[1].matchAll(/"([^"]*)"/g) ?? [],
        (match) => match[1],
      )

      if (types.includes('jest') && !types.includes('vitest/globals')) {
        configs.push(
          path
            .relative(projectPaths.base, configPath)
            .split(path.sep)
            .join('/'),
        )
      }
    }
  }

  return configs
}

/**
 * Whether this is a pnpm project that doesn't hoist `@cedarjs/*` packages to
 * the root `node_modules`.
 *
 * The type definitions Cedar generates in `.cedar/types` import and augment
 * those packages. TypeScript resolves the imports from the project root,
 * where pnpm only links hoisted packages.
 *
 * Reads the settings with regular expressions rather than a YAML parser. The
 * patterns can also come from `.npmrc`, or be implied by `shamefullyHoist`.
 */
function isMissingCedarPublicHoist() {
  const workspacePath = path.join(projectPaths.base, 'pnpm-workspace.yaml')

  if (!fs.existsSync(workspacePath)) {
    return false
  }

  const workspace = fs.readFileSync(workspacePath, 'utf8')
  const npmrcPath = path.join(projectPaths.base, '.npmrc')
  const npmrc = fs.existsSync(npmrcPath)
    ? fs.readFileSync(npmrcPath, 'utf8')
    : ''

  if (
    /^shamefullyHoist:\s*true\b/m.test(workspace) ||
    /^shamefully-hoist\s*=\s*true\b/m.test(npmrc)
  ) {
    return false
  }

  const yamlList = /^publicHoistPattern:[ \t]*\n((?:[ \t]+-.*\n?)*)/m.exec(
    workspace,
  )
  const patterns = [
    ...Array.from(
      yamlList?.[1].matchAll(/^\s*-\s*['"]?([^'"\s]+)['"]?/gm) ?? [],
      (match) => match[1],
    ),
    ...Array.from(
      npmrc.matchAll(/^public-hoist-pattern(?:\[\])?\s*=\s*(\S+)/gm),
      (match) => match[1],
    ),
  ]

  return !patterns.some((pattern) => ['@cedarjs/*', '*'].includes(pattern))
}

/**
 * Returns the major and minor version of the CedarJS release the project is
 * on: the installed `@cedarjs/core`, or the version the root package.json
 * declares for it if it isn't installed. Returns `undefined` if neither gives
 * a version, for example for a range like `latest`.
 */
function findCurrentCedarVersion() {
  const installedPkgJsonPath = path.join(
    projectPaths.base,
    'node_modules',
    '@cedarjs',
    'core',
    'package.json',
  )
  const rootPkgJsonPath = path.join(projectPaths.base, 'package.json')
  let version: unknown

  if (fs.existsSync(installedPkgJsonPath)) {
    version = JSON.parse(fs.readFileSync(installedPkgJsonPath, 'utf8')).version
  } else if (fs.existsSync(rootPkgJsonPath)) {
    const pkg = JSON.parse(fs.readFileSync(rootPkgJsonPath, 'utf8'))
    version =
      pkg.devDependencies?.['@cedarjs/core'] ??
      pkg.dependencies?.['@cedarjs/core']
  }

  const match =
    typeof version === 'string' ? /(\d+)\.(\d+)\./.exec(version) : null

  return match
    ? { major: Number(match[1]), minor: Number(match[2]) }
    : undefined
}

/**
 * Whether the project has a root `ecosystem.config.js` that exports its pm2
 * config with `module.exports`. Cedar projects are ES modules, so Node loads
 * that file as an ES module, where `module.exports` exports nothing.
 */
function hasCommonJsEcosystemConfig() {
  const configPath = path.join(projectPaths.base, 'ecosystem.config.js')

  if (!fs.existsSync(configPath)) {
    return false
  }

  return /\bmodule\.exports\b/.test(fs.readFileSync(configPath, 'utf8'))
}

/**
 * Finds the use of `@clerk/clerk-react` on the web side: whether
 * web/package.json declares it, and which files in web/src mention it
 */
async function findClerkReactV5() {
  const webPkgJsonPath = path.join(projectPaths.web.base, 'package.json')
  const webPkg = fs.existsSync(webPkgJsonPath)
    ? JSON.parse(fs.readFileSync(webPkgJsonPath, 'utf8'))
    : {}
  const isDeclared = Boolean(
    webPkg.dependencies?.['@clerk/clerk-react'] ??
    webPkg.devDependencies?.['@clerk/clerk-react'],
  )
  const files: string[] = []

  if (fs.existsSync(projectPaths.web.src)) {
    for await (const file of fs.promises.glob(webSrcPatterns, {
      cwd: projectPaths.web.src,
      exclude,
    })) {
      const filePath = path.join(projectPaths.web.src, file)
      const content = await fs.promises.readFile(filePath, 'utf8')

      if (/['"]@clerk\/clerk-react(?:\/[^'"]*)?['"]/.test(content)) {
        files.push(
          path.relative(projectPaths.base, filePath).split(path.sep).join('/'),
        )
      }
    }
  }

  return { isDeclared, files: files.sort() }
}

// The module specifiers that resolve to the streaming SSR middleware module
// in CedarJS 7, in any quote style, as used by `import`, `require()`,
// `import()` and `vi.mock()`
const ssrMiddlewareSpecifierRegex =
  /(['"`])@cedarjs\/web\/(?:dist\/server\/)?middleware\1/

const ssrMiddlewareSourcePatterns = ['**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}']

/**
 * Finds the files in web/src and api/src that have a
 * `@cedarjs/web/middleware` or `@cedarjs/web/dist/server/middleware` module
 * specifier. Returns their paths, relative to the project root
 */
async function findSsrMiddlewareImports() {
  const files: string[] = []

  for (const srcDir of [projectPaths.web.src, projectPaths.api.src]) {
    if (!fs.existsSync(srcDir)) {
      continue
    }

    for await (const file of fs.promises.glob(ssrMiddlewareSourcePatterns, {
      cwd: srcDir,
      exclude,
    })) {
      const filePath = path.join(srcDir, file)
      const code = await fs.promises.readFile(filePath, 'utf8')

      if (ssrMiddlewareSpecifierRegex.test(code)) {
        files.push(
          path.relative(projectPaths.base, filePath).split(path.sep).join('/'),
        )
      }
    }
  }

  return files.sort()
}

// Finds code that adds passkeys for logged in users
async function findPasskeyRegistrations() {
  const files: string[] = []

  if (!fs.existsSync(projectPaths.web.src)) {
    return files
  }

  for await (const file of fs.promises.glob(webSrcPatterns, {
    cwd: projectPaths.web.src,
    exclude,
  })) {
    const filePath = path.join(projectPaths.web.src, file)
    const code = await fs.promises.readFile(filePath, 'utf8')

    // These are the names in the docs and in the generated login page
    if (/\b(client|webAuthn)\s*(\?\.|\.)\s*register\(\s*\)/.test(code)) {
      files.push(
        path.relative(projectPaths.base, filePath).split(path.sep).join('/'),
      )
    }
  }

  return files.sort()
}

/**
 * Finds code that calls dbAuth's `hashPassword()` without `await`, like seed
 * scripts and services
 */
async function findSyncHashPasswordCalls() {
  const files: string[] = []

  for (const dir of [projectPaths.api.base, projectPaths.scripts]) {
    if (!fs.existsSync(dir)) {
      continue
    }

    for await (const file of fs.promises.glob(apiSourcePatterns, {
      cwd: dir,
      exclude,
    })) {
      const filePath = path.join(dir, file)
      const content = await fs.promises.readFile(filePath, 'utf8')
      // Generated seed scripts can have a commented out example
      const code = content.replace(/^\s*\/\/.*$/gm, '')

      if (
        code.includes('@cedarjs/auth-dbauth-api') &&
        /(?<!\bawait\s+)\bhashPassword\(/.test(code)
      ) {
        files.push(
          path.relative(projectPaths.base, filePath).split(path.sep).join('/'),
        )
      }
    }
  }

  return files.sort()
}

/**
 * Finds the files that use the names dbAuth's passkey options and client have in
 * CedarJS 7. Returns their paths, relative to the project root
 */
async function findWebAuthnNames() {
  const files: string[] = []

  const sources = [
    {
      dir: projectPaths.api.src,
      patterns: apiFunctionPatterns,
      isMatch: (code: string) =>
        code.includes('DbAuthHandler') && /\bwebAuthn\s*[:,]/.test(code),
    },
    {
      dir: projectPaths.web.src,
      patterns: webSrcPatterns,
      isMatch: (code: string) =>
        code.includes('@cedarjs/auth-dbauth-web/webAuthn') ||
        /\bWebAuthn\w+Error\b/.test(code),
    },
  ]

  for (const { dir, patterns, isMatch } of sources) {
    if (!fs.existsSync(dir)) {
      continue
    }

    for await (const file of fs.promises.glob(patterns, {
      cwd: dir,
      exclude,
    })) {
      const filePath = path.join(dir, file)

      if (isMatch(await fs.promises.readFile(filePath, 'utf8'))) {
        files.push(
          path.relative(projectPaths.base, filePath).split(path.sep).join('/'),
        )
      }
    }
  }

  return files.sort()
}

/**
 * Finds what's left of dbAuth's `webAuthn` cookie: the files in web/src that call
 * the WebAuthn client's `isEnabled()`, and the files in api/src that set
 * `webAuthn.expires`. Returns their paths, relative to the project root
 */
async function findWebAuthnCookieUse() {
  const isEnabledFiles: string[] = []
  const expiresFiles: string[] = []

  const toProjectPath = (filePath: string) =>
    path.relative(projectPaths.base, filePath).split(path.sep).join('/')

  if (fs.existsSync(projectPaths.web.src)) {
    for await (const file of fs.promises.glob(webSrcPatterns, {
      cwd: projectPaths.web.src,
      exclude,
    })) {
      const filePath = path.join(projectPaths.web.src, file)
      const code = await fs.promises.readFile(filePath, 'utf8')

      // The client comes from `useAuth()`. Other libraries have functions with
      // this name too
      if (code.includes('.isEnabled(') && /\buseAuth\b/.test(code)) {
        isEnabledFiles.push(toProjectPath(filePath))
      }
    }
  }

  if (fs.existsSync(projectPaths.api.src)) {
    for await (const file of fs.promises.glob(apiFunctionPatterns, {
      cwd: projectPaths.api.src,
      exclude,
    })) {
      const filePath = path.join(projectPaths.api.src, file)
      const code = await fs.promises.readFile(filePath, 'utf8')

      if (
        code.includes('DbAuthHandler') &&
        hasWebAuthnExpires(filePath, code)
      ) {
        expiresFiles.push(toProjectPath(filePath))
      }
    }
  }

  return {
    isEnabledFiles: isEnabledFiles.sort(),
    expiresFiles: expiresFiles.sort(),
  }
}

/** Tells if `code` has an object like `webAuthn: { expires: 60 }` */
function hasWebAuthnExpires(filePath: string, code: string) {
  let found = false

  const visitor = new Visitor({
    Property(node) {
      if (
        node.key.type === 'Identifier' &&
        node.key.name === 'webAuthn' &&
        node.value.type === 'ObjectExpression'
      ) {
        found ||= node.value.properties.some(
          (property) =>
            property.type === 'Property' &&
            property.key.type === 'Identifier' &&
            property.key.name === 'expires',
        )
      }
    },
  })

  visitor.visit(parseSync(filePath, code).program)

  return found
}

/** Finds dbAuth functions that have the `login.enabled` option */
async function findLoginEnabledOptions() {
  const files: string[] = []

  if (!fs.existsSync(projectPaths.api.src)) {
    return files
  }

  for await (const file of fs.promises.glob(apiFunctionPatterns, {
    cwd: projectPaths.api.src,
    exclude,
  })) {
    const filePath = path.join(projectPaths.api.src, file)
    const code = await fs.promises.readFile(filePath, 'utf8')

    if (
      /\b(DbAuth|OAuth)Handler\b/.test(code) &&
      hasLoginEnabled(filePath, code)
    ) {
      files.push(
        path.relative(projectPaths.base, filePath).split(path.sep).join('/'),
      )
    }
  }

  return files.sort()
}

/**
 * Tells if `code` has an object like `login: { enabled: false }`, or like
 * `login: loginOptions`, where `loginOptions` is a variable in the same file that
 * has `enabled` in it
 */
function hasLoginEnabled(filePath: string, code: string) {
  const loginVariables = new Set<string>()
  const variablesWithEnabled = new Set<string>()
  let found = false

  const hasEnabled = (properties: ObjectExpression['properties']) =>
    properties.some(
      (property) =>
        property.type === 'Property' &&
        property.key.type === 'Identifier' &&
        property.key.name === 'enabled',
    )

  const visitor = new Visitor({
    VariableDeclarator(node) {
      if (
        node.id.type === 'Identifier' &&
        node.init?.type === 'ObjectExpression' &&
        hasEnabled(node.init.properties)
      ) {
        variablesWithEnabled.add(node.id.name)
      }
    },
    Property(node) {
      if (node.key.type !== 'Identifier' || node.key.name !== 'login') {
        return
      }

      if (node.value.type === 'ObjectExpression') {
        found ||= hasEnabled(node.value.properties)
      } else if (node.value.type === 'Identifier') {
        loginVariables.add(node.value.name)
      }
    },
  })

  visitor.visit(parseSync(filePath, code).program)

  return found || !loginVariables.isDisjointFrom(variablesWithEnabled)
}

/**
 * Finds the live query listener `setup-live-queries` generated, if the keys it
 * invalidates for single records don't start with the name of the GraphQL type.
 * Returns its path relative to the project root
 */
function findLowercaseLiveQueryRecordKey() {
  const listenerPath = ['ts', 'js']
    .map((ext) => path.join(projectPaths.api.lib, `liveQueriesListener.${ext}`))
    .find((filePath) => fs.existsSync(filePath))

  if (!listenerPath) {
    return undefined
  }

  const code = fs.readFileSync(listenerPath, 'utf8')

  // The variable that has the table name with a lowercase first letter
  const lowercaseName = code.match(
    /\b(\w+)\s*=\s*table\.charAt\(0\)\.toLowerCase\(\)/,
  )?.[1]

  if (!lowercaseName || !code.includes('`${' + lowercaseName + '}:${')) {
    return undefined
  }

  return path
    .relative(projectPaths.base, listenerPath)
    .split(path.sep)
    .join('/')
}

/**
 * Finds the files with GraphQL schemas that use the `Byte` scalar for a field or
 * an argument
 */
async function findByteScalarUse() {
  const files: string[] = []

  if (!fs.existsSync(projectPaths.api.src)) {
    return files
  }

  for await (const file of fs.promises.glob(apiSourcePatterns, {
    cwd: projectPaths.api.src,
    exclude,
  })) {
    const filePath = path.join(projectPaths.api.src, file)
    const code = await fs.promises.readFile(filePath, 'utf8')

    // Lines where the type comes after a `#` are commented out
    if (/\bgql\b/.test(code) && /^[^#\n]*:[\s[]*Byte\b/m.test(code)) {
      files.push(
        path.relative(projectPaths.base, filePath).split(path.sep).join('/'),
      )
    }
  }

  return files.sort()
}

async function main() {
  // Set by any check that has found something the user must fix before
  // upgrading. Checked once at the end so every problem gets reported in one
  // pass, rather than the user fixing one and rerunning to find the next
  let shouldAbort = false

  // `cedar upgrade` runs the CLI the project has installed. From 7.2.0 on, it
  // also sets Vite and Vitest to the versions the target release uses, which
  // Cedar 8 needs because it moves to a new Vitest major. Older CLIs leave
  // them on the old versions, and the project's tests stop running.
  const currentVersion = findCurrentCedarVersion()

  if (
    currentVersion &&
    (currentVersion.major < 7 ||
      (currentVersion.major === 7 && currentVersion.minor < 2))
  ) {
    shouldAbort = true

    fail('Upgrade to CedarJS 7.2 first', [
      `Your project is on CedarJS ${currentVersion.major}.` +
        `${currentVersion.minor}. Upgrading to this release needs the\n` +
        'upgrade command from CedarJS 7.2 or later, which also updates Vite\n' +
        'and Vitest to the versions CedarJS uses. Without it, your tests stop\n' +
        'running after the upgrade.',
      'Upgrade to 7.2 first, then run this upgrade again:\n\n' +
        '    yarn cedar upgrade -t 7.2.0',
    ])
  }

  const missingPrismaPackages = findMissingPrismaPackages()

  if (missingPrismaPackages.length > 0) {
    shouldAbort = true

    const prismaVersion = findSupportedPrismaVersion()
    const versionText = prismaVersion
      ? `version ${prismaVersion}, the Prisma version this CedarJS release\n` +
        'supports'
      : 'the Prisma version this CedarJS release supports (see the\n' +
        'release notes)'

    fail('Prisma packages your project needs to declare', [
      'CedarJS uses the prisma and @prisma/client packages your project\n' +
        'installs, so your project has to declare them. Add:\n\n' +
        missingPrismaPackages.map((line) => `  ${line}`).join('\n'),
      `Use ${versionText}. Then run the upgrade again. Later upgrades keep\n` +
        'these packages on the version CedarJS supports.',
    ])
  }

  const { sets: setsWithWrapperProps, unparsedFiles } =
    await findSetsWithWrapperProps()

  if (unparsedFiles.length > 0) {
    warn('Files with <Set> components that could not be checked', [
      'These files contain <Set>, <PrivateSet> or <Private>, but they could\n' +
        'not be parsed, so they were not checked for props meant for wrapper\n' +
        'components:\n\n' +
        unparsedFiles.map((file) => `  ${file}`).join('\n'),
      'Wrapper components only get `children`. Check the Sets in these files\n' +
        'by hand. For a Set with props other than `wrap`, `private`,\n' +
        '`unauthenticated`, `roles`, `prerender`, `whileLoadingAuth` and\n' +
        '`whileLoadingPage`, create a layout component that renders the\n' +
        'wrapper with those props, and use it in `wrap` instead.',
    ])
  }

  if (setsWithWrapperProps.length > 0) {
    shouldAbort = true

    fail('<Set> props for wrapper components', [
      'Found <Set>, <PrivateSet> or <Private> components with props that are\n' +
        'meant for their wrapper components:\n\n' +
        setsWithWrapperProps
          .map(
            (set) =>
              `  ${set.file}:${set.line} <${set.setName}>\n` +
              `    wrap: ${set.wrappers}\n` +
              `    props: ${set.props.join(', ')}`,
          )
          .join('\n'),
      'Wrapper components only get `children`. For each of these Sets,\n' +
        'create a layout component that renders the wrapper with the props\n' +
        'it needs, and use that layout component in `wrap` instead. This is\n' +
        'what the scaffold generator does:\n\n' +
        '    function PostsScaffoldLayout({ children }) {\n' +
        '      return (\n' +
        '        <ScaffoldLayout\n' +
        '          title="Posts"\n' +
        '          titleTo="posts"\n' +
        '          buttonLabel="New Post"\n' +
        '          buttonTo="newPost"\n' +
        '        >\n' +
        '          {children}\n' +
        '        </ScaffoldLayout>\n' +
        '      )\n' +
        '    }\n\n' +
        '    <Set wrap={PostsScaffoldLayout}>',
      'Then remove the props from the Set. This works with your current\n' +
        'Cedar version too, so make the change before you upgrade, and run\n' +
        'the upgrade again.',
    ])
  }

  const tailwindCssV3Config = findTailwindCssV3Config()

  if (tailwindCssV3Config !== undefined) {
    const upgradeCommand = tailwindCssV3Config
      ? `npx @tailwindcss/upgrade --config ./${tailwindCssV3Config}`
      : 'npx @tailwindcss/upgrade'

    warn('Tailwind CSS v3 is not supported', [
      'Cedar sets up Tailwind CSS v4 with its Vite plugin, and the scaffold\n' +
        'generator writes a scaffold.css that only works with Tailwind CSS v4.\n' +
        'Your project still builds with Tailwind CSS v3, but we recommend\n' +
        'upgrading. Commit your work first, then follow these steps.',
      "1. Run Tailwind's upgrade tool from the root of your project. It moves\n" +
        'your Tailwind config into web/src/index.css and updates the class\n' +
        'names in your components:\n\n' +
        `    ${upgradeCommand}`,
      '2. The upgrade tool adds `tailwindcss` to the root package.json. Remove\n' +
        'it from there, and remove the PostCSS packages Tailwind CSS v3 needed\n' +
        'from the web side:\n\n' +
        '    yarn remove tailwindcss\n' +
        '    yarn workspace web remove tailwindcss postcss autoprefixer\n\n' +
        'If you use other PostCSS plugins (see step 3), leave `postcss` out of\n' +
        'the last command.',
      '3. Delete web/config/postcss.config.cjs. (If you use other PostCSS\n' +
        'plugins, only remove the `tailwindcss`, `tailwindcss/nesting` and\n' +
        '`autoprefixer` plugins from it.) Then remove the `tailwindConfig` line\n' +
        'from prettier.config.cjs.',
      '4. Set up Tailwind CSS v4 with its Vite plugin, and answer yes when\n' +
        'asked about overwriting scaffold.css:\n\n' +
        '    yarn cedar setup ui tailwindcss --force',
      'See https://tailwindcss.com/docs/upgrade-guide for all the changes in\n' +
        'Tailwind CSS v4.',
    ])
  }

  const jestTypesConfigs = findJestTypesConfigs()

  if (jestTypesConfigs.length > 0) {
    warn('Test globals are typed by vitest/globals', [
      'Cedar runs your tests with Vitest, and the types for `describe`, `it`,\n' +
        '`expect` and `vi` now come from `vitest/globals`. These config files\n' +
        'still load them from Jest through `"jest"` in `compilerOptions.types`:\n\n' +
        jestTypesConfigs.map((file) => `  ${file}`).join('\n'),
      'The generated test globals no longer declare `vi`, so type-checking\n' +
        "your tests fails with `Cannot find name 'vi'` until you update them.\n" +
        'Tests still run.',
      'In each file, replace `"jest"` with `"vitest/globals"`, and remove the\n' +
        '`typeRoots` option, which stops TypeScript from finding\n' +
        '`vitest/globals`. In the web side config, also replace `"jest-dom"`\n' +
        'with `"@testing-library/jest-dom/vitest"`. Keep any other entries in\n' +
        '`types`. For the web side:\n\n' +
        '    "types": ["vitest/globals", "@testing-library/jest-dom/vitest"],',
      'Make sure `vitest` is in the devDependencies of api/package.json and\n' +
        'web/package.json, so `vitest/globals` can be resolved from each side.\n' +
        'New projects declare it in both.',
    ])
  }

  if (isMissingCedarPublicHoist()) {
    warn('Cedar packages are not hoisted by pnpm', [
      'pnpm only links your direct dependencies into the root `node_modules`.\n' +
        'The type definitions Cedar generates in `.cedar/types` import\n' +
        '`@cedarjs/*` packages from there, so TypeScript cannot resolve them.\n' +
        'Types they augment, like `AvailableRoutes`, silently become `any` or\n' +
        'go missing.',
      'Add this to pnpm-workspace.yaml and run `pnpm install`:\n\n' +
        '    publicHoistPattern:\n' +
        "      - '@cedarjs/*'",
    ])
  }

  if (hasCommonJsEcosystemConfig()) {
    warn('Rename ecosystem.config.js to ecosystem.config.cjs', [
      'Your ecosystem.config.js uses `module.exports`. Cedar projects are ES\n' +
        'modules, so Node loads that file as an ES module, where\n' +
        '`module.exports` exports nothing, and pm2 finds no apps in it.\n' +
        '`yarn cedar setup deploy baremetal` generates ecosystem.config.cjs,\n' +
        'and `yarn cedar deploy baremetal --first-run` starts pm2 from it.',
      'Rename the file and commit the change, so your server gets it on the\n' +
        'next deploy:\n\n' +
        '    git mv ecosystem.config.js ecosystem.config.cjs',
      'Processes pm2 is already running keep running. Deploys without\n' +
        '`--first-run` restart them by name and do not read the file.',
    ])
  }

  const clerkReactV5 = await findClerkReactV5()

  if (clerkReactV5.isDeclared || clerkReactV5.files.length > 0) {
    warn('Replace @clerk/clerk-react with @clerk/react', [
      "Cedar's Clerk integration works with @clerk/react v6, from Clerk's\n" +
        'Core 3 release. Clerk has deprecated @clerk/clerk-react, and refuses\n' +
        'sign-in with it for newly created Clerk applications.',
      '1. Replace the package:\n\n' +
        '    yarn workspace web remove @clerk/clerk-react\n' +
        '    yarn workspace web add @clerk/react@^6',
      '2. Import from `@clerk/react` instead of `@clerk/clerk-react`' +
        (clerkReactV5.files.length > 0
          ? ' in:\n\n' +
            clerkReactV5.files.map((file) => `    ${file}`).join('\n')
          : '.'),
      "3. If you use more of Clerk's SDK than the generated web/src/auth.tsx\n" +
        "does, run Clerk's codemod for the other changes. It replaces\n" +
        '`SignedIn`, `SignedOut` and `Protect` with `Show`, for example:\n\n' +
        '    yarn dlx @clerk/upgrade',
      'See https://clerk.com/docs/guides/development/upgrading/upgrade-guides/core-3\n' +
        'for all the changes in Core 3.',
    ])
  }

  const filesMissingChangePassword: string[] = []
  const filesWithoutSessions: string[] = []

  if (fs.existsSync(projectPaths.api.functions)) {
    for await (const file of fs.promises.glob(apiFunctionPatterns, {
      cwd: projectPaths.api.functions,
      exclude,
    })) {
      const filePath = path.join(projectPaths.api.functions, file)
      const content = await fs.promises.readFile(filePath, 'utf8')

      if (
        content.includes('new DbAuthHandler(') &&
        !/\bchangePassword\s*:/.test(content)
      ) {
        filesMissingChangePassword.push(
          path.relative(projectPaths.base, filePath),
        )
      }

      if (
        content.includes('new DbAuthHandler(') &&
        !/\bsessions\b/.test(content)
      ) {
        filesWithoutSessions.push(
          path.relative(projectPaths.base, filePath).split(path.sep).join('/'),
        )
      }
    }
  }

  if (filesMissingChangePassword.length > 0) {
    warn('New required dbAuth option: changePassword', [
      'Found a DbAuthHandler without a `changePassword` option in: ' +
        filesMissingChangePassword.join(', '),
      '`DbAuthHandler` requires a `changePassword` option, like it does for\n' +
        '`login`, `signup`, `forgotPassword` and `resetPassword`. It configures\n' +
        'a flow where a logged in user changes their password by entering\n' +
        'their current one. Your auth function fails type-check until the\n' +
        'option is added.',
      'To keep the flow turned off, add this to the options you pass to\n' +
        '`new DbAuthHandler(...)`:\n\n' +
        '    changePassword: { enabled: false },',
      'To turn it on, add this instead, and generate the Change Password page\n' +
        'with `yarn cedar g dbAuth --skip-forgot --skip-login --skip-reset\n' +
        '--skip-signup`:\n\n' +
        '    changePassword: {\n' +
        '      // Called after the new password is saved. Return true to keep\n' +
        '      // the user logged in, false to log them out\n' +
        '      handler: (_user) => {\n' +
        '        // TODO: Let the user know their password was changed\n' +
        '        return true\n' +
        '      },\n' +
        '      // If false, the new password must differ from the current one\n' +
        '      allowReusedPassword: false,\n' +
        '    },',
      'See https://cedarjs.com/docs/auth/dbauth#changepassword for all\n' +
        'options.',
    ])
  }

  if (filesWithoutSessions.length > 0) {
    info('Recommended for dbAuth: save sessions in your database', [
      'Found a DbAuthHandler without a `sessions` option in: ' +
        filesWithoutSessions.join(', '),
      'With it, logging out ends the session on the server too, and a user who\n' +
        'changes their password is logged out everywhere else. You can also\n' +
        'list and end the sessions of a user in your own code.',
      'Your app works without it. It needs a new database model, and all users\n' +
        'have to log in again once. New apps have it from the start. See\n' +
        'https://cedarjs.com/docs/auth/dbauth#adding-it-to-an-existing-app',
    ])
  }

  const webAuthnNameFiles = await findWebAuthnNames()

  if (webAuthnNameFiles.length > 0) {
    warn('Renamed in dbAuth: webAuthn is called passkeys', [
      'Found the old names in:\n\n' +
        webAuthnNameFiles.map((file) => `  ${file}`).join('\n'),
      'In your auth function, rename the `webAuthn` option for `DbAuthHandler`\n' +
        'to `passkeys`. The options in it have the same names.',
      'In web/src/auth.ts, use the client like this:\n\n' +
        "    import PasskeyClient from '@cedarjs/auth-dbauth-web/passkeys'\n\n" +
        '    const dbAuthClient = createDbAuthClient({\n' +
        '      passkeys: new PasskeyClient(),\n' +
        '    })',
      'The names of the errors that the client throws start with `Passkey`,\n' +
        'like `PasskeyDeviceNotFoundError`. Update code that checks them.',
      'Keep the names of your database fields, like `webAuthnChallenge`.\n' +
        '`authFields` tells dbAuth what they are called.',
    ])
  }

  const webAuthnCookieUse = await findWebAuthnCookieUse()

  if (webAuthnCookieUse.isEnabledFiles.length > 0) {
    warn('Removed from the dbAuth WebAuthn client: isEnabled()', [
      'Found calls to `isEnabled()` in:\n\n' +
        webAuthnCookieUse.isEnabledFiles.map((file) => `  ${file}`).join('\n'),
      'dbAuth has no `webAuthn` cookie, and the WebAuthn client has no\n' +
        '`isEnabled()`. Calling it throws an error. Login pages that\n' +
        '`yarn cedar g dbAuth --webauthn` generated with CedarJS 7 or earlier\n' +
        'call it while they render, so they crash after the upgrade.',
      'Generate the login page again after upgrading, with\n' +
        '`yarn cedar g dbAuth --passkeys --skip-change --skip-forgot\n' +
        '--skip-reset --skip-signup --force`, or change it as described in\n' +
        'https://cedarjs.com/docs/auth/dbauth#signing-in-with-a-passkey',
      'The command also generates a page where logged in users add and delete\n' +
        'their passkeys, at /passkeys. It is how existing users get a passkey,\n' +
        'because the login page does not ask them to add one. Use\n' +
        '`--skip-passkeys` if you do not want it, or if your app already has a\n' +
        '`PasskeysPage`, because the command overwrites that too.',
      'The command overwrites the login page, including changes you have made to it.\n' +
        'If your app uses the OAuth support in dbAuth, the new page has buttons\n' +
        'for Google and GitHub. Delete the ones you do not use, and add buttons\n' +
        'for other providers again.',
    ])
  }

  if (webAuthnCookieUse.expiresFiles.length > 0) {
    warn('Removed dbAuth option: webAuthn.expires', [
      'Found `webAuthn.expires` in: ' +
        webAuthnCookieUse.expiresFiles.join(', '),
      'Remove the option. It set how long the browser kept the `webAuthn`\n' +
        'cookie, which dbAuth does not use. Your auth function fails\n' +
        'type-check until it is removed. Keep `login.expires`, which sets how\n' +
        'long users stay logged in.',
    ])
  }

  const loginEnabledFiles = await findLoginEnabledOptions()

  if (loginEnabledFiles.length > 0) {
    warn('Removed dbAuth option: login.enabled', [
      'Found `login.enabled` in: ' + loginEnabledFiles.join(', '),
      'If it is `false`, dbAuth throws an error, and nobody can log in.\n' +
        'Replace it with this option for `DbAuthHandler`, and for\n' +
        '`OAuthHandler` if you use it:\n\n' +
        '    passwords: { enabled: false },',
      'It turns off everything that uses a password, also signup, forgot,\n' +
        'reset and change password. `login` always needs `handler()`, and for\n' +
        '`DbAuthHandler` also `expires`, for the other ways to log in.',
      'If it is `true`, remove it. Your auth function fails type-check until\n' +
        'you do.',
      'See https://cedarjs.com/docs/auth/dbauth#passwordsenabled',
    ])
  }

  const passkeyRegistrationFiles = await findPasskeyRegistrations()

  if (passkeyRegistrationFiles.length > 0) {
    warn('dbAuth users have to confirm who they are to add a passkey', [
      'Found calls to `register()` on the dbAuth WebAuthn client in:\n\n' +
        passkeyRegistrationFiles.map((file) => `  ${file}`).join('\n'),
      'Logged in users have to confirm who they are right before it, with\n' +
        '`client.confirmIdentity()` or `client.confirmIdentity({ password })`.\n' +
        'Without that, `register()` throws an error.',
      'You do not have to change a login page that you generate again.',
      'See https://cedarjs.com/docs/auth/dbauth#confirming-who-the-user-is',
    ])
  }

  const syncHashPasswordFiles = await findSyncHashPasswordCalls()

  if (syncHashPasswordFiles.length > 0) {
    warn("dbAuth's hashPassword() is async", [
      'Found calls to `hashPassword()` without `await` in:\n\n' +
        syncHashPasswordFiles.map((file) => `  ${file}`).join('\n'),
      'It returns a promise, so add `await` after upgrading:\n\n' +
        '    const [hashedPassword, salt] = await hashPassword(password)',
    ])
  }

  const filesWithRedwoodUserType: string[] = []

  if (fs.existsSync(projectPaths.api.lib)) {
    for await (const file of fs.promises.glob(apiFunctionPatterns, {
      cwd: projectPaths.api.lib,
      exclude,
    })) {
      const filePath = path.join(projectPaths.api.lib, file)
      const content = await fs.promises.readFile(filePath, 'utf8')

      if (/\bRedwoodUser\b/.test(content)) {
        filesWithRedwoodUserType.push(
          path.relative(projectPaths.base, filePath),
        )
      }
    }
  }

  if (filesWithRedwoodUserType.length > 0) {
    info('Outdated type name detected: RedwoodUser', [
      'Found RedwoodUser in: ' + filesWithRedwoodUserType.join(', '),
      'The auth setup templates now name the getCurrentUser return type\n' +
        'CedarUser instead of RedwoodUser. This is just a local type alias\n' +
        'in your own api/src/lib/auth.ts (not exported from any Cedar\n' +
        'package), so nothing breaks if you keep the old name. Renaming it\n' +
        'to CedarUser keeps your project in sync with the current Cedar\n' +
        'templates.',
    ])
  }

  const filesWithSsrMiddlewareImports = await findSsrMiddlewareImports()

  if (filesWithSsrMiddlewareImports.length > 0) {
    warn('New import path: @cedarjs/web/ssr-middleware', [
      'Found imports of `@cedarjs/web/middleware` or\n' +
        '`@cedarjs/web/dist/server/middleware` in:\n\n' +
        filesWithSsrMiddlewareImports.map((file) => `  ${file}`).join('\n'),
      'The streaming SSR middleware classes and types (`Middleware`,\n' +
        '`MiddlewareRequest`, `MiddlewareResponse`, ...) are exported from\n' +
        '`@cedarjs/web/ssr-middleware`. The two paths above are not exports\n' +
        'of `@cedarjs/web`.',
      'After upgrading, change the import path in those files to\n' +
        '`@cedarjs/web/ssr-middleware`. The path only resolves once the\n' +
        'upgrade has installed the new version of `@cedarjs/web`.',
    ])
  }

  const liveQueriesListener = findLowercaseLiveQueryRecordKey()

  if (liveQueriesListener) {
    warn('Live queries miss changes to nested records', [
      'Found a record key that starts with a lowercase letter in:\n\n' +
        `  ${liveQueriesListener}`,
      'Live queries keep track of records by GraphQL type name, like `User:1`.\n' +
        'The code in your app uses `user:1`, so a live query does not update\n' +
        'when a record nested in its result changes.',
      'In `getKeysToInvalidate()`, use the table name for the record key:\n\n' +
        '    const fieldName = table.charAt(0).toLowerCase() + table.slice(1)\n\n' +
        '    const keys = [`Query.${fieldName}`, `Query.${pluralize(fieldName)}`]\n\n' +
        '    if (recordId != null) {\n' +
        '      keys.push(`${table}:${recordId}`)\n' +
        '    }',
      'If a model uses `@@map`, its table name is different from its GraphQL\n' +
        'type name. Translate it to the type name in the record key.',
      'Make the change by hand. Running `setup-live-queries` with `--force`\n' +
        'also overwrites your live query migration.',
    ])
  }

  const byteScalarFiles = await findByteScalarUse()

  if (byteScalarFiles.length > 0) {
    warn('Byte fields are sent as base64 in GraphQL', [
      'Found `Byte` fields or arguments in:\n\n' +
        byteScalarFiles.map((file) => `  ${file}`).join('\n'),
      'Clients get a base64 string instead of an object like\n' +
        '`{ "type": "Buffer", "data": [1, 2, 3] }`. Update code that reads\n' +
        '`data`. Clients also have to send base64.',
      'If you send hex strings, or return them from a resolver, you have to\n' +
        'convert them. Many hex strings, like SHA-256 hashes, are also valid\n' +
        'base64. You do not get an error for those, but the bytes are wrong.\n' +
        'In a resolver, return this instead:\n\n' +
        "    Buffer.from(hex, 'hex')",
      'The release notes show how to convert between base64 and bytes in the\n' +
        'browser.',
    ])
  }

  if (shouldAbort) {
    // Set exitCode and return rather than calling process.exit() directly,
    // so pending stdout writes from the console.log calls above aren't
    // truncated before the process terminates.
    process.exitCode = 1
    return
  }
}

main()

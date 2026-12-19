process.env.CEDAR_CWD = '/cedar-app'

vi.mock('node:fs', async () => {
  const memfs = await import('memfs')
  return {
    ...memfs.fs,
    default: memfs.fs,
  }
})

vi.mock('@cedarjs/project-config', async (importOriginal) => {
  const actual = await importOriginal<typeof ProjectConfig>()
  return {
    ...actual,
    getConfigPath: vi.fn(() => '/cedar-app/cedar.toml'),
  }
})

vi.mock('listr2', async (importOriginal) => {
  const mod = await importOriginal<typeof Listr2Module>()

  // Needs to be a `function` (not an arrow function), since Vitest 4 forwards
  // `new Listr(...)` calls to the mock implementation
  const Listr = vi.fn(function (
    tasks: Listr2Module.ListrTask[],
    options?: Listr2Module.ListrOptions,
  ) {
    return new mod.Listr(tasks, { ...options, renderer: 'silent' })
  })

  return { ...mod, Listr }
})

import fs from 'node:fs'
import path from 'node:path'

import type * as Listr2Module from 'listr2'
import { vol } from 'memfs'
import { vi, describe, it, expect, beforeEach } from 'vitest'

import type * as ProjectConfig from '@cedarjs/project-config'

// Mock telemetry and other things
import '../../../../lib/test'

import { getPaths } from '../../../../lib/index.js'
import type * as CedarLib from '../../../../lib/index.js'
import { updateApiURLTask } from '../helpers/index.js'
import { handler } from '../providers/netlifyHandler.js'

vi.mock('../../../../lib', async (importOriginal) => {
  const { printSetupNotes } = await importOriginal<typeof CedarLib>()

  return {
    printSetupNotes,
    getPaths: vi.fn(() => {
      return {
        base: '/cedar-app',
      }
    }),
    getConfig: () => ({
      web: {
        port: 8910,
      },
    }),
    writeFilesTask: (fileNameToContentMap: Record<string, string>) => {
      const keys = Object.keys(fileNameToContentMap)
      expect(keys.length).toBe(1)
      // Need to escape path.sep on Windows, otherwise the backslash (that
      // path.sep is on Windows) together with the 'n' in "netlify" will be
      // interpreted as a new-line. And need to use double backslashes, so
      // that one "survives" into the regexp
      expect(keys[0]).toMatch(new RegExp(`\\${path.sep}netlify.toml$`))
      for (const key of keys) {
        fs.writeFileSync(key, fileNameToContentMap[key])
      }
    },
    addPackagesTask: vi.fn(() => ({
      title: 'mock install',
      task: vi.fn(),
    })),
  }
})

const mockConfigPath = '/cedar-app/cedar.toml'

beforeEach(() => {
  process.env.CEDAR_CWD = '/cedar-app'

  // The handler only reads `base` and `web.base`, so the other paths are left
  // out of the mocked return value
  vi.mocked(getPaths).mockReturnValue({
    base: '/cedar-app',
    web: { base: '/cedar-app/web' },
  } as ReturnType<typeof getPaths>)

  vol.fromJSON({
    [mockConfigPath]: `[web]
      title = "Cedar App"
      port = 8910
      apiUrl = "/.api/functions" # you can customize graphql and dbAuth urls individually too: see https://cedarjs.com/docs/app-configuration-cedar-toml#api-paths
      includeEnvironmentVariables = [
        # Add any ENV vars that should be available to the web side to this array
        # See https://cedarjs.com/docs/environment-variables#web
      ]
    [api]
      port = 8911
    [browser]
      open = true
  `,
  })
})

describe('netlify', () => {
  it('should call the handler without error', async () => {
    let error: unknown = undefined
    try {
      await handler({ force: true, ud: false })
    } catch (err) {
      error = err
    }
    expect(error).toBeUndefined()
    const filesystem = vol.toJSON()
    const netlifyTomlPath = Object.keys(filesystem).find((p) =>
      p.endsWith('netlify.toml'),
    )
    expect(netlifyTomlPath).toBeDefined()
    expect(filesystem[netlifyTomlPath ?? '']).toMatchSnapshot()
  })

  it('Should update cedar.toml apiUrl', () => {
    updateApiURLTask('/.netlify/functions').task()

    expect(fs.readFileSync(mockConfigPath, 'utf8')).toMatch(
      /apiUrl = "\/.netlify\/functions"/,
    )
  })

  it('should add netlify.toml', async () => {
    const netlify = await import('../providers/netlify.js')
    await netlify.handler({ force: true })

    const filesystem = vol.toJSON()
    const netlifyTomlPath = Object.keys(filesystem).find((p) =>
      p.endsWith('netlify.toml'),
    )
    expect(netlifyTomlPath).toBeDefined()
    expect(filesystem[netlifyTomlPath ?? '']).toMatchSnapshot()
  })
})

describe('netlify with --ud', () => {
  beforeEach(() => {
    vol.reset()
    vol.fromJSON({
      [mockConfigPath]: `[web]
        title = "Cedar App"
        port = 8910
        apiUrl = "/.api/functions"
        [api]
        port = 8911
        [browser]
        open = true
      `,
      '/cedar-app/web/vite.config.ts': [
        "import dns from 'dns'",
        '',
        "import { defineConfig } from 'vite'",
        '',
        "import { cedar, cedarUniversalDeployPlugin } from '@cedarjs/vite'",
        '',
        "import myPlugin from 'my-plugin'",
        '',
        "dns.setDefaultResultOrder('verbatim')",
        '',
        'export default defineConfig({',
        '  plugins: [',
        '    myPlugin(),',
        '    cedar(),',
        '    cedarUniversalDeployPlugin(),',
        '  ],',
        '})',
      ].join('\n'),
    })
  })

  it('adds Netlify plugins to vite config and writes UD netlify.toml', async () => {
    await handler({ force: true, ud: true })

    const filesystem = vol.toJSON()

    // Verify UD-specific netlify.toml
    const netlifyToml = Object.keys(filesystem).find((p) =>
      p.endsWith('netlify.toml'),
    )
    expect(netlifyToml).toBeDefined()
    expect(filesystem[netlifyToml ?? '']).toContain('api/dist/ud')
    expect(filesystem[netlifyToml ?? '']).toContain('build --ud')

    // Verify vite config has the Netlify plugin imports
    expect(filesystem['/cedar-app/web/vite.config.ts']).toMatchInlineSnapshot(`
      "import dns from 'dns'

      import { cedarNetlifySkewProtectionPlugin } from '@cedarjs/vite'
      import netlifyCompat from '@universal-deploy/netlify/vite'
      import netlify from '@netlify/vite-plugin'
      import { defineConfig } from 'vite'

      import { cedar, cedarUniversalDeployPlugin } from '@cedarjs/vite'

      import myPlugin from 'my-plugin'

      dns.setDefaultResultOrder('verbatim')

      export default defineConfig({
        plugins: [
          myPlugin(),
          netlify({ build: { enabled: true } }),
          netlifyCompat(),
          cedarNetlifySkewProtectionPlugin(),
          cedar(),
          cedarUniversalDeployPlugin(),
        ],
      })"
    `)
  })

  it('handles inline plugin format correctly', async () => {
    vol.fromJSON({
      '/cedar-app/web/vite.config.ts': [
        "import { defineConfig } from 'vite'",
        '',
        "import { cedar, cedarUniversalDeployPlugin } from '@cedarjs/vite'",
        '',
        'export default defineConfig({',
        '  plugins: [cedar(), cedarUniversalDeployPlugin()],',
        '})',
      ].join('\n'),
    })

    await handler({ force: true, ud: true })

    const filesystem = vol.toJSON()

    expect(filesystem['/cedar-app/web/vite.config.ts']).toMatchInlineSnapshot(`
      "import { cedarNetlifySkewProtectionPlugin } from '@cedarjs/vite'
      import netlifyCompat from '@universal-deploy/netlify/vite'
      import netlify from '@netlify/vite-plugin'
      import { defineConfig } from 'vite'

      import { cedar, cedarUniversalDeployPlugin } from '@cedarjs/vite'

      export default defineConfig({
        plugins: [
          netlify({ build: { enabled: true } }),
          netlifyCompat(),
          cedarNetlifySkewProtectionPlugin(),
          cedar(),
          cedarUniversalDeployPlugin(),
        ],
      })"
    `)
  })

  it('finds the plugins property when another property comes first', async () => {
    vol.fromJSON({
      '/cedar-app/web/vite.config.ts': [
        "import { defineConfig } from 'vite'",
        '',
        "import { cedar, cedarUniversalDeployPlugin } from '@cedarjs/vite'",
        '',
        'export default defineConfig({',
        '  build: { sourcemap: true },',
        '  plugins: [cedar(), cedarUniversalDeployPlugin()],',
        '})',
      ].join('\n'),
    })

    await handler({ force: true, ud: true })

    const filesystem = vol.toJSON()

    expect(filesystem['/cedar-app/web/vite.config.ts']).toMatchInlineSnapshot(`
      "import { cedarNetlifySkewProtectionPlugin } from '@cedarjs/vite'
      import netlifyCompat from '@universal-deploy/netlify/vite'
      import netlify from '@netlify/vite-plugin'
      import { defineConfig } from 'vite'

      import { cedar, cedarUniversalDeployPlugin } from '@cedarjs/vite'

      export default defineConfig({
        build: { sourcemap: true },
        plugins: [
          netlify({ build: { enabled: true } }),
          netlifyCompat(),
          cedarNetlifySkewProtectionPlugin(),
          cedar(),
          cedarUniversalDeployPlugin(),
        ],
      })"
    `)
  })

  it('handles arrow-function wrapped defineConfig with destructured mode arg', async () => {
    vol.fromJSON({
      '/cedar-app/web/vite.config.ts': [
        "import dns from 'node:dns'",
        '',
        "import { defineConfig } from 'vite'",
        '',
        "import { cedar, cedarUniversalDeployPlugin } from '@cedarjs/vite'",
        '',
        "dns.setDefaultResultOrder('verbatim')",
        '',
        'export default defineConfig(({ mode }) => ({',
        '  plugins: [cedar({ mode }), cedarUniversalDeployPlugin()],',
        '  test: {',
        "    environment: 'jsdom',",
        '  },',
        '}))',
      ].join('\n'),
    })

    await handler({ force: true, ud: true })

    const filesystem = vol.toJSON()

    expect(filesystem['/cedar-app/web/vite.config.ts']).toMatchInlineSnapshot(`
      "import dns from 'node:dns'

      import { cedarNetlifySkewProtectionPlugin } from '@cedarjs/vite'
      import netlifyCompat from '@universal-deploy/netlify/vite'
      import netlify from '@netlify/vite-plugin'
      import { defineConfig } from 'vite'

      import { cedar, cedarUniversalDeployPlugin } from '@cedarjs/vite'

      dns.setDefaultResultOrder('verbatim')

      export default defineConfig(({ mode }) => ({
        plugins: [
          netlify({ build: { enabled: true } }),
          netlifyCompat(),
          cedarNetlifySkewProtectionPlugin(),
          cedar({ mode }),
          cedarUniversalDeployPlugin(),
        ],
        test: {
          environment: 'jsdom',
        },
      }))"
    `)
  })

  it('handles arrow function with explicit block body and return statement', async () => {
    vol.fromJSON({
      '/cedar-app/web/vite.config.ts': [
        "import { defineConfig } from 'vite'",
        '',
        "import { cedar, cedarUniversalDeployPlugin } from '@cedarjs/vite'",
        '',
        'export default defineConfig(({ mode }) => {',
        '  return {',
        '    plugins: [cedar({ mode }), cedarUniversalDeployPlugin()],',
        '  }',
        '})',
      ].join('\n'),
    })

    await handler({ force: true, ud: true })

    const filesystem = vol.toJSON()

    expect(filesystem['/cedar-app/web/vite.config.ts']).toMatchInlineSnapshot(`
      "import { cedarNetlifySkewProtectionPlugin } from '@cedarjs/vite'
      import netlifyCompat from '@universal-deploy/netlify/vite'
      import netlify from '@netlify/vite-plugin'
      import { defineConfig } from 'vite'

      import { cedar, cedarUniversalDeployPlugin } from '@cedarjs/vite'

      export default defineConfig(({ mode }) => {
        return {
          plugins: [
            netlify({ build: { enabled: true } }),
            netlifyCompat(),
            cedarNetlifySkewProtectionPlugin(),
            cedar({ mode }),
            cedarUniversalDeployPlugin(),
          ],
        }
      })"
    `)
  })

  it('handles regular function expression with return statement', async () => {
    vol.fromJSON({
      '/cedar-app/web/vite.config.ts': [
        "import { defineConfig } from 'vite'",
        '',
        "import { cedar, cedarUniversalDeployPlugin } from '@cedarjs/vite'",
        '',
        'export default defineConfig(function ({ mode }) {',
        '  return {',
        '    plugins: [cedar({ mode }), cedarUniversalDeployPlugin()],',
        '  }',
        '})',
      ].join('\n'),
    })

    await handler({ force: true, ud: true })

    const filesystem = vol.toJSON()

    expect(filesystem['/cedar-app/web/vite.config.ts']).toMatchInlineSnapshot(`
      "import { cedarNetlifySkewProtectionPlugin } from '@cedarjs/vite'
      import netlifyCompat from '@universal-deploy/netlify/vite'
      import netlify from '@netlify/vite-plugin'
      import { defineConfig } from 'vite'

      import { cedar, cedarUniversalDeployPlugin } from '@cedarjs/vite'

      export default defineConfig(function ({ mode }) {
        return {
          plugins: [
            netlify({ build: { enabled: true } }),
            netlifyCompat(),
            cedarNetlifySkewProtectionPlugin(),
            cedar({ mode }),
            cedarUniversalDeployPlugin(),
          ],
        }
      })"
    `)
  })
})

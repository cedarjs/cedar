import path from 'node:path'

import { vol, fs as memfs } from 'memfs'
import { vi } from 'vitest'

import { ensurePosixPath, getPaths } from '@cedarjs/project-config'

import type { PluginList } from '../api.js'
import {
  getApiSideBabelConfigPath,
  getApiSideBabelPlugins,
  getApiSideBabelPresets,
  TARGETS_NODE,
} from '../api.js'

vi.mock('node:fs', async () => ({ ...memfs, default: { ...memfs } }))

const cedarProjectPath = '/cedar-app'
process.env.CEDAR_CWD = cedarProjectPath

afterEach(() => {
  vol.reset()
})

describe('api', () => {
  test("TARGETS_NODE hasn't unintentionally changed", () => {
    expect(TARGETS_NODE).toMatchInlineSnapshot(`"24"`)
  })

  describe('getApiSideBabelPresets', () => {
    it('only includes `@babel/preset-typescript` by default', () => {
      const apiSideBabelPresets = getApiSideBabelPresets()
      expect(apiSideBabelPresets).toMatchInlineSnapshot(`
        [
          [
            "@babel/preset-typescript",
            {
              "allExtensions": true,
              "isTSX": true,
            },
            "rwjs-babel-preset-typescript",
          ],
        ]
      `)
    })

    it('can include `@babel/preset-env`', () => {
      const apiSideBabelPresets = getApiSideBabelPresets({ presetEnv: true })

      if (!Array.isArray(apiSideBabelPresets)) {
        throw new Error('apiSideBabelPresets is not an array')
      }

      expect(apiSideBabelPresets.length).toBe(2)

      const firstPlugin = apiSideBabelPresets[0]
      const secondPlugin = apiSideBabelPresets[1]

      if (!Array.isArray(secondPlugin)) {
        throw new Error('secondPlugin is not an array')
      }

      const secondPluginName = secondPlugin[0]

      expect(secondPluginName).toBe('@babel/preset-env')

      expect(firstPlugin).toMatchInlineSnapshot(`
        [
          "@babel/preset-typescript",
          {
            "allExtensions": true,
            "isTSX": true,
          },
          "rwjs-babel-preset-typescript",
        ]
      `)
      expect(secondPlugin).toMatchInlineSnapshot(`
        [
          "@babel/preset-env",
          {
            "targets": {
              "node": "24",
            },
            "useBuiltIns": false,
          },
        ]
      `)
    })
  })

  describe('getApiSideBabelConfigPath', () => {
    it("gets babel.config.js if it's there", () => {
      vol.fromNestedJSON(
        {
          'cedar.toml': '',
          api: {
            'babel.config.js': '',
          },
        },
        cedarProjectPath,
      )

      const apiSideBabelConfigPath = getApiSideBabelConfigPath()
      expect(ensurePosixPath(apiSideBabelConfigPath || '')).toMatch(
        '/cedar-app/api/babel.config.js',
      )
    })

    it("returns undefined if it's not there", () => {
      vol.fromNestedJSON(
        {
          'cedar.toml': '',
          api: {},
        },
        cedarProjectPath,
      )

      const apiSideBabelConfigPath = getApiSideBabelConfigPath()
      expect(apiSideBabelConfigPath).toBeUndefined()
    })
  })

  describe('getApiSideBabelPlugins', () => {
    it('returns babel plugins', () => {
      vol.fromNestedJSON(
        {
          'cedar.toml': '',
          api: {},
        },
        cedarProjectPath,
      )

      const apiSideBabelPlugins = getApiSideBabelPlugins()
      expect(apiSideBabelPlugins).toHaveLength(6)

      const pluginNames = apiSideBabelPlugins.map(([name]) => name)
      expect(pluginNames).toMatchInlineSnapshot(`
        [
          "@babel/plugin-transform-react-jsx",
          "babel-plugin-module-resolver",
          [Function],
          "babel-plugin-auto-import",
          "babel-plugin-graphql-tag",
          [Function],
        ]
      `)

      const pluginAliases = getPluginAliases(apiSideBabelPlugins)
      expect(pluginAliases).toMatchInlineSnapshot(`
        [
          "rwjs-api-module-resolver",
          "rwjs-babel-directory-named-modules",
          "rwjs-babel-auto-import",
          "rwjs-babel-graphql-tag",
          "rwjs-babel-glob-import-dir",
        ]
      `)

      expect(apiSideBabelPlugins).toContainEqual([
        '@babel/plugin-transform-react-jsx',
        {
          runtime: 'automatic',
        },
      ])

      type ModuleResolverConfig = {
        root: string[]
        alias: Record<string, string>
        cwd: string
        loglevel: string
      }

      const [_, babelPluginModuleResolverConfig] = apiSideBabelPlugins.find(
        (plugin) => plugin[0] === 'babel-plugin-module-resolver',
      )! as [any, ModuleResolverConfig, any]

      expect(babelPluginModuleResolverConfig).toMatchObject({
        alias: {
          src: './src',
        },

        cwd: 'packagejson',
        loglevel: 'silent', // to silence the unnecessary warnings
      })

      expect(babelPluginModuleResolverConfig.root[0]).toMatch(
        getPaths().api.base,
      )
    })

    describe('stripJsExtensions', () => {
      function getResolvePath(stripJsExtensions?: boolean) {
        const moduleResolver = getApiSideBabelPlugins({
          stripJsExtensions,
        }).find((plugin) => plugin[0] === 'babel-plugin-module-resolver')
        // Plugin options are typed as `object | undefined`, but Cedar's module
        // resolver config always has a `resolvePath` function
        const { resolvePath } = moduleResolver?.[1] as {
          resolvePath: (source: string, file: string, opts: object) => string
        }

        return resolvePath
      }

      const dbPath = path.join(cedarProjectPath, 'api', 'src', 'lib', 'db.ts')
      const originalArgv = process.argv

      beforeEach(() => {
        vol.fromNestedJSON(
          {
            'cedar.toml': '',
            api: { src: { lib: { 'db.ts': '', 'logger.ts': '' } } },
          },
          cedarProjectPath,
        )
      })

      afterEach(() => {
        process.argv = originalArgv
      })

      it('keeps `.js` import specifiers by default', () => {
        process.argv = ['node', 'cedar', 'data-migrate', 'up']

        expect(getResolvePath()('./logger.js', dbPath, {})).toEqual(
          './logger.js',
        )
      })

      it.each([
        ['data-migrate', 'up'],
        ['dataMigrate', 'up'],
        ['dm', 'up'],
        ['--cwd', 'app', 'data-migrate', 'up'],
      ])('strips `.js` when enabled (cedar %s)', (...args) => {
        process.argv = ['node', 'cedar', ...args]

        expect(getResolvePath(true)('./logger.js', dbPath, {})).toEqual(
          './logger',
        )
      })
    })
  })
})

function getPluginAliases(plugins: PluginList) {
  return plugins.reduce((pluginAliases, plugin) => {
    if (plugin.length !== 3) {
      return pluginAliases
    }

    return [...pluginAliases, plugin[2]]
  }, [] as any)
}

/* eslint-env vitest */

// Include at the top of your tests. Automatically mocks out the file system
//
// import { loadComponentFixture } from 'src/lib/test'
//
// test('true is true', () => {
//   expect('some output').toEqual(loadComponentFixture('component', 'filename.js'))
// })

import fs from 'node:fs'
import path from 'path'

import { vi } from 'vitest'

import type * as CedarCliHelpersProject from '@cedarjs/cli-helpers/project'
import type * as CedarProjectConfig from '@cedarjs/project-config'

import './mockTelemetry.js'

vi.mock('@cedarjs/internal/dist/generate/generate', () => {
  return {
    generate: () => {
      return { errors: [] }
    },
  }
})

vi.mock('@cedarjs/project-config', async (importOriginal) => {
  const originalProjectConfig =
    await importOriginal<typeof CedarProjectConfig>()

  return {
    ...originalProjectConfig,
    getPaths: () => {
      const BASE_PATH = '/path/to/project'
      return {
        base: BASE_PATH,
        api: {
          base: path.join(BASE_PATH, './api'),
          prismaConfig: path.join(
            // Current test folder
            globalThis.__dirname,
            'fixtures',
            'prisma.config.cjs',
          ),
          dataMigrations: path.join(BASE_PATH, './api/dataMigrations'),
          src: path.join(BASE_PATH, './api/src'),
          lib: path.join(BASE_PATH, './api/src/lib'),
          jobs: path.join(BASE_PATH, './api/src/jobs'),
          services: path.join(BASE_PATH, './api/src/services'),
          directives: path.join(BASE_PATH, './api/src/directives'),
          graphql: path.join(BASE_PATH, './api/src/graphql'),
          functions: path.join(BASE_PATH, './api/src/functions'),
          generators: path.join(BASE_PATH, './api/generators'),
        },
        web: {
          base: path.join(BASE_PATH, './web'),
          config: path.join(BASE_PATH, './web/config'),
          src: path.join(BASE_PATH, './web/src'),
          routes: path.join(BASE_PATH, 'web/src/Routes.js'),
          components: path.join(BASE_PATH, '/web/src/components'),
          layouts: path.join(BASE_PATH, '/web/src/layouts'),
          pages: path.join(BASE_PATH, '/web/src/pages'),
          app: path.join(BASE_PATH, '/web/src/App.js'),
          generators: path.join(BASE_PATH, './web/generators'),
        },
        scripts: path.join(BASE_PATH, 'scripts'),
        packages: path.join(BASE_PATH, 'packages'),
        generatorTemplates: path.join(BASE_PATH, 'generatorTemplates'),
        generated: {
          base: path.join(BASE_PATH, '.cedar'),
          schema: path.join(BASE_PATH, '.cedar/schema.graphql'),
          types: {
            includes: path.join(BASE_PATH, '.cedar/types/includes'),
            mirror: path.join(BASE_PATH, '.cedar/types/mirror'),
          },
        },
      }
    },
    getSchemaPath: () => {
      return path.join(globalThis.__dirname, 'fixtures', 'schema.prisma')
    },
    getPrismaSchemas: async () => {
      const schemaPath = path.join(
        globalThis.__dirname,
        'fixtures',
        'schema.prisma',
      )
      return {
        schemas: [[schemaPath, fs.readFileSync(schemaPath, 'utf-8')]],
      }
    },
    getDataMigrationsPath: () => {
      return path.join(globalThis.__dirname, 'fixtures', 'migrations')
    },
  }
})

vi.mock('@cedarjs/project-config/packageManager', () => ({
  getPackageManager: vi.fn(() => 'yarn'),
  resetPackageManagerCache: vi.fn(),
}))

vi.mock('@cedarjs/cli-helpers/project', async (importOriginal) => {
  const originalCliHelpers =
    await importOriginal<typeof CedarCliHelpersProject>()

  return {
    ...originalCliHelpers,
    isTypeScriptProject: () => false,
  }
})

vi.mock('./project', () => ({
  isTypeScriptProject: () => false,
  workspaces: () => ['web', 'api'],
}))

globalThis.__prettierPath = path.resolve(
  import.meta.dirname,
  './__tests__/fixtures/prettier.config.cjs',
)

vi.spyOn(Math, 'random').mockReturnValue(0.123456789)

export const generatorsRootPath = path.join(
  import.meta.dirname,
  '..',
  'commands',
  'generate',
)

/**
 * Loads the fixture for a generator by assuming a lot of the path structure
 * automatically:
 *
 *   `loadGeneratorFixture('scaffold', 'NamePage.js')`
 *
 * will return the contents of:
 *
 *   `cli/src/commands/generate/scaffold/__tests__/fixtures/NamePage.js`
 */
export const loadGeneratorFixture = (
  generator: string,
  name: string,
): string => {
  return loadFixture(
    path.join(
      import.meta.dirname,
      '..',
      'commands',
      'generate',
      generator,
      '__tests__',
      'fixtures',
      name,
    ),
  )
}

/**
 * Returns the contents of a text file in a `fixtures` directory
 */
export const loadFixture = (filepath: string): string => {
  return fs.readFileSync(filepath).toString()
}

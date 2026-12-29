import type fs from 'node:fs'
import path from 'node:path'

import { fs as memfs, vol } from 'memfs'
import prompts from 'prompts'
import dedent from 'ts-dedent'
import {
  vi,
  beforeAll,
  beforeEach,
  afterAll,
  afterEach,
  describe,
  it,
  expect,
} from 'vitest'

import type {
  AuthHandlerArgs,
  AuthGeneratorCtx,
} from '@cedarjs/cli-helpers/auth/setupHelpers'
import type ProjectConfig from '@cedarjs/project-config'

vi.mock('node:fs', async () => ({ ...memfs, default: memfs }))

import { createUserModelTask } from '../setupData'
import { handler } from '../setupHandler'

const CEDAR_CWD = process.env.CEDAR_CWD
const {
  redwoodProjectPath,
  prismaConfigPath,
  dbSchemaPath,
  libPath,
  functionsPath,
} = vi.hoisted(() => {
  const redwoodProjectPath = '/redwood-app'

  return {
    redwoodProjectPath,
    dbSchemaPath: redwoodProjectPath + '/api/db/schema.prisma',
    prismaConfigPath: redwoodProjectPath + '/api/prisma.config.ts',
    libPath: redwoodProjectPath + '/api/src/lib',
    functionsPath: redwoodProjectPath + '/api/src/functions',
  }
})

vi.mock('@cedarjs/cli-helpers/project', () => {
  return {
    getGraphqlPath: () => {
      return redwoodProjectPath + '/api/src/functions/graphql.ts'
    },
    addEnvVarTask: () => {},
  }
})

vi.mock('@cedarjs/cli-helpers/paths', () => {
  return {
    getPaths: () => ({
      base: redwoodProjectPath,
      api: {
        lib: libPath,
        functions: functionsPath,
        prismaConfig: prismaConfigPath,
      },
      web: {
        routes: redwoodProjectPath + '/web/src/Routes.tsx',
      },
    }),
  }
})

vi.mock('@cedarjs/cli-helpers/colors', () => {
  return {
    colors: {
      error: (str: string) => str,
      warning: (str: string) => str,
      green: (str: string) => str,
      info: (str: string) => str,
      bold: (str: string) => str,
      underline: (str: string) => str,
    },
  }
})

vi.mock('@cedarjs/cli-helpers/tty', () => {
  return {
    // Real implementation is a no-op whenever stdin is a TTY, which it never
    // is under vitest, so this stub only needs to not block the prompts
    // these tests are asserting on.
    requireTTYOrExit: () => undefined,
  }
})

vi.mock('@cedarjs/cli-helpers/auth/setupHelpers', () => {
  return {
    // I wish I could have used something like
    // vi.requireActual(@cedarjs/cli-helpers) here, but I couldn't because
    // jest doesn't support ESM
    standardAuthHandler: async (args: AuthHandlerArgs) => {
      if (args.extraTasks) {
        const ctx: AuthGeneratorCtx = {
          force: args.forceArg,
          setupMode: 'UNKNOWN',
          provider: 'dbAuth',
        }

        for (const task of args.extraTasks) {
          if (task?.task) {
            await task.task(ctx, { skip: () => {} } as any)
          }
        }
      }

      if (args.notes) {
        console.log(`\n   ${args.notes.join('\n   ')}\n`)
      }
    },
  }
})

vi.mock('@cedarjs/project-config', async (importOriginal) => {
  const originalProjectConfig = await importOriginal<typeof ProjectConfig>()

  return {
    ...originalProjectConfig,
    loadPrismaConfig: async () => {
      return {
        schema: 'db/schema.prisma',
      }
    },
    getSchemaPath: async () => {
      return dbSchemaPath
    },
    processPagesDir: () => {
      return []
    },
    getPrismaSchemas: () => {
      return {
        schemas: [[dbSchemaPath, memfs.readFileSync(dbSchemaPath, 'utf-8')]],
      }
    },
  }
})

vi.mock('@prisma/internals', () => {
  const getSchemaWithPath = () => {
    return {
      schemas: [[dbSchemaPath, memfs.readFileSync(dbSchemaPath, 'utf-8')]],
    }
  }

  const getDMMF = () => {
    const schema: string = memfs.readFileSync(dbSchemaPath, 'utf-8').toString()

    const models = schema
      .split('\n')
      .filter((line) => /model \w+ {/.test(line))
      .map((line) => line.split(' ')[1])
      .map((model) => ({ name: model }))

    return {
      datamodel: {
        models,
      },
    }
  }

  return {
    getSchemaWithPath,
    getDMMF,
    default: {
      createSchemaPathInput: vi.fn(),
      getConfig: vi.fn(),
      getSchemaWithPath,
      getDMMF,
    },
  }
})

vi.mock('prompts', () => {
  return {
    __esModule: true,
    default: vi.fn(async (args: any) => {
      return {
        [args.name]: false,
      }
    }),
  }
})

beforeAll(() => {
  process.env.CEDAR_CWD = redwoodProjectPath
})

afterAll(() => {
  process.env.CEDAR_CWD = CEDAR_CWD
})

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  vi.mocked(console).log.mockRestore?.()
  vi.mocked(prompts).mockClear?.()
})

describe('setupData createUserModelTask', () => {
  it('adds a User model to schema.prisma', async () => {
    vol.fromJSON(
      {
        'api/db/schema.prisma': `datasource db {
            provider = "sqlite"
          }

          generator client {
            provider      = "prisma-client-js"
            binaryTargets = "native"
          }
        `,
      },
      redwoodProjectPath,
    )

    await createUserModelTask.task({
      force: false,
      setupMode: 'UNKNOWN',
      provider: 'dbAuth',
    })

    const schema = memfs.readFileSync(dbSchemaPath, 'utf-8')
    expect(schema).toMatch(
      /^model User {$.*id\s+String\s+@id\s+@default\(uuid\(7\)\)/ms,
    )
    expect(schema).toMatch(/^model User {$.*hashedPassword\s+String/ms)
  })

  it('adds a User model to schema.prisma with existing UserExample model', async () => {
    vol.fromJSON(
      {
        'api/db/schema.prisma': dedent`
          datasource db {
            provider = "sqlite"
          }

          generator client {
            provider      = "prisma-client"
          }

          // Define your own data models here and run 'yarn cedar prisma migrate dev'
          // to create migrations for them and apply to your dev DB.
          model UserExample {
            id    Int     @id @default(autoincrement())
            email String  @unique
            name  String?
          }
        `,
      },
      redwoodProjectPath,
    )

    await createUserModelTask.task({
      force: false,
      setupMode: 'UNKNOWN',
      provider: 'dbAuth',
    })

    const schema = memfs.readFileSync(dbSchemaPath, 'utf-8')
    expect(schema).toMatch(/^model User {$/m)
  })

  it('Does not add another User model if one already exists', async () => {
    vol.fromJSON(
      {
        'api/db/schema.prisma': dedent`
          datasource db {
            provider = "sqlite"
          }

          generator client {
            provider      = "prisma-client"
          }

          model User {
            id    Int     @id @default(autoincrement())
            email String  @unique
            name  String?
          }

          model Post {
            id        Int      @id @default(autoincrement())
            title     String
            body      String
            authorId  Int
            author    User     @relation(fields: [authorId], references: [id])
            createdAt DateTime @default(now())
          }
        `,
      },
      redwoodProjectPath,
    )

    await expect(() => {
      return createUserModelTask.task({
        force: false,
        setupMode: 'UNKNOWN',
        provider: 'dbAuth',
      })
    }).rejects.toThrow('User model already exists')

    const schema = memfs.readFileSync(dbSchemaPath, 'utf-8').toString()

    expect(schema.match(/^model User {/gm)).toHaveLength(1)
  })

  it('automatically adds a User model in fresh projects', async () => {
    const packageJsonPath = path.resolve(__dirname, '../../package.json')

    vol.fromJSON(
      {
        [packageJsonPath]: '{ "version": "0.0.0" }',
        'api/src/functions/graphql.ts': dedent`
          import { createGraphQLHandler } from "@cedarjs/graphql-server"

          import { getCurrentUser } from 'src/lib/auth'
        `,
        'api/db/schema.prisma': dedent`
          datasource db {
            provider = "sqlite"
          }

          generator client {
            provider      = "prisma-client"
          }

          // Define your own data models here and run 'yarn cedar prisma migrate dev'
          // to create migrations for them and apply to your dev DB.
          model UserExample {
            id    Int     @id @default(autoincrement())
            email String  @unique
            name  String?
          }
        `,
      },
      redwoodProjectPath,
    )

    await handler({
      webauthn: false,
      oauth: null,
      createUserModel: null,
      generateAuthPages: false,
      force: false,
    })

    expect(vi.mocked(prompts)).not.toHaveBeenCalled()

    const schema = memfs.readFileSync(dbSchemaPath, 'utf-8').toString()
    expect(schema).toMatch(/^model User {$/m)
    expect(vi.mocked(console).log).toHaveBeenCalledWith(
      expect.stringContaining('Done! But you have a little more work to do:'),
    )
    expect(vi.mocked(console).log).not.toHaveBeenCalledWith(
      expect.stringContaining('resetTokenExpiresAt DateTime? // <─'),
    )
  })

  it('automatically adds a User model given the rwjs template schema.prisma', async () => {
    const packageJsonPath = path.resolve(__dirname, '../../package.json')
    const actualFs = await vi.importActual<typeof fs>('node:fs')

    vol.fromJSON(
      {
        [packageJsonPath]: '{ "version": "0.0.0" }',
        'api/src/functions/graphql.ts': `
          import { createGraphQLHandler } from "@cedarjs/graphql-server"

          import { getCurrentUser } from 'src/lib/auth'
        `,
        'api/db/schema.prisma': actualFs.readFileSync(
          path.resolve(
            __dirname +
              '/../../../../../create-cedar-app/templates/ts/api/db/schema.prisma',
          ),
          'utf-8',
        ),
      },
      redwoodProjectPath,
    )

    await handler({
      webauthn: false,
      oauth: null,
      createUserModel: null,
      generateAuthPages: false,
      force: false,
    })

    expect(vi.mocked(prompts)).not.toHaveBeenCalled()

    const schema = memfs.readFileSync(dbSchemaPath, 'utf-8')
    // Check for UserExample just to make sure we're reading the actual
    // template file and that it looks like we expect. So we're not just
    // getting an empty file or something
    expect(schema).toMatch(/^model UserExample {$/m)
    expect(schema).toMatch(/^model User {$/m)
    expect(vi.mocked(console).log).toHaveBeenCalledWith(
      expect.stringContaining('Done! But you have a little more work to do:'),
    )
    expect(vi.mocked(console).log).not.toHaveBeenCalledWith(
      expect.stringContaining('resetTokenExpiresAt DateTime? // <─'),
    )
  })

  it('does not automatically add a User model in projects with custom db models', async () => {
    const packageJsonPath = path.resolve(__dirname, '../../package.json')

    vol.fromJSON(
      {
        [packageJsonPath]: '{ "version": "0.0.0" }',
        'api/src/functions/graphql.ts': dedent`
          import { createGraphQLHandler } from "@cedarjs/graphql-server"

          import { getCurrentUser } from 'src/lib/auth'
        `,
        'api/db/schema.prisma': dedent`
          datasource db {
            provider = "sqlite"
          }

          generator client {
            provider      = "prisma-client"
          }

          model ExampleModel {
            id    Int     @id @default(autoincrement())
            email String  @unique
            name  String?
          }
        `,
      },
      redwoodProjectPath,
    )

    await handler({
      webauthn: false,
      oauth: null,
      createUserModel: null,
      generateAuthPages: false,
      force: false,
    })

    expect(vi.mocked(prompts)).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining('Create User model?'),
      }),
    )

    const schema = memfs.readFileSync(dbSchemaPath, 'utf-8')
    expect(schema).not.toMatch(/^model User {$/m)
    expect(vi.mocked(console).log).toHaveBeenCalledWith(
      expect.stringContaining('Done! But you have a little more work to do:'),
    )
    expect(vi.mocked(console).log).toHaveBeenCalledWith(
      expect.stringContaining('resetTokenExpiresAt DateTime? // <─'),
    )
  })
})

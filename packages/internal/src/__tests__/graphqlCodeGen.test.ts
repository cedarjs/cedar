import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const { mockPrismaClientPath } = await vi.hoisted(async () => {
  const path = await import('node:path')

  // A real file on disk that acts as the generated Prisma client. Vitest 4's
  // module runner can't mock `file://` URLs (which is how
  // `readGeneratedPrismaModelNames` imports the client), so we point it at
  // an actual fixture module instead
  const mockPrismaClientPath = path.resolve(
    import.meta.dirname,
    '__fixtures__/graphqlCodeGen/mockPrismaClient.mjs',
  )
  return { mockPrismaClientPath }
})

const mockConfig = vi.hoisted((): { parsedScalars: { DateTime?: 'Date' } } => ({
  parsedScalars: {},
}))

import { dedent } from 'ts-dedent'
import ts from 'typescript'
import {
  beforeAll,
  afterAll,
  afterEach,
  vi,
  test,
  expect,
  describe,
} from 'vitest'

import type * as ProjectConfig from '@cedarjs/project-config'

import {
  generateTypeDefGraphQLApi,
  generateTypeDefGraphQLWeb,
} from '../generate/graphqlCodeGen.js'
import { generateGraphQLSchema } from '../generate/graphqlSchema.js'

const FIXTURE_PATH = path.resolve(
  __dirname,
  '../../../../__fixtures__/example-todo-main',
)

beforeAll(() => {
  process.env.CEDAR_CWD = FIXTURE_PATH
})

afterAll(() => {
  delete process.env.CEDAR_CWD
})

afterEach(() => {
  vi.restoreAllMocks()
  mockConfig.parsedScalars = {}
})

vi.mock('@cedarjs/project-config', async (importOriginal) => {
  const originalProjectConfig = await importOriginal<typeof ProjectConfig>()

  return {
    ...originalProjectConfig,
    resolveGeneratedPrismaClient: () =>
      Promise.resolve({ clientPath: mockPrismaClientPath, error: undefined }),
    getParsedScalars: () => mockConfig.parsedScalars,
  }
})

test('Generate gql typedefs web', async () => {
  await generateGraphQLSchema()

  vi.spyOn(fs, 'writeFileSync').mockImplementation(
    (file: fs.PathOrFileDescriptor, data: string | ArrayBufferView) => {
      expect(file).toMatch(path.join('web', 'types', 'graphql.d.ts'))
      expect(data).toMatchSnapshot()
    },
  )

  const { typeDefFiles, errors } = await generateTypeDefGraphQLWeb()
  expect(errors).toEqual([])

  expect(typeDefFiles).toHaveLength(1)
  expect(typeDefFiles[0]).toMatch(path.join('web', 'types', 'graphql.d.ts'))
})

test('Generate gql typedefs api', async () => {
  await generateGraphQLSchema()

  let codegenOutput: {
    file: fs.PathOrFileDescriptor
    data: string | ArrayBufferView
  } = { file: '', data: '' }

  vi.spyOn(fs, 'writeFileSync').mockImplementation(
    (file: fs.PathOrFileDescriptor, data: string | ArrayBufferView) => {
      codegenOutput = { file, data }
    },
  )

  const { typeDefFiles } = await generateTypeDefGraphQLApi()

  expect(typeDefFiles).toHaveLength(1)
  expect(typeDefFiles[0]).toMatch(path.join('api', 'types', 'graphql.d.ts'))

  const { file, data } = codegenOutput

  expect(file).toMatch(path.join('api', 'types', 'graphql.d.ts'))
  // Catchall to prevent unexpected changes to the generated file
  expect(data).toMatchSnapshot()

  // Check that JSON types are imported from prisma
  expect(data).toContain(
    'JSON: { input: Prisma.InputJsonValue; output: Prisma.JsonValue; }',
  )
  expect(data).toContain(
    'JSONObject: { input: Prisma.InputJsonObject; output: Prisma.JsonObject; }',
  )
  expect(data).toContain('Byte: { input: Uint8Array; output: Uint8Array; }')

  // Check that prisma model imports are added to the top of the file
  expect(data).toContain(
    "import { PrismaModelOne as PrismaPrismaModelOne, PrismaModelTwo as PrismaPrismaModelTwo, Post as PrismaPost, Todo as PrismaTodo } from 'src/lib/db'",
  )

  // Check printMappedModelsPlugin works correctly
  expect(data).toContain(
    `type MaybeOrArrayOfMaybe<T> = T | Maybe<T> | Maybe<T>[]`,
  )

  // Should only contain the SDL models that are also in Prisma
  expect(data).toContain(`type AllMappedModels = MaybeOrArrayOfMaybe<Todo>`)
})

test('passes service field resolvers to the mapped model types', async () => {
  const serviceFile = path.join(
    FIXTURE_PATH,
    'api/src/services/todos/todoFields.ts',
  )

  fs.writeFileSync(
    serviceFile,
    `export const Todo = {
  status: () => 'done',
  body() {
    return 'body'
  },
}
`,
  )

  // Wrapping in `try` to make sure the service file is always deleted, even if
  // the test fails
  try {
    await generateGraphQLSchema()
    const {
      typeDefFiles: [outputPath],
    } = await generateTypeDefGraphQLApi()

    const gqlTypesOutput = fs.readFileSync(outputPath, 'utf-8')

    expect(gqlTypesOutput).toContain(
      'Todo: MergePrismaWithSdlTypes<PrismaTodo, MakeRelationsOptional<Todo, AllMappedModels>, AllMappedModels, "body" | "status">;',
    )
  } finally {
    fs.rmSync(serviceFile)
  }
})

/**
 * Returns the type errors in `files`, one `<file>:<line>: <message>` string
 * per error. Errors in the framework's and its dependencies' published types
 * aren't what the tests are about, so only `files` are checked
 */
function getTypeErrors(program: ts.Program, files: string[]) {
  const diagnostics = files.flatMap((file) => {
    const sourceFile = program.getSourceFile(file)

    return sourceFile
      ? [
          ...program.getSyntacticDiagnostics(sourceFile),
          ...program.getSemanticDiagnostics(sourceFile),
        ]
      : []
  })

  return diagnostics.map((diagnostic) => {
    const message = ts.flattenDiagnosticMessageText(
      diagnostic.messageText,
      '\n',
    )
    const position =
      diagnostic.file && diagnostic.start !== undefined
        ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start)
        : undefined

    return `${path.basename(diagnostic.file?.fileName ?? '')}:${(position?.line ?? 0) + 1}: ${message}`
  })
}

/**
 * Stands in for the app's `src/lib/db`, which re-exports the Prisma client.
 * The generated types import the Prisma namespace, and on the api side the
 * model types, from it
 */
const DB_STUB = dedent`
  export declare namespace Prisma {
    type JsonValue = string | number | boolean | null | JsonObject | JsonValue[]
    type JsonObject = { [key: string]: JsonValue }
    type InputJsonValue = string | number | boolean | InputJsonObject | InputJsonValue[]
    type InputJsonObject = { readonly [key: string]: InputJsonValue | null }
  }
  export type PrismaModelOne = { id: string }
  export type PrismaModelTwo = { id: string }
  export type Post = { id: string }
  export type Todo = { id: number; body: string; status: string }
`

test('generated api types type-check without skipLibCheck', async () => {
  await generateGraphQLSchema()
  const {
    typeDefFiles: [graphqlTypesPath],
  } = await generateTypeDefGraphQLApi()

  const typesDir = path.dirname(graphqlTypesPath)
  const checkFile = path.join(typesDir, 'contextCheck.ts')
  const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cedar-codegen-'))
  const dbStub = path.join(stubDir, 'db.d.ts')

  fs.writeFileSync(dbStub, DB_STUB)

  // A broken import in the generated types gives every resolver's `context`
  // TypeScript's error type, which accepts anything, so the
  // `@ts-expect-error` below would be unused
  fs.writeFileSync(
    checkFile,
    dedent`
      import type { QueryResolvers } from './graphql'

      type Ctx = NonNullable<
        Parameters<NonNullable<QueryResolvers['todos']>>[1]
      >['context']

      // @ts-expect-error A number isn't a valid context
      export const notAContext: Ctx = 5
    `,
  )

  try {
    // The module and strictness options of a new Cedar app's api
    // tsconfig.json. `skipLibCheck` is off, because the generated types are a
    // .d.ts file and `skipLibCheck: true` would hide every error in them
    const program = ts.createProgram([graphqlTypesPath, checkFile], {
      target: ts.ScriptTarget.ES2023,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      noEmit: true,
      skipLibCheck: false,
      types: [],
      paths: { 'src/lib/db': [dbStub] },
    })

    expect(getTypeErrors(program, [graphqlTypesPath, checkFile])).toEqual([])
  } finally {
    fs.rmSync(checkFile)
    fs.rmSync(stubDir, { recursive: true, force: true })
  }
})

test('generated web types type-check without skipLibCheck', async () => {
  // A copy of the fixture with an operation that uses an input type and an
  // enum. Codegen writes the schema's input types and enums once, and the
  // operation types refer to them
  const projectCopy = fs.mkdtempSync(path.join(os.tmpdir(), 'cedar-codegen-'))
  fs.cpSync(FIXTURE_PATH, projectCopy, { recursive: true })
  process.env.CEDAR_CWD = projectCopy

  fs.writeFileSync(
    path.join(projectCopy, 'api/src/graphql/posts.sdl.ts'),
    dedent`
      export const schema = gql\`
        enum PostStatus {
          DRAFT
          PUBLISHED
        }

        input CreatePostInput {
          title: String!
          status: PostStatus!
        }

        type Post {
          id: Int!
          title: String!
          status: PostStatus!
        }

        type Mutation {
          createPost(input: CreatePostInput!): Post! @requireAuth
        }
      \`
    `,
  )

  const probeFile = path.join(
    projectCopy,
    'web/src/components/PostProbe/PostProbe.js',
  )
  fs.mkdirSync(path.dirname(probeFile), { recursive: true })
  fs.writeFileSync(
    probeFile,
    dedent`
      export const MUTATION = gql\`
        mutation PostProbe_CreatePost($input: CreatePostInput!) {
          createPost(input: $input) {
            id
            status
          }
        }
      \`
    `,
  )

  const dbStub = path.join(projectCopy, 'db.d.ts')
  fs.writeFileSync(dbStub, DB_STUB)

  try {
    await generateGraphQLSchema()
    const {
      typeDefFiles: [graphqlTypesPath],
      errors,
    } = await generateTypeDefGraphQLWeb()
    expect(errors).toEqual([])

    // The module and strictness options of a new Cedar app's web
    // tsconfig.json. `skipLibCheck` is off, because the generated types are a
    // .d.ts file and `skipLibCheck: true` would hide every error in them
    const program = ts.createProgram([graphqlTypesPath], {
      target: ts.ScriptTarget.ES2023,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      noEmit: true,
      skipLibCheck: false,
      types: [],
      paths: { '$api/src/lib/db': [dbStub] },
    })

    expect(getTypeErrors(program, [graphqlTypesPath])).toEqual([])
  } finally {
    process.env.CEDAR_CWD = FIXTURE_PATH
    fs.rmSync(projectCopy, { recursive: true, force: true })
  }
})

test('respects user provided codegen config', async () => {
  const customCodegenConfigPath = path.join(FIXTURE_PATH, 'codegen.yml')

  // Add codegen.yml to fixture folder
  fs.writeFileSync(
    customCodegenConfigPath,
    `config:
  omitOperationSuffix: false
  namingConvention:
    typeNames: change-case-all#upperCase`,
  )

  // Wrapping in `try` to make sure codegen.yml is always deleted, even if the
  // test fails
  try {
    await generateGraphQLSchema()
    const {
      typeDefFiles: [outputPath],
    } = await generateTypeDefGraphQLWeb()

    const gqlTypesOutput = fs.readFileSync(outputPath, 'utf-8')

    // Should be upper cased type
    expect(gqlTypesOutput).toContain('ADDTODO_CREATETODOMUTATION')

    // because we override omitOperationSuffix to false, it should append QUERY
    // for __fixtures__/example-todo-main/../NumTodosCell.js
    expect(gqlTypesOutput).toContain('NUMTODOSCELL_GETCOUNTQUERY')
  } finally {
    // Delete added codegen.yml
    fs.rmSync(customCodegenConfigPath)
  }
})

describe('merging user provided codegen config', () => {
  const customCodegenConfigPath = path.join(FIXTURE_PATH, 'codegen.yml')

  // Runs `generate` with the given `codegen.yml` and returns the generated
  // types
  async function generateWithCodegenConfig(
    generate: typeof generateTypeDefGraphQLApi,
    codegenConfig: string,
  ) {
    fs.writeFileSync(customCodegenConfigPath, codegenConfig)

    // Wrapping in `try` to make sure codegen.yml is always deleted, even if
    // the test fails
    try {
      await generateGraphQLSchema()

      const {
        typeDefFiles: [outputPath],
      } = await generate()

      return fs.readFileSync(outputPath, 'utf-8')
    } finally {
      fs.rmSync(customCodegenConfigPath)
    }
  }

  // The scalars Cedar maps itself, which must not fall back to `any`
  function expectBuiltInScalars(gqlTypes: string, side: 'api' | 'web') {
    if (side === 'api') {
      expect(gqlTypes).toContain(
        'BigInt: { input: bigint | number; output: bigint | number; }',
      )
      expect(gqlTypes).toContain(
        'JSON: { input: Prisma.InputJsonValue; output: Prisma.JsonValue; }',
      )
      expect(gqlTypes).toContain(
        'JSONObject: { input: Prisma.InputJsonObject; output: Prisma.JsonObject; }',
      )
    } else {
      expect(gqlTypes).toContain('BigInt: { input: number; output: number; }')
      expect(gqlTypes).toContain(
        'JSON: { input: Prisma.JsonValue; output: Prisma.JsonValue; }',
      )
      expect(gqlTypes).toContain(
        'JSONObject: { input: Prisma.JsonObject; output: Prisma.JsonObject; }',
      )
    }

    expect(gqlTypes).toContain(
      'Byte: { input: Uint8Array; output: Uint8Array; }',
    )
  }

  const sides = [
    ['api', generateTypeDefGraphQLApi],
    ['web', generateTypeDefGraphQLWeb],
  ] as const

  test.each(sides)(
    'a scalar in the %s codegen config is merged with the built-in scalars',
    async (side, generate) => {
      const gqlTypes = await generateWithCodegenConfig(
        generate,
        `config:
  scalars:
    DateTime: Date`,
      )

      // The scalar from the user's config
      expect(gqlTypes).toContain('DateTime: { input: Date; output: Date; }')
      expectBuiltInScalars(gqlTypes, side)
    },
  )

  test.each(sides)(
    'an empty scalars key in the %s codegen config keeps the built-in scalars',
    async (side, generate) => {
      // YAML reads a key without a value as `null`
      const gqlTypes = await generateWithCodegenConfig(
        generate,
        `config:
  scalars:`,
      )

      expectBuiltInScalars(gqlTypes, side)
    },
  )

  const cedarFlags = {
    resolvers: true,
    query: true,
    mutation: true,
    field: false,
  }

  test.each([
    {
      name: 'an object adds to the built-in flags',
      config: '{ field: true }',
      expected: { ...cedarFlags, field: true },
    },
    {
      name: 'an object can turn a built-in flag off',
      config: '{ query: false }',
      expected: { ...cedarFlags, query: false },
    },
    {
      name: 'true replaces the built-in flags',
      config: 'true',
      expected: { resolvers: true, query: true, mutation: true, field: true },
    },
    {
      name: 'false replaces the built-in flags',
      config: 'false',
      expected: {
        resolvers: false,
        query: false,
        mutation: false,
        field: false,
      },
    },
    {
      name: 'an empty key keeps the built-in flags',
      config: '',
      expected: cedarFlags,
    },
    {
      name: 'an unset key keeps the built-in flags',
      config: undefined,
      expected: cedarFlags,
    },
  ])('avoidOptionals: $name', async ({ config, expected }) => {
    const gqlTypes = await generateWithCodegenConfig(
      generateTypeDefGraphQLApi,
      config === undefined
        ? `config:
  enumsAsTypes: true`
        : `config:
  avoidOptionals: ${config}`,
    )

    // One generated member for each flag. It's optional when the flag is off
    const member = (name: string, required: boolean, type: string) =>
      `  ${name}${required ? '' : '?'}: ${type}<`

    expect(gqlTypes).toContain(
      member('body', expected.resolvers, 'OptArgsResolverFn'),
    )
    expect(gqlTypes).toContain(
      member('todos', expected.query, 'OptArgsResolverFn'),
    )
    expect(gqlTypes).toContain(
      member('createTodo', expected.mutation, 'Resolver'),
    )
    expect(gqlTypes).toContain(member('currentUser', expected.field, 'Maybe'))
  })
})

describe('graphql.parsedScalars', () => {
  const apolloScalarsDeclaration = "declare module '@apollo/client'"

  async function generate(
    generateTypeDefs: typeof generateTypeDefGraphQLApi,
  ): Promise<string> {
    await generateGraphQLSchema()

    const {
      typeDefFiles: [outputPath],
    } = await generateTypeDefs()

    return fs.readFileSync(outputPath, 'utf-8')
  }

  test('DateTime is a string on the web side by default', async () => {
    const gqlTypes = await generate(generateTypeDefGraphQLWeb)

    expect(gqlTypes).toContain('DateTime: { input: string; output: string; }')
    expect(gqlTypes).not.toContain(apolloScalarsDeclaration)
  })

  test('DateTime is a Date on the web side when it is parsed', async () => {
    mockConfig.parsedScalars = { DateTime: 'Date' }

    const gqlTypes = await generate(generateTypeDefGraphQLWeb)

    // A Date, or a string, is what Apollo Client can serialize for a variable
    expect(gqlTypes).toContain(
      'DateTime: { input: Date | string; output: Date; }',
    )
    // The other date scalars stay strings
    expect(gqlTypes).toContain('Date: { input: string; output: string; }')
    expect(gqlTypes).toContain('Time: { input: string; output: string; }')
  })

  test('the web types tell Apollo Client that DateTime is parsed', async () => {
    mockConfig.parsedScalars = { DateTime: 'Date' }

    const gqlTypes = await generate(generateTypeDefGraphQLWeb)

    expect(gqlTypes).toContain(apolloScalarsDeclaration)
    expect(gqlTypes).toContain('DateTime: { serialized: string; parsed: Date }')
  })

  test('the api types are the same when DateTime is parsed', async () => {
    const withoutSetting = await generate(generateTypeDefGraphQLApi)

    mockConfig.parsedScalars = { DateTime: 'Date' }

    const withSetting = await generate(generateTypeDefGraphQLApi)

    expect(withSetting).toEqual(withoutSetting)
    expect(withSetting).toContain(
      'DateTime: { input: Date | string; output: Date | string; }',
    )
    expect(withSetting).not.toContain(apolloScalarsDeclaration)
  })
})

test("Doesn't throw or print any errors with empty project", async () => {
  const fixturePath = path.resolve(
    __dirname,
    '../../../../__fixtures__/empty-project',
  )
  process.env.CEDAR_CWD = fixturePath
  const oldConsoleError = console.error
  console.error = vi.fn()

  try {
    await generateGraphQLSchema()
    await generateTypeDefGraphQLWeb()
    await generateTypeDefGraphQLApi()
  } catch (e) {
    console.error(e)
    // Fail if any of the three above calls throws an error
    expect(false).toBeTruthy()
  }

  try {
    expect(console.error).not.toHaveBeenCalled()
  } finally {
    console.error = oldConsoleError
    delete process.env.CEDAR_CWD
  }
})

describe("Doesn't swallow legit errors", () => {
  test('invalidQueryType', async () => {
    const fixturePath = path.resolve(
      __dirname,
      './__fixtures__/graphqlCodeGen/invalidQueryType',
    )
    process.env.CEDAR_CWD = fixturePath

    const { errors } = await generateTypeDefGraphQLWeb()
    expect((errors[0].error as Error).toString()).toMatch(
      /field.*softKitten.*Query/,
    )

    delete process.env.CEDAR_CWD
  })

  test('missingType', async () => {
    const fixturePath = path.resolve(
      __dirname,
      './__fixtures__/graphqlCodeGen/missingType',
    )
    process.env.CEDAR_CWD = fixturePath

    const { errors } = await generateTypeDefGraphQLWeb()
    expect((errors[0].error as Error).toString()).toMatch(/Unknown type.*Todo/)

    delete process.env.CEDAR_CWD
  })

  test('nonExistingField', async () => {
    const fixturePath = path.resolve(
      __dirname,
      './__fixtures__/graphqlCodeGen/nonExistingField',
    )
    process.env.CEDAR_CWD = fixturePath

    const { errors } = await generateTypeDefGraphQLWeb()
    expect((errors[0].error as Error).toString()).toMatch(/field.*done.*Todo/)

    delete process.env.CEDAR_CWD
  })
})

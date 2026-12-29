import fs from 'node:fs'
import path from 'node:path'

import type { Document, Field, FieldKind, Model } from '@prisma/dmmf'
import {
  afterAll,
  beforeAll,
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import type * as ProjectConfig from '@cedarjs/project-config'
import { getPaths } from '@cedarjs/project-config'

import {
  buildModelSchema,
  buildBackendModelInfo,
  buildFrontendModelInfo,
  mapDmmfTypeToGraphql,
  getExistingSdlTypeNames,
  generateGqlormBackendContent,
  generateGqlormArtifacts,
  getAccessWarnings,
  generateWebGqlormModelsContent,
} from '../generate/gqlormSchema.js'
import type { GqlormBackendConfig } from '../generate/gqlormSchema.js'

function makeField(
  name: string,
  kind: FieldKind = 'scalar',
  documentation?: string,
  overrides?: Partial<Field>,
) {
  return {
    name,
    kind,
    type: 'String',
    isRequired: true,
    isList: false,
    isUnique: false,
    isId: false,
    isReadOnly: false,
    hasDefaultValue: false,
    documentation,
    ...overrides,
  } satisfies Field
}

function makeModel(name: string, fields: Field[], documentation?: string) {
  return {
    name,
    dbName: null,
    schema: null,
    fields,
    uniqueFields: [],
    uniqueIndexes: [],
    primaryKey: null,
    documentation,
  } satisfies Model
}

function backendField(
  name: string,
  graphqlType: string,
  isRequired: boolean,
  isId = false,
  overrides?: Partial<{
    hasDefaultValue: boolean
    isUpdatedAt: boolean
  }>,
) {
  return {
    name,
    graphqlType,
    isRequired,
    isId,
    hasDefaultValue: false,
    isUpdatedAt: false,
    ...overrides,
  }
}

function makeDmmf(models: Model[]) {
  return {
    datamodel: {
      models,
      enums: [],
      types: [],
      indexes: [],
    },
    // We only mock what we need for the test
  } as unknown as Document
}

// ---------------------------------------------------------------------------
// buildModelSchema (existing tests — unchanged)
// ---------------------------------------------------------------------------

describe('buildModelSchema', () => {
  it('collects basic scalar fields and excludes object/relation fields', () => {
    const model = makeModel('Post', [
      makeField('id', 'scalar'),
      makeField('title', 'scalar'),
      makeField('author', 'object'),
    ])

    const result = buildModelSchema(makeDmmf([model]))

    expect(result).toEqual({ post: ['id', 'title'] })
  })

  it('includes enum kind fields alongside scalar fields', () => {
    const model = makeModel('Post', [
      makeField('id', 'scalar'),
      makeField('status', 'enum'),
    ])

    const result = buildModelSchema(makeDmmf([model]))

    expect(result).toEqual({ post: ['id', 'status'] })
  })

  it('excludes a field annotated with @gqlorm hide in its documentation', () => {
    const model = makeModel('Post', [
      makeField('id', 'scalar'),
      makeField('body', 'scalar', '@gqlorm hide'),
    ])

    const result = buildModelSchema(makeDmmf([model]))

    expect(result.post).toEqual(['id'])
    expect(result.post).not.toContain('body')
  })

  it('includes a sensitive-named field when its documentation contains @gqlorm show', () => {
    const model = makeModel('Post', [
      makeField('id', 'scalar'),
      makeField('resetToken', 'scalar', '@gqlorm show'),
    ])

    const result = buildModelSchema(makeDmmf([model]))

    expect(result.post).toContain('resetToken')
  })

  it('hides sensitive-named fields via heuristic and emits one console.warn per field', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const model = makeModel('Post', [
      makeField('hashedPassword', 'scalar'),
      makeField('salt', 'scalar'),
      makeField('resetToken', 'scalar'),
      makeField('secretKey', 'scalar'),
      makeField('authToken', 'scalar'),
    ])

    const result = buildModelSchema(makeDmmf([model]))

    // All five fields are sensitive — model has no visible fields so it is
    // omitted from the schema entirely.
    expect(result).not.toHaveProperty('post')
    expect(warnSpy).toHaveBeenCalledTimes(5)

    warnSpy.mockRestore()
  })

  it('suppresses console.warn when @gqlorm hide is set on a sensitive field', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const model = makeModel('Post', [
      makeField('hashedPassword', 'scalar', '@gqlorm hide'),
    ])

    const result = buildModelSchema(makeDmmf([model]))

    // The model has no visible fields so it is omitted from the schema.
    expect(result).not.toHaveProperty('post')
    expect(warnSpy).not.toHaveBeenCalled()

    warnSpy.mockRestore()
  })

  it('excludes an entire model whose documentation contains @gqlorm hide', () => {
    const model = makeModel('Post', [makeField('id', 'scalar')], '@gqlorm hide')

    const result = buildModelSchema(makeDmmf([model]))

    expect(result).not.toHaveProperty('post')
  })

  it('skips framework internal models but keeps other models', () => {
    const idField = makeField('id', 'scalar')
    const rwMigration = makeModel('RW_DataMigration', [idField])
    const contact = makeModel('Contact', [idField, makeField('name', 'scalar')])

    const result = buildModelSchema(makeDmmf([rwMigration, contact]))

    expect(result).not.toHaveProperty('rW_DataMigration')
    expect(result).toHaveProperty('contact')
  })

  it('uses camelCase model names as keys in the returned record', () => {
    const model = makeModel('BlogPost', [makeField('id', 'scalar')])

    const result = buildModelSchema(makeDmmf([model]))

    expect(result).toHaveProperty('blogPost')
    expect(result).not.toHaveProperty('BlogPost')
  })

  it('excludes a model when @gqlorm hide appears on a line within multiline documentation', () => {
    const model = makeModel(
      'Post',
      [makeField('id', 'scalar')],
      'This is a description\n@gqlorm hide',
    )

    const result = buildModelSchema(makeDmmf([model]))

    expect(result).not.toHaveProperty('post')
  })

  it('excludes unsupported kind fields from the output', () => {
    const model = makeModel('Post', [
      makeField('id', 'scalar'),
      makeField('weirdField', 'unsupported'),
    ])

    const result = buildModelSchema(makeDmmf([model]))

    expect(result.post).toEqual(['id'])
    expect(result.post).not.toContain('weirdField')
  })

  it('includes a sensitive-named field when @gqlorm show appears in multiline field documentation', () => {
    const model = makeModel('Post', [
      makeField('id', 'scalar'),
      makeField('resetToken', 'scalar', 'Field description\n@gqlorm show'),
    ])

    const result = buildModelSchema(makeDmmf([model]))

    expect(result.post).toContain('resetToken')
  })
})

// ---------------------------------------------------------------------------
// mapDmmfTypeToGraphql
// ---------------------------------------------------------------------------

describe('mapDmmfTypeToGraphql', () => {
  it('maps String to String', () => {
    expect(mapDmmfTypeToGraphql('String', 'scalar')).toBe('String')
  })

  it('maps Int to Int', () => {
    expect(mapDmmfTypeToGraphql('Int', 'scalar')).toBe('Int')
  })

  it('maps Float to Float', () => {
    expect(mapDmmfTypeToGraphql('Float', 'scalar')).toBe('Float')
  })

  it('maps BigInt to BigInt', () => {
    expect(mapDmmfTypeToGraphql('BigInt', 'scalar')).toBe('BigInt')
  })

  it('maps Boolean to Boolean', () => {
    expect(mapDmmfTypeToGraphql('Boolean', 'scalar')).toBe('Boolean')
  })

  it('maps DateTime to DateTime', () => {
    expect(mapDmmfTypeToGraphql('DateTime', 'scalar')).toBe('DateTime')
  })

  it('maps Json to JSON', () => {
    expect(mapDmmfTypeToGraphql('Json', 'scalar')).toBe('JSON')
  })

  it('maps Decimal to String', () => {
    expect(mapDmmfTypeToGraphql('Decimal', 'scalar')).toBe('String')
  })

  it('maps Bytes to String', () => {
    expect(mapDmmfTypeToGraphql('Bytes', 'scalar')).toBe('String')
  })

  it('maps enum fields to String regardless of the type name', () => {
    expect(mapDmmfTypeToGraphql('Status', 'enum')).toBe('String')
    expect(mapDmmfTypeToGraphql('Role', 'enum')).toBe('String')
  })

  it('falls back to String for unknown scalar types', () => {
    expect(mapDmmfTypeToGraphql('UnknownThing', 'scalar')).toBe('String')
  })
})

// ---------------------------------------------------------------------------
// buildBackendModelInfo
// ---------------------------------------------------------------------------

describe('buildBackendModelInfo', () => {
  it('returns enriched model info with field types and id flag', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const model = makeModel('Todo', [
      makeField('id', 'scalar', undefined, {
        type: 'Int',
        isId: true,
      }),
      makeField('title', 'scalar', undefined, { type: 'String' }),
      makeField('done', 'scalar', undefined, { type: 'Boolean' }),
      makeField('createdAt', 'scalar', undefined, { type: 'DateTime' }),
    ])

    const result = buildBackendModelInfo(makeDmmf([model]))

    expect(result).toHaveLength(1)
    expect(result[0].modelName).toBe('Todo')
    expect(result[0].camelName).toBe('todo')
    expect(result[0].pluralName).toBe('todos')
    expect(result[0].fields).toEqual([
      {
        name: 'id',
        graphqlType: 'Int',
        isRequired: true,
        isId: true,
        hasDefaultValue: false,
        isUpdatedAt: false,
      },
      {
        name: 'title',
        graphqlType: 'String',
        isRequired: true,
        isId: false,
        hasDefaultValue: false,
        isUpdatedAt: false,
      },
      {
        name: 'done',
        graphqlType: 'Boolean',
        isRequired: true,
        isId: false,
        hasDefaultValue: false,
        isUpdatedAt: false,
      },
      {
        name: 'createdAt',
        graphqlType: 'DateTime',
        isRequired: true,
        isId: false,
        hasDefaultValue: false,
        isUpdatedAt: false,
      },
    ])
    expect(result[0].idField).toEqual({
      name: 'id',
      graphqlType: 'Int',
      isRequired: true,
      isId: true,
      hasDefaultValue: false,
      isUpdatedAt: false,
    })

    warnSpy.mockRestore()
  })

  it('skips models with @gqlorm hide directive', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const model = makeModel(
      'InternalThing',
      [makeField('id', 'scalar', undefined, { type: 'Int', isId: true })],
      '@gqlorm hide',
    )

    const result = buildBackendModelInfo(makeDmmf([model]))

    expect(result).toHaveLength(0)

    warnSpy.mockRestore()
  })

  it('skips internal migration models', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const model = makeModel('RW_DataMigration', [
      makeField('id', 'scalar', undefined, { type: 'Int', isId: true }),
      makeField('state', 'scalar'),
    ])

    const result = buildBackendModelInfo(makeDmmf([model]))

    expect(result).toHaveLength(0)

    warnSpy.mockRestore()
  })

  it('excludes relation (object) fields from the output', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const model = makeModel('Post', [
      makeField('id', 'scalar', undefined, { type: 'Int', isId: true }),
      makeField('title', 'scalar'),
      makeField('author', 'object'),
    ])

    const result = buildBackendModelInfo(makeDmmf([model]))

    expect(result).toHaveLength(1)
    const fieldNames = result[0].fields.map((f) => f.name)
    expect(fieldNames).toContain('id')
    expect(fieldNames).toContain('title')
    expect(fieldNames).not.toContain('author')

    warnSpy.mockRestore()
  })

  it('excludes fields with @gqlorm hide', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const model = makeModel('Post', [
      makeField('id', 'scalar', undefined, { type: 'Int', isId: true }),
      makeField('secret', 'scalar', '@gqlorm hide'),
    ])

    const result = buildBackendModelInfo(makeDmmf([model]))

    expect(result).toHaveLength(1)
    const fieldNames = result[0].fields.map((f) => f.name)
    expect(fieldNames).not.toContain('secret')

    warnSpy.mockRestore()
  })

  it('includes @gqlorm show fields even if they match sensitivity heuristic', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const model = makeModel('ApiKey', [
      makeField('id', 'scalar', undefined, { type: 'Int', isId: true }),
      makeField('keyPrefix', 'scalar', '@gqlorm show'),
    ])

    const result = buildBackendModelInfo(makeDmmf([model]))

    expect(result).toHaveLength(1)
    const fieldNames = result[0].fields.map((f) => f.name)
    expect(fieldNames).toContain('keyPrefix')

    warnSpy.mockRestore()
  })

  it('excludes sensitive fields automatically', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const model = makeModel('User', [
      makeField('id', 'scalar', undefined, { type: 'String', isId: true }),
      makeField('email', 'scalar'),
      makeField('hashedPassword', 'scalar'),
      makeField('salt', 'scalar'),
    ])

    const result = buildBackendModelInfo(makeDmmf([model]))

    expect(result).toHaveLength(1)
    const fieldNames = result[0].fields.map((f) => f.name)
    expect(fieldNames).toContain('id')
    expect(fieldNames).toContain('email')
    expect(fieldNames).not.toContain('hashedPassword')
    expect(fieldNames).not.toContain('salt')

    warnSpy.mockRestore()
  })

  it('maps nullable fields correctly', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const model = makeModel('Todo', [
      makeField('id', 'scalar', undefined, { type: 'Int', isId: true }),
      makeField('body', 'scalar', undefined, {
        type: 'String',
        isRequired: false,
      }),
    ])

    const result = buildBackendModelInfo(makeDmmf([model]))

    expect(result[0].fields[1]).toEqual({
      name: 'body',
      graphqlType: 'String',
      isRequired: false,
      isId: false,
      hasDefaultValue: false,
      isUpdatedAt: false,
    })

    warnSpy.mockRestore()
  })

  it('sets idField to undefined when model has no @id field', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const model = makeModel('NoId', [
      makeField('name', 'scalar'),
      makeField('value', 'scalar'),
    ])

    const result = buildBackendModelInfo(makeDmmf([model]))

    expect(result).toHaveLength(1)
    expect(result[0].idField).toBeUndefined()

    warnSpy.mockRestore()
  })

  it('keeps track of hidden fields', () => {
    const model = makeModel('Post', [
      makeField('id'),
      makeField('organizationId', 'scalar', '@gqlorm hide'),
      makeField('accessToken'),
      makeField('author', 'object'),
    ])

    const [{ hiddenFields }] = buildBackendModelInfo(makeDmmf([model]))

    expect(hiddenFields.map((f) => f.name)).toEqual([
      'organizationId',
      'accessToken',
    ])
  })

  it.each([
    ['public', 'isPublic'],
    ['mutations', 'allowMutations'],
  ] as const)(
    'requires an exact @gqlorm %s directive',
    (directive, property) => {
      const isEnabled = (documentation?: string) =>
        buildBackendModelInfo(
          makeDmmf([makeModel('Post', [makeField('id')], documentation)]),
        )[0][property]

      expect(isEnabled(`@gqlorm ${directive}`)).toBe(true)
      expect(isEnabled(`A blog post\n  @gqlorm ${directive}`)).toBe(true)
      expect(isEnabled('@gqlorm public\n@gqlorm mutations')).toBe(true)
      expect(isEnabled()).toBe(false)
      expect(isEnabled(`@gqlorm ${directive}-ish`)).toBe(false)
      expect(isEnabled(`Do not add @gqlorm ${directive} here`)).toBe(false)
    },
  )

  it('leaves out background jobs', () => {
    const model = makeModel('BackgroundJob', [makeField('id')])

    expect(buildBackendModelInfo(makeDmmf([model]))).toEqual([])
  })

  it('maps enum kind fields to String graphqlType', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const model = makeModel('Post', [
      makeField('id', 'scalar', undefined, { type: 'Int', isId: true }),
      makeField('status', 'enum', undefined, { type: 'PostStatus' }),
    ])

    const result = buildBackendModelInfo(makeDmmf([model]))

    const statusField = result[0].fields.find((f) => f.name === 'status')
    expect(statusField?.graphqlType).toBe('String')

    warnSpy.mockRestore()
  })
})

// ---------------------------------------------------------------------------
// getExistingSdlTypeNames
// ---------------------------------------------------------------------------

describe('getExistingSdlTypeNames', () => {
  let tmpDir: string

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(path.resolve(), '.gqlorm-test-'))
  })

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('returns an empty set when the directory does not exist', () => {
    const result = getExistingSdlTypeNames('/nonexistent/path')
    expect(result.size).toBe(0)
  })

  it('extracts type names from SDL files', () => {
    fs.writeFileSync(
      path.join(tmpDir, 'posts.sdl.ts'),
      `
export const schema = gql\`
  type Post {
    id: Int!
    title: String!
  }

  type Query {
    posts: [Post!]! @skipAuth
  }
\`
`,
    )

    const result = getExistingSdlTypeNames(tmpDir)

    expect(result.has('Post')).toBe(true)
    // Query is a structural type and should be excluded
    expect(result.has('Query')).toBe(false)
  })

  it('extracts multiple type names from a single file', () => {
    fs.writeFileSync(
      path.join(tmpDir, 'multi.sdl.ts'),
      `
export const schema = gql\`
  type Author {
    id: String!
    name: String!
  }

  type Book {
    id: Int!
    title: String!
    author: Author!
  }

  type Query {
    authors: [Author!]!
    books: [Book!]!
  }

  type Mutation {
    createBook(title: String!): Book!
  }
\`
`,
    )

    const result = getExistingSdlTypeNames(tmpDir)

    expect(result.has('Author')).toBe(true)
    expect(result.has('Book')).toBe(true)
    expect(result.has('Query')).toBe(false)
    expect(result.has('Mutation')).toBe(false)
  })

  it('finds types in subdirectories', () => {
    fs.mkdirSync(path.join(tmpDir, 'billing', 'invoices'), { recursive: true })
    fs.writeFileSync(
      path.join(tmpDir, 'billing', 'invoices', 'invoices.sdl.ts'),
      'export const schema = gql`type Invoice { id: Int! }`',
    )

    expect(getExistingSdlTypeNames(tmpDir).has('Invoice')).toBe(true)
  })

  it('finds types with interfaces and directives', () => {
    fs.writeFileSync(
      path.join(tmpDir, 'complex.sdl.ts'),
      `
export const schema = gql\`
  type Car implements Vehicle & Node {
    id: Int!
  }
  type Bike @key(fields: "id") {
    id: Int!
  }
  type Boat implements Vehicle @key(fields: "id")
  {
    id: Int!
  }
  type Placeholder @deprecated
  type truck {
    id: Int!
  }
\`
`,
    )

    const result = getExistingSdlTypeNames(tmpDir)

    expect([...result]).toEqual(
      expect.arrayContaining(['Car', 'Bike', 'Boat', 'truck']),
    )
  })

  it('ignores the __gqlorm__.sdl.ts file', () => {
    fs.writeFileSync(
      path.join(tmpDir, '__gqlorm__.sdl.ts'),
      `
export const schema = gql\`
  type Todo {
    id: Int!
  }
  type Query {
    todos: [Todo!]!
  }
\`
`,
    )

    const result = getExistingSdlTypeNames(tmpDir)

    // Todo comes from __gqlorm__.sdl.ts which should be ignored
    expect(result.has('Todo')).toBe(false)
    // But Post and others from previous test files should still be found
    expect(result.has('Post')).toBe(true)
  })

  it('handles .sdl.js files as well', () => {
    fs.writeFileSync(
      path.join(tmpDir, 'tags.sdl.js'),
      `
export const schema = gql\`
  type Tag {
    id: Int!
    label: String!
  }
  type Query {
    tags: [Tag!]!
  }
\`
`,
    )

    const result = getExistingSdlTypeNames(tmpDir)

    expect(result.has('Tag')).toBe(true)
  })

  it('excludes Subscription as a structural type', () => {
    fs.writeFileSync(
      path.join(tmpDir, 'subs.sdl.ts'),
      `
export const schema = gql\`
  type Subscription {
    newMessage: Message!
  }
  type Message {
    id: Int!
    text: String!
  }
\`
`,
    )

    const result = getExistingSdlTypeNames(tmpDir)

    expect(result.has('Message')).toBe(true)
    expect(result.has('Subscription')).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// generateGqlormBackendContent
// ---------------------------------------------------------------------------

describe('generateWebGqlormModelsContent', () => {
  it('generates GqlormScalar interfaces and GqlormTypeMap.models augmentation', () => {
    const models = buildFrontendModelInfo(
      makeDmmf([
        makeModel('Post', [
          makeField('id', 'scalar', undefined, {
            type: 'Int',
            isRequired: true,
          }),
          makeField('title', 'scalar', undefined, {
            type: 'String',
            isRequired: true,
          }),
          makeField('publishedAt', 'scalar', undefined, {
            type: 'DateTime',
            isRequired: false,
          }),
          makeField('metadata', 'scalar', undefined, {
            type: 'Json',
            isRequired: false,
          }),
        ]),
        makeModel('User', [
          makeField('id', 'scalar', undefined, {
            type: 'String',
            isRequired: true,
          }),
          makeField('email', 'scalar', undefined, {
            type: 'String',
            isRequired: true,
          }),
          makeField('hashedPassword', 'scalar', undefined, {
            type: 'String',
            isRequired: true,
          }),
          makeField('roles', 'enum', undefined, {
            type: 'Role',
            isRequired: false,
          }),
        ]),
      ]),
    )

    const content = generateWebGqlormModelsContent(models)

    expect(content).toContain('declare namespace GqlormScalar {')
    expect(content).toContain('interface Post {')
    expect(content).toContain('id: number')
    expect(content).toContain('title: string')
    expect(content).toContain('publishedAt: string | null')
    expect(content).toContain('metadata: unknown | null')
    expect(content).toContain('interface User {')
    expect(content).toContain('email: string')
    expect(content).toContain('roles: string | null')
    expect(content).toContain("declare module '@cedarjs/gqlorm/types/orm' {")
    expect(content).toContain('models: {')
    expect(content).toContain('post: GqlormScalar.Post')
    expect(content).toContain('user: GqlormScalar.User')
    expect(content).not.toContain('hashedPassword')
  })

  it('returns a minimal empty augmentation when there are no visible models', () => {
    const content = generateWebGqlormModelsContent([])

    expect(content).toContain('// Auto-generated by Cedar — do not edit')
    expect(content).toContain("declare module '@cedarjs/gqlorm/types/orm' {")
    expect(content).toContain('interface GqlormTypeMap {}')
    expect(content).not.toContain('declare namespace GqlormScalar {')
  })
})

const ORG_SCOPING_CONFIG: GqlormBackendConfig = {
  membershipModel: 'Membership',
  membershipModelCamel: 'membership',
  membershipUserField: 'userId',
  membershipOrganizationField: 'organizationId',
  membershipModelExists: true,
}

describe('generateGqlormBackendContent', () => {
  it('returns an empty string when there are no models', () => {
    const result = generateGqlormBackendContent([])
    expect(result).toBe('')
  })

  it('generates backend content for a single model', () => {
    const content = generateGqlormBackendContent([
      {
        modelName: 'Todo',
        camelName: 'todo',
        pluralName: 'todos',
        hiddenFields: [],
        isPublic: false,
        allowMutations: true,
        fields: [
          backendField('id', 'Int', true, true),
          backendField('title', 'String', true),
          backendField('done', 'Boolean', true),
        ],
        idField: backendField('id', 'Int', true, true),
      },
    ])

    // Header comment
    expect(content).toContain('auto-generated by Cedar gqlorm')
    expect(content).toContain('Do not edit')

    // Must NOT import db directly (the comment in the file mentions src/lib/db
    // and @prisma/client but must not contain actual import statements for them)
    expect(content).not.toMatch(/^import .* from 'src\/lib\/db'/m)
    expect(content).not.toMatch(/^import .* from '@prisma\/client'/m)

    // Must import graphql-tag
    expect(content).toContain("import gql from 'graphql-tag'")

    // Only the auth error class that's used is imported (avoids TS6133)
    expect(content).toContain(
      "import { AuthenticationError } from '@cedarjs/graphql-server'",
    )

    // GqlormContext interface
    expect(content).toContain('interface GqlormContext {')

    // GqlormDb interface
    expect(content).toContain('interface GqlormDb {')
    expect(content).toContain('todo: {')
    expect(content).toContain('findMany(args: {')
    expect(content).toContain('where?: Record<string, unknown>')
    expect(content).toContain('findUnique(args: {')
    expect(content).toContain('id: number')
    expect(content).toContain('title: string')
    expect(content).toContain('done: boolean')

    // Type definition
    expect(content).toContain('type Todo {')
    expect(content).toContain('id: Int!')
    expect(content).toContain('title: String!')
    expect(content).toContain('done: Boolean!')

    // Query fields
    expect(content).toContain('todos: [Todo!]! @requireAuth')
    expect(content).toContain('todo(id: Int!): Todo @requireAuth')

    // Factory function
    expect(content).toContain(
      'export function createGqlormResolvers(db: GqlormDb)',
    )

    // Resolver: findMany
    expect(content).toContain(
      'todos: async (_root: unknown, _args: unknown, context: GqlormContext) => {',
    )
    expect(content).toContain('db.todo.findMany(')

    // Resolver: findUnique
    expect(content).toContain(
      'todo: async (_root: unknown, { id }: { id: number }, context: GqlormContext) => {',
    )
    expect(content).toContain('db.todo.findUnique(')
    expect(content).toContain('where: { id }')

    // Todo has no user/org fields, so all that's checked is that there is a user
    expect(content.match(/if \(!context\.currentUser\)/g)).toHaveLength(2)
    expect(content).not.toContain('currentUserId')
  })

  it('handles nullable fields without the ! suffix and uses | null in interface', () => {
    const content = generateGqlormBackendContent([
      {
        modelName: 'Post',
        camelName: 'post',
        pluralName: 'posts',
        hiddenFields: [],
        isPublic: false,
        allowMutations: true,
        fields: [
          backendField('id', 'Int', true, true),
          backendField('body', 'String', false),
        ],
        idField: backendField('id', 'Int', true, true),
      },
    ])

    // body should NOT have ! (nullable)
    expect(content).toMatch(/body: String\b[^!]/)
    // id should have !
    expect(content).toContain('id: Int!')
    // Interface type: nullable field has | null
    expect(content).toContain('body: string | null')
  })

  it('maps DateTime to Date in the GqlormDb interface', () => {
    const content = generateGqlormBackendContent([
      {
        modelName: 'Event',
        camelName: 'event',
        pluralName: 'events',
        hiddenFields: [],
        isPublic: false,
        allowMutations: true,
        fields: [
          backendField('id', 'Int', true, true),
          backendField('createdAt', 'DateTime', true),
        ],
        idField: backendField('id', 'Int', true, true),
      },
    ])

    // GraphQL SDL type
    expect(content).toContain('createdAt: DateTime!')
    // TypeScript interface type
    expect(content).toContain('createdAt: Date')
  })

  it('omits findUnique when model has no id field', () => {
    const content = generateGqlormBackendContent([
      {
        modelName: 'ViewOnly',
        camelName: 'viewOnly',
        pluralName: 'viewOnlys',
        hiddenFields: [],
        isPublic: false,
        allowMutations: true,
        fields: [backendField('name', 'String', true)],
        idField: undefined,
      },
    ])

    // findMany should be present
    expect(content).toContain('viewOnlys: [ViewOnly!]! @requireAuth')
    expect(content).toContain(
      'viewOnlys: async (_root: unknown, _args: unknown, context: GqlormContext) => {',
    )
    // findUnique should NOT be present (no id field)
    expect(content).not.toContain('viewOnly(id:')
    expect(content).not.toContain('findUnique')
  })

  it('uses correct TypeScript type for String id fields', () => {
    const content = generateGqlormBackendContent([
      {
        modelName: 'Account',
        camelName: 'account',
        pluralName: 'accounts',
        hiddenFields: [],
        isPublic: false,
        allowMutations: true,
        fields: [
          backendField('id', 'String', true, true),
          backendField('name', 'String', true),
        ],
        idField: backendField('id', 'String', true, true),
      },
    ])

    // SDL: String! for id argument
    expect(content).toContain('account(id: String!): Account @requireAuth')
    // TS: string type for id parameter
    expect(content).toContain('{ id }: { id: string }, context: GqlormContext')
  })

  it('includes defaulted scalar fields in generated create inputs and makes them optional', () => {
    const content = generateGqlormBackendContent([
      {
        modelName: 'Task',
        camelName: 'task',
        pluralName: 'tasks',
        hiddenFields: [],
        isPublic: false,
        allowMutations: true,
        fields: [
          backendField('id', 'Int', true, true),
          backendField('title', 'String', true),
          backendField('userId', 'Int', true),
          backendField('status', 'String', true, false, {
            hasDefaultValue: true,
          }),
          backendField('createdAt', 'DateTime', true, false, {
            hasDefaultValue: true,
          }),
          backendField('updatedAt', 'DateTime', true, false, {
            isUpdatedAt: true,
          }),
        ],
        idField: backendField('id', 'Int', true, true),
      },
    ])

    const createInputStart = content.indexOf('input CreateTaskInput {')
    const createInputEnd = content.indexOf('}', createInputStart)
    const createInputBlock = content.slice(createInputStart, createInputEnd)

    expect(createInputBlock).toContain('title: String!')
    expect(createInputBlock).toContain('status: String')
    expect(createInputBlock).toContain('createdAt: DateTime')
    expect(createInputBlock).not.toContain('status: String!')
    expect(createInputBlock).not.toContain('createdAt: DateTime!')
    expect(createInputBlock).not.toContain('updatedAt: DateTime')
    expect(createInputBlock).not.toContain('id: Int')
    expect(content).toContain(
      'createTask(input: CreateTaskInput!): Task! @requireAuth',
    )
  })

  it('omits auth-owned user fields from generated create and update inputs', () => {
    const content = generateGqlormBackendContent(
      [
        {
          modelName: 'SavedFilter',
          camelName: 'savedFilter',
          pluralName: 'savedFilters',
          hiddenFields: [],
          isPublic: false,
          allowMutations: true,
          fields: [
            backendField('id', 'Int', true, true),
            backendField('name', 'String', true),
            backendField('userId', 'String', true),
            backendField('organizationId', 'Int', true),
          ],
          idField: backendField('id', 'Int', true, true),
        },
      ],
      ORG_SCOPING_CONFIG,
    )

    const createInputStart = content.indexOf('input CreateSavedFilterInput {')
    const createInputEnd = content.indexOf('}', createInputStart)
    const createInputBlock = content.slice(createInputStart, createInputEnd)

    const updateInputStart = content.indexOf('input UpdateSavedFilterInput {')
    const updateInputEnd = content.indexOf('}', updateInputStart)
    const updateInputBlock = content.slice(updateInputStart, updateInputEnd)

    expect(createInputBlock).toContain('name: String!')
    expect(createInputBlock).toContain('organizationId: Int!')
    expect(createInputBlock).not.toContain('userId: String')

    expect(updateInputBlock).toContain('name: String')
    expect(updateInputBlock).toContain('organizationId: Int')
    expect(updateInputBlock).not.toContain('userId: String')
  })

  it('generates content for multiple models', () => {
    const content = generateGqlormBackendContent([
      {
        modelName: 'Todo',
        camelName: 'todo',
        pluralName: 'todos',
        hiddenFields: [],
        isPublic: false,
        allowMutations: true,
        fields: [
          backendField('id', 'Int', true, true),
          backendField('title', 'String', true),
        ],
        idField: backendField('id', 'Int', true, true),
      },
      {
        modelName: 'Tag',
        camelName: 'tag',
        pluralName: 'tags',
        hiddenFields: [],
        isPublic: false,
        allowMutations: true,
        fields: [
          backendField('id', 'Int', true, true),
          backendField('label', 'String', true),
        ],
        idField: backendField('id', 'Int', true, true),
      },
    ])

    // Both types present in SDL
    expect(content).toContain('type Todo {')
    expect(content).toContain('type Tag {')

    // Both entries in GqlormDb interface
    expect(content).toContain('todo: {')
    expect(content).toContain('tag: {')

    // Both query fields present
    expect(content).toContain('todos: [Todo!]! @requireAuth')
    expect(content).toContain('tags: [Tag!]! @requireAuth')

    // Both resolvers present
    expect(content).toContain('db.todo.findMany(')
    expect(content).toContain('db.tag.findMany(')
  })

  it('requires a logged-in user for models without user or org fields', () => {
    const content = generateGqlormBackendContent([
      {
        modelName: 'Item',
        camelName: 'item',
        pluralName: 'items',
        hiddenFields: [],
        isPublic: false,
        allowMutations: true,
        fields: [
          backendField('id', 'Int', true, true),
          backendField('name', 'String', true),
        ],
        idField: backendField('id', 'Int', true, true),
      },
    ])

    expect(content).toContain('items: [Item!]! @requireAuth')
    expect(content).toContain('item(id: Int!): Item @requireAuth')
    expect(content).not.toContain('@skipAuth')
    expect(content).toContain('interface GqlormContext {')
    expect(content).toContain(
      'currentUser: Record<string, unknown> | null | undefined',
    )
    expect(content.match(/throw new AuthenticationError/g)).toHaveLength(2)
  })

  it('does not generate mutations for models without user or org fields', () => {
    const content = generateGqlormBackendContent([
      {
        modelName: 'Item',
        camelName: 'item',
        pluralName: 'items',
        hiddenFields: [],
        isPublic: false,
        allowMutations: true,
        fields: [
          backendField('id', 'Int', true, true),
          backendField('name', 'String', true),
        ],
        idField: backendField('id', 'Int', true, true),
      },
    ])

    // An empty `type Mutation {}` isn't valid GraphQL
    expect(content).not.toContain('Mutation')
    expect(content).not.toMatch(/Input\b/)
    expect(content).not.toMatch(/\b(create|update|delete)\(/)
  })

  it('does not generate mutations for models that have not opted in', () => {
    const content = generateGqlormBackendContent([
      {
        modelName: 'UserRole',
        camelName: 'userRole',
        pluralName: 'userRoles',
        hiddenFields: [],
        isPublic: false,
        allowMutations: false,
        fields: [
          backendField('id', 'Int', true, true),
          backendField('name', 'String', true),
          backendField('userId', 'Int', true),
        ],
        idField: backendField('id', 'Int', true, true),
      },
    ])

    expect(content).toContain('userRoles: [UserRole!]! @requireAuth')
    expect(content).toContain("where['userId'] = currentUserId")
    expect(content).not.toContain('Mutation')
    expect(content).not.toMatch(/Input\b/)
    expect(content).not.toMatch(/\b(create|update|delete)\(/)
  })

  it('makes only the queries public for models marked as public', () => {
    const content = generateGqlormBackendContent([
      {
        modelName: 'Item',
        camelName: 'item',
        pluralName: 'items',
        hiddenFields: [],
        isPublic: true,
        allowMutations: true,
        fields: [
          backendField('id', 'Int', true, true),
          backendField('userId', 'Int', true),
          backendField('title', 'String', true),
        ],
        idField: backendField('id', 'Int', true, true),
      },
    ])

    expect(content).toContain('items: [Item!]! @skipAuth')
    expect(content).toContain('item(id: Int!): Item @skipAuth')
    expect(content).toContain(
      'createItem(input: CreateItemInput!): Item! @requireAuth',
    )
    expect(content).toContain(
      'updateItem(id: Int!, input: UpdateItemInput!): Item! @requireAuth',
    )
    expect(content).toContain('deleteItem(id: Int!): Item! @requireAuth')
  })

  it('scopes by hidden user and org fields without exposing them', () => {
    const content = generateGqlormBackendContent(
      [
        {
          modelName: 'Item',
          camelName: 'item',
          pluralName: 'items',
          hiddenFields: [
            backendField('organizationId', 'Int', true),
            backendField('internalNote', 'String', true),
          ],
          isPublic: false,
          allowMutations: true,
          fields: [
            backendField('id', 'Int', true, true),
            backendField('title', 'String', true),
          ],
          idField: backendField('id', 'Int', true, true),
        },
      ],
      ORG_SCOPING_CONFIG,
    )

    expect(content).toContain(
      "where['organizationId'] = { in: organizationIds }",
    )
    expect(content).toContain(
      'select: { id: true, title: true, organizationId: true }',
    )
    // Not part of the GraphQL schema
    expect(content).not.toMatch(/organizationId: Int/)
    expect(content).not.toContain('internalNote')
    // The client can't say which organization to create a record in
    expect(content).not.toContain('createItem')
    expect(content).toContain('updateItem(')
  })

  it('generates nothing for org models when the membership model is missing', () => {
    const content = generateGqlormBackendContent([
      {
        modelName: 'Project',
        camelName: 'project',
        pluralName: 'projects',
        hiddenFields: [],
        isPublic: false,
        allowMutations: true,
        fields: [
          backendField('id', 'Int', true, true),
          backendField('organizationId', 'Int', true),
        ],
        idField: backendField('id', 'Int', true, true),
      },
    ])

    expect(content).toBe('')
  })

  it('includes auth check in resolvers for models with user field', () => {
    const content = generateGqlormBackendContent([
      {
        modelName: 'Post',
        camelName: 'post',
        pluralName: 'posts',
        hiddenFields: [],
        isPublic: false,
        allowMutations: true,
        fields: [
          backendField('id', 'Int', true, true),
          backendField('userId', 'String', true),
        ],
        idField: backendField('id', 'Int', true, true),
      },
    ])

    // Auth error classes must be imported when a model needs auth
    expect(content).toContain(
      "import { AuthenticationError, ForbiddenError } from '@cedarjs/graphql-server'",
    )
    // Both resolvers have at least one auth check each
    const authCheckCount = (
      content.match(/throw new AuthenticationError/g) ?? []
    ).length
    expect(authCheckCount).toBeGreaterThanOrEqual(2)
    // Resolvers use context (used) for auth-gated models
    expect(content).toContain('context: GqlormContext')
  })

  it('does not org-scope the Membership model against itself (no N+1)', () => {
    // When the Membership model is gqlorm-visible it has both userId and
    // organizationId. Without the isMembershipModel guard the generated
    // memberships resolver would call db.membership.findMany to look up org
    // IDs, then call db.membership.findMany again for the actual data — a
    // self-referential N+1. The resolver should only apply user-scoping.
    const config: GqlormBackendConfig = {
      membershipModel: 'Membership',
      membershipModelCamel: 'membership',
      membershipUserField: 'userId',
      membershipOrganizationField: 'organizationId',
      membershipModelExists: true,
    }

    const content = generateGqlormBackendContent(
      [
        {
          modelName: 'Membership',
          camelName: 'membership',
          pluralName: 'memberships',
          hiddenFields: [],
          isPublic: false,
          allowMutations: true,
          fields: [
            backendField('id', 'Int', true, true),
            backendField('userId', 'String', true),
            backendField('organizationId', 'String', true),
          ],
          idField: backendField('id', 'Int', true, true),
        },
      ],
      config,
    )

    // User scoping IS applied (scope by userId)
    expect(content).toContain("where['userId'] = currentUserId")

    // Org-scoping lookup must NOT be emitted for the membership resolver
    // itself — that would be a self-referential N+1.
    expect(content).not.toContain(
      "// Scope to the current user's organizations",
    )
    // The scoping pre-fetch is emitted as `const memberships = await db.<model>.findMany`.
    // The resolver's own query uses `return db.<model>.findMany`, which IS
    // expected. Only the prefetch form must be absent.
    expect(content).not.toContain(
      `const memberships = await db.${config.membershipModelCamel}.findMany(`,
    )

    // Auth is still required (userId is present)
    expect(content).toContain('memberships: [Membership!]! @requireAuth')
    expect(content).toContain(
      'throw new AuthenticationError("You don\'t have permission to do that.")',
    )

    // Joining an organization and changing roles is up to the app
    expect(content).not.toContain('Mutation')
  })

  it('scopes findMany to current user when model has userId field', () => {
    const content = generateGqlormBackendContent([
      {
        modelName: 'Post',
        camelName: 'post',
        pluralName: 'posts',
        hiddenFields: [],
        isPublic: false,
        allowMutations: true,
        fields: [
          backendField('id', 'Int', true, true),
          backendField('title', 'String', true),
          backendField('userId', 'String', true),
        ],
        idField: backendField('id', 'Int', true, true),
      },
    ])

    // findMany scopes by userId
    expect(content).toContain("const currentUserId = context.currentUser['id']")
    expect(content).toContain(
      'if (currentUserId === undefined || currentUserId === null) {',
    )
    expect(content).toContain("where['userId'] = currentUserId")
    expect(content).toContain('return db.post.findMany({')
    expect(content).toContain('          where,')

    // findUnique checks ownership
    expect(content).toContain('record.userId !== currentUserId')
    expect(content).toContain(
      "throw new ForbiddenError('Not authorized to access this resource')",
    )
  })

  it('does not add user scoping when model has no userId field', () => {
    const content = generateGqlormBackendContent([
      {
        modelName: 'Tag',
        camelName: 'tag',
        pluralName: 'tags',
        hiddenFields: [],
        isPublic: false,
        allowMutations: true,
        fields: [
          backendField('id', 'Int', true, true),
          backendField('label', 'String', true),
        ],
        idField: backendField('id', 'Int', true, true),
      },
    ])

    expect(content).not.toContain("where['userId']")
    expect(content).not.toContain('where,')
  })

  it('scopes findMany to user organizations when model has organizationId and membership model exists', () => {
    const config: GqlormBackendConfig = {
      membershipModel: 'Membership',
      membershipModelCamel: 'membership',
      membershipUserField: 'userId',
      membershipOrganizationField: 'organizationId',
      membershipModelExists: true,
    }

    const content = generateGqlormBackendContent(
      [
        {
          modelName: 'Post',
          camelName: 'post',
          pluralName: 'posts',
          hiddenFields: [],
          isPublic: false,
          allowMutations: true,
          fields: [
            backendField('id', 'Int', true, true),
            backendField('organizationId', 'String', true),
          ],
          idField: backendField('id', 'Int', true, true),
        },
      ],
      config,
    )

    // findMany org scoping
    expect(content).toContain('db.membership.findMany(')
    expect(content).toContain('{ userId: currentUserId }')
    expect(content).toContain('select: { organizationId: true }')
    expect(content).toContain('memberships.map((m) => m.organizationId)')
    expect(content).toContain(
      "where['organizationId'] = { in: organizationIds }",
    )

    // membership model in GqlormDb interface
    expect(content).toContain('membership: {')
    expect(content).toContain('findFirst(args: {')
  })

  it('does not add org scoping when membershipModelExists is false', () => {
    const config: GqlormBackendConfig = {
      membershipModel: 'Membership',
      membershipModelCamel: 'membership',
      membershipUserField: 'userId',
      membershipOrganizationField: 'organizationId',
      membershipModelExists: false,
    }

    const content = generateGqlormBackendContent(
      [
        {
          modelName: 'Post',
          camelName: 'post',
          pluralName: 'posts',
          hiddenFields: [],
          isPublic: false,
          allowMutations: true,
          fields: [
            backendField('id', 'Int', true, true),
            backendField('organizationId', 'String', true),
          ],
          idField: backendField('id', 'Int', true, true),
        },
      ],
      config,
    )

    expect(content).not.toContain('db.membership.findMany(')
    expect(content).not.toContain('organizationIds')
    expect(content).not.toContain('findFirst')
  })

  it('adds membership check in findUnique when model has organizationId and membership model exists', () => {
    const config: GqlormBackendConfig = {
      membershipModel: 'Membership',
      membershipModelCamel: 'membership',
      membershipUserField: 'userId',
      membershipOrganizationField: 'organizationId',
      membershipModelExists: true,
    }

    const content = generateGqlormBackendContent(
      [
        {
          modelName: 'Post',
          camelName: 'post',
          pluralName: 'posts',
          hiddenFields: [],
          isPublic: false,
          allowMutations: true,
          fields: [
            backendField('id', 'Int', true, true),
            backendField('organizationId', 'String', true),
          ],
          idField: backendField('id', 'Int', true, true),
        },
      ],
      config,
    )

    expect(content).toContain('db.membership.findFirst(')
    expect(content).toContain('record.organizationId')
    // Two ForbiddenError throws: one for membership check
    expect(content).toContain(
      "throw new ForbiddenError('Not authorized to access this resource')",
    )
  })

  it('checks both source and destination org membership in org-scoped update resolvers', () => {
    const config: GqlormBackendConfig = {
      membershipModel: 'Membership',
      membershipModelCamel: 'membership',
      membershipUserField: 'userId',
      membershipOrganizationField: 'organizationId',
      membershipModelExists: true,
    }

    const content = generateGqlormBackendContent(
      [
        {
          modelName: 'Resource',
          camelName: 'resource',
          pluralName: 'resources',
          hiddenFields: [],
          isPublic: false,
          allowMutations: true,
          fields: [
            backendField('id', 'Int', true, true),
            backendField('organizationId', 'Int', true),
          ],
          idField: backendField('id', 'Int', true, true),
        },
      ],
      config,
    )

    expect(content).toContain(
      'const currentOrganizationId = existingRecord.organizationId',
    )
    expect(content).toContain(
      'const currentOrganizationMembership = await db.membership.findFirst(',
    )
    expect(content).toContain('organizationId: currentOrganizationId')
    expect(content).toContain(
      'const requestedOrganizationMembership = await db.membership.findFirst(',
    )
    expect(content).toContain('organizationId: requestedOrganizationId')
  })

  it('uses a copied data object in update resolvers instead of mutating input directly', () => {
    const content = generateGqlormBackendContent([
      {
        modelName: 'Post',
        camelName: 'post',
        pluralName: 'posts',
        hiddenFields: [],
        isPublic: false,
        allowMutations: true,
        fields: [
          backendField('id', 'Int', true, true),
          backendField('title', 'String', true),
          backendField('userId', 'String', true),
        ],
        idField: backendField('id', 'Int', true, true),
      },
    ])

    const updateResolverStart = content.indexOf('updatePost: async')
    const deleteResolverStart = content.indexOf('deletePost: async')
    const updateResolverBlock = content.slice(
      updateResolverStart,
      deleteResolverStart,
    )
    const dataDeclarationIndex = updateResolverBlock.indexOf(
      'const data: Record<string, unknown> = { ...input }',
    )
    const deleteUserIdIndex = updateResolverBlock.indexOf(
      "delete data['userId']",
    )

    expect(updateResolverBlock).toContain(
      'const data: Record<string, unknown> = { ...input }',
    )
    expect(updateResolverBlock).toContain("delete data['userId']")
    expect(updateResolverBlock).toContain('data,')
    expect(updateResolverBlock).not.toContain("delete input['userId']")
    expect(updateResolverBlock).not.toContain('data: input')
    expect(dataDeclarationIndex).toBeGreaterThanOrEqual(0)
    expect(deleteUserIdIndex).toBeGreaterThan(dataDeclarationIndex)
    expect(
      updateResolverBlock.match(
        /const data: Record<string, unknown> = \{ \.\.\.input \}/g,
      ),
    ).toHaveLength(1)
  })

  it('checks for existing records before delete', () => {
    const content = generateGqlormBackendContent([
      {
        modelName: 'Tag',
        camelName: 'tag',
        pluralName: 'tags',
        hiddenFields: [],
        isPublic: false,
        allowMutations: true,
        fields: [
          backendField('id', 'Int', true, true),
          backendField('label', 'String', true),
          backendField('userId', 'Int', true),
        ],
        idField: backendField('id', 'Int', true, true),
      },
    ])

    expect(content).toContain('const existingRecord = await db.tag.findUnique(')
    expect(content).toContain(
      "throw new ForbiddenError('Not authorized to access this resource')",
    )
    expect(content).toContain('return db.tag.delete({')
  })

  it('checks for existing records before update', () => {
    const content = generateGqlormBackendContent([
      {
        modelName: 'Tag',
        camelName: 'tag',
        pluralName: 'tags',
        hiddenFields: [],
        isPublic: false,
        allowMutations: true,
        fields: [
          backendField('id', 'Int', true, true),
          backendField('label', 'String', true),
          backendField('userId', 'Int', true),
        ],
        idField: backendField('id', 'Int', true, true),
      },
    ])

    const updateResolverStart = content.indexOf('updateTag: async')
    const deleteResolverStart = content.indexOf('deleteTag: async')
    const updateResolverBlock = content.slice(
      updateResolverStart,
      deleteResolverStart,
    )

    expect(updateResolverBlock).toContain(
      'const existingRecord = await db.tag.findUnique(',
    )
    expect(updateResolverBlock).toContain(
      "throw new ForbiddenError('Not authorized to access this resource')",
    )
    expect(updateResolverBlock).toContain(
      'const data: Record<string, unknown> = { ...input }',
    )
    expect(updateResolverBlock).toContain('return db.tag.update({')
  })

  it('does not emit create/update input types for models without an id field', () => {
    const content = generateGqlormBackendContent([
      {
        modelName: 'ViewOnly',
        camelName: 'viewOnly',
        pluralName: 'viewOnlys',
        hiddenFields: [],
        isPublic: false,
        allowMutations: true,
        fields: [backendField('name', 'String', true)],
        idField: undefined,
      },
    ])

    expect(content).toContain('type ViewOnly {')
    expect(content).not.toContain('input CreateViewOnlyInput {')
    expect(content).not.toContain('input UpdateViewOnlyInput {')
    expect(content).not.toContain('createViewOnly(')
    expect(content).not.toContain('updateViewOnly(')
    expect(content).not.toContain('deleteViewOnly(')
  })

  it('does not emit extra trailing blank lines when the final model has no id field', () => {
    const content = generateGqlormBackendContent([
      {
        modelName: 'Todo',
        camelName: 'todo',
        pluralName: 'todos',
        hiddenFields: [],
        isPublic: false,
        allowMutations: true,
        fields: [
          backendField('id', 'Int', true, true),
          backendField('title', 'String', true),
          backendField('userId', 'Int', true),
        ],
        idField: backendField('id', 'Int', true, true),
      },
      {
        modelName: 'ViewOnly',
        camelName: 'viewOnly',
        pluralName: 'viewOnlys',
        hiddenFields: [],
        isPublic: false,
        allowMutations: true,
        fields: [backendField('name', 'String', true)],
        idField: undefined,
      },
    ])

    expect(content).toContain('deleteTodo(id: Int!): Todo! @requireAuth')
    expect(content).not.toContain('\n\n\n    },')
  })

  it('uses custom membership field names from config', () => {
    const config: GqlormBackendConfig = {
      membershipModel: 'OrgMember',
      membershipModelCamel: 'orgMember',
      membershipUserField: 'memberId',
      membershipOrganizationField: 'orgId',
      membershipModelExists: true,
    }

    const content = generateGqlormBackendContent(
      [
        {
          modelName: 'Resource',
          camelName: 'resource',
          pluralName: 'resources',
          hiddenFields: [],
          isPublic: false,
          allowMutations: true,
          fields: [
            backendField('id', 'Int', true, true),
            backendField('memberId', 'String', true),
            backendField('orgId', 'String', true),
          ],
          idField: backendField('id', 'Int', true, true),
        },
      ],
      config,
    )

    // Uses custom field names
    expect(content).toContain("where['memberId'] = currentUserId")
    expect(content).toContain('db.orgMember.findMany(')
    expect(content).toContain('select: { orgId: true }')
    expect(content).toContain("where['orgId'] = { in: organizationIds }")
    expect(content).toContain('orgMember: {')
  })
})

describe('getAccessWarnings', () => {
  const models = buildBackendModelInfo(
    makeDmmf([
      makeModel('Tag', [makeField('id')]),
      makeModel('News', [makeField('id')], '@gqlorm public'),
      makeModel('Note', [makeField('id'), makeField('userId')]),
      makeModel('Project', [makeField('id'), makeField('organizationId')]),
      makeModel('Membership', [
        makeField('id'),
        makeField('userId'),
        makeField('organizationId'),
      ]),
    ]),
  )

  it('names the models that every logged-in user can read', () => {
    const warnings = getAccessWarnings(models, ORG_SCOPING_CONFIG)

    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain(
      'These models have no `userId` or `organizationId` field: Tag.',
    )
    expect(warnings[0]).toContain('SDL file')
    expect(warnings[0]).toContain('/// @gqlorm hide')
    expect(warnings[0]).toContain('/// @gqlorm public')
  })

  it('names the models that need a membership model', () => {
    const warnings = getAccessWarnings(models, {
      ...ORG_SCOPING_CONFIG,
      membershipModel: 'Member',
      membershipModelCamel: 'member',
      membershipModelExists: false,
    })

    expect(warnings).toHaveLength(2)
    expect(warnings[1]).toContain(
      'No queries are generated for these models: Project.',
    )
    expect(warnings[1]).toContain('`Member` model')
  })

  it('names the models that asked for mutations but can not have them', () => {
    const id = makeField('id', 'scalar', undefined, { isId: true })
    const optedIn = buildBackendModelInfo(
      makeDmmf([
        makeModel('Note', [id, makeField('userId')], '@gqlorm mutations'),
        makeModel('News', [id], '@gqlorm public\n@gqlorm mutations'),
        makeModel(
          'Membership',
          [id, makeField('userId'), makeField('organizationId')],
          '@gqlorm mutations',
        ),
      ]),
    )

    const warnings = getAccessWarnings(optedIn, ORG_SCOPING_CONFIG)

    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain(
      '`/// @gqlorm mutations` has no effect on these models: News, Membership.',
    )
  })
})

// ---------------------------------------------------------------------------
// Integration tests — generateGqlormArtifacts (uses test-project-live fixture)
// ---------------------------------------------------------------------------
//
// We mock `getPrismaSchemas` to read the schema file directly, bypassing the
// project's prisma.config.cjs (which requires env vars that may not be set in
// unit-test environments). All other behaviour — DMMF parsing, visibility
// rules, file writing — is exercised for real.
// ---------------------------------------------------------------------------

const FIXTURE_PATH = path.resolve(
  __dirname,
  '../../../../__fixtures__/test-project-live',
)

const FIXTURE_SCHEMA_PATH = path.join(
  FIXTURE_PATH,
  'api',
  'db',
  'schema.prisma',
)

vi.mock('@cedarjs/project-config', async (importOriginal) => {
  const original = await importOriginal<typeof ProjectConfig>()

  return {
    ...original,
    getPrismaSchemas: async () => {
      const content = fs.readFileSync(FIXTURE_SCHEMA_PATH, 'utf-8')
      return {
        schemas: [[FIXTURE_SCHEMA_PATH, content]] as [string, string][],
        schemaRootDir: path.dirname(FIXTURE_SCHEMA_PATH),
      }
    },
  }
})

describe('generateGqlormArtifacts - integration', () => {
  let schemaOutputPath: string
  let webTypesOutputPath: string
  let backendOutputPath: string

  beforeAll(async () => {
    process.env.CEDAR_CWD = FIXTURE_PATH
    schemaOutputPath = path.join(
      getPaths().generated.base,
      'gqlorm-schema.json',
    )
    webTypesOutputPath = path.join(
      getPaths().generated.base,
      'types',
      'includes',
      'web-gqlorm-models.d.ts',
    )
    backendOutputPath = path.join(
      getPaths().generated.base,
      'gqlorm',
      'backend.ts',
    )

    vi.spyOn(console, 'warn').mockImplementation(() => {})

    const { files, errors } = await generateGqlormArtifacts()

    expect(errors).toEqual([])
    // Should produce: gqlorm-schema.json + web-gqlorm-models.d.ts + backend.ts
    expect(files.length).toEqual(3)
    expect(files).toContain(schemaOutputPath)
    expect(files).toContain(webTypesOutputPath)
    expect(files).toContain(backendOutputPath)

    vi.mocked(console).warn.mockClear()
  })

  afterAll(() => {
    vi.mocked(console).warn.mockRestore()

    if (fs.existsSync(schemaOutputPath)) {
      fs.unlinkSync(schemaOutputPath)
    }

    if (fs.existsSync(webTypesOutputPath)) {
      fs.unlinkSync(webTypesOutputPath)
    }

    if (fs.existsSync(backendOutputPath)) {
      fs.unlinkSync(backendOutputPath)
    }

    delete process.env.CEDAR_CWD
  })

  afterEach(() => {
    vi.mocked(console).warn.mockClear()
  })

  it('writes gqlorm-schema.json to the generated base dir and returns the path', async () => {
    expect(fs.existsSync(schemaOutputPath)).toBe(true)

    const raw = fs.readFileSync(schemaOutputPath, 'utf-8')
    expect(() => JSON.parse(raw)).not.toThrow()
  })

  it('post fields include only scalar/enum fields and exclude the author relation', () => {
    const schema = JSON.parse(fs.readFileSync(schemaOutputPath, 'utf-8'))

    expect(schema.post).toEqual([
      'id',
      'title',
      'body',
      'authorId',
      'createdAt',
    ])
  })

  it('user sensitive fields are excluded from the schema', () => {
    const schema = JSON.parse(fs.readFileSync(schemaOutputPath, 'utf-8'))

    expect(schema.user).not.toContain('hashedPassword')
    expect(schema.user).not.toContain('salt')
    expect(schema.user).not.toContain('resetToken')
    expect(schema.user).not.toContain('resetTokenExpiresAt')
  })

  it('user non-sensitive fields are present in the schema', () => {
    const schema = JSON.parse(fs.readFileSync(schemaOutputPath, 'utf-8'))

    expect(schema.user).toContain('id')
    expect(schema.user).toContain('email')
    expect(schema.user).toContain('fullName')
  })

  it('contact fields are complete and correct', () => {
    const schema = JSON.parse(fs.readFileSync(schemaOutputPath, 'utf-8'))

    expect(schema.contact).toEqual([
      'id',
      'name',
      'email',
      'message',
      'createdAt',
    ])
  })

  it('todo fields are present in the schema', () => {
    const schema = JSON.parse(fs.readFileSync(schemaOutputPath, 'utf-8'))

    expect(schema.todo).toEqual(['id', 'title', 'body', 'done', 'createdAt'])
  })

  it('emits console.warn for each sensitive field found in the User model', async () => {
    await generateGqlormArtifacts()

    // hashedPassword (password), salt (salt), resetToken (token),
    // resetTokenExpiresAt (token) — four sensitive fields in the User model.
    // The fifth warning is about UserExample, which has no owner.
    expect(vi.mocked(console).warn).toHaveBeenCalledTimes(5)
  })

  it('writes web-gqlorm-models.d.ts to .cedar/types/includes/ and returns the path', () => {
    expect(fs.existsSync(webTypesOutputPath)).toBe(true)
  })

  it('generated web-gqlorm-models.d.ts contains scalar interfaces and model augmentation', () => {
    const content = fs.readFileSync(webTypesOutputPath, 'utf-8')

    expect(content).toContain('declare namespace GqlormScalar {')
    expect(content).toContain('interface Post {')
    expect(content).toContain('id: number')
    expect(content).toContain('title: string')
    expect(content).toContain('createdAt: string')
    expect(content).toContain('interface User {')
    expect(content).toContain('email: string')
    expect(content).toContain('fullName: string')
    expect(content).toContain('roles: string | null')
    expect(content).toContain("declare module '@cedarjs/gqlorm/types/orm' {")
    expect(content).toContain('post: GqlormScalar.Post')
    expect(content).toContain('user: GqlormScalar.User')
    expect(content).toContain('contact: GqlormScalar.Contact')
    expect(content).toContain('todo: GqlormScalar.Todo')
  })

  it('generated web-gqlorm-models.d.ts omits sensitive user fields', () => {
    const content = fs.readFileSync(webTypesOutputPath, 'utf-8')

    expect(content).not.toContain('hashedPassword')
    expect(content).not.toContain('salt')
    expect(content).not.toContain('resetToken')
    expect(content).not.toContain('resetTokenExpiresAt')
  })

  it('writes backend.ts to .cedar/gqlorm/ and returns the path', () => {
    expect(fs.existsSync(backendOutputPath)).toBe(true)
  })

  it('generated backend.ts contains Todo type (no manual SDL exists for Todo)', () => {
    const content = fs.readFileSync(backendOutputPath, 'utf-8')

    expect(content).toContain('type Todo {')
    expect(content).toContain('todos: [Todo!]! @skipAuth')
    expect(content).toContain('todo(id: Int!): Todo @skipAuth')
    expect(content).toContain('db.todo.findMany(')
  })

  it('generated backend.ts contains UserExample type (no manual SDL exists for UserExample)', () => {
    const content = fs.readFileSync(backendOutputPath, 'utf-8')

    expect(content).toContain('type UserExample {')
    expect(content).toContain('userExamples: [UserExample!]! @requireAuth')
  })

  it('generated backend.ts does NOT contain Post type (manual SDL exists)', () => {
    const content = fs.readFileSync(backendOutputPath, 'utf-8')

    expect(content).not.toContain('type Post {')
    expect(content).not.toContain('posts: [Post!]!')
  })

  it('generated backend.ts does NOT contain User type (manual SDL exists)', () => {
    const content = fs.readFileSync(backendOutputPath, 'utf-8')

    expect(content).not.toContain('type User {')
  })

  it('generated backend.ts does NOT contain Contact type (manual SDL exists)', () => {
    const content = fs.readFileSync(backendOutputPath, 'utf-8')

    expect(content).not.toContain('type Contact {')
  })

  it('generated backend.ts has the auto-generated header comment', () => {
    const content = fs.readFileSync(backendOutputPath, 'utf-8')

    expect(content).toContain('auto-generated by Cedar gqlorm')
    expect(content).toContain('Do not edit')
  })

  it('generated backend.ts exports createGqlormResolvers factory function', () => {
    const content = fs.readFileSync(backendOutputPath, 'utf-8')

    expect(content).toContain(
      'export function createGqlormResolvers(db: GqlormDb)',
    )
  })

  it('generated backend.ts does NOT import from src/lib/db or @prisma/client', () => {
    const content = fs.readFileSync(backendOutputPath, 'utf-8')

    // The generated file contains comments mentioning src/lib/db and
    // @prisma/client but must not contain actual import statements for them
    expect(content).not.toMatch(/^import .* from 'src\/lib\/db'/m)
    expect(content).not.toMatch(/^import .* from '@prisma\/client'/m)
  })

  it('generated backend.ts contains the GqlormDb interface', () => {
    const content = fs.readFileSync(backendOutputPath, 'utf-8')

    expect(content).toContain('interface GqlormDb {')
  })
})

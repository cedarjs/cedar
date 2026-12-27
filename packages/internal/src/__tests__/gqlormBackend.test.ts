// Runs the generated gqlorm backend in a real GraphQL server, with an in-memory
// database. gqlormSchema.test.ts covers what the generated code looks like.

import fs from 'node:fs'
import path from 'node:path'

import prismaInternals from '@prisma/internals'
import gql from 'graphql-tag'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createLogger } from '@cedarjs/api/logger'
import {
  createGraphQLServer,
  createValidatorDirective,
} from '@cedarjs/graphql-server'

import {
  buildBackendModelInfo,
  generateGqlormBackendContent,
} from '../generate/gqlormSchema.js'

type Row = Record<string, unknown>
interface FindArgs {
  where?: Record<string, unknown>
}

const MEMBERSHIP_MODEL = `
  /// @gqlorm mutations
  model Membership {
    id             Int    @id @default(autoincrement())
    userId         Int
    organizationId Int
    role           String
  }
`

const MODELS = `
  /// @gqlorm mutations
  model Organization {
    id   Int    @id @default(autoincrement())
    name String
  }

  /// @gqlorm mutations
  model Project {
    id             Int    @id @default(autoincrement())
    organizationId Int
    title          String
  }

  /// @gqlorm mutations
  model Invoice {
    id             Int    @id @default(autoincrement())
    /// @gqlorm hide
    organizationId Int
    amount         Int
  }

  /// @gqlorm mutations
  model Note {
    id     Int    @id @default(autoincrement())
    userId Int
    text   String
  }

  /// @gqlorm mutations
  model Bookmark {
    id        Int      @id @default(autoincrement())
    userId    Int
    updatedAt DateTime @updatedAt
  }

  /// @gqlorm public
  /// @gqlorm mutations
  model Announcement {
    id     Int    @id @default(autoincrement())
    userId Int
    text   String
  }

  model UserRole {
    id     Int    @id @default(autoincrement())
    userId Int
    name   String
  }

  model OAuth {
    id             Int    @id @default(autoincrement())
    userId         Int
    provider       String
    providerUserId String
  }

  model BackgroundJob {
    id      Int    @id @default(autoincrement())
    handler String
  }
`

const ALICE = 1
const BOB = 2

let tables: Record<string, Row[]>

function matches(row: Row, where: Record<string, unknown> = {}) {
  return Object.entries(where).every(([key, condition]) => {
    if (typeof condition === 'object' && condition && 'in' in condition) {
      return Array.isArray(condition.in) && condition.in.includes(row[key])
    }

    return row[key] === condition
  })
}

function makeTable(name: string) {
  const find = ({ where }: FindArgs) =>
    tables[name].filter((row) => matches(row, where))

  return {
    findMany: async (args: FindArgs) => find(args),
    findFirst: async (args: FindArgs) => find(args)[0] ?? null,
    findUnique: async (args: FindArgs) => find(args)[0] ?? null,
    create: async ({ data }: { data: Row }) => {
      const row = { id: 100, ...data }
      tables[name].push(row)
      return row
    },
    update: async ({ data, ...args }: FindArgs & { data: Row }) =>
      Object.assign(find(args)[0], data),
    delete: async (args: FindArgs) => {
      const [row] = find(args)
      tables[name] = tables[name].filter((r) => r !== row)
      return row
    },
  }
}

const db = Object.fromEntries(
  [
    'organization',
    'membership',
    'project',
    'invoice',
    'note',
    'bookmark',
    'announcement',
    'userRole',
    'oAuth',
    'backgroundJob',
  ].map((name) => [name, makeTable(name)]),
)

let tmpDir: string

async function createServer(name: string, datamodel: string) {
  const dmmf = await prismaInternals.getDMMF({
    datamodel: `datasource db {\n  provider = "postgresql"\n}\n${datamodel}`,
  })
  const content = generateGqlormBackendContent(buildBackendModelInfo(dmmf), {
    membershipModel: 'Membership',
    membershipModelCamel: 'membership',
    membershipUserField: 'userId',
    membershipOrganizationField: 'organizationId',
    membershipModelExists: dmmf.datamodel.models.some(
      (model) => model.name === 'Membership',
    ),
  })
  const backendPath = path.join(tmpDir, `${name}.ts`)
  fs.writeFileSync(backendPath, content)
  const { schema, createGqlormResolvers } = await import(backendPath)

  const { yoga, buildRequestContext } = await createGraphQLServer({
    loggerConfig: {
      logger: createLogger({ options: { level: 'silent' } }),
      options: {},
    },
    sdls: { gqlorm: { schema, resolvers: createGqlormResolvers(db) } },
    services: {},
    directives: {
      // Apps where auth isn't set up have a `requireAuth` that lets everyone
      // through. The generated resolvers have to be safe on their own.
      requireAuth: {
        default: createValidatorDirective(
          gql`
            directive @requireAuth(roles: [String]) on FIELD_DEFINITION
          `,
          () => {},
        ),
      },
      skipAuth: {
        default: createValidatorDirective(
          gql`
            directive @skipAuth on FIELD_DEFINITION
          `,
          () => {},
        ),
      },
    },
    authDecoder: async (token) => ({ id: Number(token) }),
    getCurrentUser: async (decoded) => decoded,
  })

  return async (query: string, userId?: number) => {
    const request = new Request('http://localhost/graphql', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(userId && {
          'auth-provider': 'test',
          authorization: `Bearer ${userId}`,
        }),
      },
      body: JSON.stringify({ query }),
    })
    const response = await yoga.handle(request, {
      request,
      cedarContext: await buildRequestContext(request),
    })
    const { data, errors } = await response.json()

    return { data, error: errors?.[0]?.message }
  }
}

const NOT_LOGGED_IN = "You don't have permission to do that."
const NOT_AUTHORIZED = 'Not authorized to access this resource'
const NO_SUCH_FIELD = /Cannot query field/

beforeAll(() => {
  // Inside the package, so that the generated imports can be resolved
  tmpDir = fs.mkdtempSync(path.join(__dirname, '.gqlorm-backend-'))
})

afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

beforeEach(() => {
  tables = {
    organization: [{ id: 10, name: 'Acme' }],
    membership: [
      { id: 1, userId: ALICE, organizationId: 10, role: 'member' },
      { id: 2, userId: BOB, organizationId: 20, role: 'member' },
    ],
    project: [{ id: 1, organizationId: 10, title: 'Rocket' }],
    invoice: [{ id: 1, organizationId: 10, amount: 500 }],
    note: [{ id: 1, userId: ALICE, text: 'Hello' }],
    bookmark: [{ id: 1, userId: ALICE, updatedAt: new Date(0) }],
    announcement: [{ id: 1, userId: ALICE, text: 'Launch day' }],
    userRole: [{ id: 1, userId: ALICE, name: 'editor' }],
    oAuth: [
      { id: 1, userId: ALICE, provider: 'google', providerUserId: 'alice' },
    ],
    backgroundJob: [{ id: 1, handler: '{}' }],
  }
})

describe('generated gqlorm backend', () => {
  let send: Awaited<ReturnType<typeof createServer>>

  beforeAll(async () => {
    send = await createServer('with-membership', MODELS + MEMBERSHIP_MODEL)
  })

  it.each([
    '{ organizations { name } }',
    '{ organization(id: 10) { name } }',
    '{ projects { title } }',
    '{ project(id: 1) { title } }',
    '{ invoices { amount } }',
    '{ invoice(id: 1) { amount } }',
    '{ notes { text } }',
    '{ note(id: 1) { text } }',
    '{ memberships { role } }',
    '{ membership(id: 1) { role } }',
    'mutation { createProject(input: { organizationId: 10, title: "x" }) { id } }',
    'mutation { updateProject(id: 1, input: { title: "x" }) { id } }',
    'mutation { deleteProject(id: 1) { id } }',
    'mutation { updateInvoice(id: 1, input: { amount: 1 }) { id } }',
    'mutation { deleteInvoice(id: 1) { id } }',
    'mutation { createNote(input: { text: "x" }) { id } }',
    'mutation { updateNote(id: 1, input: { text: "x" }) { id } }',
    'mutation { deleteNote(id: 1) { id } }',
  ])('rejects logged out users: %s', async (query) => {
    const before = structuredClone(tables)

    expect((await send(query)).error).toBe(NOT_LOGGED_IN)
    expect(tables).toEqual(before)
  })

  it('lets owners and members read and change their records', async () => {
    expect((await send('{ projects { title } }', ALICE)).data).toEqual({
      projects: [{ title: 'Rocket' }],
    })
    expect((await send('{ invoice(id: 1) { amount } }', ALICE)).data).toEqual({
      invoice: { amount: 500 },
    })
    expect(
      (
        await send(
          'mutation { updateNote(id: 1, input: { text: "Hi" }) { text } }',
          ALICE,
        )
      ).data,
    ).toEqual({ updateNote: { text: 'Hi' } })
    expect(
      (await send('mutation { deleteProject(id: 1) { id } }', ALICE)).data,
    ).toEqual({ deleteProject: { id: 1 } })
  })

  it.each([
    '{ project(id: 1) { title } }',
    '{ invoice(id: 1) { amount } }',
    '{ note(id: 1) { text } }',
    '{ membership(id: 1) { role } }',
    'mutation { createProject(input: { organizationId: 10, title: "x" }) { id } }',
    'mutation { deleteProject(id: 1) { id } }',
    'mutation { updateInvoice(id: 1, input: { amount: 1 }) { id } }',
    'mutation { deleteNote(id: 1) { id } }',
  ])('rejects other users: %s', async (query) => {
    const before = structuredClone(tables)

    expect((await send(query, BOB)).error).toBe(NOT_AUTHORIZED)
    expect(tables).toEqual(before)
  })

  it('lets users read their own records in models without mutations', async () => {
    const query = '{ userRoles { name } }'

    expect((await send(query)).error).toBe(NOT_LOGGED_IN)
    expect((await send(query, ALICE)).data).toEqual({
      userRoles: [{ name: 'editor' }],
    })
    expect((await send(query, BOB)).data).toEqual({ userRoles: [] })
  })

  it('leaves out records of other users and organizations from lists', async () => {
    const { data } = await send(
      '{ projects { id } invoices { id } notes { id } memberships { id } }',
      BOB,
    )

    expect(data).toEqual({
      projects: [],
      invoices: [],
      notes: [],
      memberships: [{ id: 2 }],
    })
  })

  it('only generates a delete mutation when there are no fields to set', async () => {
    const create = 'mutation { createBookmark { id } }'
    const update = 'mutation { updateBookmark(id: 1) { id } }'
    const remove = 'mutation { deleteBookmark(id: 1) { id } }'

    expect((await send(create, ALICE)).error).toMatch(NO_SUCH_FIELD)
    expect((await send(update, ALICE)).error).toMatch(NO_SUCH_FIELD)
    expect((await send(remove)).error).toBe(NOT_LOGGED_IN)
    expect((await send(remove, BOB)).error).toBe(NOT_AUTHORIZED)
    expect((await send(remove, ALICE)).data).toEqual({
      deleteBookmark: { id: 1 },
    })
  })

  it.each([
    'mutation { createMembership(input: { organizationId: 10, role: "owner" }) { id } }',
    'mutation { updateMembership(id: 2, input: { organizationId: 10, role: "owner" }) { id } }',
    'mutation { deleteMembership(id: 2) { id } }',
    'mutation { createOrganization(input: { name: "x" }) { id } }',
    'mutation { updateOrganization(id: 10, input: { name: "x" }) { id } }',
    'mutation { deleteOrganization(id: 10) { id } }',
    'mutation { createUserRole(input: { name: "admin" }) { id } }',
    'mutation { updateUserRole(id: 1, input: { name: "admin" }) { id } }',
    'mutation { createOAuth(input: { provider: "google", providerUserId: "x" }) { id } }',
    'mutation { updateOAuth(id: 1, input: { providerUserId: "x" }) { id } }',
    '{ backgroundJobs { handler } }',
  ])('has no field for: %s', async (query) => {
    expect((await send(query, ALICE)).error).toMatch(NO_SUCH_FIELD)
  })

  it('lets anyone read public models, but only owners change them', async () => {
    expect((await send('{ announcements { text } }')).data).toEqual({
      announcements: [{ text: 'Launch day' }],
    })
    expect((await send('{ announcement(id: 1) { text } }', BOB)).data).toEqual({
      announcement: { text: 'Launch day' },
    })

    const mutation = 'mutation { deleteAnnouncement(id: 1) { id } }'
    expect((await send(mutation)).error).toBe(NOT_LOGGED_IN)
    expect((await send(mutation, BOB)).error).toBe(NOT_AUTHORIZED)
    expect((await send(mutation, ALICE)).error).toBeUndefined()
  })
})

describe('generated gqlorm backend without a membership model', () => {
  it('does not expose records that belong to organizations', async () => {
    const send = await createServer('without-membership', MODELS)

    for (const query of [
      '{ projects { title } }',
      '{ invoices { amount } }',
      'mutation { deleteProject(id: 1) { id } }',
    ]) {
      expect((await send(query, ALICE)).error).toMatch(NO_SUCH_FIELD)
    }

    expect((await send('{ notes { text } }', ALICE)).data).toEqual({
      notes: [{ text: 'Hello' }],
    })
  })
})

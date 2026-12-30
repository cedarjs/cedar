globalThis.__dirname = import.meta.dirname

import type * as NodeFs from 'node:fs'
import path from 'node:path'

import ansis from 'ansis'
import { vol, fs as memfs } from 'memfs'
import { ufs } from 'unionfs'
import {
  vi,
  describe,
  test,
  expect,
  beforeAll,
  beforeEach,
  afterEach,
} from 'vitest'

// Load mocks
import '../../../../lib/test'

vi.mock('node:fs', async (importOriginal) => {
  const { wrapFsForUnionfs, wrapMemfsForUnionfs } =
    await import('../../../../__tests__/ufsFsProxy.js')
  const fs = await importOriginal<typeof NodeFs>()
  ufs.use(wrapFsForUnionfs(fs)).use(wrapMemfsForUnionfs(memfs))

  return { ...ufs, default: ufs }
})

import { requiredRedactedFields } from '../../helpers.js'
import * as sdlHandler from '../sdlHandler.js'
import { missingRelatedModels } from '../stubFiles.js'

afterEach(() => {
  vi.clearAllMocks()
  vol.reset()
})

beforeAll(() => {
  vol.fromJSON({ 'cedar.toml': '' }, '/')
})

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

const sdlPath = (fileName: string) =>
  path.normalize(`/path/to/project/api/src/graphql/${fileName}`)
const servicePath = (fileName: string) =>
  path.normalize(`/path/to/project/api/src/services/${fileName}`)

// The Account fixture model mirrors the user model that Cedar's dbAuth setup
// creates, including all of its auth fields
const SENSITIVE_ACCOUNT_FIELDS = [
  'hashedPassword',
  'salt',
  'resetToken',
  'resetTokenExpiresAt',
  'passkeyChallenge',
  'passkeyUserHandle',
  'webAuthnChallenge',
  'webAuthnUserHandle',
  'sessions',
  'credentials',
  'oauthIdentities',
]

const accountFiles = async () => {
  return sdlHandler.files({
    name: 'Account',
    crud: true,
    tests: true,
    typescript: true,
  })
}

describe('sensitive fields', () => {
  test('are excluded from the generated SDL', async () => {
    const files = await accountFiles()
    const sdl = files[sdlPath('accounts.sdl.ts')]

    for (const field of SENSITIVE_ACCOUNT_FIELDS) {
      expect(sdl).not.toContain(field)
    }

    // Non-sensitive fields are still there
    expect(sdl).toContain('email')
    expect(sdl).toContain('fullName')

    expect(sdl).toMatchSnapshot()
  })

  test('are excluded from the generated service test', async () => {
    const files = await accountFiles()
    const testFile = files[servicePath('accounts/accounts.test.ts')]

    for (const field of SENSITIVE_ACCOUNT_FIELDS) {
      expect(testFile).not.toContain(field)
    }

    // `hashedPassword` and `salt` are required in the database but excluded
    // from the generated CreateAccountInput, so a create through the
    // generated input type can never succeed — the create test is skipped
    expect(testFile).not.toContain('creates a account')

    // The update test picks a non-sensitive field instead
    expect(testFile).toContain('updates a account')
    expect(testFile).toContain('email')
  })

  test('are kept in the generated scenario, since the database needs them', async () => {
    const files = await accountFiles()
    const scenarioFile = files[servicePath('accounts/accounts.scenarios.ts')]

    expect(scenarioFile).toContain('hashedPassword')
    expect(scenarioFile).toContain('salt')
  })

  test('are excluded from the generated service', async () => {
    const files = await accountFiles()

    expect(files[servicePath('accounts/accounts.ts')]).not.toContain('sessions')
  })

  test('no SDL is generated for the models that dbAuth uses', async () => {
    expect(await missingRelatedModels('Account')).toEqual([])
  })

  test('redactedSensitiveFields lists them per model', async () => {
    expect(await sdlHandler.redactedSensitiveFields(['Account'])).toEqual([
      'Account.hashedPassword',
      'Account.salt',
      'Account.resetToken',
      'Account.resetTokenExpiresAt',
      'Account.passkeyChallenge',
      'Account.passkeyUserHandle',
      'Account.webAuthnChallenge',
      'Account.webAuthnUserHandle',
      'Account.sessions',
      'Account.credentials',
      'Account.oauthIdentities',
    ])

    expect(await sdlHandler.redactedSensitiveFields(['Post'])).toEqual([])
  })
})

describe('the redacted-fields note', () => {
  test('is printed when running the command', async () => {
    let output = ''

    await sdlHandler.handler({
      model: 'Account',
      crud: true,
      force: false,
      tests: true,
      typescript: false,
      docs: false,
      rollback: false,
    })

    output = ansis.strip(vi.mocked(console).log.mock.calls.flat().join('\n'))

    for (const field of SENSITIVE_ACCOUNT_FIELDS) {
      expect(output).toContain(`Account.${field}`)
    }

    expect(output).toContain('add them to the SDL file manually')
  })
})

describe('SDL for models that dbAuth uses', () => {
  const generate = async (name: string, crud = true) => {
    const files = await sdlHandler.files({
      name,
      crud,
      tests: true,
      typescript: true,
    })
    const fileName = name[0].toLowerCase() + name.slice(1) + 's'

    return {
      sdl: files[sdlPath(`${fileName}.sdl.ts`)],
      service: files[servicePath(`${fileName}/${fileName}.ts`)],
      testFile: files[servicePath(`${fileName}/${fileName}.test.ts`)],
    }
  }

  const directives = (sdl: string) => sdl.match(/@require\w+(\([^)]*\))?/g)

  test.each(['Account', 'UserSession', 'UserCredential'])(
    'only lets admins use the queries and mutations for %s',
    async (model) => {
      const { sdl } = await generate(model)
      const used = directives(sdl)

      expect(used?.length).toBeGreaterThanOrEqual(4)
      expect(new Set(used)).toEqual(new Set(['@requireAuth(roles: "ADMIN")']))
    },
  )

  test('only lets admins use the queries without mutations', async () => {
    const { sdl } = await generate('Account', false)

    expect(directives(sdl)).toEqual(['@requireAuth(roles: "ADMIN")'])
  })

  test('is for admins when the model belongs to an organization', async () => {
    // Makes Account a model that belongs to an organization
    vol.fromJSON({
      '/path/to/project/api/src/lib/db.ts': `tenantField: 'email'`,
      '/path/to/project/api/package.json': JSON.stringify({
        dependencies: { '@cedarjs/tenancy': '8.0.0' },
      }),
    })
    const { sdl } = await generate('Account')

    expect(new Set(directives(sdl))).toEqual(
      new Set(['@requireAuth(roles: "ADMIN")']),
    )
  })

  test('lets everyone who is logged in use other models', async () => {
    for (const model of ['Post', 'Recipe']) {
      const { sdl } = await generate(model)

      expect(new Set(directives(sdl))).toEqual(new Set(['@requireAuth']))
    }
  })

  test('has no create when it would miss required fields', async () => {
    const { sdl, service, testFile } = await generate('Account')

    for (const content of [sdl, service, testFile]) {
      expect(content).not.toMatch(/createAccount|CreateAccount/)
      expect(content).toContain('updateAccount')
      expect(content).toContain('deleteAccount')
    }
  })

  test('has create when all required fields can be set', async () => {
    const { sdl, service } = await generate('UserCredential')

    expect(sdl).toContain('createUserCredential(')
    expect(sdl).toContain('input CreateUserCredentialInput')
    expect(service).toContain('export const createUserCredential')
  })
})

describe('requiredRedactedFields', () => {
  const field = {
    name: 'hashedPassword',
    type: 'String',
    kind: 'scalar',
    isRequired: true,
  }

  test('only has fields that a new record needs a value for', () => {
    expect(requiredRedactedFields([field])).toEqual(['hashedPassword'])
    expect(requiredRedactedFields([{ ...field, isRequired: false }])).toEqual(
      [],
    )
    expect(
      requiredRedactedFields([{ ...field, hasDefaultValue: true }]),
    ).toEqual([])
    expect(requiredRedactedFields([{ ...field, name: 'email' }])).toEqual([])
    // Prisma has all relation lists as required
    expect(
      requiredRedactedFields([
        { ...field, name: 'sessions', type: 'UserSession', kind: 'object' },
      ]),
    ).toEqual([])
  })
})

describe('the auth model note', () => {
  const outputFor = async (model: string, crud: boolean) => {
    await sdlHandler.printAuthModelNote(model, crud)

    return ansis.strip(vi.mocked(console).log.mock.calls.flat().join('\n'))
  }

  test('says who can use the queries and mutations', async () => {
    const output = await outputFor('Account', true)

    expect(output).toContain(
      'Only users with the role ADMIN can use the queries and mutations for ' +
        'Account',
    )
    expect(output).toContain(
      "There is no `createAccount` mutation, because it can't set these " +
        'required fields: hashedPassword, salt',
    )
    expect(output).toContain('can still be read through other models')
  })

  test('only mentions queries when there are no mutations', async () => {
    const output = await outputFor('Account', false)

    expect(output).toContain('can use the queries for Account')
    expect(output).not.toContain('mutation')
  })

  test("doesn't suggest showing users each other's credentials", async () => {
    const output = await outputFor('UserCredential', true)

    expect(output).toContain('Only users with the role ADMIN')
    expect(output).not.toContain('There is no')
    expect(output).not.toContain('through other models')
  })

  test('is not printed for other models', async () => {
    expect(await outputFor('Post', true)).toEqual('')
    expect(await outputFor('Recipe', true)).toEqual('')
  })

  test('is printed when running the command', async () => {
    await sdlHandler.handler({
      model: 'Account',
      crud: true,
      force: true,
      tests: true,
      typescript: false,
      docs: false,
      rollback: false,
    })

    const output = vi.mocked(console).log.mock.calls.flat().join('\n')
    expect(output).toContain('Only users with the role ADMIN')
  })
})

describe('a lone `salt` field', () => {
  test('is kept in the generated SDL', async () => {
    const files = await sdlHandler.files({
      name: 'Recipe',
      crud: true,
      tests: true,
      typescript: true,
    })

    const sdl = files[sdlPath('recipes.sdl.ts')]
    expect(sdl).toContain('salt: String!')

    // The create test is generated as usual, `salt` included
    const testFile = files[servicePath('recipes/recipes.test.ts')]
    expect(testFile).toContain('creates a recipe')
    expect(testFile).toContain('salt')
  })

  test('is not reported as redacted', async () => {
    expect(await sdlHandler.redactedSensitiveFields(['Recipe'])).toEqual([])
  })
})

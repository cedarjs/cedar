globalThis.__dirname = import.meta.dirname

import type * as NodeFs from 'node:fs'
import path from 'node:path'

import { vol, fs as memfs } from 'memfs'
import { ufs } from 'unionfs'
import { vi, describe, test, expect, beforeAll, afterEach } from 'vitest'

// Load mocks
import '../../../../lib/test'

vi.mock('node:fs', async (importOriginal) => {
  const { wrapFsForUnionfs, wrapMemfsForUnionfs } =
    await import('../../../../__tests__/ufsFsProxy.js')
  const fs = await importOriginal<typeof NodeFs>()
  ufs.use(wrapFsForUnionfs(fs)).use(wrapMemfsForUnionfs(memfs))

  return { ...ufs, default: ufs }
})

// Have to import fs after memfs is mocked
// eslint-disable-next-line import-x/order
import fs from 'node:fs'

import * as sdlHandler from '../sdlHandler.js'
import {
  addStubHeader,
  isPristineStub,
  missingRelatedModels,
  writeFilesWithStubsTask,
} from '../stubFiles.js'

afterEach(() => {
  vi.clearAllMocks()
  vol.reset()
})

beforeAll(() => {
  vol.fromJSON({ 'redwood.toml': '' }, '/')
})

const sdlPath = (fileName: string) =>
  path.normalize(`/path/to/project/api/src/graphql/${fileName}`)
const servicePath = (fileName: string) =>
  path.normalize(`/path/to/project/api/src/services/${fileName}`)

describe('missingRelatedModels', () => {
  test('finds related models without SDL files', async () => {
    expect(await missingRelatedModels('UserProfile')).toEqual(['User'])
  })

  test('handles circular relations without looping', async () => {
    expect(await missingRelatedModels('User')).toEqual(['UserProfile'])
  })

  test('returns nothing for models without relations', async () => {
    expect(await missingRelatedModels('Post')).toEqual([])
  })

  test('skips related models that already have an SDL file', async () => {
    vol.fromJSON({
      [sdlPath('renamedUsers.sdl.ts')]:
        'export const schema = gql`\n  type User {\n    id: Int!\n  }\n`\n',
    })

    expect(await missingRelatedModels('UserProfile')).toEqual([])
  })

  test('traverses through defined intermediate models to find missing models', async () => {
    // This tests the case where A -> B -> C, B has SDL but C doesn't.
    // We should still discover C by continuing to traverse through B, even
    // though B itself isn't "missing".
    // In the fixture: Order -> Customer -> Address.
    vol.fromJSON({
      [sdlPath('customers.sdl.ts')]:
        'export const schema = gql`\n  type Customer {\n    id: Int!\n  }\n`\n',
    })

    // Customer has SDL, so it isn't missing, but traversal should continue
    // through it to discover that Address is missing.
    expect(await missingRelatedModels('Order')).toEqual(['Address'])
  })
})

describe('files with stubs', () => {
  test('generates stubs for missing related models', async () => {
    const missingModels = await missingRelatedModels('UserProfile')
    const files = {
      ...(await sdlHandler.files({
        name: 'UserProfile',
        crud: true,
        tests: true,
        typescript: true,
      })),
      ...(await sdlHandler.stubFiles(missingModels, 'UserProfile', {
        typescript: true,
      })),
    }

    // The target model's own files
    expect(files).toHaveProperty([sdlPath('userProfiles.sdl.ts')])
    expect(files).toHaveProperty([servicePath('userProfiles/userProfiles.ts')])

    // The stub files for the related model
    const stubSdl = files[sdlPath('users.sdl.ts')]
    expect(stubSdl).toBeDefined()
    expect(stubSdl).toContain('@cedar-generator-stub-hash')
    // Generating SDL for UserProfile shouldn't expose data about users
    expect(stubSdl).not.toContain('type Query')
    expect(stubSdl).not.toContain('type Mutation')
    expect(stubSdl).toContain('    # email: String!')
    expect(isPristineStub(stubSdl)).toEqual(true)
    expect(stubSdl).toMatchSnapshot()

    const stubService = files[servicePath('users/users.ts')]
    expect(stubService).toBeDefined()
    expect(isPristineStub(stubService)).toEqual(true)
    expect(stubService).toMatchSnapshot()

    // Stubs don't get test files
    expect(files).not.toHaveProperty([servicePath('users/users.test.ts')])
    expect(files).not.toHaveProperty([servicePath('users/users.scenarios.ts')])
  })

  test('files() alone never generates stubs for related models', async () => {
    const files = await sdlHandler.files({
      name: 'UserProfile',
      crud: true,
      tests: true,
      typescript: true,
    })

    expect(files).not.toHaveProperty([sdlPath('users.sdl.ts')])
  })

  test('stubFiles() generates nothing for an empty model list', async () => {
    const files = await sdlHandler.stubFiles([], 'UserProfile', {
      typescript: true,
    })

    expect(files).toEqual({})
  })

  // https://github.com/cedarjs/cedar/issues/2429 -- generating SDL for a
  // model that merely *neighbors* a compound-`@@id` model used to crash,
  // because the stub service's relation resolvers interpolated an
  // undefined id name into `where: { : root?. }`.
  test('stubs a related model with a compound `@@id` without crashing', async () => {
    const missingModels = await missingRelatedModels('Warehouse')
    expect(missingModels).toEqual(['PartStock', 'Part'])

    const files = {
      ...(await sdlHandler.files({
        name: 'Warehouse',
        crud: false,
        tests: true,
        typescript: true,
      })),
      ...(await sdlHandler.stubFiles(missingModels, 'Warehouse', {
        typescript: true,
      })),
    }

    const stubService = files[servicePath('partStocks/partStocks.ts')]
    expect(stubService).toBeDefined()
    expect(stubService).not.toContain('where: { : ')
    expect(stubService).toMatchSnapshot()
  })
})

describe('stubs for different kinds of models', () => {
  const stubsFor = (model: string, options = {}) => {
    return sdlHandler.stubFiles([model], 'Painting', {
      typescript: true,
      ...options,
    })
  }

  test('defines the enums that commented fields use', async () => {
    const files = await stubsFor('Frame')

    expect(files[sdlPath('frames.sdl.ts')]).toContain('    # color: Color!')
    expect(files[sdlPath('frames.sdl.ts')]).toContain('  enum Color {')
  })

  test('uses a unique field for models without an id', async () => {
    const files = await stubsFor('Frame')

    expect(files[sdlPath('frames.sdl.ts')]).toMatch(/^ {4}code: String!$/m)
    expect(files[servicePath('frames/frames.ts')]).toContain(
      'where: { code: root.code }',
    )
  })

  test('uses a compound unique key for models without an id', async () => {
    const files = await stubsFor('Wall')
    const sdl = files[sdlPath('walls.sdl.ts')]

    expect(sdl).toMatch(/^ {4}room: String!$/m)
    expect(sdl).toMatch(/^ {4}number: Int!$/m)
    expect(sdl).toContain('    # height: Int!')
    expect(files[servicePath('walls/walls.ts')]).toContain(
      'where: { room_number: { room: root.room, number: root.number } }',
    )
  })

  test('does not use a sensitive field to identify a record', async () => {
    const files = await stubsFor('PasswordReset')
    const sdl = files[sdlPath('passwordResets.sdl.ts')]

    expect(sdl).toMatch(/^ {4}requestId: String!$/m)
    expect(sdl).not.toContain('resetToken')
    await expect(stubsFor('PasswordResetWithoutRequest')).rejects.toThrow(
      'Add an SDL file for PasswordResetWithoutRequest first',
    )
  })

  test('comments out the descriptions of commented fields', async () => {
    const files = await stubsFor('Frame', { docs: true })

    expect(files[sdlPath('frames.sdl.ts')]).toMatchSnapshot()
  })

  test('leaves out the fields and models that dbAuth uses', async () => {
    const files = await stubsFor('Account')
    const sdl = files[sdlPath('accounts.sdl.ts')]

    expect(sdl).toContain('# email: String!')
    expect(sdl).not.toContain('hashedPassword')
    expect(sdl).not.toContain('UserSession')
    expect(sdl).not.toContain('UserCredential')
    expect(sdl).not.toContain('OAuth')
    // There are no other relations that need a resolver
    expect(Object.keys(files)).toEqual([sdlPath('accounts.sdl.ts')])
  })
})

describe('isPristineStub', () => {
  test('detects unedited and edited stubs', () => {
    const stub = addStubHeader({
      content: 'export const schema = "stub"\n',
      stubModel: 'User',
      generatedFor: 'UserProfile',
    })

    expect(isPristineStub(stub)).toEqual(true)
    // Replace something in the hashed body (not the header, which isn't
    // covered by the hash)
    expect(isPristineStub(stub.replace('"stub"', '"edited"'))).toEqual(false)
    expect(isPristineStub('just a regular file')).toEqual(false)
  })

  test('detects edits to header lines', () => {
    const stub = addStubHeader({
      content: 'export const schema = "stub"\n',
      stubModel: 'User',
      generatedFor: 'UserProfile',
    })

    expect(isPristineStub(stub)).toEqual(true)
    // Edit a header line (the reason comment)
    const edited = stub.replace('UserProfile', 'SomeOtherModel')
    expect(isPristineStub(edited)).toEqual(false)
  })
})

describe('writeFilesWithStubsTask', () => {
  const target = sdlPath('users.sdl.ts')

  test('overwrites pristine stubs without --force', async () => {
    vol.fromJSON({
      [target]: addStubHeader({
        content: 'export const schema = "stub"\n',
        stubModel: 'User',
        generatedFor: 'UserProfile',
      }),
    })

    await writeFilesWithStubsTask({ [target]: 'the real thing' }).run()

    expect(fs.readFileSync(target, 'utf-8')).toEqual('the real thing')
  })

  test('does not overwrite edited stubs without --force', async () => {
    const stub = addStubHeader({
      content: 'export const schema = "stub"\n',
      stubModel: 'User',
      generatedFor: 'UserProfile',
    })
    vol.fromJSON({ [target]: stub.replace('stub"', 'edited"') })

    await expect(
      writeFilesWithStubsTask({ [target]: 'the real thing' }).run(),
    ).rejects.toThrow(/has since been edited/)
  })

  test('does not overwrite regular files without --force', async () => {
    vol.fromJSON({ [target]: 'hand-written sdl' })

    await expect(
      writeFilesWithStubsTask({ [target]: 'the real thing' }).run(),
    ).rejects.toThrow(/already exists/)
  })

  test('overwrites everything with --force', async () => {
    vol.fromJSON({ [target]: 'hand-written sdl' })

    await writeFilesWithStubsTask(
      { [target]: 'the real thing' },
      { overwriteExisting: true },
    ).run()

    expect(fs.readFileSync(target, 'utf-8')).toEqual('the real thing')
  })
})

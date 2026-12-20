globalThis.__dirname = import.meta.dirname
import '../../../lib/test.js'

const { execaMock } = vi.hoisted(() => ({
  execaMock: vi.fn((cmd: string, params: string[]) => ({
    cmd,
    params,
  })),
}))

vi.mock('execa', () => ({
  default: execaMock,
}))

vi.mock('@cedarjs/project-config/packageManager', () => ({
  getPackageManager: vi.fn(() => 'yarn'),
}))

import { vi, afterEach, test, expect } from 'vitest'

import { handler } from '../testHandler.ts'

vi.mock('@cedarjs/structure', () => {
  return {
    getProject: () => ({
      sides: ['web', 'api'],
    }),
  }
})

afterEach(() => {
  vi.clearAllMocks()
  delete process.env.CEDAR_SKIP_DB_PUSH
  delete process.env.CEDAR_FORCE_DB_PUSH
})

test('Runs every project if no filter passed', async () => {
  await handler({})

  expect(execaMock.mock.results[0].value.cmd).toBe('yarn')
  expect(execaMock.mock.results[0].value.params).toContain('vitest')
  // No --project filter, so Vitest runs every project in the root config —
  // both sides, plus any packages/* workspaces
  expect(execaMock.mock.results[0].value.params).not.toContain('--project')
})

test('Leaves it to the api project to sync the test database when needed if --db-push is not passed', async () => {
  await handler({
    filter: ['api'],
  })

  expect(process.env.CEDAR_SKIP_DB_PUSH).toBeUndefined()
  expect(process.env.CEDAR_FORCE_DB_PUSH).toBeUndefined()
})

test('Always syncs the test database when the flag --db-push is set to true', async () => {
  await handler({
    filter: ['api'],
    dbPush: true,
  })

  expect(process.env.CEDAR_SKIP_DB_PUSH).toBeUndefined()
  expect(process.env.CEDAR_FORCE_DB_PUSH).toBe('1')

  expect(execaMock.mock.results[0].value.cmd).toBe('yarn')

  expect(execaMock.mock.results[0].value.params).toContain('vitest')
  expect(execaMock.mock.results[0].value.params).toEqual(
    expect.arrayContaining(['--project', 'api']),
  )
})

test('An explicit --db-push wins over an inherited CEDAR_SKIP_DB_PUSH', async () => {
  process.env.CEDAR_SKIP_DB_PUSH = '1'

  await handler({
    filter: ['api'],
    dbPush: true,
  })

  expect(process.env.CEDAR_SKIP_DB_PUSH).toBeUndefined()
  expect(process.env.CEDAR_FORCE_DB_PUSH).toBe('1')
})

test('An explicit --no-db-push wins over an inherited CEDAR_FORCE_DB_PUSH', async () => {
  process.env.CEDAR_FORCE_DB_PUSH = '1'

  await handler({
    filter: ['api'],
    dbPush: false,
  })

  expect(process.env.CEDAR_SKIP_DB_PUSH).toBe('1')
  expect(process.env.CEDAR_FORCE_DB_PUSH).toBeUndefined()
})

test('Forwards --db-push when a custom config and a file filter leave the sides unknown', async () => {
  await handler({
    filter: ['posts'],
    config: 'vitest.config.ts',
    dbPush: true,
  })

  expect(process.env.CEDAR_FORCE_DB_PUSH).toBe('1')
})

test('Skips test database sync/creation when the flag --db-push is set to false', async () => {
  await handler({
    filter: ['api'],
    dbPush: false,
  })

  expect(process.env.CEDAR_SKIP_DB_PUSH).toBe('1')
  expect(process.env.CEDAR_FORCE_DB_PUSH).toBeUndefined()

  expect(execaMock.mock.results[0].value.cmd).toBe('yarn')
  expect(execaMock.mock.results[0].value.params).toContain('vitest')
})

test('Runs every project if no side filter passed', async () => {
  await handler({
    filter: ['bazinga'],
  })

  expect(execaMock.mock.results[0].value.cmd).toBe('yarn')
  expect(execaMock.mock.results[0].value.params).toContain('vitest')
  // Passed on to Vitest as a test name filter, and it doesn't narrow the
  // run to any particular project
  expect(execaMock.mock.results[0].value.params).toContain('bazinga')
  expect(execaMock.mock.results[0].value.params).not.toContain('--project')
})

test('Runs tests specified side even with additional filters', async () => {
  await handler({
    filter: ['web', 'bazinga'],
  })

  expect(execaMock.mock.results[0].value.cmd).toBe('yarn')
  expect(execaMock.mock.results[0].value.params).not.toContain('api')

  expect(execaMock.mock.results[0].value.cmd).toBe('yarn')
  expect(execaMock.mock.results[0].value.params).toContain('vitest')
  expect(execaMock.mock.results[0].value.params).toContain('bazinga')
  expect(execaMock.mock.results[0].value.params).toContain('web')
})

test('Does not create db when calling test with just web', async () => {
  await handler({
    filter: ['web'],
  })

  expect(execaMock.mock.results[0].value.cmd).toBe('yarn')
  expect(execaMock.mock.results[0].value.params).toContain('vitest')
})

test('Passes filter param to vitest command if passed', async () => {
  await handler({
    filter: ['web', 'bazinga'],
  })

  expect(execaMock.mock.results[0].value.cmd).toBe('yarn')
  expect(execaMock.mock.results[0].value.params).toContain('vitest')
  expect(execaMock.mock.results[0].value.params).toContain('bazinga')
})

test('Passes other flags to vitest', async () => {
  await handler({
    u: true,
    debug: true,
    json: true,
    collectCoverage: true,
    watch: true,
  })

  expect(execaMock.mock.results[0].value.cmd).toBe('yarn')
  expect(execaMock.mock.results[0].value.params).toContain('vitest')
  expect(execaMock.mock.results[0].value.params).toContain('-u')
  expect(execaMock.mock.results[0].value.params).toContain('--debug')
  expect(execaMock.mock.results[0].value.params).toContain('--json')
  expect(execaMock.mock.results[0].value.params).toContain('--collectCoverage')
  expect(execaMock.mock.results[0].value.params).toContain('--watch')
})

test('Passes values of other flags to vitest', async () => {
  await handler({
    bazinga: false,
    hello: 'world',
  })

  // Second command because api side runs
  expect(execaMock.mock.results[0].value.cmd).toBe('yarn')
  expect(execaMock.mock.results[0].value.params).toContain('vitest')

  // Note that these below tests aren't the best, since they don't check for order
  // But I'm making sure only 2 extra params get passed
  expect(execaMock.mock.results[0].value.params).toEqual(
    expect.arrayContaining(['--bazinga', false]),
  )

  expect(execaMock.mock.results[0].value.params).toEqual(
    expect.arrayContaining(['--hello', 'world']),
  )
})

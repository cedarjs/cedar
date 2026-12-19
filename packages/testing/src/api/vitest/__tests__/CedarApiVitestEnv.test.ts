import path from 'node:path'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import CedarApiVitestEnvironment from '../CedarApiVitestEnv.js'

vi.mock('dotenv-defaults/config.js', () => ({}))

vi.mock('@cedarjs/project-config', () => ({
  getPaths: () => ({ generated: { base: '/app/.cedar' } }),
  getPrismaDatasourceProvider: vi.fn(),
}))

beforeEach(() => {
  delete process.env.CEDAR_SKIP_DB_PUSH
  delete process.env.TEST_DATABASE_URL
  delete process.env.DATABASE_URL
})

describe('setup', () => {
  it('points DATABASE_URL at TEST_DATABASE_URL', async () => {
    process.env.DATABASE_URL = 'postgres://host:5432/myapp'
    process.env.TEST_DATABASE_URL = 'postgres://host:5432/myapp_test'

    await CedarApiVitestEnvironment.setup()

    expect(process.env.DATABASE_URL).toBe('postgres://host:5432/myapp_test')
  })

  it('falls back to a sqlite database in the generated directory', async () => {
    await CedarApiVitestEnvironment.setup()

    expect(process.env.DATABASE_URL).toBe(
      `file:${path.join('/app/.cedar', 'test.db')}`,
    )
  })

  it('points DATABASE_URL at the test database when the reset is skipped too', async () => {
    process.env.CEDAR_SKIP_DB_PUSH = '1'
    process.env.DATABASE_URL = 'postgres://host:5432/myapp'
    process.env.TEST_DATABASE_URL = 'postgres://host:5432/myapp_test'

    await CedarApiVitestEnvironment.setup()

    expect(process.env.DATABASE_URL).toBe('postgres://host:5432/myapp_test')
  })
})

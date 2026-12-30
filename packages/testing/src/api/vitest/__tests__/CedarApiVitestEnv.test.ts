import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import CedarApiVitestEnvironment from '../CedarApiVitestEnv.js'

const { getPaths } = vi.hoisted(() => ({
  getPaths: vi.fn(),
}))

vi.mock('@cedarjs/project-config', () => ({
  getPaths,
  getPrismaDatasourceProvider: vi.fn(),
}))

beforeEach(() => {
  getPaths.mockReturnValue({
    base: '/app',
    generated: { base: '/app/.cedar' },
  })

  delete process.env.CEDAR_SKIP_DB_PUSH
  delete process.env.CEDAR_APP_DATABASE_URL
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

  it('uses the same local Postgres test database for every test file in a worker', async () => {
    process.env.DATABASE_URL = 'postgres://localhost:5432/myapp'

    await CedarApiVitestEnvironment.setup()
    await CedarApiVitestEnvironment.setup()

    expect(process.env.DATABASE_URL).toBe(
      'postgres://localhost:5432/myapp_test',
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

describe('loading .env files', () => {
  let projectDir: string

  beforeEach(() => {
    projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cedar-api-vitest-env-'))
    fs.mkdirSync(path.join(projectDir, 'api'))
    fs.writeFileSync(
      path.join(projectDir, '.env'),
      'TEST_DATABASE_URL=postgres://host:5432/myapp_test\n',
    )
    fs.writeFileSync(
      path.join(projectDir, '.env.defaults'),
      'DATABASE_URL=postgres://host:5432/myapp\n',
    )

    getPaths.mockReturnValue({
      base: projectDir,
      generated: { base: path.join(projectDir, '.cedar') },
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    fs.rmSync(projectDir, { recursive: true, force: true })
  })

  it("reads the project root's .env and .env.defaults when vitest runs from api/", async () => {
    vi.spyOn(process, 'cwd').mockReturnValue(path.join(projectDir, 'api'))

    await CedarApiVitestEnvironment.setup()

    expect(process.env.DATABASE_URL).toBe('postgres://host:5432/myapp_test')
  })

  it('does not overwrite values that are already set', async () => {
    process.env.TEST_DATABASE_URL = 'postgres://host:5432/other_test'

    await CedarApiVitestEnvironment.setup()

    expect(process.env.DATABASE_URL).toBe('postgres://host:5432/other_test')
  })
})

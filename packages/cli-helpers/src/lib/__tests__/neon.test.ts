import fs from 'node:fs'
import path from 'node:path'

import execa from 'execa'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createClaimableNeonDatabase } from '../neon.js'

vi.mock('execa', () => ({ default: vi.fn() }))

const DATABASE_URL =
  'postgresql://user:secret@ep-abc-pooler.neon.tech/db?channel_binding=require&sslmode=require'
const DATABASE_URL_UNPOOLED =
  'postgresql://user:secret@ep-abc.neon.tech/db?channel_binding=require&sslmode=require'

const ENV_FILE =
  `DATABASE_URL="${DATABASE_URL}"\n` +
  `DATABASE_URL_UNPOOLED="${DATABASE_URL_UNPOOLED}"\n` +
  'NEON_BRANCH=main\n'

const OUTPUT = JSON.stringify({
  project_id: 'quiet-fog-12345678',
  project_expires_at: '2027-01-01T00:00:00.000Z',
})

let cwd: string

function mockNeonCli({
  failed = false,
  stdout = OUTPUT,
  stderr = '',
  envFile = ENV_FILE,
}: {
  failed?: boolean
  stdout?: string
  stderr?: string
  envFile?: string
}) {
  const implementation = async (
    _file: string,
    _args: string[],
    options: { cwd: string },
  ) => {
    cwd = options.cwd

    if (envFile) {
      fs.writeFileSync(path.join(cwd, '.env'), envFile)
    }

    return { failed, stdout, stderr }
  }

  // `execa` returns a child process that's also a promise. Only the promise is
  // used by the code under test
  vi.mocked(execa).mockImplementation(implementation as unknown as typeof execa)
}

async function getErrorMessage() {
  const error: unknown = await createClaimableNeonDatabase().catch((e) => e)

  return error instanceof Error ? error.message : undefined
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('createClaimableNeonDatabase', () => {
  it('returns the project and unquoted connection strings', async () => {
    mockNeonCli({})

    expect(await createClaimableNeonDatabase()).toEqual({
      projectId: 'quiet-fog-12345678',
      expiresAt: new Date('2027-01-01T00:00:00.000Z'),
      // `pg` prints a security warning for `sslmode=require`
      databaseUrl: DATABASE_URL.replace(
        'sslmode=require',
        'sslmode=verify-full',
      ),
      directDatabaseUrl: DATABASE_URL_UNPOOLED.replace(
        'sslmode=require',
        'sslmode=verify-full',
      ),
    })
  })

  it('runs in a temporary directory that is removed afterwards', async () => {
    mockNeonCli({})
    await createClaimableNeonDatabase()

    expect(path.basename(cwd)).toMatch(/^cedar-neon-/)
    expect(fs.existsSync(cwd)).toBe(false)

    mockNeonCli({ failed: true })
    await getErrorMessage()

    expect(fs.existsSync(cwd)).toBe(false)
  })

  it('includes stderr in the error when the CLI fails', async () => {
    mockNeonCli({ failed: true, stderr: 'ERROR: Could not reach Neon' })

    expect(await getErrorMessage()).toContain('ERROR: Could not reach Neon')
  })

  it('says that npm is needed when npx cannot be run', async () => {
    mockNeonCli({ failed: true })

    expect(await getErrorMessage()).toContain('Make sure npm is installed')
  })

  it.each([
    ['output that is not JSON', `Connected to ${DATABASE_URL}`],
    ['a missing project id', '{"project_expires_at":"2027-01-01"}'],
    ['a missing expiration date', '{"project_id":"quiet-fog-12345678"}'],
    [
      'an invalid expiration date',
      '{"project_id":"quiet-fog-12345678","project_expires_at":"soon"}',
    ],
  ])('throws without printing credentials for %s', async (_name, stdout) => {
    mockNeonCli({ stdout })

    const message = await getErrorMessage()

    expect(message).toContain('did not return a project id')
    expect(message).not.toContain('secret')
  })

  it.each([
    ['no env file', ''],
    ['only the pooled connection string', `DATABASE_URL="${DATABASE_URL}"\n`],
  ])('throws without printing credentials for %s', async (_name, envFile) => {
    mockNeonCli({ envFile })

    const message = await getErrorMessage()

    expect(message).toContain('DATABASE_URL_UNPOOLED')
    expect(message).not.toContain('secret')
  })
})

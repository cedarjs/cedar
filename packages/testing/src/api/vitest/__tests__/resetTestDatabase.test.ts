import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import execa from 'execa'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  findLocalBin,
  getConfig,
  getMigrationsPath,
  getPaths,
  getPrismaDatasourceProvider,
  getPrismaSchemas,
} = vi.hoisted(() => ({
  findLocalBin: vi.fn(),
  getConfig: vi.fn(),
  getMigrationsPath: vi.fn(),
  getPaths: vi.fn(),
  getPrismaDatasourceProvider: vi.fn(),
  getPrismaSchemas: vi.fn(),
}))

vi.mock('execa', () => ({
  default: vi.fn(async () => ({ exitCode: 0 })),
}))

vi.mock('@cedarjs/project-config', () => ({
  getConfig,
  getMigrationsPath,
  getPaths,
  getPrismaDatasourceProvider,
  getPrismaSchemas,
}))

vi.mock('@cedarjs/project-config/packageManager', () => ({
  findLocalBin,
  getPackageManager: () => 'yarn',
}))

const DEFAULT_TEST_CONFIG = {
  autoConsentToDbReset: false,
}

async function loadResetTestDatabase() {
  const { resetTestDatabase } = await import('../resetTestDatabase.js')
  return resetTestDatabase
}

beforeEach(() => {
  vi.resetModules()
  vi.mocked(execa).mockClear()
  getConfig.mockReset()
  getPaths.mockReset()
  getPrismaDatasourceProvider.mockReset()
  getPrismaSchemas.mockReset()
  getMigrationsPath.mockReset()
  findLocalBin.mockReset()

  getConfig.mockReturnValue({ test: { ...DEFAULT_TEST_CONFIG } })
  getPaths.mockReturnValue({
    generated: { base: '/app/.cedar' },
    api: { base: '/app/api' },
  })

  delete process.env.TEST_DATABASE_URL
  delete process.env.TEST_DATABASE_STRATEGY
  delete process.env.CEDAR_APP_DATABASE_URL
  delete process.env.PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION
  delete process.env.DATABASE_URL
})

describe('resetTestDatabase', () => {
  it('runs the local cedar bin directly when there is one', async () => {
    getPrismaDatasourceProvider.mockResolvedValue('sqlite')
    findLocalBin.mockReturnValue('/app/node_modules/.bin/cedar')
    const resetTestDatabase = await loadResetTestDatabase()

    await resetTestDatabase()

    expect(findLocalBin).toHaveBeenCalledWith('cedar', '/app/api')
    const [file, args] = vi.mocked(execa).mock.calls[0]
    expect(file).toBe('/app/node_modules/.bin/cedar')
    expect(args).toEqual([
      'prisma',
      'db',
      'push',
      '--force-reset',
      '--accept-data-loss',
    ])
  })

  it('runs cedar through npx without a local cedar bin', async () => {
    getPrismaDatasourceProvider.mockResolvedValue('sqlite')
    findLocalBin.mockReturnValue(undefined)
    const resetTestDatabase = await loadResetTestDatabase()

    await resetTestDatabase()

    const [file, args] = vi.mocked(execa).mock.calls[0]
    expect(file).toBe('npx')
    expect(args?.[0]).toBe('cedar')
  })

  it('does not set the Prisma consent env var by default', async () => {
    getPrismaDatasourceProvider.mockResolvedValue('sqlite')
    const resetTestDatabase = await loadResetTestDatabase()

    await resetTestDatabase()

    expect(execa).toHaveBeenCalledTimes(1)
    const [, , options] = vi.mocked(execa).mock.calls[0]
    expect(
      options?.env?.PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION,
    ).toBeUndefined()
  })

  it('refuses to run when the test database is the same as DATABASE_URL', async () => {
    process.env.DATABASE_URL = 'postgres://host:5432/myapp_test'
    process.env.TEST_DATABASE_URL = 'postgres://host:5432/myapp_test'
    getPrismaDatasourceProvider.mockResolvedValue('postgresql')
    const resetTestDatabase = await loadResetTestDatabase()

    await expect(resetTestDatabase()).rejects.toThrow(
      /points at the same database as DATABASE_URL/,
    )
    expect(execa).not.toHaveBeenCalled()
  })

  it('trusts CEDAR_APP_DATABASE_URL over the already-overwritten DATABASE_URL (the cedar test path)', async () => {
    // Simulates testHandler.ts having already overwritten this child
    // process's DATABASE_URL to the resolved test URL before spawning
    // vitest, while forwarding the real (different) app URL separately.
    process.env.CEDAR_APP_DATABASE_URL = 'postgres://host:5432/myapp'
    process.env.DATABASE_URL = 'postgres://host:5432/myapp_test'
    process.env.TEST_DATABASE_URL = 'postgres://host:5432/myapp_test'
    getPrismaDatasourceProvider.mockResolvedValue('postgresql')
    const resetTestDatabase = await loadResetTestDatabase()

    await resetTestDatabase()

    expect(execa).toHaveBeenCalledTimes(1)
  })

  it('fails closed — not on a false same-database match — when cedar test forwards an empty CEDAR_APP_DATABASE_URL (no real DATABASE_URL of its own)', async () => {
    // Simulates `cedar test api` when the app never had its own
    // DATABASE_URL set — testHandler.ts still forwards the key, but empty,
    // rather than omitting it (which would make this look like a direct
    // `vitest` invocation and fall back to the already-overwritten
    // DATABASE_URL, wrongly matching the test URL). The refusal here should
    // be the fail-closed "nothing to compare against" one, not a false
    // "same database" one from comparing the test URL against itself.
    process.env.CEDAR_APP_DATABASE_URL = ''
    process.env.DATABASE_URL = 'postgres://host:5432/myapp_test'
    process.env.TEST_DATABASE_URL = 'postgres://host:5432/myapp_test'
    getPrismaDatasourceProvider.mockResolvedValue('postgresql')
    const resetTestDatabase = await loadResetTestDatabase()

    await expect(resetTestDatabase()).rejects.toThrow(
      /there's no DATABASE_URL to confirm/,
    )
    expect(execa).not.toHaveBeenCalled()
  })

  it('does not fail closed when the sqlite fallback is used, even with no DATABASE_URL', async () => {
    process.env.CEDAR_APP_DATABASE_URL = ''
    getPrismaDatasourceProvider.mockResolvedValue('sqlite')
    const resetTestDatabase = await loadResetTestDatabase()

    await resetTestDatabase()

    expect(execa).toHaveBeenCalledTimes(1)
  })

  it('auto-consents once opted in, and the target passed the identity guard', async () => {
    process.env.DATABASE_URL = 'postgres://host:5432/myapp'
    process.env.TEST_DATABASE_URL = 'postgres://host:5432/myapp_test'
    getPrismaDatasourceProvider.mockResolvedValue('postgresql')
    getConfig.mockReturnValue({
      test: { ...DEFAULT_TEST_CONFIG, autoConsentToDbReset: true },
    })
    const resetTestDatabase = await loadResetTestDatabase()

    await resetTestDatabase()

    const [, , options] = vi.mocked(execa).mock.calls[0]
    expect(options?.env?.PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION).toEqual(
      expect.stringContaining('Cedar auto-consent'),
    )
  })

  it('never auto-consents when the target fails the identity guard, even when opted in', async () => {
    process.env.DATABASE_URL = 'postgres://host:5432/myapp'
    process.env.TEST_DATABASE_URL = 'postgres://host:5432/myapp'
    getPrismaDatasourceProvider.mockResolvedValue('postgresql')
    getConfig.mockReturnValue({
      test: { ...DEFAULT_TEST_CONFIG, autoConsentToDbReset: true },
    })
    const resetTestDatabase = await loadResetTestDatabase()

    await expect(resetTestDatabase()).rejects.toThrow()
    expect(execa).not.toHaveBeenCalled()
  })

  it('preserves a human-supplied consent value instead of overwriting it', async () => {
    process.env.DATABASE_URL = 'postgres://host:5432/myapp'
    process.env.TEST_DATABASE_URL = 'postgres://host:5432/myapp_test'
    process.env.PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION = 'yes, do it'
    getPrismaDatasourceProvider.mockResolvedValue('postgresql')
    getConfig.mockReturnValue({
      test: { ...DEFAULT_TEST_CONFIG, autoConsentToDbReset: true },
    })
    const resetTestDatabase = await loadResetTestDatabase()

    await resetTestDatabase()

    const [, , options] = vi.mocked(execa).mock.calls[0]
    expect(options?.env?.PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION).toEqual(
      'yes, do it',
    )
  })

  it('preserves an explicitly empty consent value instead of overwriting it', async () => {
    process.env.DATABASE_URL = 'postgres://host:5432/myapp'
    process.env.TEST_DATABASE_URL = 'postgres://host:5432/myapp_test'
    process.env.PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION = ''
    getPrismaDatasourceProvider.mockResolvedValue('postgresql')
    getConfig.mockReturnValue({
      test: { ...DEFAULT_TEST_CONFIG, autoConsentToDbReset: true },
    })
    const resetTestDatabase = await loadResetTestDatabase()

    await resetTestDatabase()

    const [, , options] = vi.mocked(execa).mock.calls[0]
    expect(options?.env?.PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION).toEqual(
      '',
    )
  })

  it('runs the reset against the test database without changing DATABASE_URL in this process', async () => {
    process.env.DATABASE_URL = 'postgres://host:5432/myapp'
    process.env.TEST_DATABASE_URL = 'postgres://host:5432/myapp_test'
    getPrismaDatasourceProvider.mockResolvedValue('postgresql')
    const resetTestDatabase = await loadResetTestDatabase()

    await resetTestDatabase()

    const [, , options] = vi.mocked(execa).mock.calls[0]
    expect(options?.env?.DATABASE_URL).toBe('postgres://host:5432/myapp_test')
    expect(process.env.DATABASE_URL).toBe('postgres://host:5432/myapp')
  })

  it('uses prisma migrate reset when TEST_DATABASE_STRATEGY is reset', async () => {
    process.env.TEST_DATABASE_STRATEGY = 'reset'
    getPrismaDatasourceProvider.mockResolvedValue('sqlite')
    findLocalBin.mockReturnValue('/app/node_modules/.bin/cedar')
    const resetTestDatabase = await loadResetTestDatabase()

    await resetTestDatabase()

    const [, args] = vi.mocked(execa).mock.calls[0]
    expect(args).toEqual(['prisma', 'migrate', 'reset', '--force'])
  })

  it('reads the database settings from the environment it is given', async () => {
    process.env.DATABASE_URL = 'postgres://host:5432/ignored'
    process.env.TEST_DATABASE_URL = 'postgres://host:5432/ignored_test'
    getPrismaDatasourceProvider.mockResolvedValue('postgresql')
    findLocalBin.mockReturnValue('/app/node_modules/.bin/cedar')
    const resetTestDatabase = await loadResetTestDatabase()

    await resetTestDatabase({
      DATABASE_URL: 'postgres://host:5432/myapp',
      TEST_DATABASE_URL: 'postgres://host:5432/myapp_test',
      TEST_DATABASE_STRATEGY: 'reset',
    })

    const [, args, options] = vi.mocked(execa).mock.calls[0]
    expect(args).toEqual(['prisma', 'migrate', 'reset', '--force'])
    expect(options?.env?.DATABASE_URL).toBe('postgres://host:5432/myapp_test')
  })

  it('captures the reset command output instead of inheriting stdio', async () => {
    getPrismaDatasourceProvider.mockResolvedValue('sqlite')
    const resetTestDatabase = await loadResetTestDatabase()

    await resetTestDatabase()

    const [, , options] = vi.mocked(execa).mock.calls[0]
    expect(options?.stdio).toBeUndefined()
    expect(options?.reject).toBe(false)
  })

  it('includes the command and its output in the error when the reset fails', async () => {
    getPrismaDatasourceProvider.mockResolvedValue('sqlite')
    // Only the fields resetTestDatabase reads are provided; the remaining
    // ExecaReturnValue fields (signal, timedOut, ...) aren't used.
    vi.mocked(execa).mockResolvedValueOnce({
      failed: true,
      exitCode: 1,
      command: 'npx cedar prisma db push --force-reset --accept-data-loss',
      stdout: 'Prisma schema loaded from schema.prisma',
      stderr: "Error: P1001: Can't reach database server at `localhost:5432`",
    } as execa.ExecaReturnValue)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const resetTestDatabase = await loadResetTestDatabase()

    const setupPromise = resetTestDatabase()

    await expect(setupPromise).rejects.toThrow(
      /Failed to reset the test database \(exit code 1\)/,
    )
    await expect(setupPromise).rejects.toThrow(
      'npx cedar prisma db push --force-reset --accept-data-loss',
    )
    await expect(setupPromise).rejects.toThrow(
      "Error: P1001: Can't reach database server",
    )
    await expect(setupPromise).rejects.toThrow(
      'Prisma schema loaded from schema.prisma',
    )
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining("Error: P1001: Can't reach database server"),
    )

    consoleError.mockRestore()
  })

  it('keeps the end of very long output in the error message', async () => {
    getPrismaDatasourceProvider.mockResolvedValue('sqlite')
    const longOutput = 'x'.repeat(10_000) + '\nthe actual error'
    // Only the fields resetTestDatabase reads are provided; the remaining
    // ExecaReturnValue fields (signal, timedOut, ...) aren't used.
    vi.mocked(execa).mockResolvedValueOnce({
      failed: true,
      exitCode: 1,
      command: 'npx cedar prisma db push',
      stdout: '',
      stderr: longOutput,
    } as execa.ExecaReturnValue)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const resetTestDatabase = await loadResetTestDatabase()

    const error: unknown = await resetTestDatabase().catch((e: unknown) => e)

    expect(error).toBeInstanceOf(Error)
    const message = error instanceof Error ? error.message : ''
    expect(message).toContain('the actual error')
    expect(message.length).toBeLessThan(longOutput.length)

    vi.mocked(console.error).mockRestore()
  })
})

describe('getTestDatabaseFingerprint', () => {
  async function loadGetFingerprint() {
    const { getTestDatabaseFingerprint } =
      await import('../resetTestDatabase.js')
    return getTestDatabaseFingerprint
  }

  it('is the same for the same schema', async () => {
    getPrismaSchemas.mockResolvedValue({
      schemas: [['/app/api/db/schema.prisma', 'model Post { id Int @id }']],
    })
    const getTestDatabaseFingerprint = await loadGetFingerprint()

    const first = await getTestDatabaseFingerprint()
    const second = await getTestDatabaseFingerprint()

    expect(first).toEqual(expect.any(String))
    expect(second).toBe(first)
  })

  it('changes when the schema changes', async () => {
    const getTestDatabaseFingerprint = await loadGetFingerprint()

    getPrismaSchemas.mockResolvedValue({
      schemas: [['/app/api/db/schema.prisma', 'model Post { id Int @id }']],
    })
    const first = await getTestDatabaseFingerprint()

    getPrismaSchemas.mockResolvedValue({
      schemas: [['/app/api/db/schema.prisma', 'model User { id Int @id }']],
    })
    const second = await getTestDatabaseFingerprint()

    expect(second).not.toBe(first)
  })

  it('changes when a migration is added and migrations are what gets applied', async () => {
    const migrationsPath = fs.mkdtempSync(
      path.join(os.tmpdir(), 'cedar-migrations-'),
    )
    process.env.TEST_DATABASE_STRATEGY = 'reset'
    getPaths.mockReturnValue({
      api: { prismaConfig: '/app/api/prisma.config.cjs' },
    })
    getMigrationsPath.mockResolvedValue(migrationsPath)
    getPrismaSchemas.mockResolvedValue({
      schemas: [['/app/api/db/schema.prisma', 'model Post { id Int @id }']],
    })
    const getTestDatabaseFingerprint = await loadGetFingerprint()

    try {
      const first = await getTestDatabaseFingerprint()

      fs.mkdirSync(path.join(migrationsPath, '20260101000000_init'))
      fs.writeFileSync(
        path.join(migrationsPath, '20260101000000_init', 'migration.sql'),
        'CREATE TABLE "Post" ("id" INTEGER PRIMARY KEY);',
      )
      const second = await getTestDatabaseFingerprint()

      expect(first).toEqual(expect.any(String))
      expect(second).toEqual(expect.any(String))
      expect(second).not.toBe(first)
    } finally {
      fs.rmSync(migrationsPath, { recursive: true, force: true })
    }
  })

  it('is undefined when the schema cannot be read', async () => {
    getPrismaSchemas.mockRejectedValue(new Error('no schema'))
    const getTestDatabaseFingerprint = await loadGetFingerprint()

    expect(await getTestDatabaseFingerprint()).toBeUndefined()
  })
})

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import execa from 'execa'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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

async function loadPrepareTestDatabase() {
  const { prepareTestDatabase } = await import('../resetTestDatabase.js')
  return prepareTestDatabase
}

let generatedBase: string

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
  generatedBase = fs.mkdtempSync(path.join(os.tmpdir(), 'cedar-generated-'))
  getPaths.mockReturnValue({
    generated: { base: generatedBase },
    api: {
      base: '/app/api',
      prismaConfig: path.join(generatedBase, 'prisma.config.cjs'),
    },
  })

  delete process.env.TEST_DATABASE_URL
  delete process.env.TEST_DATABASE_STRATEGY
  delete process.env.CEDAR_APP_DATABASE_URL
  delete process.env.PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION
  delete process.env.DATABASE_URL
})

afterEach(() => {
  fs.rmSync(generatedBase, { recursive: true, force: true })
})

describe('prepareTestDatabase', () => {
  it('runs the local cedar bin directly when there is one', async () => {
    getPrismaDatasourceProvider.mockResolvedValue('sqlite')
    findLocalBin.mockReturnValue('/app/node_modules/.bin/cedar')
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await prepareTestDatabase()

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
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await prepareTestDatabase()

    const [file, args] = vi.mocked(execa).mock.calls[0]
    expect(file).toBe('npx')
    expect(args?.[0]).toBe('cedar')
  })

  it('does not set the Prisma consent env var by default', async () => {
    getPrismaDatasourceProvider.mockResolvedValue('sqlite')
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await prepareTestDatabase()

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
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await expect(prepareTestDatabase()).rejects.toThrow(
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
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await prepareTestDatabase()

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
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await expect(prepareTestDatabase()).rejects.toThrow(
      /there's no DATABASE_URL to confirm/,
    )
    expect(execa).not.toHaveBeenCalled()
  })

  it('does not fail closed when the sqlite fallback is used, even with no DATABASE_URL', async () => {
    process.env.CEDAR_APP_DATABASE_URL = ''
    getPrismaDatasourceProvider.mockResolvedValue('sqlite')
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await prepareTestDatabase()

    expect(execa).toHaveBeenCalledTimes(1)
  })

  it('auto-consents once opted in, and the target passed the identity guard', async () => {
    process.env.DATABASE_URL = 'postgres://host:5432/myapp'
    process.env.TEST_DATABASE_URL = 'postgres://host:5432/myapp_test'
    getPrismaDatasourceProvider.mockResolvedValue('postgresql')
    getConfig.mockReturnValue({
      test: { ...DEFAULT_TEST_CONFIG, autoConsentToDbReset: true },
    })
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await prepareTestDatabase()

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
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await expect(prepareTestDatabase()).rejects.toThrow()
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
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await prepareTestDatabase()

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
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await prepareTestDatabase()

    const [, , options] = vi.mocked(execa).mock.calls[0]
    expect(options?.env?.PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION).toEqual(
      '',
    )
  })

  it('runs the reset against the test database without changing DATABASE_URL in this process', async () => {
    process.env.DATABASE_URL = 'postgres://host:5432/myapp'
    process.env.TEST_DATABASE_URL = 'postgres://host:5432/myapp_test'
    getPrismaDatasourceProvider.mockResolvedValue('postgresql')
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await prepareTestDatabase()

    const [, , options] = vi.mocked(execa).mock.calls[0]
    expect(options?.env?.DATABASE_URL).toBe('postgres://host:5432/myapp_test')
    expect(process.env.DATABASE_URL).toBe('postgres://host:5432/myapp')
  })

  it('points the database URLs in the Prisma config at the test database', async () => {
    fs.writeFileSync(
      getPaths().api.prismaConfig,
      `const direct = { url: env('DIRECT_DATABASE_URL') }
      module.exports = defineConfig({
        schema: process.env.SCHEMA_PATH,
        datasource: {
          ...direct,
          shadowDatabaseUrl: env('SHADOW_DATABASE_URL'),
        },
      })`,
    )
    getPrismaDatasourceProvider.mockResolvedValue('postgresql')
    const env = {
      DATABASE_URL: 'postgres://pool/app',
      DIRECT_DATABASE_URL: 'postgres://direct/app',
      SHADOW_DATABASE_URL: 'postgres://direct/shadow',
      OTHER_DATABASE_URL: 'postgres://other/app',
      SCHEMA_PATH: 'db/schema.prisma',
      TEST_DATABASE_URL: 'postgres://direct/test',
    }
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await prepareTestDatabase({ env })

    expect(execa.mock.calls[0][2].env).toEqual({
      ...env,
      CEDAR_ENV_FILES_LOADED: 'true',
      DATABASE_URL: env.TEST_DATABASE_URL,
      DIRECT_DATABASE_URL: env.TEST_DATABASE_URL,
    })
    expect(env.DIRECT_DATABASE_URL).toBe('postgres://direct/app')
  })

  it('refuses a test database that is the one in the Prisma config', async () => {
    fs.writeFileSync(
      getPaths().api.prismaConfig,
      `module.exports = defineConfig({
        datasource: { url: env('DIRECT_DATABASE_URL') },
      })`,
    )
    getPrismaDatasourceProvider.mockResolvedValue('postgresql')
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await expect(
      prepareTestDatabase({
        env: {
          DATABASE_URL: 'postgres://pool/app',
          DIRECT_DATABASE_URL: 'postgresql://direct/app?sslmode=require',
          TEST_DATABASE_URL: 'postgres://direct/app',
        },
      }),
    ).rejects.toThrow(/points at the same database as DIRECT_DATABASE_URL/)
    expect(execa).not.toHaveBeenCalled()
  })

  it('uses prisma migrate reset when TEST_DATABASE_STRATEGY is reset', async () => {
    process.env.TEST_DATABASE_STRATEGY = 'reset'
    getPrismaDatasourceProvider.mockResolvedValue('sqlite')
    findLocalBin.mockReturnValue('/app/node_modules/.bin/cedar')
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await prepareTestDatabase()

    const [, args] = vi.mocked(execa).mock.calls[0]
    expect(args).toEqual(['prisma', 'migrate', 'reset', '--force'])
  })

  it('reads the database settings from the environment it is given', async () => {
    process.env.DATABASE_URL = 'postgres://host:5432/ignored'
    process.env.TEST_DATABASE_URL = 'postgres://host:5432/ignored_test'
    getPrismaDatasourceProvider.mockResolvedValue('postgresql')
    findLocalBin.mockReturnValue('/app/node_modules/.bin/cedar')
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await prepareTestDatabase({
      env: {
        DATABASE_URL: 'postgres://host:5432/myapp',
        TEST_DATABASE_URL: 'postgres://host:5432/myapp_test',
        TEST_DATABASE_STRATEGY: 'reset',
      },
    })

    const [, args, options] = vi.mocked(execa).mock.calls[0]
    expect(args).toEqual(['prisma', 'migrate', 'reset', '--force'])
    expect(options?.env?.DATABASE_URL).toBe('postgres://host:5432/myapp_test')
  })

  it('captures the reset command output instead of inheriting stdio', async () => {
    getPrismaDatasourceProvider.mockResolvedValue('sqlite')
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await prepareTestDatabase()

    const [, , options] = vi.mocked(execa).mock.calls[0]
    expect(options?.stdio).toBeUndefined()
    expect(options?.reject).toBe(false)
  })

  it.each([
    ['PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION', true],
    ["Can't reach database server", false],
  ])(
    'when the output has "%s", mentions autoConsentToDbReset: %s',
    async (stderr, mentionsSetting) => {
      getPrismaDatasourceProvider.mockResolvedValue('sqlite')
      // Only the fields prepareTestDatabase reads are provided
      vi.mocked(execa).mockResolvedValueOnce({
        failed: true,
        exitCode: 1,
        command: 'npx cedar prisma db push',
        stdout: '',
        stderr,
      } as execa.ExecaReturnValue)
      const consoleError = vi
        .spyOn(console, 'error')
        .mockImplementation(() => {})
      const prepareTestDatabase = await loadPrepareTestDatabase()

      const error: unknown = await prepareTestDatabase().catch((e) => e)

      expect(String(error).includes('autoConsentToDbReset = true')).toBe(
        mentionsSetting,
      )

      consoleError.mockRestore()
    },
  )

  it('includes the command and its output in the error when the reset fails', async () => {
    getPrismaDatasourceProvider.mockResolvedValue('sqlite')
    // Only the fields prepareTestDatabase reads are provided; the remaining
    // ExecaReturnValue fields (signal, timedOut, ...) aren't used.
    vi.mocked(execa).mockResolvedValueOnce({
      failed: true,
      exitCode: 1,
      command: 'npx cedar prisma db push --force-reset --accept-data-loss',
      stdout: 'Prisma schema loaded from schema.prisma',
      stderr: "Error: P1001: Can't reach database server at `localhost:5432`",
    } as execa.ExecaReturnValue)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const prepareTestDatabase = await loadPrepareTestDatabase()

    const setupPromise = prepareTestDatabase()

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
    // Only the fields prepareTestDatabase reads are provided; the remaining
    // ExecaReturnValue fields (signal, timedOut, ...) aren't used.
    vi.mocked(execa).mockResolvedValueOnce({
      failed: true,
      exitCode: 1,
      command: 'npx cedar prisma db push',
      stdout: '',
      stderr: longOutput,
    } as execa.ExecaReturnValue)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const prepareTestDatabase = await loadPrepareTestDatabase()

    const error: unknown = await prepareTestDatabase().catch((e: unknown) => e)

    expect(error).toBeInstanceOf(Error)
    const message = error instanceof Error ? error.message : ''
    expect(message).toContain('the actual error')
    expect(message.length).toBeLessThan(longOutput.length)

    vi.mocked(console.error).mockRestore()
  })
})

describe('checkUnpreparedTestDatabase (--no-db-push)', () => {
  const appUrl = 'postgres://host:5432/myapp'
  const testUrl = 'postgres://host:5432/myapp_test'

  async function check(env: NodeJS.ProcessEnv) {
    const { checkUnpreparedTestDatabase } =
      await import('../resetTestDatabase.js')

    return checkUnpreparedTestDatabase(env)
  }

  it.each([
    ['DATABASE_URL', { DATABASE_URL: testUrl }],
    // `cedar test` has overwritten DATABASE_URL
    [
      'DATABASE_URL',
      { DATABASE_URL: testUrl, CEDAR_APP_DATABASE_URL: testUrl },
    ],
    [
      'DIRECT_DATABASE_URL',
      { DATABASE_URL: appUrl, DIRECT_DATABASE_URL: testUrl },
    ],
  ])('refuses a test database that is the one in %s', async (name, env) => {
    fs.writeFileSync(
      path.join(generatedBase, 'prisma.config.cjs'),
      "module.exports = { datasource: { url: env('DIRECT_DATABASE_URL') } }",
    )

    await expect(check({ ...env, TEST_DATABASE_URL: testUrl })).rejects.toThrow(
      `points at the same database as ${name}`,
    )
  })

  it('refuses a TEST_DATABASE_URL without a DATABASE_URL to compare it with', async () => {
    await expect(check({ TEST_DATABASE_URL: testUrl })).rejects.toThrow(
      "there's no DATABASE_URL to confirm",
    )
  })

  it.each([
    ['another database', { DATABASE_URL: appUrl, TEST_DATABASE_URL: testUrl }],
    ['the sqlite fallback', {}],
  ])('accepts %s without running Prisma', async (_, env) => {
    await expect(check(env)).resolves.toBeUndefined()

    expect(execa).not.toHaveBeenCalled()
  })
})

describe('skipping the reset', () => {
  const POST_SCHEMA = {
    schemas: [['/app/api/db/schema.prisma', 'model Post { id Int @id }']],
  }
  const USER_SCHEMA = {
    schemas: [['/app/api/db/schema.prisma', 'model User { id Int @id }']],
  }

  beforeEach(() => {
    getPrismaDatasourceProvider.mockResolvedValue('sqlite')
    getPrismaSchemas.mockResolvedValue(POST_SCHEMA)
  })

  it('skips the reset when the schema is the one the test database was last reset to', async () => {
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await prepareTestDatabase()
    await prepareTestDatabase()

    expect(execa).toHaveBeenCalledTimes(1)
  })

  it('still checks the test database identity when the reset is skipped', async () => {
    process.env.DATABASE_URL = 'postgres://host:5432/myapp'
    process.env.TEST_DATABASE_URL = 'postgres://host:5432/myapp_test'
    getPrismaDatasourceProvider.mockResolvedValue('postgresql')
    const prepareTestDatabase = await loadPrepareTestDatabase()
    await prepareTestDatabase()

    process.env.DATABASE_URL = 'postgres://host:5432/myapp_test'

    await expect(prepareTestDatabase()).rejects.toThrow(
      /points at the same database as DATABASE_URL/,
    )
  })

  it('resets when forced, even with an unchanged schema', async () => {
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await prepareTestDatabase()
    await prepareTestDatabase({ force: true })

    expect(execa).toHaveBeenCalledTimes(2)
  })

  it('resets when the schema changed', async () => {
    const prepareTestDatabase = await loadPrepareTestDatabase()
    await prepareTestDatabase()

    getPrismaSchemas.mockResolvedValue(USER_SCHEMA)
    await prepareTestDatabase()
    await prepareTestDatabase()

    expect(execa).toHaveBeenCalledTimes(2)
  })

  it('resets when the test database is a different one', async () => {
    process.env.DATABASE_URL = 'postgres://host:5432/myapp'
    process.env.TEST_DATABASE_URL = 'postgres://host:5432/myapp_test'
    getPrismaDatasourceProvider.mockResolvedValue('postgresql')
    const prepareTestDatabase = await loadPrepareTestDatabase()
    await prepareTestDatabase()

    process.env.TEST_DATABASE_URL = 'postgres://host:5432/myapp_test_2'
    await prepareTestDatabase()

    expect(execa).toHaveBeenCalledTimes(2)
  })

  it('resets when TEST_DATABASE_STRATEGY changed', async () => {
    getMigrationsPath.mockResolvedValue(path.join(generatedBase, 'migrations'))
    const prepareTestDatabase = await loadPrepareTestDatabase()
    await prepareTestDatabase()

    process.env.TEST_DATABASE_STRATEGY = 'reset'
    await prepareTestDatabase()

    expect(execa).toHaveBeenCalledTimes(2)
  })

  it('resets when a migration is added and migrations are what gets applied', async () => {
    const migrationsPath = path.join(generatedBase, 'migrations')
    fs.mkdirSync(migrationsPath)
    process.env.TEST_DATABASE_STRATEGY = 'reset'
    getMigrationsPath.mockResolvedValue(migrationsPath)
    const prepareTestDatabase = await loadPrepareTestDatabase()
    await prepareTestDatabase()

    fs.mkdirSync(path.join(migrationsPath, '20260101000000_init'))
    fs.writeFileSync(
      path.join(migrationsPath, '20260101000000_init', 'migration.sql'),
      'CREATE TABLE "Post" ("id" INTEGER PRIMARY KEY);',
    )
    await prepareTestDatabase()
    await prepareTestDatabase()

    expect(execa).toHaveBeenCalledTimes(2)
  })

  it('resets every time while the schema cannot be read', async () => {
    getPrismaSchemas.mockRejectedValue(new Error('no schema'))
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await prepareTestDatabase()
    await prepareTestDatabase()

    expect(execa).toHaveBeenCalledTimes(2)
  })

  it('resets again after a failed reset', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const prepareTestDatabase = await loadPrepareTestDatabase()
    await prepareTestDatabase()

    getPrismaSchemas.mockResolvedValue(USER_SCHEMA)
    // Only the fields prepareTestDatabase reads are provided; the remaining
    // ExecaReturnValue fields (signal, timedOut, ...) aren't used.
    vi.mocked(execa).mockResolvedValueOnce({
      failed: true,
      exitCode: 1,
      command: 'npx cedar prisma db push',
      stdout: '',
      stderr: 'boom',
    } as execa.ExecaReturnValue)
    await expect(prepareTestDatabase()).rejects.toThrow(/Failed to reset/)

    // Back on the schema the last successful reset used: the failed reset
    // may have left the database in any state, so it is reset again
    getPrismaSchemas.mockResolvedValue(POST_SCHEMA)
    await prepareTestDatabase()

    expect(execa).toHaveBeenCalledTimes(3)

    consoleError.mockRestore()
  })

  it('resets after the stamp is removed', async () => {
    const prepareTestDatabase = await loadPrepareTestDatabase()
    await prepareTestDatabase()

    const { removeTestDatabaseStamp } = await import('../testDatabaseStamp.js')
    removeTestDatabaseStamp()
    await prepareTestDatabase()

    expect(execa).toHaveBeenCalledTimes(2)
  })

  it('clears the in-use marker after a reset, and keeps it when the reset is skipped', async () => {
    const { isTestDatabaseMarkedInUse, markTestDatabaseInUse } =
      await import('../testDatabaseStamp.js')
    const prepareTestDatabase = await loadPrepareTestDatabase()

    markTestDatabaseInUse()
    await prepareTestDatabase()

    expect(isTestDatabaseMarkedInUse()).toBe(false)

    markTestDatabaseInUse()
    await prepareTestDatabase()

    expect(execa).toHaveBeenCalledTimes(1)
    expect(isTestDatabaseMarkedInUse()).toBe(true)
  })

  it('does not store the test database URL in the stamp', async () => {
    process.env.DATABASE_URL = 'postgres://host:5432/myapp'
    process.env.TEST_DATABASE_URL =
      'postgres://user:secret@host:5432/myapp_test'
    getPrismaDatasourceProvider.mockResolvedValue('postgresql')
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await prepareTestDatabase()

    const [stampFile] = fs.readdirSync(generatedBase)
    const stamp = fs.readFileSync(path.join(generatedBase, stampFile), 'utf-8')
    expect(stamp).not.toContain('secret')
    expect(stamp).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe('a local Postgres database without TEST_DATABASE_URL', () => {
  const env = { DATABASE_URL: 'postgres://me:secret@localhost:5432/blog' }
  const testUrl = 'postgres://me:secret@localhost:5432/blog_test'

  // What Prisma and Postgres would answer. Each test changes what it needs
  let database: 'missing' | 'created by cedar' | 'created by someone else'
  let resetError: string | undefined
  let checkError: string | undefined
  let commands: string[]

  function prismaResult(stderr: string | undefined) {
    // Only the fields that are read are provided
    return {
      failed: stderr !== undefined,
      exitCode: stderr === undefined ? 0 : 1,
      command: 'npx cedar prisma',
      // The Cedar CLI prints the command it runs, with the project's path
      stdout: '$ yarn prisma db execute --config /P1003/api/prisma.config.cjs',
      stderr: stderr ?? '',
    } as execa.ExecaReturnValue
  }

  beforeEach(() => {
    database = 'missing'
    resetError = undefined
    checkError = undefined
    commands = []

    getPrismaDatasourceProvider.mockResolvedValue('postgresql')
    getPrismaSchemas.mockResolvedValue({
      schemas: [['/app/api/db/schema.prisma', 'model Post { id Int @id }']],
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})

    vi.mocked(execa).mockImplementation((async (
      _file: string,
      args: string[],
      options: execa.Options,
    ) => {
      expect(options.env?.DATABASE_URL).toBe(testUrl)

      if (!args.includes('execute')) {
        commands.push('reset')

        if (database === 'missing') {
          database = 'created by someone else'
        }

        return prismaResult(resetError)
      }

      const sql = fs.readFileSync(args[args.indexOf('--file') + 1], 'utf-8')

      if (sql.includes('COMMENT ON DATABASE')) {
        commands.push('mark')
        database = 'created by cedar'
        return prismaResult(undefined)
      }

      commands.push('check')

      return prismaResult(
        checkError ??
          {
            missing: 'Error: P1003\n\nDatabase `blog_test` does not exist',
            'created by cedar': undefined,
            'created by someone else':
              'Error: ERROR: CEDAR_TEST_DATABASE_NOT_CREATED_BY_CEDAR',
          }[database],
      )
      // execa's overloads can't be matched by a function that only returns
      // the fields that are read
    }) as unknown as typeof execa)
  })

  afterEach(() => {
    vi.mocked(execa).mockReset()
    vi.mocked(execa).mockResolvedValue(prismaResult(undefined))
    vi.mocked(console.error).mockRestore()
  })

  it('creates and marks the test database when it is missing', async () => {
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await prepareTestDatabase({ env })

    expect(commands).toEqual(['check', 'reset', 'mark'])
  })

  it('creates the test database when Prisma prints its errors in color', async () => {
    checkError = '\x1b[1m\x1b[31mError: \x1b[39m\x1b[22m\x1b[31mP1003\n'
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await prepareTestDatabase({ env })

    expect(commands).toEqual(['check', 'reset', 'mark'])
  })

  it('resets a test database that Cedar created', async () => {
    database = 'created by cedar'
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await prepareTestDatabase({ env })

    expect(commands).toEqual(['check', 'reset'])
  })

  it.each([false, true])(
    'refuses a database that Cedar did not create, with force: %s',
    async (force) => {
      database = 'created by someone else'
      const prepareTestDatabase = await loadPrepareTestDatabase()

      const error: unknown = await prepareTestDatabase({ env, force }).catch(
        (e: unknown) => e,
      )

      expect(String(error)).toMatch(/wasn't created by Cedar/)
      expect(String(error)).toContain('me:***@localhost:5432/blog_test')
      expect(commands).toEqual(['check'])
    },
  )

  it('refuses the database when it cannot be checked', async () => {
    checkError = "Error: P1001\nCan't reach database server"
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await expect(prepareTestDatabase({ env })).rejects.toThrow(
      /couldn't check.*P1001/s,
    )
    expect(commands).toEqual(['check'])
  })

  it('can use the database it created after a failed reset', async () => {
    resetError = 'boom'
    const prepareTestDatabase = await loadPrepareTestDatabase()
    await expect(prepareTestDatabase({ env })).rejects.toThrow('boom')

    resetError = undefined
    await prepareTestDatabase({ env })

    expect(commands).toEqual(['check', 'reset', 'mark', 'check', 'reset'])
  })

  it('checks an up to date database once per process', async () => {
    let prepareTestDatabase = await loadPrepareTestDatabase()
    await prepareTestDatabase({ env })

    commands = []
    await prepareTestDatabase({ env })
    expect(commands).toEqual([])

    vi.resetModules()
    prepareTestDatabase = await loadPrepareTestDatabase()
    await prepareTestDatabase({ env })
    expect(commands).toEqual(['check'])

    // The same address, but another database
    database = 'created by someone else'
    vi.resetModules()
    prepareTestDatabase = await loadPrepareTestDatabase()
    await expect(prepareTestDatabase({ env })).rejects.toThrow(
      /wasn't created by Cedar/,
    )
  })

  it('creates the test database again when it has been dropped', async () => {
    let prepareTestDatabase = await loadPrepareTestDatabase()
    await prepareTestDatabase({ env })

    database = 'missing'
    commands = []
    vi.resetModules()
    prepareTestDatabase = await loadPrepareTestDatabase()
    await prepareTestDatabase({ env })

    expect(commands).toEqual(['check', 'reset', 'mark'])
  })

  it('leaves no SQL files behind', async () => {
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await prepareTestDatabase({ env })

    expect(
      fs.readdirSync(generatedBase).filter((name) => name.endsWith('.sql')),
    ).toEqual([])
  })

  it('blames DATABASE_URL when the schema is for another provider', async () => {
    getPrismaDatasourceProvider.mockResolvedValue('sqlite')
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await expect(prepareTestDatabase({ env })).rejects.toThrow(
      /Update DATABASE_URL to a "sqlite"/,
    )
    expect(commands).toEqual([])
  })

  it.each([
    ['missing', /Run the tests once without --no-db-push/],
    ['created by someone else', /wasn't created by Cedar/],
    ['created by cedar', undefined],
  ] as const)(
    'with --no-db-push, when the database is %s',
    async (state, error) => {
      database = state
      const { checkUnpreparedTestDatabase } =
        await import('../resetTestDatabase.js')

      const check = checkUnpreparedTestDatabase(env)

      if (error) {
        await expect(check).rejects.toThrow(error)
      } else {
        await expect(check).resolves.toBeUndefined()
      }

      expect(commands).toEqual(['check'])
    },
  )

  it('does not check who created a TEST_DATABASE_URL that the developer has chosen', async () => {
    const { checkUnpreparedTestDatabase, prepareTestDatabase } =
      await import('../resetTestDatabase.js')
    const chosenEnv = { ...env, TEST_DATABASE_URL: testUrl }

    await checkUnpreparedTestDatabase(chosenEnv)
    await prepareTestDatabase({ env: chosenEnv })

    expect(commands).toEqual(['reset'])
  })
})

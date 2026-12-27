import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import execa from 'execa'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  findLocalBin,
  getConfig,
  getMigrationsPath,
  getPackageManager,
  getPaths,
  getPrismaDatasourceProvider,
  getPrismaDatasourceUrlEnvVar,
  getPrismaSchemas,
} = vi.hoisted(() => ({
  findLocalBin: vi.fn(),
  getConfig: vi.fn(),
  getMigrationsPath: vi.fn(),
  getPackageManager: vi.fn(),
  getPaths: vi.fn(),
  getPrismaDatasourceProvider: vi.fn(),
  getPrismaDatasourceUrlEnvVar: vi.fn(),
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

vi.mock('@cedarjs/project-config/prismaDatasourceUrl', () => ({
  getPrismaDatasourceUrlEnvVar,
}))

vi.mock('@cedarjs/project-config/packageManager', () => ({
  findLocalBin,
  getPackageManager,
}))

// Select the execa overload that takes a separate argument list and
// returns text, so the mock exposes the reset command's environment.
const runPrisma =
  vi.mocked<
    (
      file: string,
      args: string[],
      options: execa.Options,
    ) => Promise<execa.ExecaReturnValue>
  >(execa)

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
  runPrisma.mockClear()
  getConfig.mockReset()
  getPaths.mockReset()
  getPrismaDatasourceProvider.mockReset()
  getPrismaDatasourceUrlEnvVar.mockReturnValue('DATABASE_URL')
  getPrismaSchemas.mockReset()
  getMigrationsPath.mockReset()
  getPackageManager.mockReturnValue('yarn')
  findLocalBin.mockReset()

  getConfig.mockReturnValue({ test: { ...DEFAULT_TEST_CONFIG } })
  generatedBase = fs.mkdtempSync(path.join(os.tmpdir(), 'cedar-generated-'))
  getPaths.mockReturnValue({
    base: '/app',
    generated: { base: generatedBase },
    api: { base: '/app/api', prismaConfig: '/app/api/prisma.config.cjs' },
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

const resetConfig = expect.stringMatching(/[/\\]testDatabaseConfig\.js$/)

describe('prepareTestDatabase', () => {
  it.each(['push', 'reset'])(
    'redirects the Neon datasource for %s only in the child process',
    async (strategy) => {
      const env = {
        DATABASE_URL: 'postgres://pool/app',
        DIRECT_DATABASE_URL: 'postgres://direct/app',
        TEST_DATABASE_URL: 'postgres://direct/test',
        TEST_DATABASE_STRATEGY: strategy,
      }
      getPrismaDatasourceProvider.mockResolvedValue('postgresql')
      getPrismaDatasourceUrlEnvVar.mockReturnValue('DIRECT_DATABASE_URL')
      const prepareTestDatabase = await loadPrepareTestDatabase()

      await prepareTestDatabase({ env })

      const [, args, options] = runPrisma.mock.calls[0]
      expect(getPrismaDatasourceUrlEnvVar).toHaveBeenCalledWith(
        '/app/api/prisma.config.cjs',
      )
      expect(options?.env?.CEDAR_TEST_PRISMA_CONFIG).toBe(
        '/app/api/prisma.config.cjs',
      )
      expect(options?.env?.DIRECT_DATABASE_URL).toBe(env.TEST_DATABASE_URL)
      expect(options?.env?.DATABASE_URL).toBe(env.TEST_DATABASE_URL)
      expect(env.DIRECT_DATABASE_URL).toBe('postgres://direct/app')
      expect(env.DATABASE_URL).toBe('postgres://pool/app')
      expect(args?.join(' ')).not.toContain(env.TEST_DATABASE_URL)
    },
  )

  it('resolves relative SQLite paths from the api directory for the reset', async () => {
    getPrismaDatasourceProvider.mockResolvedValue('sqlite')
    const prepareTestDatabase = await loadPrepareTestDatabase()
    await prepareTestDatabase({
      env: {
        DATABASE_URL: 'file:./db/dev.db',
        TEST_DATABASE_URL: 'file:./db/test.db',
      },
    })

    expect(runPrisma.mock.calls[0][2].env?.DATABASE_URL).toBe(
      `file:${path.resolve('/app/api/db/test.db')}`,
    )
  })

  it('rejects an absolute SQLite URL for the relative app database', async () => {
    const prepareTestDatabase = await loadPrepareTestDatabase()
    await expect(
      prepareTestDatabase({
        env: {
          DATABASE_URL: 'file:./db/dev.db?connection_limit=1',
          TEST_DATABASE_URL: `file:${path.resolve('/app/api/db/dev.db')}`,
        },
      }),
    ).rejects.toThrow(/same database as DATABASE_URL/)
    expect(execa).not.toHaveBeenCalled()
  })

  it.each([
    ['DATABASE_URL', '/app/db/dev.db'],
    ['DIRECT_DATABASE_URL', '/app/db/dev.db'],
    ['DATABASE_URL', '/app/api/db/dev.db'],
    ['DIRECT_DATABASE_URL', '/app/api/db/dev.db'],
  ])(
    'protects relative %s at %s when the Prisma config is in the project root',
    async (datasourceVar, filename) => {
      getPaths.mockReturnValue({
        base: '/app',
        generated: { base: generatedBase },
        api: { base: '/app/api', prismaConfig: '/app/prisma.config.cjs' },
      })
      getPrismaDatasourceProvider.mockResolvedValue('sqlite')
      getPrismaDatasourceUrlEnvVar.mockReturnValue(datasourceVar)
      const prepareTestDatabase = await loadPrepareTestDatabase()

      await expect(
        prepareTestDatabase({
          env: {
            DATABASE_URL: 'file:./db/other.db',
            [datasourceVar]: 'file:./db/dev.db',
            TEST_DATABASE_URL: `file:${path.resolve(filename)}`,
          },
        }),
      ).rejects.toThrow(`same database as ${datasourceVar}`)
      expect(execa).not.toHaveBeenCalled()
    },
  )

  it.each([
    ['file:dev.db', `file:${path.resolve('dev.db')}`],
    ['file:./db/dev.db', 'file:test.db'],
    ['file:./db/dev.db', 'file:./db/test.db?connection_limit=1'],
  ])('rejects ambiguous SQLite locations (%s, %s)', async (appUrl, testUrl) => {
    const prepareTestDatabase = await loadPrepareTestDatabase()
    await expect(
      prepareTestDatabase({
        env: { DATABASE_URL: appUrl, TEST_DATABASE_URL: testUrl },
      }),
    ).rejects.toThrow(/SQLite/)
    expect(execa).not.toHaveBeenCalled()
  })

  it('refuses an unknown target even when forced', async () => {
    getPrismaDatasourceUrlEnvVar.mockReturnValue(undefined)
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await expect(prepareTestDatabase({ force: true })).rejects.toThrow(
      /Cannot determine the test database reset target/,
    )
    expect(execa).not.toHaveBeenCalled()
    expect(getPrismaDatasourceProvider).not.toHaveBeenCalled()
  })

  it('accepts an explicit reference to the test URL', async () => {
    getPrismaDatasourceUrlEnvVar.mockReturnValue('TEST_DATABASE_URL')
    getPrismaDatasourceProvider.mockResolvedValue('postgresql')
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await prepareTestDatabase({
      env: {
        DATABASE_URL: 'postgres://host/app',
        TEST_DATABASE_URL: 'postgres://host/test',
      },
    })

    expect(runPrisma.mock.calls[0][2]?.env?.TEST_DATABASE_URL).toBe(
      'postgres://host/test',
    )
  })

  it('runs the local Prisma bin directly with the test config', async () => {
    getPrismaDatasourceProvider.mockResolvedValue('sqlite')
    findLocalBin.mockReturnValue('/app/node_modules/.bin/prisma')
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await prepareTestDatabase()

    expect(findLocalBin).toHaveBeenCalledWith('prisma', '/app')
    const [file, args, options] = runPrisma.mock.calls[0]
    expect(file).toBe('/app/node_modules/.bin/prisma')
    expect(options?.cwd).toBe('/app')
    expect(args).toEqual([
      'db',
      'push',
      '--force-reset',
      '--accept-data-loss',
      '--config',
      resetConfig,
    ])
  })

  it.each([
    ['yarn', 'npx', ['prisma']],
    ['pnpm', 'pnpm', ['exec', 'prisma']],
  ] as const)(
    'finds Prisma for %s without a local bin',
    async (pm, executable, prefix) => {
      getPrismaDatasourceProvider.mockResolvedValue('sqlite')
      getPackageManager.mockReturnValue(pm)
      findLocalBin.mockReturnValue(undefined)
      const prepareTestDatabase = await loadPrepareTestDatabase()

      await prepareTestDatabase()

      const [file, args] = runPrisma.mock.calls[0]
      expect(file).toBe(executable)
      expect(args).toEqual([
        ...prefix,
        'db',
        'push',
        '--force-reset',
        '--accept-data-loss',
        '--config',
        resetConfig,
      ])
    },
  )

  it('does not set the Prisma consent env var by default', async () => {
    getPrismaDatasourceProvider.mockResolvedValue('sqlite')
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await prepareTestDatabase()

    expect(execa).toHaveBeenCalledTimes(1)
    const [, , options] = runPrisma.mock.calls[0]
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

    const [, , options] = runPrisma.mock.calls[0]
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

    const [, , options] = runPrisma.mock.calls[0]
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

    const [, , options] = runPrisma.mock.calls[0]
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

    const [, , options] = runPrisma.mock.calls[0]
    expect(options?.env?.DATABASE_URL).toBe('postgres://host:5432/myapp_test')
    expect(process.env.DATABASE_URL).toBe('postgres://host:5432/myapp')
  })

  it('uses prisma migrate reset when TEST_DATABASE_STRATEGY is reset', async () => {
    process.env.TEST_DATABASE_STRATEGY = 'reset'
    getPrismaDatasourceProvider.mockResolvedValue('sqlite')
    findLocalBin.mockReturnValue('/app/node_modules/.bin/prisma')
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await prepareTestDatabase()

    const [, args] = runPrisma.mock.calls[0]
    expect(args).toEqual([
      'migrate',
      'reset',
      '--force',
      '--config',
      resetConfig,
    ])
  })

  it('reads the database settings from the environment it is given', async () => {
    process.env.DATABASE_URL = 'postgres://host:5432/ignored'
    process.env.TEST_DATABASE_URL = 'postgres://host:5432/ignored_test'
    getPrismaDatasourceProvider.mockResolvedValue('postgresql')
    findLocalBin.mockReturnValue('/app/node_modules/.bin/prisma')
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await prepareTestDatabase({
      env: {
        DATABASE_URL: 'postgres://host:5432/myapp',
        TEST_DATABASE_URL: 'postgres://host:5432/myapp_test',
        TEST_DATABASE_STRATEGY: 'reset',
      },
    })

    const [, args, options] = runPrisma.mock.calls[0]
    expect(args).toEqual([
      'migrate',
      'reset',
      '--force',
      '--config',
      resetConfig,
    ])
    expect(options?.env?.DATABASE_URL).toBe('postgres://host:5432/myapp_test')
  })

  it('captures the reset command output instead of inheriting stdio', async () => {
    getPrismaDatasourceProvider.mockResolvedValue('sqlite')
    const prepareTestDatabase = await loadPrepareTestDatabase()

    await prepareTestDatabase()

    const [, , options] = runPrisma.mock.calls[0]
    expect(options?.stdio).toBeUndefined()
    expect(options?.reject).toBe(false)
  })

  it('includes the command and its output in the error when the reset fails', async () => {
    getPrismaDatasourceProvider.mockResolvedValue('sqlite')
    // Only the fields prepareTestDatabase reads are provided; the remaining
    // ExecaReturnValue fields (signal, timedOut, ...) aren't used.
    runPrisma.mockResolvedValueOnce({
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
    runPrisma.mockResolvedValueOnce({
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

  it('ignores stamps from resets without a verified datasource', async () => {
    const env = {
      DATABASE_URL: 'postgres://pool/app',
      DIRECT_DATABASE_URL: 'postgres://direct/app',
      TEST_DATABASE_URL: 'postgres://direct/test',
    }
    getPrismaDatasourceProvider.mockResolvedValue('postgresql')
    getPrismaDatasourceUrlEnvVar.mockReturnValue('DIRECT_DATABASE_URL')
    const { writeTestDatabaseStamp } = await import('../testDatabaseStamp.js')
    const [filename, schema] = POST_SCHEMA.schemas[0]
    writeTestDatabaseStamp(
      createHash('sha256')
        .update(env.TEST_DATABASE_URL)
        .update('db push')
        .update(filename)
        .update(schema)
        .digest('hex'),
    )
    const prepareTestDatabase = await loadPrepareTestDatabase()
    await prepareTestDatabase({ env })
    await prepareTestDatabase({ env })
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

  it('compares the direct app connection by identity even on a cache hit', async () => {
    getPrismaDatasourceProvider.mockResolvedValue('postgresql')
    getPrismaDatasourceUrlEnvVar.mockReturnValue('DIRECT_DATABASE_URL')
    const env = {
      CEDAR_APP_DATABASE_URL: 'postgres://pool/app',
      DATABASE_URL: 'postgres://direct/test',
      TEST_DATABASE_URL: 'postgres://direct/test',
      DIRECT_DATABASE_URL: 'postgres://direct/app',
    }
    const prepareTestDatabase = await loadPrepareTestDatabase()
    await prepareTestDatabase({ env })

    env.DIRECT_DATABASE_URL = 'postgresql://other@direct:5432/test?schema=app'
    await expect(prepareTestDatabase({ env })).rejects.toThrow(
      /same database as DIRECT_DATABASE_URL/,
    )
    expect(execa).toHaveBeenCalledTimes(1)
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
    runPrisma.mockResolvedValueOnce({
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

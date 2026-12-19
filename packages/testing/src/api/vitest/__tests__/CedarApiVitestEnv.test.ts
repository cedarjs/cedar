import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import execa from 'execa'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { findLocalBin, getConfig, getPaths, getPrismaDatasourceProvider } =
  vi.hoisted(() => ({
    findLocalBin: vi.fn(),
    getConfig: vi.fn(),
    getPaths: vi.fn(),
    getPrismaDatasourceProvider: vi.fn(),
  }))

vi.mock('execa', () => ({
  default: Object.assign(vi.fn(), {
    sync: vi.fn(() => ({ exitCode: 0 })),
  }),
}))

vi.mock('@cedarjs/project-config', () => ({
  getConfig,
  getPaths,
  getPrismaDatasourceProvider,
}))

vi.mock('@cedarjs/project-config/packageManager', () => ({
  findLocalBin,
  getPackageManager: () => 'yarn',
}))

const DEFAULT_TEST_CONFIG = {
  autoConsentToDbReset: false,
}

async function loadEnvironment() {
  const { default: CedarApiVitestEnvironment } =
    await import('../CedarApiVitestEnv.js')
  return CedarApiVitestEnvironment
}

beforeEach(() => {
  vi.resetModules()
  vi.mocked(execa.sync).mockClear()
  getConfig.mockReset()
  getPaths.mockReset()
  getPrismaDatasourceProvider.mockReset()
  findLocalBin.mockReset()

  getConfig.mockReturnValue({ test: { ...DEFAULT_TEST_CONFIG } })
  getPaths.mockReturnValue({
    base: '/app',
    generated: { base: '/app/.cedar' },
    api: { base: '/app/api' },
  })

  delete process.env.SKIP_DB_PUSH
  delete process.env.TEST_DATABASE_URL
  delete process.env.TEST_DATABASE_STRATEGY
  delete process.env.CEDAR_APP_DATABASE_URL
  delete process.env.PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION
  delete process.env.DATABASE_URL
})

describe('setup', () => {
  it('skips the database reset entirely when SKIP_DB_PUSH is set', async () => {
    process.env.SKIP_DB_PUSH = '1'
    const CedarApiVitestEnvironment = await loadEnvironment()

    await CedarApiVitestEnvironment.setup()

    expect(execa.sync).not.toHaveBeenCalled()
  })

  it('runs the local cedar bin directly when there is one', async () => {
    getPrismaDatasourceProvider.mockResolvedValue('sqlite')
    findLocalBin.mockReturnValue('/app/node_modules/.bin/cedar')
    const CedarApiVitestEnvironment = await loadEnvironment()

    await CedarApiVitestEnvironment.setup()

    expect(findLocalBin).toHaveBeenCalledWith('cedar', '/app/api')
    const [file, args] = vi.mocked(execa.sync).mock.calls[0]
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
    const CedarApiVitestEnvironment = await loadEnvironment()

    await CedarApiVitestEnvironment.setup()

    const [file, args] = vi.mocked(execa.sync).mock.calls[0]
    expect(file).toBe('npx')
    expect(args?.[0]).toBe('cedar')
  })

  it('does not set the Prisma consent env var by default', async () => {
    getPrismaDatasourceProvider.mockResolvedValue('sqlite')
    const CedarApiVitestEnvironment = await loadEnvironment()

    await CedarApiVitestEnvironment.setup()

    expect(execa.sync).toHaveBeenCalledTimes(1)
    const [, , options] = vi.mocked(execa.sync).mock.calls[0]
    expect(
      options?.env?.PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION,
    ).toBeUndefined()
  })

  it('refuses to run when the test database is the same as DATABASE_URL', async () => {
    process.env.DATABASE_URL = 'postgres://host:5432/myapp_test'
    process.env.TEST_DATABASE_URL = 'postgres://host:5432/myapp_test'
    getPrismaDatasourceProvider.mockResolvedValue('postgresql')
    const CedarApiVitestEnvironment = await loadEnvironment()

    await expect(CedarApiVitestEnvironment.setup()).rejects.toThrow(
      /points at the same database as DATABASE_URL/,
    )
    expect(execa.sync).not.toHaveBeenCalled()
  })

  it('trusts CEDAR_APP_DATABASE_URL over the already-overwritten DATABASE_URL (the cedar test path)', async () => {
    // Simulates testHandler.ts having already overwritten this child
    // process's DATABASE_URL to the resolved test URL before spawning
    // vitest, while forwarding the real (different) app URL separately.
    process.env.CEDAR_APP_DATABASE_URL = 'postgres://host:5432/myapp'
    process.env.DATABASE_URL = 'postgres://host:5432/myapp_test'
    process.env.TEST_DATABASE_URL = 'postgres://host:5432/myapp_test'
    getPrismaDatasourceProvider.mockResolvedValue('postgresql')
    const CedarApiVitestEnvironment = await loadEnvironment()

    await CedarApiVitestEnvironment.setup()

    expect(execa.sync).toHaveBeenCalledTimes(1)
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
    const CedarApiVitestEnvironment = await loadEnvironment()

    await expect(CedarApiVitestEnvironment.setup()).rejects.toThrow(
      /there's no DATABASE_URL to confirm/,
    )
    expect(execa.sync).not.toHaveBeenCalled()
  })

  it('does not fail closed when the sqlite fallback is used, even with no DATABASE_URL', async () => {
    process.env.CEDAR_APP_DATABASE_URL = ''
    getPrismaDatasourceProvider.mockResolvedValue('sqlite')
    const CedarApiVitestEnvironment = await loadEnvironment()

    await CedarApiVitestEnvironment.setup()

    expect(execa.sync).toHaveBeenCalledTimes(1)
  })

  it('auto-consents once opted in, and the target passed the identity guard', async () => {
    process.env.DATABASE_URL = 'postgres://host:5432/myapp'
    process.env.TEST_DATABASE_URL = 'postgres://host:5432/myapp_test'
    getPrismaDatasourceProvider.mockResolvedValue('postgresql')
    getConfig.mockReturnValue({
      test: { ...DEFAULT_TEST_CONFIG, autoConsentToDbReset: true },
    })
    const CedarApiVitestEnvironment = await loadEnvironment()

    await CedarApiVitestEnvironment.setup()

    const [, , options] = vi.mocked(execa.sync).mock.calls[0]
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
    const CedarApiVitestEnvironment = await loadEnvironment()

    await expect(CedarApiVitestEnvironment.setup()).rejects.toThrow()
    expect(execa.sync).not.toHaveBeenCalled()
  })

  it('preserves a human-supplied consent value instead of overwriting it', async () => {
    process.env.DATABASE_URL = 'postgres://host:5432/myapp'
    process.env.TEST_DATABASE_URL = 'postgres://host:5432/myapp_test'
    process.env.PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION = 'yes, do it'
    getPrismaDatasourceProvider.mockResolvedValue('postgresql')
    getConfig.mockReturnValue({
      test: { ...DEFAULT_TEST_CONFIG, autoConsentToDbReset: true },
    })
    const CedarApiVitestEnvironment = await loadEnvironment()

    await CedarApiVitestEnvironment.setup()

    const [, , options] = vi.mocked(execa.sync).mock.calls[0]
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
    const CedarApiVitestEnvironment = await loadEnvironment()

    await CedarApiVitestEnvironment.setup()

    const [, , options] = vi.mocked(execa.sync).mock.calls[0]
    expect(options?.env?.PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION).toEqual(
      '',
    )
  })

  it('captures the reset command output instead of inheriting stdio', async () => {
    getPrismaDatasourceProvider.mockResolvedValue('sqlite')
    const CedarApiVitestEnvironment = await loadEnvironment()

    await CedarApiVitestEnvironment.setup()

    const [, , options] = vi.mocked(execa.sync).mock.calls[0]
    expect(options?.stdio).toBeUndefined()
    expect(options?.reject).toBe(false)
  })

  it('includes the command and its output in the error when the reset fails', async () => {
    getPrismaDatasourceProvider.mockResolvedValue('sqlite')
    // Only the fields the environment reads are provided; the remaining
    // ExecaSyncReturnValue fields (signal, timedOut, ...) aren't used.
    vi.mocked(execa.sync).mockReturnValueOnce({
      failed: true,
      exitCode: 1,
      command: 'npx cedar prisma db push --force-reset --accept-data-loss',
      stdout: 'Prisma schema loaded from schema.prisma',
      stderr: "Error: P1001: Can't reach database server at `localhost:5432`",
    } as execa.ExecaSyncReturnValue)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const CedarApiVitestEnvironment = await loadEnvironment()

    const setupPromise = CedarApiVitestEnvironment.setup()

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
    // Only the fields the environment reads are provided; the remaining
    // ExecaSyncReturnValue fields (signal, timedOut, ...) aren't used.
    vi.mocked(execa.sync).mockReturnValueOnce({
      failed: true,
      exitCode: 1,
      command: 'npx cedar prisma db push',
      stdout: '',
      stderr: longOutput,
    } as execa.ExecaSyncReturnValue)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const CedarApiVitestEnvironment = await loadEnvironment()

    const error: unknown = await CedarApiVitestEnvironment.setup().catch(
      (e: unknown) => e,
    )

    expect(error).toBeInstanceOf(Error)
    const message = error instanceof Error ? error.message : ''
    expect(message).toContain('the actual error')
    expect(message.length).toBeLessThan(longOutput.length)

    vi.mocked(console.error).mockRestore()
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
      api: { base: path.join(projectDir, 'api') },
    })
    getPrismaDatasourceProvider.mockResolvedValue('postgresql')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    fs.rmSync(projectDir, { recursive: true, force: true })
  })

  it("reads the project root's .env and .env.defaults when vitest runs from api/", async () => {
    vi.spyOn(process, 'cwd').mockReturnValue(path.join(projectDir, 'api'))
    const CedarApiVitestEnvironment = await loadEnvironment()

    await CedarApiVitestEnvironment.setup()

    const [, , options] = vi.mocked(execa.sync).mock.calls[0]
    expect(options?.env?.DATABASE_URL).toBe('postgres://host:5432/myapp_test')
  })

  it('does not overwrite values that are already set', async () => {
    process.env.TEST_DATABASE_URL = 'postgres://host:5432/other_test'
    const CedarApiVitestEnvironment = await loadEnvironment()

    await CedarApiVitestEnvironment.setup()

    const [, , options] = vi.mocked(execa.sync).mock.calls[0]
    expect(options?.env?.DATABASE_URL).toBe('postgres://host:5432/other_test')
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import yargs from 'yargs/yargs'

import {
  recordTelemetryAttributes,
  recordTelemetryError,
} from '@cedarjs/cli-helpers/telemetry'

import * as setupAuth from '../auth.js'

const { setupHandler } = vi.hoisted(() => ({ setupHandler: vi.fn() }))

vi.mock('@cedarjs/auth-dbauth-setup', () => ({ handler: setupHandler }))

vi.mock('@cedarjs/cli-helpers/telemetry', () => ({
  recordTelemetryAttributes: vi.fn(),
  recordTelemetryError: vi.fn(),
}))

// The command installs the setup package if the project doesn't list it
vi.mock('../../../../lib/index.js', async () => {
  const { default: fs } = await import('node:fs')
  const { default: os } = await import('node:os')
  const { default: path } = await import('node:path')

  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cedar-setup-auth-'))

  fs.writeFileSync(
    path.join(base, 'package.json'),
    JSON.stringify({
      devDependencies: { '@cedarjs/auth-dbauth-setup': '0.0.0' },
    }),
  )

  return { getPaths: () => ({ base }) }
})

async function run(...args: string[]) {
  // `strict()` is what the CLI uses, and makes yargs reject options that the
  // command doesn't declare
  await yargs(['auth', 'dbAuth', ...args])
    .command(setupAuth)
    .strict()
    .exitProcess(false)
    .fail((message, error) => {
      throw error ?? new Error(message)
    })
    .parseAsync()
}

describe('setup auth dbAuth', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.mocked(console.log).mockRestore()
    vi.clearAllMocks()
  })

  it.each([
    ['--oauth', 'google,github'],
    ['--oauth=google,github'],
    ['-o', 'google,github'],
  ])(
    'passes the OAuth providers to the setup handler (%s)',
    async (...args) => {
      await run(...args)

      expect(setupHandler).toHaveBeenCalledOnce()
      expect(setupHandler).toHaveBeenCalledWith(
        expect.objectContaining({ oauth: 'google,github' }),
      )
    },
  )

  it.each([
    ['--passkeys', true],
    ['--webauthn', true],
    ['-w', true],
    ['--no-passkeys', false],
    ['--no-webauthn', false],
  ])('passes %s to the setup handler', async (option, webauthn) => {
    await run(option)

    expect(setupHandler).toHaveBeenCalledWith(
      expect.objectContaining({ webauthn }),
    )
  })

  it('passes `null` for the options that are left out', async () => {
    await run()

    // The setup handler prompts for the options that are `null`
    expect(setupHandler).toHaveBeenCalledWith(
      expect.objectContaining({
        force: false,
        webauthn: null,
        oauth: null,
        emailLinks: null,
        createUserModel: null,
        generateAuthPages: null,
      }),
    )
  })

  it('accepts all options together', async () => {
    await run(
      '--force',
      '--webauthn',
      '--oauth=github',
      '--email-links',
      '--createUserModel',
      '--no-generateAuthPages',
    )

    expect(setupHandler).toHaveBeenCalledWith(
      expect.objectContaining({
        force: true,
        webauthn: true,
        oauth: 'github',
        emailLinks: true,
        createUserModel: true,
        generateAuthPages: false,
      }),
    )
  })

  it('gives every short option its own meaning', async () => {
    await run('-f', '-v', '-w', '-u', '-g', '-o', 'google')

    expect(setupHandler).toHaveBeenCalledWith(
      expect.objectContaining({
        force: true,
        verbose: true,
        webauthn: true,
        oauth: 'google',
        createUserModel: true,
        generateAuthPages: true,
      }),
    )
  })

  it('passes on a repeated `--oauth` as a list', async () => {
    await run('--oauth', 'google', '--oauth', 'github')

    expect(setupHandler).toHaveBeenCalledWith(
      expect.objectContaining({ oauth: ['google', 'github'] }),
    )
  })

  it('passes on `--no-oauth` as `false`, and records nothing about it', async () => {
    await run('--no-oauth')

    expect(setupHandler).toHaveBeenCalledWith(
      expect.objectContaining({ oauth: false }),
    )
    expect(recordTelemetryAttributes).toHaveBeenCalledWith(
      expect.objectContaining({ oauth: undefined }),
    )
  })

  it('rejects `--oauth` without a value', async () => {
    await expect(run('--oauth')).rejects.toThrow(
      'Not enough arguments following: oauth',
    )
    await expect(run('--oauth', '--webauthn')).rejects.toThrow(
      'Not enough arguments following: oauth',
    )
    expect(setupHandler).not.toHaveBeenCalled()
  })

  it('prints errors from the setup handler, but does not record them', async () => {
    const originalExitCode = process.exitCode
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    setupHandler.mockRejectedValueOnce(
      new Error('Unknown OAuth provider(s): my-company-sso'),
    )

    try {
      await run('--oauth', 'my-company-sso')

      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Unknown OAuth provider(s): my-company-sso'),
      )
      expect(process.exitCode).toBe(1)
      expect(recordTelemetryError).not.toHaveBeenCalled()
    } finally {
      process.exitCode = originalExitCode
      errorSpy.mockRestore()
    }
  })

  it('rejects unknown options', async () => {
    await expect(run('--oath', 'google')).rejects.toThrow(
      'Unknown argument: oath',
    )
    expect(setupHandler).not.toHaveBeenCalled()
  })

  it('records that OAuth is used, but not the value', async () => {
    await run('--oauth', 'my-company-sso')

    expect(recordTelemetryAttributes).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'setup auth dbAuth', oauth: true }),
    )
    expect(
      JSON.stringify(vi.mocked(recordTelemetryAttributes).mock.calls),
    ).not.toContain('my-company-sso')
  })

  it('records nothing about OAuth when the option is left out', async () => {
    await run()

    expect(recordTelemetryAttributes).toHaveBeenCalledWith(
      expect.objectContaining({ oauth: undefined }),
    )
  })
})

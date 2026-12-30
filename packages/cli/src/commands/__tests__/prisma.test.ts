import fs from 'node:fs'

import execa from 'execa'
import { vi, beforeEach, afterEach, test, expect } from 'vitest'

import type * as ProjectConfig from '@cedarjs/project-config'

vi.mock('@cedarjs/project-config/packageManager', () => ({
  findLocalBin: () => undefined,
  getPackageManager: () => 'yarn',
}))

vi.mock('@cedarjs/project-config', async (importOriginal) => {
  const originalProjectConfig = await importOriginal<typeof ProjectConfig>()
  return {
    ...originalProjectConfig,
    getPaths: () => {
      return {
        api: {
          prismaConfig:
            '/Users/bazinga/My Projects/rwprj/rwprj/api/prisma.config.js',
        },
        base: '/Users/bazinga/My Projects/rwprj/rwprj',
      }
    },
  }
})

vi.mock('execa', () => ({
  default: {
    sync: vi.fn((cmd, params, options) => ({
      cmd,
      params,
      options,
    })),
  },
}))

vi.mock('../../lib/generatePrismaClient.js', () => ({
  generatePrismaClient: vi.fn(),
}))

import { generatePrismaClient } from '../../lib/generatePrismaClient.js'
import { handler } from '../prisma.js'

beforeEach(() => {
  vi.mocked(generatePrismaClient).mockReset().mockResolvedValue(true)
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(fs, 'existsSync').mockReturnValue(true)
  vi.mocked(execa.sync).mockClear()
})

afterEach(() => {
  vi.mocked(console).info.mockRestore()
  vi.mocked(console).log.mockRestore()
})

test('the prisma command handles spaces', async () => {
  await handler({
    _: ['prisma'],
    $0: 'cedar',
    commands: ['migrate', 'dev'],
    // options
    n: 'add bazingas',
  })

  // Values must arrive unquoted: the args are passed to execa as an array
  // without a shell, so each value is a single argv entry as-is. Quotes
  // would become part of the value prisma receives.
  expect(vi.mocked(execa.sync).mock.calls[0][1]).toEqual([
    'prisma',
    'migrate',
    'dev',
    '-n',
    'add bazingas',
    '--config',
    '/Users/bazinga/My Projects/rwprj/rwprj/api/prisma.config.js',
  ])

  // The informational output is a plain, space-joined rendering of the same
  // args (matching every other formatXxx display helper, none of which
  // quote or escape their args either).
  const loggedCommand = vi
    .mocked(console.log)
    .mock.calls.flat()
    .find((line) => String(line).includes('prisma migrate dev'))
  expect(loggedCommand).toContain('-n add bazingas')
  expect(loggedCommand).toContain(
    '--config /Users/bazinga/My Projects/rwprj/rwprj/api/prisma.config.js',
  )
})

test('the prisma command does not inherit stdin', async () => {
  await handler({
    _: ['prisma'],
    $0: 'cedar',
    commands: ['migrate', 'dev'],
  })

  // stdin must not be inherited from the parent process: if it were, a
  // non-interactive invocation (CI, piped output, backgrounded) could still
  // present as a TTY to Prisma, causing it to render an interactive prompt
  // that can never be answered and hangs forever instead of failing fast.
  // stdout/stderr are still inherited so Prisma's normal output/formatting
  // reaches the user.
  expect(execa.sync).toHaveBeenNthCalledWith(
    1,
    expect.anything(),
    expect.anything(),
    expect.objectContaining({ stdio: ['pipe', 'inherit', 'inherit'] }),
  )
})

test.each([
  { commands: ['migrate', 'dev'], options: { name: 'add-bazingas' } },
  { commands: ['db', 'push'], options: {} },
])(
  'generates the Prisma client after $commands',
  async ({ commands, options }) => {
    vi.mocked(generatePrismaClient).mockImplementation(async () => {
      // The database has to be updated first
      expect(execa.sync).toHaveBeenCalledOnce()

      return true
    })

    await handler({ _: ['prisma'], $0: 'cedar', commands, ...options })

    expect(generatePrismaClient).toHaveBeenCalledExactlyOnceWith({
      verbose: false,
      force: true,
    })
  },
)

test.each([
  { commands: ['migrate', 'dev'], options: { 'create-only': true } },
  { commands: ['migrate', 'dev'], options: { help: true } },
  { commands: ['migrate', 'dev', 'help'], options: {} },
  { commands: ['migrate', 'deploy'], options: {} },
  { commands: ['db', 'seed'], options: {} },
  { commands: ['generate'], options: {} },
])(
  'does not generate the Prisma client after $commands $options',
  async ({ commands, options }) => {
    await handler({ _: ['prisma'], $0: 'cedar', commands, ...options })

    expect(execa.sync).toHaveBeenCalledOnce()
    expect(generatePrismaClient).not.toHaveBeenCalled()
  },
)

test('does not generate the Prisma client when the migration fails', async () => {
  const exit = vi.spyOn(process, 'exit').mockImplementation((code) => {
    throw new Error(`exit ${code}`)
  })
  vi.mocked(execa.sync).mockImplementationOnce(() => {
    throw Object.assign(new Error('migration failed'), { exitCode: 3 })
  })

  await expect(
    handler({ _: ['prisma'], $0: 'cedar', commands: ['migrate', 'dev'] }),
  ).rejects.toThrow('exit 3')

  expect(generatePrismaClient).not.toHaveBeenCalled()
  exit.mockRestore()
})

test('fails when the Prisma client can not be generated', async () => {
  const exit = vi.spyOn(process, 'exit').mockImplementation((code) => {
    throw new Error(`exit ${code}`)
  })
  vi.mocked(generatePrismaClient).mockResolvedValue(false)

  await expect(
    handler({ _: ['prisma'], $0: 'cedar', commands: ['migrate', 'dev'] }),
  ).rejects.toThrow('exit 1')

  exit.mockRestore()
})

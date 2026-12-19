import execa from 'execa'
import { vi, it, expect, afterAll } from 'vitest'
import createYargs from 'yargs/yargs'

import * as deployNetlify from '../netlify.js'

vi.mock('path')
vi.mock('execa', () => ({ default: vi.fn() }))
vi.mock('node:fs')

vi.mock('@cedarjs/project-config', async () => ({
  getPaths: () => ({
    base: `${__dirname}/fixtures`,
  }),
}))

vi.mock('@cedarjs/project-config/packageManager', () => ({
  getPackageManager: () => 'yarn',
}))

vi.mock('@cedarjs/cli-helpers/colors', async () => ({
  colors: Object.fromEntries(
    [
      'error',
      'warning',
      'highlight',
      'success',
      'info',
      'bold',
      'underline',
      'note',
      'tip',
      'important',
      'caution',
      'link',
    ].map((k) => [k, (s: string) => s]),
  ),
}))

vi.mock('@cedarjs/cli-helpers/telemetry', async () => ({
  recordTelemetryAttributes: vi.fn(),
}))

vi.spyOn(console, 'log').mockImplementation(() => {})

afterAll(() => {
  vi.restoreAllMocks()
})

it('should export a command', async () => {
  expect(deployNetlify.command).toMatch(/netlify/)
})

it('should export a description', async () => {
  expect(deployNetlify.description).toMatch('Build command for Netlify deploy')
})

it('should export a builder function', async () => {
  const yargs = createYargs([])
  vi.spyOn(yargs, 'option')

  deployNetlify.builder(yargs)

  expect(yargs.option).toHaveBeenCalledWith('build', {
    description: 'Build for production',
    type: 'boolean',
    default: 'true',
  })
  expect(yargs.option).toHaveBeenCalledWith('prisma', {
    description: 'Apply database migrations',
    type: 'boolean',
    default: 'true',
  })
})

it('should export a handler function', async () => {
  // yargs sets both the option and its alias, and deployHandler reads `dm`
  const argv = { build: true, prisma: false, dataMigrate: true, dm: true }
  await deployNetlify.handler(argv)

  expect(execa).toHaveBeenCalledWith(
    'yarn cedar build --verbose && yarn cedar data-migrate up',
    {
      shell: true,
      stdio: 'inherit',
      cwd: expect.stringContaining('fixtures'),
      extendEnv: true,
      cleanup: true,
    },
  )
})

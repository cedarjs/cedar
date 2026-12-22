import type * as Listr2Module from 'listr2'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as ProjectConfigModule from '@cedarjs/project-config'

import { handler } from '../upgradeHandler.js'

const listrInstances = vi.hoisted(
  (): Listr2Module.Listr<Listr2Module.ListrContext, 'silent'>[] => [],
)

vi.mock('listr2', async (importOriginal) => {
  const listr2 = await importOriginal<typeof Listr2Module>()

  class RecordingListr extends listr2.Listr<
    Listr2Module.ListrContext,
    'silent'
  > {
    constructor(
      ...args: ConstructorParameters<
        typeof listr2.Listr<Listr2Module.ListrContext, 'silent'>
      >
    ) {
      const [tasks, options] = args
      super(tasks, { ...options, renderer: 'silent' })
      listrInstances.push(this)
    }
  }

  return { ...listr2, Listr: RecordingListr }
})

vi.mock('latest-version', () => ({
  default: vi.fn(async () => '7.2.1'),
}))

vi.mock('../preUpgradeScripts.js', () => ({
  runPreUpgradeScripts: vi.fn(async (ctx: Record<string, unknown>) => {
    ctx.preUpgradeError = 'Deprecated component detected: RedwoodProvider'
  }),
}))

vi.mock('@cedarjs/cli-helpers/telemetry', () => ({
  recordTelemetryAttributes: vi.fn(),
}))

vi.mock('@cedarjs/cli-helpers/packageManager', () => ({
  dedupe: vi.fn(() => 'dedupe'),
  dedupeIsSupported: vi.fn(() => true),
  install: vi.fn(() => 'install'),
  installationErrorMessage: vi.fn(() => 'Installation failed'),
  prettyPrintCedarCommand: vi.fn((cmd: string) => cmd),
}))

vi.mock('@cedarjs/project-config/packageManager', () => ({
  getPackageManager: vi.fn(() => 'yarn'),
}))

vi.mock('@cedarjs/project-config', async (importOriginal) => ({
  ...(await importOriginal<typeof ProjectConfigModule>()),
  getConfig: vi.fn(() => ({ notifications: { versionUpdates: [] } })),
}))

describe('upgrade handler', () => {
  beforeEach(() => {
    listrInstances.length = 0
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("doesn't report success when a pre-upgrade check stopped the upgrade", async () => {
    await handler({ tag: '7.2.1', yes: true })

    expect(listrInstances).toHaveLength(1)
    const titles = listrInstances[0].tasks.map((task) => task.title)

    expect(titles.join('\n')).not.toMatch(/upgraded to CedarJS/)
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('Deprecated component detected'),
    )
    expect(process.exit).toHaveBeenCalledWith(1)
  })
})

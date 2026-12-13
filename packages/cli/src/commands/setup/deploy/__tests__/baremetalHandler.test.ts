import path from 'node:path'

import { vi, describe, it, expect, beforeEach } from 'vitest'

const { mockAddFilesTask, mockProjectRootIsEsm } = vi.hoisted(() => ({
  mockAddFilesTask: vi.fn((_options: { files: { path: string }[] }) => ({
    title: 'files',
    task: () => {},
  })),
  mockProjectRootIsEsm: vi.fn(() => false),
}))

vi.mock('../../../../lib/index.js', async (importOriginal) => {
  const originalLib = await importOriginal<object>()

  return {
    ...originalLib,
    getPaths: () => ({
      base: '/mock/project',
      web: { src: '/mock/project/web/src' },
    }),
    addPackagesTask: async () => ({ title: 'packages', task: () => {} }),
    printSetupNotes: () => ({ title: 'notes', task: () => {} }),
  }
})

vi.mock('@cedarjs/project-config', async (importOriginal) => {
  const originalProjectConfig = await importOriginal<object>()

  return {
    ...originalProjectConfig,
    projectRootIsEsm: mockProjectRootIsEsm,
  }
})

vi.mock('@cedarjs/project-config/packageManager', () => ({
  getPackageManager: () => 'yarn',
}))

vi.mock('../helpers/index.js', () => ({
  addFilesTask: mockAddFilesTask,
}))

vi.mock('@cedarjs/telemetry', () => ({
  errorTelemetry: vi.fn(),
}))

const { handler } = await import('../providers/baremetalHandler.js')

const writtenPaths = () =>
  mockAddFilesTask.mock.calls[0][0].files.map((file) => file.path)

describe('baremetal setup handler', () => {
  beforeEach(() => {
    mockAddFilesTask.mockClear()
  })

  it('writes ecosystem.config.js in CommonJS projects', async () => {
    mockProjectRootIsEsm.mockReturnValue(false)

    await handler({ force: false })

    expect(writtenPaths()).toContain(
      path.join('/mock/project', 'ecosystem.config.js'),
    )
    expect(writtenPaths()).not.toContain(
      path.join('/mock/project', 'ecosystem.config.cjs'),
    )
  })

  it('writes ecosystem.config.cjs in ESM projects', async () => {
    mockProjectRootIsEsm.mockReturnValue(true)

    await handler({ force: false })

    expect(writtenPaths()).toContain(
      path.join('/mock/project', 'ecosystem.config.cjs'),
    )
    expect(writtenPaths()).not.toContain(
      path.join('/mock/project', 'ecosystem.config.js'),
    )
  })
})

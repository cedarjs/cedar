import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TestProject, TestSpecification } from 'vitest/node'

import setup from '../vitest-api.global-setup.js'

const { getTestDatabaseFingerprint, loadProjectEnvFiles, resetTestDatabase } =
  vi.hoisted(() => ({
    getTestDatabaseFingerprint: vi.fn(),
    loadProjectEnvFiles: vi.fn(),
    resetTestDatabase: vi.fn(),
  }))

vi.mock('../loadProjectEnvFiles.js', () => ({
  loadProjectEnvFiles,
}))

vi.mock('../resetTestDatabase.js', () => ({
  getTestDatabaseFingerprint,
  resetTestDatabase,
}))

type RerunListener = (specifications: TestSpecification[]) => Promise<void>

/**
 * A stand-in for the api project, exposing the listener the global setup
 * registers for reruns.
 */
function createProject(testEnv: Record<string, string> = {}) {
  const listeners: RerunListener[] = []
  const onTestsRerun = (listener: RerunListener) => {
    listeners.push(listener)
  }
  const provide = vi.fn()
  // The global setup only uses `onTestsRerun`, `provide` and the project's
  // identity
  const project = {
    onTestsRerun,
    provide,
    config: { env: testEnv },
  } as unknown as TestProject

  return {
    project,
    provide,
    listeners,
    rerun: (specProject: TestProject = project) => {
      // The global setup only reads `project` off a specification
      const spec = { project: specProject } as unknown as TestSpecification

      return listeners[0]([spec])
    },
  }
}

beforeEach(() => {
  getTestDatabaseFingerprint.mockReset()
  resetTestDatabase.mockReset()
  loadProjectEnvFiles.mockReset()
  getTestDatabaseFingerprint.mockResolvedValue('schema-1')

  delete process.env.CEDAR_SKIP_DB_PUSH
})

describe('api global setup', () => {
  it('resets the test database once', async () => {
    const { project } = createProject()

    await setup(project)

    expect(resetTestDatabase).toHaveBeenCalledTimes(1)
  })

  it("loads the project's .env files before resetting the test database", async () => {
    const { project } = createProject()

    await setup(project)

    expect(loadProjectEnvFiles).toHaveBeenCalledTimes(1)
    expect(loadProjectEnvFiles.mock.invocationCallOrder[0]).toBeLessThan(
      resetTestDatabase.mock.invocationCallOrder[0],
    )
  })

  it("reads the database settings from the project's test.env on top of the process environment", async () => {
    process.env.TEST_DATABASE_URL = 'postgres://host:5432/from_process_env'
    const { project, rerun } = createProject({
      TEST_DATABASE_URL: 'postgres://host:5432/from_test_env',
    })

    await setup(project)
    getTestDatabaseFingerprint.mockResolvedValue('schema-2')
    await rerun()

    for (const mock of [getTestDatabaseFingerprint, resetTestDatabase]) {
      expect(mock).toHaveBeenCalledTimes(2)
      for (const [env] of mock.mock.calls) {
        expect(env.TEST_DATABASE_URL).toBe('postgres://host:5432/from_test_env')
      }
    }

    delete process.env.TEST_DATABASE_URL
  })

  it("skips the reset when the project's test.env sets CEDAR_SKIP_DB_PUSH", async () => {
    const { project } = createProject({ CEDAR_SKIP_DB_PUSH: '1' })

    await setup(project)

    expect(resetTestDatabase).not.toHaveBeenCalled()
  })

  it('does not reset the test database when CEDAR_SKIP_DB_PUSH is set', async () => {
    process.env.CEDAR_SKIP_DB_PUSH = '1'
    const { project, listeners } = createProject()

    await setup(project)

    expect(resetTestDatabase).not.toHaveBeenCalled()
    expect(listeners).toHaveLength(0)
  })

  it('fails the run when the reset fails', async () => {
    resetTestDatabase.mockRejectedValue(new Error('Failed to reset'))
    const { project } = createProject()

    await expect(setup(project)).rejects.toThrow('Failed to reset')
  })

  it('does not reset again on a rerun with an unchanged schema', async () => {
    const { project, rerun } = createProject()
    await setup(project)

    await rerun()

    expect(resetTestDatabase).toHaveBeenCalledTimes(1)
  })

  it('resets again on a rerun after the schema changed, and only once per change', async () => {
    const { project, rerun } = createProject()
    await setup(project)

    getTestDatabaseFingerprint.mockResolvedValue('schema-2')
    await rerun()
    await rerun()

    expect(resetTestDatabase).toHaveBeenCalledTimes(2)
  })

  it("does not reset on a rerun of another project's test files", async () => {
    const { project, rerun } = createProject()
    await setup(project)

    getTestDatabaseFingerprint.mockResolvedValue('schema-2')
    await rerun(createProject().project)

    expect(resetTestDatabase).toHaveBeenCalledTimes(1)
  })

  it('resets on every rerun while the schema cannot be read', async () => {
    const { project, rerun } = createProject()
    await setup(project)

    getTestDatabaseFingerprint.mockResolvedValue(undefined)
    await rerun()
    await rerun()

    expect(resetTestDatabase).toHaveBeenCalledTimes(3)
  })

  it('hands a failed reset on a rerun to the test files without throwing, and retries on the next rerun', async () => {
    const { project, provide, rerun } = createProject()
    await setup(project)
    expect(provide).toHaveBeenLastCalledWith('cedarTestDatabaseError', '')

    getTestDatabaseFingerprint.mockResolvedValue('schema-2')
    resetTestDatabase.mockRejectedValueOnce(new Error('Failed to reset'))
    await expect(rerun()).resolves.toBeUndefined()
    expect(provide).toHaveBeenLastCalledWith(
      'cedarTestDatabaseError',
      'Failed to reset',
    )

    await rerun()

    expect(resetTestDatabase).toHaveBeenCalledTimes(3)
    expect(provide).toHaveBeenLastCalledWith('cedarTestDatabaseError', '')
  })
})

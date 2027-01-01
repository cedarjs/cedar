import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TestProject, TestSpecification } from 'vitest/node'

import setup from '../vitest-api.global-setup.js'

const {
  checkUnpreparedTestDatabase,
  loadProjectEnvFiles,
  prepareTestDatabase,
  readTestDatabaseSchema,
} = vi.hoisted(() => ({
  checkUnpreparedTestDatabase: vi.fn(),
  loadProjectEnvFiles: vi.fn(),
  prepareTestDatabase: vi.fn(),
  readTestDatabaseSchema: vi.fn(),
}))

vi.mock('../loadProjectEnvFiles.js', () => ({
  loadProjectEnvFiles,
}))

vi.mock('../resetTestDatabase.js', () => ({
  checkUnpreparedTestDatabase,
  prepareTestDatabase,
}))

vi.mock('../testDatabaseSchema.js', () => ({
  readTestDatabaseSchema,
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
    rerun: (specProject: TestProject = project) => {
      // The global setup only reads `project` off a specification
      const spec = { project: specProject } as unknown as TestSpecification

      return listeners[0]([spec])
    },
  }
}

const schema = { provider: 'sqlite', tables: ['User'] }

beforeEach(() => {
  checkUnpreparedTestDatabase.mockReset()
  prepareTestDatabase.mockReset()
  loadProjectEnvFiles.mockReset()
  readTestDatabaseSchema.mockReset()
  readTestDatabaseSchema.mockResolvedValue(schema)

  delete process.env.CEDAR_SKIP_DB_PUSH
  delete process.env.CEDAR_FORCE_DB_PUSH
})

describe('api global setup', () => {
  it('prepares the test database once, resetting it only when needed', async () => {
    const { project } = createProject()

    await setup(project)

    expect(prepareTestDatabase).toHaveBeenCalledTimes(1)
    expect(prepareTestDatabase).toHaveBeenCalledWith({
      force: false,
      env: expect.any(Object),
    })
  })

  it("loads the project's .env files before preparing the test database", async () => {
    const { project } = createProject()

    await setup(project)

    expect(loadProjectEnvFiles).toHaveBeenCalledTimes(1)
    expect(loadProjectEnvFiles.mock.invocationCallOrder[0]).toBeLessThan(
      prepareTestDatabase.mock.invocationCallOrder[0],
    )
  })

  it("reads the database settings from the project's test.env on top of the process environment", async () => {
    process.env.TEST_DATABASE_URL = 'postgres://host:5432/from_process_env'
    const { project, rerun } = createProject({
      TEST_DATABASE_URL: 'postgres://host:5432/from_test_env',
    })

    await setup(project)
    await rerun()

    expect(prepareTestDatabase).toHaveBeenCalledTimes(2)
    for (const [options] of prepareTestDatabase.mock.calls) {
      expect(options.env.TEST_DATABASE_URL).toBe(
        'postgres://host:5432/from_test_env',
      )
    }

    delete process.env.TEST_DATABASE_URL
  })

  it("skips the test database when the project's test.env sets CEDAR_SKIP_DB_PUSH", async () => {
    const { project } = createProject({ CEDAR_SKIP_DB_PUSH: '1' })

    await setup(project)

    expect(prepareTestDatabase).not.toHaveBeenCalled()
  })

  it('forces the reset when CEDAR_FORCE_DB_PUSH is set', async () => {
    process.env.CEDAR_FORCE_DB_PUSH = '1'
    const { project } = createProject()

    await setup(project)

    expect(prepareTestDatabase).toHaveBeenCalledWith({
      force: true,
      env: expect.any(Object),
    })
  })

  it('does not touch the test database when CEDAR_SKIP_DB_PUSH is set', async () => {
    process.env.CEDAR_SKIP_DB_PUSH = '1'
    process.env.CEDAR_FORCE_DB_PUSH = '1'
    const { project, rerun } = createProject()

    await setup(project)
    await rerun()

    expect(prepareTestDatabase).not.toHaveBeenCalled()
  })

  it('checks that the test database can be used when CEDAR_SKIP_DB_PUSH is set', async () => {
    checkUnpreparedTestDatabase.mockRejectedValue(new Error("Can't use it"))
    const { project } = createProject({
      CEDAR_SKIP_DB_PUSH: '1',
      DATABASE_URL: 'postgres://localhost/from_test_env',
    })

    await expect(setup(project)).rejects.toThrow("Can't use it")

    expect(checkUnpreparedTestDatabase).toHaveBeenCalledWith(
      expect.objectContaining({
        DATABASE_URL: 'postgres://localhost/from_test_env',
      }),
    )
  })

  it('fails the run when preparing the test database fails', async () => {
    prepareTestDatabase.mockRejectedValue(new Error('Failed to reset'))
    const { project } = createProject()

    await expect(setup(project)).rejects.toThrow('Failed to reset')
  })

  it('prepares the test database again before a rerun, without forcing a reset', async () => {
    process.env.CEDAR_FORCE_DB_PUSH = '1'
    const { project, rerun } = createProject()
    await setup(project)

    await rerun()

    expect(prepareTestDatabase).toHaveBeenCalledTimes(2)
    expect(prepareTestDatabase).toHaveBeenLastCalledWith({
      env: expect.any(Object),
    })
  })

  it("does nothing on a rerun of another project's test files", async () => {
    const { project, rerun } = createProject()
    await setup(project)

    await rerun(createProject().project)

    expect(prepareTestDatabase).toHaveBeenCalledTimes(1)
  })

  it('hands a failure on a rerun to the test files without throwing, and clears it once a rerun succeeds', async () => {
    const { project, provide, rerun } = createProject()
    await setup(project)
    expect(provide).toHaveBeenLastCalledWith('cedarTestDatabaseError', '')

    prepareTestDatabase.mockRejectedValueOnce(new Error('Failed to reset'))
    await expect(rerun()).resolves.toBeUndefined()
    expect(provide).toHaveBeenLastCalledWith(
      'cedarTestDatabaseError',
      'Failed to reset',
    )

    await rerun()

    expect(provide).toHaveBeenLastCalledWith('cedarTestDatabaseError', '')
  })

  it.each(['0', '1'])(
    'reads the schema once for all test files and again before a rerun (CEDAR_SKIP_DB_PUSH=%s)',
    async (skipDbPush) => {
      process.env.CEDAR_SKIP_DB_PUSH = skipDbPush
      const { project, provide, rerun } = createProject()

      await setup(project)

      expect(readTestDatabaseSchema).toHaveBeenCalledTimes(1)
      expect(provide).toHaveBeenCalledWith('cedarTestDatabaseSchema', schema)

      const newSchema = { provider: 'sqlite', tables: ['User', 'Post'] }
      readTestDatabaseSchema.mockResolvedValue(newSchema)
      await rerun()

      expect(provide).toHaveBeenCalledWith('cedarTestDatabaseSchema', newSchema)
    },
  )

  it("leaves a schema that can't be read to the test files that need it", async () => {
    process.env.CEDAR_SKIP_DB_PUSH = '1'
    readTestDatabaseSchema.mockRejectedValue(new Error('No schema'))
    const { project, provide } = createProject()

    await expect(setup(project)).resolves.toBeUndefined()

    expect(provide).toHaveBeenCalledWith('cedarTestDatabaseSchema', undefined)
  })
})

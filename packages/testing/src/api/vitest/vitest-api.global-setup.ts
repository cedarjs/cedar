import type { TestProject } from 'vitest/node'

import { loadProjectEnvFiles } from './loadProjectEnvFiles.js'
import {
  getTestDatabaseFingerprint,
  resetTestDatabase,
} from './resetTestDatabase.js'

/**
 * Resets the test database once for the whole run. Vitest calls a project's
 * global setup a single time, before the first test file, and only when the
 * run includes test files from that project. The api test files run one at a
 * time and every one of them starts by emptying the tables, so one reset
 * serves every file.
 *
 * In watch mode the same process keeps rerunning tests, so before a rerun
 * the database is reset again if the Prisma schema (or, with
 * `TEST_DATABASE_STRATEGY=reset`, the migrations) changed since the last
 * reset.
 */
export default async function setup(project: TestProject) {
  // The global setup runs in Vitest's main process, which has only read the
  // project's .env files when it was started through `cedar test`
  loadProjectEnvFiles()

  // The environment the api tests run with: Vitest gives its workers this
  // process's environment with the project's `test.env` on top. Reading the
  // database settings from the same combination keeps the database that is
  // reset here the one the tests use.
  const env: NodeJS.ProcessEnv = { ...process.env, ...project.config.env }

  if (env.CEDAR_SKIP_DB_PUSH === '1') {
    return
  }

  // Read before the reset, so that a change made while the reset is running
  // is picked up by the next rerun
  let fingerprint = await getTestDatabaseFingerprint(env)
  await resetTestDatabase(env)
  project.provide('cedarTestDatabaseError', '')

  project.onTestsRerun(async (specifications) => {
    // Vitest calls this for every rerun, including ones that only cover
    // other projects' test files
    if (!specifications.some((spec) => spec.project === project)) {
      return
    }

    const currentFingerprint = await getTestDatabaseFingerprint(env)

    if (
      currentFingerprint !== undefined &&
      currentFingerprint === fingerprint
    ) {
      return
    }

    try {
      await resetTestDatabase(env)
      fingerprint = currentFingerprint
      project.provide('cedarTestDatabaseError', '')
    } catch (e) {
      // An error thrown here would end the watch process. The reason is
      // handed to the test files instead (see `vitest-api.setup.ts`), which
      // fail with it rather than run against a database in an unknown state.
      // Clearing the fingerprint makes the next rerun try the reset again.
      fingerprint = undefined
      project.provide(
        'cedarTestDatabaseError',
        e instanceof Error ? e.message : String(e),
      )
    }
  })
}

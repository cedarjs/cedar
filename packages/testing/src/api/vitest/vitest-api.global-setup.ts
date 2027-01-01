import type { TestProject } from 'vitest/node'

import { loadProjectEnvFiles } from './loadProjectEnvFiles.js'
import {
  checkUnpreparedTestDatabase,
  prepareTestDatabase,
} from './resetTestDatabase.js'
import { readTestDatabaseSchema } from './testDatabaseSchema.js'

/**
 * Gets the test database ready once for the whole run. Vitest calls a
 * project's global setup a single time, before the first test file, and only
 * when the run includes test files from that project. The api test files run
 * one at a time and every one of them starts by emptying the tables, so one
 * database structure serves every file.
 *
 * `prepareTestDatabase()` only resets the database when the Prisma schema
 * (or, with `TEST_DATABASE_STRATEGY=reset`, the migrations) differs from
 * what the database was last reset to. In watch mode the same process keeps
 * rerunning tests, so the same check runs before each rerun.
 */
export default async function setup(project: TestProject) {
  // The global setup runs in Vitest's main process, which has only read the
  // project's .env files when it was started through `cedar test`
  loadProjectEnvFiles()

  // The environment the api tests run with: Vitest gives its workers this
  // process's environment with the project's `test.env` on top. Reading the
  // database settings from the same combination keeps the database that is
  // prepared here the one the tests use.
  const env: NodeJS.ProcessEnv = { ...process.env, ...project.config.env }

  if (env.CEDAR_SKIP_DB_PUSH === '1') {
    await checkUnpreparedTestDatabase(env)
    await provideTestDatabaseSchema(project)
    project.onTestsRerun(() => provideTestDatabaseSchema(project))

    return
  }

  await prepareTestDatabase({
    force: env.CEDAR_FORCE_DB_PUSH === '1',
    env,
  })
  await provideTestDatabaseSchema(project)
  project.provide('cedarTestDatabaseError', '')

  project.onTestsRerun(async (specifications) => {
    // Vitest calls this for every rerun, including ones that only cover
    // other projects' test files
    if (!specifications.some((spec) => spec.project === project)) {
      return
    }

    try {
      await prepareTestDatabase({ env })
      await provideTestDatabaseSchema(project)
      project.provide('cedarTestDatabaseError', '')
    } catch (e) {
      // An error thrown here would end the watch process. The reason is
      // handed to the test files instead (see `vitest-api.setup.ts`), which
      // fail with it rather than run against a database in an unknown state.
      // The next rerun tries again.
      project.provide(
        'cedarTestDatabaseError',
        e instanceof Error ? e.message : String(e),
      )
    }
  })
}

/**
 * Reads the schema once for all test files. An app without a database doesn't
 * have one to read, and its tests should still run, so a failure is left to the
 * test files that do use the database.
 */
async function provideTestDatabaseSchema(project: TestProject) {
  const schema = await readTestDatabaseSchema().catch(() => undefined)

  project.provide('cedarTestDatabaseSchema', schema)
}

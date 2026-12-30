import type { Environment } from 'vitest/runtime'

import { resolveTestDatabaseUrl } from '../checkTestDatabase.js'

import { loadProjectEnvFiles } from './loadProjectEnvFiles.js'

/**
 * Points the api tests at the test database. Vitest sets an environment up
 * once per test file, so the work that only has to happen once per run
 * (checking and resetting the test database) lives in the project's global
 * setup, `vitest-api.global-setup.ts`.
 */
const CedarApiVitestEnvironment: Environment = {
  name: 'cedar-api',
  viteEnvironment: 'ssr',

  async setup() {
    loadProjectEnvFiles()

    // A worker can run several test files, and the name of the test database can
    // come from the app's own DATABASE_URL, which is replaced below
    process.env.CEDAR_APP_DATABASE_URL ??= process.env.DATABASE_URL ?? ''
    process.env.DATABASE_URL = resolveTestDatabaseUrl().url

    return {
      teardown() {},
    }
  },
}

export default CedarApiVitestEnvironment

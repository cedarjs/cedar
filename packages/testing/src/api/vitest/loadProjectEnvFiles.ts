import path from 'node:path'

import { config as loadDotEnv } from 'dotenv-defaults'

import { getPaths } from '@cedarjs/project-config'

/**
 * Loads the project's `.env` and `.env.defaults` files. They're read from the
 * project root, not from the current working directory, so running `vitest`
 * from inside the `api/` directory finds them too. Values already set in
 * `process.env` are not overwritten.
 */
export function loadProjectEnvFiles() {
  const { base } = getPaths()

  loadDotEnv({
    path: path.join(base, '.env'),
    defaults: path.join(base, '.env.defaults'),
  })
}

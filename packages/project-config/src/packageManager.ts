import fs from 'node:fs'
import path from 'node:path'

import { getPaths } from './paths.js'

export type PackageManager = 'yarn' | 'npm' | 'pnpm'

let packageManagerCache: PackageManager | undefined

/**
 * Returns the package manager used by the Cedar project. Falls back to 'yarn'
 * if we can't determine what package manager the project uses
 */
export function getPackageManager(): PackageManager {
  if (packageManagerCache) {
    return packageManagerCache
  }

  const base = getPaths().base
  packageManagerCache = 'yarn'

  /**
   * The `npm_config_user_agent` environment variable contains the user agent
   * string, which includes the package manager name (yarn, npm, or pnpm) and
   * version.
   *
   * Example values:
   *  - yarn/4.13.0 npm/? node/v24.13.1 darwin arm64
   *  - npm/11.8.0 node/v24.13.1 darwin arm64 workspaces/false
   */
  const envPackageManager = process.env.npm_config_user_agent
    ?.split(' ')[0]
    ?.split('/')[0]

  if (isPackageManager(envPackageManager)) {
    packageManagerCache = envPackageManager
  } else if (fs.existsSync(path.join(base, 'yarn.lock'))) {
    packageManagerCache = 'yarn'
  } else if (fs.existsSync(path.join(base, 'pnpm-lock.yaml'))) {
    packageManagerCache = 'pnpm'
  } else if (fs.existsSync(path.join(base, 'package-lock.json'))) {
    packageManagerCache = 'npm'
  }

  return packageManagerCache
}

function isPackageManager(pm?: string): pm is PackageManager {
  return pm === 'yarn' || pm === 'npm' || pm === 'pnpm'
}

export function resetPackageManagerCache() {
  packageManagerCache = undefined
}

/**
 * Gets a string suitable for displaying to the user when telling them to run a
 * Cedar bin command, like `yarn cedar upgrade` or
 * `yarn cedar generate page home /`.
 *
 * This is a duplicate of what's in `cli-helpers/packageManager`. Please
 * prefer the other one if you can. This one is only here for packages that
 * can't import cli-helpers.
 * TODO: Remove this one when we've fully moved to tree-shakable ESM sub-path
 * imports
 */
export function prettyPrintCedarCommand(args: string[]): string {
  const packageManager = getPackageManager()

  const packageManagerBin = packageManager === 'npm' ? 'npx' : packageManager

  return `${packageManagerBin} cedar ${args.join(' ')}`
}

/**
 * Returns the path to `bin` in the closest `node_modules/.bin` directory at or
 * above `cwd`, or `undefined` if there is none (for example with Yarn PnP).
 *
 * Running that path directly, rather than through `npx <bin>`, is what makes
 * bins work on Windows. npx runs the bin by its quoted bare name, and when
 * cmd.exe runs a `.cmd` shim that way, `%~dp0` in the shim expands to the
 * current directory instead of the shim's own directory. The `.cmd` shims
 * that Yarn and pnpm write use `%~dp0` to find the bin's script, so they fail
 * with "Cannot find module". See https://github.com/npm/cli/issues/10344
 *
 * The returned path has no file extension. On Windows execa (through
 * cross-spawn) resolves it to the `.cmd` shim next to it.
 */
export function findLocalBin(bin: string, cwd: string = process.cwd()) {
  let dir = path.resolve(cwd)
  let parentDir = path.dirname(dir)

  while (!fs.existsSync(path.join(dir, 'node_modules', '.bin', bin))) {
    if (parentDir === dir) {
      return undefined
    }

    dir = parentDir
    parentDir = path.dirname(dir)
  }

  return path.join(dir, 'node_modules', '.bin', bin)
}

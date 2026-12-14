import execa from 'execa'
import type {
  Options as ExecaOptions,
  SyncOptions as ExecaSyncOptions,
} from 'execa'

import {
  findLocalBin,
  getPackageManager,
} from '@cedarjs/project-config/packageManager'

/**
 * Run a script defined in package.json "scripts".
 *
 * - yarn:  `yarn <script> [args]`
 * - npm:   `npm run <script> [-- args]`
 * - pnpm:  `pnpm <script> [args]`
 */
export function runScript(
  script: string,
  args: string[] = [],
  options?: ExecaOptions,
) {
  const pm = getPackageManager()

  if (pm === 'npm') {
    const npmArgs =
      args.length > 0 ? ['run', script, '--', ...args] : ['run', script]
    return execa(pm, npmArgs, options)
  }

  return execa(pm, [script, ...args], options)
}

/**
 * Synchronous variant of {@link runScript}.
 */
export function runScriptSync(
  script: string,
  args: string[] = [],
  options?: ExecaSyncOptions,
) {
  const pm = getPackageManager()

  if (pm === 'npm') {
    // `npm run` without a script name lists available scripts (same as
    // `yarn run` / `pnpm run`). Passing `['run', 'run']` would try to run a
    // script named "run" which doesn't exist.
    if (script === 'run' && args.length === 0) {
      return execa.sync(pm, ['run'], options)
    }

    const npmArgs =
      args.length > 0 ? ['run', script, '--', ...args] : ['run', script]
    return execa.sync(pm, npmArgs, options)
  }

  return execa.sync(pm, [script, ...args], options)
}

/**
 * Run a script in a workspace.
 *
 * - yarn:  `yarn workspace <workspace> <script> [args]`
 * - npm:   `npm run <script> -w <workspace> [-- args]`
 * - pnpm:  `pnpm <script> --filter <workspace> [-- args]`
 */
export function runWorkspaceScript(
  workspace: string,
  script: string,
  args: string[] = [],
  options?: ExecaOptions,
) {
  const pm = getPackageManager()

  if (pm === 'yarn') {
    return execa(pm, ['workspace', workspace, script, ...args], options)
  }

  if (pm === 'npm') {
    const npmArgs =
      args.length > 0
        ? ['run', script, '-w', workspace, '--', ...args]
        : ['run', script, '-w', workspace]
    return execa(pm, npmArgs, options)
  }

  // pnpm
  const pnpmArgs =
    args.length > 0
      ? [script, '--filter', workspace, '--', ...args]
      : [script, '--filter', workspace]
  return execa(pm, pnpmArgs, options)
}

/**
 * Run a local binary from node_modules/.bin (PnP-safe for Yarn).
 * Does not support running transitive dependencies, like prisma
 *
 * - yarn:  `yarn <bin> [args]`
 * - npm:   `npx <bin> [args]`
 * - pnpm:  `pnpm exec <bin> [args]`
 */
export function runBin(
  bin: string,
  args: string[] = [],
  options?: ExecaOptions,
) {
  const pm = getPackageManager()

  if (pm === 'npm') {
    return execa('npx', [bin, ...args], options)
  }

  if (pm === 'pnpm') {
    return execa(pm, ['exec', bin, ...args], options)
  }

  // yarn
  return execa(pm, [bin, ...args], options)
}

/** Synchronous variant of {@link runBin} */
export function runBinSync(
  bin: string,
  args: string[] = [],
  options?: ExecaSyncOptions,
) {
  const pm = getPackageManager()

  if (pm === 'npm') {
    return execa.sync('npx', [bin, ...args], options)
  }

  if (pm === 'pnpm') {
    return execa.sync(pm, ['exec', bin, ...args], options)
  }

  // yarn
  return execa.sync(pm, [bin, ...args], options)
}

// `runBin`/`runBinSync` don't work for transitive dependencies because they
// use `yarn <bin>` for yarn, and yarn requires the bin to be a direct
// dependency of the project. Cedar apps get some dependencies, like Prisma,
// as a transitive dependency via the framework, so `yarn prisma` wouldn't
// work.
// For npm and yarn the bin in the closest `node_modules/.bin` is run directly
// (see `findLocalBin` for why that matters on Windows). Without one, `npx` is
// used. It also finds transitive dependencies, or downloads the dependency if
// it can't find it, which is the case for Yarn PnP. `npx` however verifies the
// `devEngines.packageManager` field, which we add for pnpm. So we can't use
// `npx` for all package managers we support. pnpm does however support
// `pnpm exec` also for transitive dependencies, so we use that
export function runTransitiveBin(
  bin: string,
  args: string[] = [],
  options?: ExecaOptions,
) {
  const pm = getPackageManager()

  if (pm === 'pnpm') {
    return execa(pm, ['exec', bin, ...args], options)
  }

  // npm and yarn
  const localBin = findLocalBin(bin, options?.cwd)

  if (localBin) {
    return execa(localBin, args, options)
  }

  return execa('npx', [bin, ...args], options)
}

/** Synchronous variant of {@link runTransitiveBin} */
export function runTransitiveBinSync(
  bin: string,
  args: string[] = [],
  options?: ExecaSyncOptions,
) {
  const pm = getPackageManager()

  if (pm === 'pnpm') {
    return execa.sync(pm, ['exec', bin, ...args], options)
  }

  // npm and yarn
  const localBin = findLocalBin(bin, options?.cwd)

  if (localBin) {
    return execa.sync(localBin, args, options)
  }

  return execa.sync('npx', [bin, ...args], options)
}

/**
 * Run a local binary in a workspace context.
 *
 * - yarn:  `yarn workspace <workspace> <bin> [args]`
 * - npm:   `npm exec -w <workspace> -- <bin> [args]`
 * - pnpm:  `pnpm exec --filter <workspace> <bin> [args]`
 */
export function runWorkspaceBin(
  workspace: string,
  bin: string,
  args: string[] = [],
  options?: ExecaOptions,
) {
  const pm = getPackageManager()

  if (pm === 'yarn') {
    return execa(pm, ['workspace', workspace, bin, ...args], options)
  }

  if (pm === 'npm') {
    return execa(pm, ['exec', '-w', workspace, '--', bin, ...args], options)
  }

  // pnpm
  return execa(pm, ['exec', '--filter', workspace, bin, ...args], options)
}

/**
 * One-off package execution (equivalent to `npx`).
 *
 * - yarn:  `yarn dlx <command> [args]`
 * - npm:   `npx <command> [args]`
 * - pnpm:  `pnpm dlx <command> [args]`
 */
export function dlx(
  command: string,
  args: string[] = [],
  options?: ExecaOptions,
) {
  const pm = getPackageManager()

  if (pm === 'npm') {
    return execa('npx', [command, ...args], options)
  }

  return execa(pm, ['dlx', command, ...args], options)
}

/**
 * Returns spawn-compatible `[cmd, args]` for running a node script.
 *
 * Yarn PnP requires wrapping node via `yarn node` so module resolution works.
 * npm and pnpm use standard `node_modules`, so running `node <script>`
 * directly is sufficient.
 *
 * - yarn:  `yarn node <script>`
 * - npm:   `node <script>`
 * - pnpm:  `node <script>`
 */
export function getNodeRunnerArgs(scriptPath: string): [string, string[]] {
  const pm = getPackageManager()

  if (pm === 'yarn') {
    return ['yarn', ['node', scriptPath]]
  }

  return ['node', [scriptPath]]
}

/**
 * Run a node script via execa.
 *
 * Yarn PnP requires wrapping node via `yarn node` so module resolution works.
 * npm and pnpm use standard `node_modules`, so running `node <script>`
 * directly is sufficient.
 *
 * - yarn:  `yarn node <script>`
 * - npm:   `node <script>`
 * - pnpm:  `node <script>`
 */
export function runWithNode(scriptPath: string, options?: ExecaOptions) {
  const [cmd, args] = getNodeRunnerArgs(scriptPath)
  return execa(cmd, args, options)
}

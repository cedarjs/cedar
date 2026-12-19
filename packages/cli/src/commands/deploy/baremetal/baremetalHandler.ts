import fs from 'node:fs'
import path from 'node:path'

import boxen from 'boxen'
import execa from 'execa'
import { Listr } from 'listr2'
import * as toml from 'smol-toml'
import { env as envInterpolation } from 'string-env-interpolation'
import { titleCase } from 'title-case'

import { colors as c } from '@cedarjs/cli-helpers'
import { formatCedarCommand } from '@cedarjs/cli-helpers/packageManager/display'
import { getPackageManager } from '@cedarjs/project-config/packageManager'

import { getPaths } from '../../../lib/index.js'

import type { SshExecutor } from './SshExecutor.js'

const CONFIG_FILENAME = 'deploy.toml'
const SYMLINK_FLAGS = '-nsf'
const CURRENT_RELEASE_SYMLINK_NAME = 'current'

/**
 * Returns the pm2 ecosystem config file in the project root, or `undefined`
 * when there is none. `setup deploy baremetal` writes ecosystem.config.cjs in
 * ESM projects and ecosystem.config.js in CommonJS projects. When both exist,
 * ecosystem.config.cjs is used.
 */
export const findEcosystemConfigFile = () =>
  ['ecosystem.config.cjs', 'ecosystem.config.js'].find((file) =>
    fs.existsSync(path.join(getPaths().base, file)),
  )
const LIFECYCLE_HOOKS = ['before', 'after'] as const

/**
 * Matches the release directory names created by `cedar deploy baremetal`.
 * The default `releaseDir` is a UTC timestamp formatted as `YYYYMMDDHHmmss`
 * (see the `releaseDir` option in `../baremetal.ts`). Only directories matching
 * this pattern are removed when cleaning up old releases.
 */
export const RELEASE_DIR_PATTERN = '^[0-9]{14}$'
const releaseDirRegExp = new RegExp(RELEASE_DIR_PATTERN)

export const DEFAULT_SERVER_CONFIG = {
  port: 22,
  branch: 'main',
  packageManagerCommand: getPackageManager(),
  monitorCommand: 'pm2',
  sides: ['api', 'web'],
  keepReleases: 5,
  freeSpaceRequired: 2048,
}

// force all paths to have forward slashes so that you can deploy to *nix
// systems from a Windows system
const pathJoin = path.posix.join

// Shape of a server configuration entry from deploy.toml
export interface ServerConfig {
  host: string
  port: number
  branch: string
  username: string
  password?: string
  privateKey?: string
  privateKeyPath?: string
  passphrase?: string
  agentForward?: boolean
  path: string
  repo: string
  packageManagerCommand: string
  monitorCommand: string
  sides: string[]
  processNames?: string[]
  keepReleases: number
  freeSpaceRequired: number | string
  migrate?: boolean
}

// Shape of the yargs argv for baremetal deploy commands
export interface BaremetalYargs {
  environment: string
  releaseDir: string
  branch?: string
  firstRun?: boolean
  maintenance?: string
  rollback?: number
  df?: boolean
  update?: boolean
  install?: boolean
  migrate?: boolean
  build?: boolean
  restart?: boolean
  cleanup?: boolean
  gitCheck?: boolean
  yes?: boolean
  verbose?: boolean
}

// Lifecycle hooks structure: { before: { [task]: string[] }, after: { [task]: string[] } }
export type LifecycleHooks = {
  before: Record<string, string[]>
  after: Record<string, string[]>
}

export type DeployConfig = {
  serverConfigs: ServerConfig[]
  envLifecycle: LifecycleHooks
}

// Command config passed to lifecycle helpers
interface CommandConfig {
  yargs: BaremetalYargs
  ssh: SshExecutor
  serverConfig: ServerConfig
  serverLifecycle: LifecycleHooks
  cmdPath: string
}

export interface ListrTaskObject {
  title: string
  task: (...args: unknown[]) => unknown
  skip?: () => boolean
}

export const throwMissingConfig = (name: string) => {
  throw new Error(
    `"${name}" config option not set. See https://cedarjs.com/docs/deployment/baremetal#deploytoml`,
  )
}

export const verifyConfig = (
  config: Record<string, unknown>,
  yargs: BaremetalYargs,
) => {
  if (!yargs.environment) {
    throw new Error(
      `Must specify an environment to deploy to, ex: \`${formatCedarCommand(['deploy', 'baremetal', 'production'])}\``,
    )
  }

  if (!config[yargs.environment]) {
    throw new Error(`No servers found for environment "${yargs.environment}"`)
  }

  return true
}

export const verifyServerConfig = (config: ServerConfig) => {
  if (!config.host) {
    throwMissingConfig('host')
  }

  if (!config.path) {
    throwMissingConfig('path')
  }

  if (!config.repo) {
    throwMissingConfig('repo')
  }

  if (!/^\d+$/.test(String(config.freeSpaceRequired))) {
    throw new Error('"freeSpaceRequired" must be an integer >= 0')
  }

  return true
}

const symlinkCurrentCommand = async (
  dir: string,
  ssh: SshExecutor,
  deployPath: string,
) => {
  return await ssh.exec(deployPath, 'ln', [
    SYMLINK_FLAGS,
    dir,
    CURRENT_RELEASE_SYMLINK_NAME,
  ])
}

const restartProcessCommand = async (
  processName: string,
  ssh: SshExecutor,
  serverConfig: ServerConfig,
  deployPath: string,
) => {
  return await ssh.exec(deployPath, serverConfig.monitorCommand, [
    'restart',
    processName,
  ])
}

/**
 * Thrown by `warnIfUnpushedCommits` when the configured deploy branch (or
 * tag) doesn't exist on the deploy repo. Carries no repo details, so the
 * sanitized git error wrapper lets it pass through unchanged
 */
class DeployRefNotFoundError extends Error {}

export const serverConfigWithDefaults = (
  serverConfig: Partial<ServerConfig>,
  yargs: BaremetalYargs,
): ServerConfig => {
  return {
    ...DEFAULT_SERVER_CONFIG,
    ...serverConfig,
    branch: yargs.branch || serverConfig.branch || DEFAULT_SERVER_CONFIG.branch,
  } as ServerConfig
}

export const maintenanceTasks = (
  status: string,
  ssh: SshExecutor,
  serverConfig: ServerConfig,
) => {
  const deployPath = pathJoin(serverConfig.path, CURRENT_RELEASE_SYMLINK_NAME)
  const tasks: ListrTaskObject[] = []

  if (status === 'up') {
    tasks.push({
      title: `Enabling maintenance page...`,
      task: async () => {
        await ssh.exec(deployPath, 'cp', [
          pathJoin('web', 'dist', '200.html'),
          pathJoin('web', 'dist', '200.html.orig'),
        ])
        await ssh.exec(deployPath, 'ln', [
          SYMLINK_FLAGS,
          pathJoin('..', 'src', 'maintenance.html'),
          pathJoin('web', 'dist', '200.html'),
        ])
      },
    })

    if (serverConfig.processNames) {
      tasks.push({
        title: `Stopping ${serverConfig.processNames.join(', ')} processes...`,
        task: async () => {
          await ssh.exec(serverConfig.path, serverConfig.monitorCommand, [
            'stop',
            serverConfig.processNames!.join(' '),
          ])
        },
      })
    }
  } else if (status === 'down') {
    tasks.push({
      title: `Starting ${serverConfig.processNames?.join(', ')} processes...`,
      task: async () => {
        await ssh.exec(serverConfig.path, serverConfig.monitorCommand, [
          'start',
          serverConfig.processNames!.join(' '),
        ])
      },
    })

    if (serverConfig.processNames) {
      tasks.push({
        title: `Disabling maintenance page...`,
        task: async () => {
          await ssh.exec(deployPath, 'rm', [
            pathJoin('web', 'dist', '200.html'),
          ])
          await ssh.exec(deployPath, 'cp', [
            pathJoin('web', 'dist', '200.html.orig'),
            pathJoin('web', 'dist', '200.html'),
          ])
        },
      })
    }
  }

  return tasks
}

export const rollbackTasks = (
  count: number,
  ssh: SshExecutor,
  serverConfig: ServerConfig,
) => {
  let rollbackCount = 1

  if (parseInt(String(count)) === count) {
    rollbackCount = count
  }

  const tasks: ListrTaskObject[] = [
    {
      title: `Rolling back ${rollbackCount} release(s)...`,
      task: async () => {
        const currentLink = (
          await ssh.exec(serverConfig.path, 'readlink', ['-f', 'current'])
        ).stdout
          .split('/')
          .pop()
        const dirs = (await ssh.exec(serverConfig.path, 'ls', ['-t'])).stdout
          .split('\n')
          .filter((dir) => releaseDirRegExp.test(dir))

        const deployedIndex = dirs.indexOf(currentLink ?? '')

        // Rollback counts back from the active release, so it needs to be one
        // of the timestamp-named release directories
        if (deployedIndex === -1) {
          throw new Error(
            `Cannot rollback: \`current\` points to "${currentLink}", which ` +
              'is not a timestamp-named release directory',
          )
        }

        const rollbackIndex = deployedIndex + rollbackCount

        if (dirs[rollbackIndex]) {
          console.info('Setting symlink')
          await symlinkCurrentCommand(
            dirs[rollbackIndex],
            ssh,
            serverConfig.path,
          )
        } else {
          throw new Error(
            `Cannot rollback ${rollbackCount} release(s): ${
              dirs.length - deployedIndex - 1
            } previous release(s) available`,
          )
        }
      },
    },
  ]

  if (serverConfig.processNames) {
    for (const processName of serverConfig.processNames) {
      tasks.push({
        title: `Restarting ${processName} process...`,
        task: async () => {
          await restartProcessCommand(
            processName,
            ssh,
            serverConfig,
            serverConfig.path,
          )
        },
      })
    }
  }

  return tasks
}

export const lifecycleTask = (
  lifecycle: string,
  task: string,
  skip: boolean,
  { serverLifecycle, ssh, cmdPath }: CommandConfig,
) => {
  if (serverLifecycle[lifecycle as keyof LifecycleHooks]?.[task]) {
    const tasks: ListrTaskObject[] = []

    for (const command of serverLifecycle[lifecycle as keyof LifecycleHooks][
      task
    ]) {
      tasks.push({
        title: `${titleCase(lifecycle)} ${task}: \`${command}\``,
        task: async () => {
          await ssh.exec(cmdPath, command)
        },
        skip: () => skip,
      })
    }

    return tasks
  }
}

// wraps a given command with any defined before/after lifecycle commands
export const commandWithLifecycleEvents = ({
  name,
  config,
  skip,
  command,
}: {
  name: string
  config: CommandConfig
  skip: boolean
  command: ListrTaskObject
}) => {
  const tasks: (ListrTaskObject[] | ListrTaskObject | undefined)[] = []

  tasks.push(lifecycleTask('before', name, skip, config))
  tasks.push({ ...command, skip: () => skip })
  tasks.push(lifecycleTask('after', name, skip, config))

  return tasks.flat().filter((t): t is ListrTaskObject => Boolean(t))
}

/**
 * Builds the list of Listr tasks for a full deploy sequence.
 */
export const deployTasks = (
  yargs: BaremetalYargs,
  ssh: SshExecutor,
  serverConfig: ServerConfig,
  serverLifecycle: LifecycleHooks,
) => {
  const cmdPath = pathJoin(serverConfig.path, yargs.releaseDir)
  const config: CommandConfig = {
    yargs,
    ssh,
    serverConfig,
    serverLifecycle,
    cmdPath,
  }
  const tasks: ListrTaskObject[] = []

  tasks.push(
    ...commandWithLifecycleEvents({
      name: 'df',
      config: { ...config, cmdPath: serverConfig.path },
      skip:
        !yargs.df ||
        serverConfig.freeSpaceRequired === 0 ||
        serverConfig.freeSpaceRequired === '0',
      command: {
        title: `Checking available disk space...`,
        task: async (
          _ctx: unknown,
          task: { output: string; skip: (msg: string) => void },
        ) => {
          const { stdout } = await ssh.exec(serverConfig.path, 'df', [
            serverConfig.path,
            '|',
            'awk',
            '\'NR == 2 {print "df:"$4}\'',
          ])

          // I'm doing this because on my machine "stdout" was:
          // 'Non-interactive shell detected\n4102880'
          // Other machines might have different output
          const df = stdout.split('\n').find((line) => line.startsWith('df:'))

          if (!df || !df.startsWith('df:') || df === 'df:') {
            return task.skip(
              c.warning('Warning: Could not get disk space information'),
            )
          }

          const dfMb = parseInt(df.replace('df:', ''), 10) / 1024

          if (isNaN(dfMb)) {
            return task.skip(
              c.warning('Warning: Could not parse disk space information'),
            )
          }

          // This will only show if --verbose is passed
          task.output = `Available disk space: ${dfMb}MB`

          const freeSpaceRequired = parseInt(
            String(serverConfig.freeSpaceRequired ?? 2048),
            10,
          )

          if (dfMb < freeSpaceRequired) {
            throw new Error(
              `Not enough disk space. You need at least ${freeSpaceRequired}` +
                `MB free space to continue. (Currently ${Math.round(dfMb)}MB ` +
                'available)',
            )
          }
        },
      },
    }),
  )

  tasks.push(
    ...commandWithLifecycleEvents({
      name: 'update',
      config: { ...config, cmdPath: serverConfig.path },
      skip: !yargs.update,
      command: {
        title: `Cloning \`${serverConfig.branch}\` branch...`,
        task: async () => {
          await ssh.exec(serverConfig.path, 'git', [
            'clone',
            `--branch=${serverConfig.branch}`,
            `--depth=1`,
            serverConfig.repo,
            yargs.releaseDir,
          ])
        },
      },
    }),
  )

  tasks.push(
    ...commandWithLifecycleEvents({
      name: 'symlinkEnv',
      config,
      skip: !yargs.update,
      command: {
        title: `Symlink .env...`,
        task: async () => {
          await ssh.exec(cmdPath, 'ln', [SYMLINK_FLAGS, '../.env', '.env'])
        },
      },
    }),
  )

  tasks.push(
    ...commandWithLifecycleEvents({
      name: 'install',
      config,
      skip: !yargs.install,
      command: {
        title: `Installing dependencies...`,
        task: async () => {
          await ssh.exec(cmdPath, serverConfig.packageManagerCommand, [
            'install',
          ])
        },
      },
    }),
  )

  tasks.push(
    ...commandWithLifecycleEvents({
      name: 'migrate',
      config,
      skip: !yargs.migrate || serverConfig?.migrate === false,
      command: {
        title: `DB Migrations...`,
        task: async () => {
          await ssh.exec(cmdPath, serverConfig.packageManagerCommand, [
            'exec',
            'cedar',
            'prisma',
            'migrate',
            'deploy',
          ])
          await ssh.exec(cmdPath, serverConfig.packageManagerCommand, [
            'exec',
            'cedar',
            'prisma',
            'generate',
          ])
          await ssh.exec(cmdPath, serverConfig.packageManagerCommand, [
            'exec',
            'cedar',
            'dataMigrate',
            'up',
          ])
        },
      },
    }),
  )

  for (const side of serverConfig.sides) {
    tasks.push(
      ...commandWithLifecycleEvents({
        name: 'build',
        config,
        skip: !yargs.build,
        command: {
          title: `Building ${side}...`,
          task: async () => {
            await ssh.exec(cmdPath, serverConfig.packageManagerCommand, [
              'exec',
              'cedar',
              'build',
              side,
            ])
          },
        },
      }),
    )
  }

  tasks.push(
    ...commandWithLifecycleEvents({
      name: 'symlinkCurrent',
      config,
      skip: !yargs.update,
      command: {
        title: `Symlinking current release...`,
        task: async () => {
          await symlinkCurrentCommand(yargs.releaseDir, ssh, serverConfig.path)
        },
        skip: () => !yargs.update,
      },
    }),
  )

  if (serverConfig.processNames) {
    const ecosystemConfigFile =
      findEcosystemConfigFile() ?? 'ecosystem.config.js'

    for (const processName of serverConfig.processNames) {
      if (yargs.firstRun) {
        tasks.push(
          ...commandWithLifecycleEvents({
            name: 'restart',
            config,
            skip: !yargs.restart,
            command: {
              title: `Starting ${processName} process for the first time...`,
              task: async () => {
                await ssh.exec(serverConfig.path, serverConfig.monitorCommand, [
                  'start',
                  pathJoin(CURRENT_RELEASE_SYMLINK_NAME, ecosystemConfigFile),
                  '--only',
                  processName,
                ])
              },
            },
          }),
        )
        tasks.push({
          title: `Saving ${processName} state for future startup...`,
          task: async () => {
            await ssh.exec(serverConfig.path, serverConfig.monitorCommand, [
              'save',
            ])
          },
          skip: () => !yargs.restart,
        })
      } else {
        tasks.push(
          ...commandWithLifecycleEvents({
            name: 'restart',
            config,
            skip: !yargs.restart,
            command: {
              title: `Restarting ${processName} process...`,
              task: async () => {
                await restartProcessCommand(
                  processName,
                  ssh,
                  serverConfig,
                  serverConfig.path,
                )
              },
            },
          }),
        )
      }
    }
  }

  tasks.push(
    ...commandWithLifecycleEvents({
      name: 'cleanup',
      config: { ...config, cmdPath: serverConfig.path },
      skip: !yargs.cleanup,
      command: {
        title: `Cleaning up old deploys...`,
        task: async () => {
          // Only release directories are candidates for deletion. Anything
          // else in `serverConfig.path` (the `current` symlink, `.env`, or
          // user data such as an `uploads` directory) is left untouched.
          // `tail -n +N` starts printing at line N, so this keeps the
          // `keepReleases` newest releases. `xargs -r` skips running `rm`
          // when there is nothing to delete.
          const fileStartIndex = serverConfig.keepReleases + 1

          await ssh.exec(
            serverConfig.path,
            `ls -t | grep -E '${RELEASE_DIR_PATTERN}' | tail -n +${fileStartIndex} | xargs -r rm -rf`,
          )
        },
      },
    }),
  )

  return tasks
}

// merges additional lifecycle events into an existing object
const mergeLifecycleEvents = (
  lifecycle: LifecycleHooks,
  other: Record<string, unknown>,
): LifecycleHooks => {
  const lifecycleCopy: LifecycleHooks = JSON.parse(JSON.stringify(lifecycle))

  for (const hook of LIFECYCLE_HOOKS) {
    const otherHook = (other[hook] ?? {}) as Record<string, string[]>
    for (const key in otherHook) {
      lifecycleCopy[hook][key] = (lifecycleCopy[hook][key] || []).concat(
        otherHook[key],
      )
    }
  }

  return lifecycleCopy
}

export const parseConfig = (yargs: BaremetalYargs, rawConfigToml: string) => {
  const configToml = envInterpolation(rawConfigToml)
  const config = toml.parse(configToml) as Record<string, unknown>
  const emptyLifecycle: LifecycleHooks = { before: {}, after: {} }

  verifyConfig(config, yargs)

  // global lifecycle config
  let envLifecycle = mergeLifecycleEvents(emptyLifecycle, config)

  // get config for given environment
  const envConfig = config[yargs.environment] as Record<string, unknown>
  envLifecycle = mergeLifecycleEvents(envLifecycle, envConfig)

  return { envConfig, envLifecycle }
}

export const loadDeployConfig = (yargs: BaremetalYargs): DeployConfig => {
  const rawConfig = fs.readFileSync(
    path.join(getPaths().base, CONFIG_FILENAME),
    'utf-8',
  )
  const { envConfig, envLifecycle } = parseConfig(yargs, rawConfig)
  // Server entries receive defaults and validation before use
  const serverList = (envConfig.servers ?? []) as Partial<ServerConfig>[]
  const serverConfigs = serverList.map((config) => {
    const serverConfig = serverConfigWithDefaults(config, yargs)
    verifyServerConfig(serverConfig)
    return serverConfig
  })

  return { serverConfigs, envLifecycle }
}

/**
 * Builds the per-server Listr task list for the deploy.
 */
export const commands = (
  yargs: BaremetalYargs,
  ssh: SshExecutor,
  deployConfig: DeployConfig = loadDeployConfig(yargs),
) => {
  const { serverConfigs, envLifecycle } = deployConfig
  const servers: { title: string; task: () => Listr }[] = []
  let tasks: ListrTaskObject[] = []

  // loop through each server in deploy.toml
  for (const serverConfig of serverConfigs) {
    // server-specific lifecycle
    const serverLifecycle = mergeLifecycleEvents(
      envLifecycle,
      serverConfig as unknown as Record<string, unknown>,
    )

    tasks.push({
      title: 'Connecting...',
      task: () =>
        ssh.connect({
          host: serverConfig.host,
          port: serverConfig.port,
          username: serverConfig.username,
          password: serverConfig.password,
          privateKey: serverConfig.privateKey,
          // @ts-expect-error - node-ssh Config doesn't expose privateKeyPath but it is supported at runtime
          privateKeyPath: serverConfig.privateKeyPath,
          passphrase: serverConfig.passphrase,
          agent: serverConfig.agentForward
            ? process.env.SSH_AUTH_SOCK
            : undefined,
          agentForward: serverConfig.agentForward,
        }),
    })

    if (yargs.maintenance) {
      tasks = tasks.concat(
        maintenanceTasks(yargs.maintenance, ssh, serverConfig),
      )
    } else if (yargs.rollback) {
      tasks = tasks.concat(rollbackTasks(yargs.rollback, ssh, serverConfig))
    } else {
      tasks = tasks.concat(
        deployTasks(yargs, ssh, serverConfig, serverLifecycle),
      )
    }

    tasks.push({
      title: 'Disconnecting...',
      task: () => ssh.dispose(),
    })

    // Sets each server as a "parent" task so that the actual deploy tasks
    // run as children. Each server deploy can run concurrently
    const tasksCopy = [...tasks]
    servers.push({
      title: serverConfig.host,
      task: () => {
        return new Listr(tasksCopy)
      },
    })

    tasks = []
  }

  return servers
}

/**
 * Resolves the deploy ref the same way `git clone --branch` does: a branch
 * first, and only a tag with the same name if there is no branch. `ls-remote`
 * patterns match by suffix, so the printed refs are compared for an exact
 * match instead. Resolves to null when the repo could be reached but has no
 * matching ref, so a missing ref stays distinguishable from a repo this
 * machine can't reach at all
 */
const resolveDeployRef = (
  repo: string,
  branch: string,
): Promise<string | null> =>
  execa(
    'git',
    ['ls-remote', repo, `refs/heads/${branch}`, `refs/tags/${branch}`],
    { cwd: getPaths().base },
  ).then(({ stdout }) => {
    // No `trim()`: a ref name can contain trailing whitespace git
    // preserves, and the trailing empty row cannot match anyway
    const refs = stdout
      .split('\n')
      .map((line) => line.slice(line.indexOf('\t') + 1))

    if (refs.includes(`refs/heads/${branch}`)) {
      return `refs/heads/${branch}`
    }

    return refs.includes(`refs/tags/${branch}`) ? `refs/tags/${branch}` : null
  })

type UnpushedTarget = {
  repo: string
  branch: string
  hosts: string[]
  commits: string
  // True when the deploy repo was unreachable from this machine and the
  // ref was compared on the local `origin` remote instead
  fromOrigin: boolean
}

/**
 * Compares HEAD with the deploy ref on the local `origin` remote when the
 * configured deploy repo can't be reached from this machine. Never throws:
 * a failed fallback prints a warning and skips the check for this target,
 * because the unreachable repo can't stop the deploy: the server clones it
 * itself
 */
const compareWithOriginFallback = async (
  branch: string,
  repo: string,
  serverConfigs: readonly ServerConfig[],
): Promise<UnpushedTarget | null> => {
  try {
    const originRef = await resolveDeployRef('origin', branch)

    if (originRef === null) {
      throw new Error(`the deploy ref "${branch}" is not on origin`)
    }

    await execa('git', ['fetch', 'origin', originRef], {
      cwd: getPaths().base,
    })
    // Each fetch overwrites FETCH_HEAD, so read its commits before fetching again
    const { stdout } = await execa(
      'git',
      ['log', 'FETCH_HEAD..HEAD', '--oneline'],
      { cwd: getPaths().base },
    )

    console.warn(
      c.warning(
        "\nCouldn't reach the deploy repo from this machine; compared HEAD with " +
          (originRef.startsWith('refs/tags/')
            ? `the tag ${branch} from origin instead.`
            : `origin/${branch} instead.`),
      ),
    )

    return {
      repo,
      branch,
      hosts: serverConfigs
        .filter((server) => server.repo === repo && server.branch === branch)
        .map((server) => server.host),
      commits: stdout.trim(),
      fromOrigin: true,
    }
  } catch {
    // Raw git errors can carry the repo URL or credentials, so only fixed
    // text is printed here, never the error itself
    console.warn(
      c.warning(
        `\nWarning: couldn't reach the deploy repo from this machine, and couldn't ` +
          `compare HEAD with origin for the deploy ref "${branch}" either. ` +
          'Skipping this git check; continuing the deploy.',
      ),
    )
    return null
  }
}

export const warnIfUnpushedCommits = async (
  yargs: BaremetalYargs,
  serverConfigs: readonly ServerConfig[],
): Promise<void> => {
  const checkedTargets = new Map<string, Set<string>>()
  const targets: UnpushedTarget[] = []

  for (const { repo, branch } of serverConfigs) {
    const branches = checkedTargets.get(repo)
    if (branches?.has(branch)) {
      continue
    }
    if (branches) {
      branches.add(branch)
    } else {
      checkedTargets.set(repo, new Set([branch]))
    }

    let step = 'ls-remote'
    try {
      const deployRef = await resolveDeployRef(repo, branch)

      if (deployRef === null) {
        throw new DeployRefNotFoundError(
          `The deploy ref "${branch}" was not found. Rerun with --no-git-check to skip this check.`,
        )
      }

      step = 'fetch'
      await execa('git', ['fetch', repo, deployRef], {
        cwd: getPaths().base,
      })
      // Each fetch overwrites FETCH_HEAD, so read its commits before fetching again
      step = 'log'
      const { stdout } = await execa(
        'git',
        ['log', 'FETCH_HEAD..HEAD', '--oneline'],
        { cwd: getPaths().base },
      )
      targets.push({
        repo,
        branch,
        hosts: serverConfigs
          .filter((server) => server.repo === repo && server.branch === branch)
          .map((server) => server.host),
        commits: stdout.trim(),
        fromOrigin: false,
      })
    } catch (e) {
      // `repo` is written from the server's side: the server is the one that
      // clones it, so the machine running the check can't always reach it
      // (a deploy key behind an SSH host alias that only exists on the
      // server, a repo path that only exists on the server, an internal
      // host). The local `origin` is usually the same repo under a URL this
      // machine can reach, so compare with that instead. Only a ref lookup
      // that fails this way enters the fallback: a ref that's missing from
      // a repo that could be reached still stops the deploy, and a fetch or
      // log that fails after a successful lookup stays a hard error
      if (step === 'ls-remote' && !(e instanceof DeployRefNotFoundError)) {
        const originTarget = await compareWithOriginFallback(
          branch,
          repo,
          serverConfigs,
        )
        if (originTarget) {
          targets.push(originTarget)
        }
        continue
      }

      console.error(
        c.error(
          '\nCould not compare HEAD with the deploy branch before deploying.',
        ),
      )
      // The not-found error carries no repo details, so it passes through
      // without the generic git step wrapper. Anything else, including a
      // transport error, goes through the sanitized message
      if (e instanceof DeployRefNotFoundError) {
        throw e
      }
      const exitCode =
        typeof e === 'object' &&
        e !== null &&
        'exitCode' in e &&
        typeof e.exitCode === 'number'
          ? ` (exit code ${e.exitCode})`
          : ''
      throw new Error(
        `git ${step} failed while checking the deploy branch "${branch}"${exitCode}. ` +
          'Rerun with --no-git-check to skip this check.',
      )
    }
  }

  const unpushedTargets = targets.filter((target) => target.commits)
  if (unpushedTargets.length === 0) {
    return
  }

  for (const { branch, hosts, commits, fromOrigin } of unpushedTargets) {
    console.warn(
      c.warning(
        `\nWarning: HEAD has commits that aren't on the "${branch}" branch ` +
          (fromOrigin
            ? `at origin for servers ${hosts.join(' ')} (the deploy repo was unreachable from this machine), so they may not be deployed:`
            : `that servers ${hosts.join(' ')} deploy from, so they won't be deployed:`),
      ),
    )
    console.warn(
      commits
        .split('\n')
        .map((line) => `  ${line}`)
        .join('\n'),
    )
  }
  console.warn(
    c.warning(
      'Push the commits to the deploy branch, rerun with --no-git-check to skip this check, ' +
        'or rerun with --yes to deploy anyway.\n',
    ),
  )

  if (yargs.yes) {
    return
  }

  if (process.stdin.isTTY !== true) {
    throw new Error(
      'Cannot ask whether to deploy anyway without a terminal. ' +
        'Push the commits to the deploy branch, rerun with --no-git-check to skip this check, ' +
        'or rerun with --yes to deploy anyway.',
    )
  }

  const { default: prompts } = await import('prompts')
  const { confirmed } = await prompts({
    type: 'confirm',
    name: 'confirmed',
    message: 'Deploy anyway?',
    initial: false,
  })

  if (!confirmed) {
    console.log(
      'Aborting deploy. Push the commits and try again, or rerun with --no-git-check.',
    )
    process.exit(1)
  }
}

// A function declaration rather than a plain arrow function: TypeScript only
// treats a `never`-returning call as ending the code path when the callee is
// declared this way (or as a const with an explicit function type), which is
// what keeps `deployConfig` below from being reported as used before
// assignment
function exitWithDeployError(e: unknown): never {
  console.error(c.error('\nDeploy failed:'))
  const errMessage =
    e instanceof Error
      ? 'stderr' in e && typeof e.stderr === 'string'
        ? e.stderr
        : e.message
      : String(e)
  const exitCode =
    e instanceof Error && 'exitCode' in e && typeof e.exitCode === 'number'
      ? e.exitCode
      : 1
  console.error(
    boxen(errMessage, {
      padding: { top: 0, bottom: 0, right: 1, left: 1 },
      margin: 0,
      borderColor: 'red',
    }),
  )

  process.exit(exitCode)
}

export const handler = async (yargs: BaremetalYargs) => {
  const { SshExecutor } = await import('./SshExecutor.js')

  // Check if baremetal has been setup
  const tomlPath = path.join(getPaths().base, 'deploy.toml')

  if (!fs.existsSync(tomlPath) || !findEcosystemConfigFile()) {
    console.error(
      c.error('\nError: Baremetal deploy has not been properly setup.\n') +
        `Please run \`${formatCedarCommand(['setup', 'deploy', 'baremetal'])}\` before deploying`,
    )
    process.exit(1)
  }

  let deployConfig: DeployConfig
  try {
    deployConfig = loadDeployConfig(yargs)
  } catch (e) {
    exitWithDeployError(e)
  }

  // The git check only matters when the update step will clone something:
  // --maintenance, --rollback and --no-update don't clone anything, so the
  // check would only add network round-trips and failure points, and a
  // rollback is the worst moment for either
  if (yargs.gitCheck && yargs.update && !yargs.maintenance && !yargs.rollback) {
    await warnIfUnpushedCommits(yargs, deployConfig.serverConfigs)
  }

  const ssh = new SshExecutor(yargs.verbose ?? false)

  try {
    const listrTasks = new Listr(commands(yargs, ssh, deployConfig), {
      concurrent: true,
      exitOnError: true,
      renderer: yargs.verbose ? 'verbose' : undefined,
    })
    await listrTasks.run()
  } catch (e) {
    exitWithDeployError(e)
  }
}

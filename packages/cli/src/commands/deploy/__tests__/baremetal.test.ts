import fs from 'node:fs'

import { Listr } from 'listr2'
import { vi, afterEach, beforeEach, describe, it, expect } from 'vitest'

import type * as ProjectConfigModule from '@cedarjs/project-config'

// Capture __dirname during hoisted mock setup phase
const testDir = vi.hoisted(() => import.meta.dirname)

globalThis.__dirname = testDir

// Mocked git and prompts for the unpushed-commits confirmation tests
const { gitMock, promptMock } = vi.hoisted(() => ({
  gitMock: vi.fn(async (_cmd: string, _args: string[]) => ({ stdout: '' })),
  promptMock: vi.fn(async () => ({ confirmed: true })),
}))

vi.mock('execa', () => ({ default: gitMock }))
vi.mock('prompts', () => ({ default: promptMock }))

// Track whether handler test should return empty directory
let returnEmptyBasePath = false

vi.mock('@cedarjs/project-config', async (importOriginal) => {
  const originalProjectConfig =
    await importOriginal<typeof ProjectConfigModule>()
  return {
    ...originalProjectConfig,
    getPaths: () => ({
      base: returnEmptyBasePath ? testDir : `${testDir}/fixtures`,
    }),
  }
})

vi.mock('@cedarjs/project-config/packageManager', () => ({
  getPackageManager: vi.fn(() => 'yarn'),
  resetPackageManagerCache: vi.fn(),
}))

import * as baremetal from '../baremetal/baremetalHandler.js'
import type {
  BaremetalYargs,
  LifecycleHooks,
  ServerConfig,
} from '../baremetal/baremetalHandler.js'
import { SshExecutor } from '../baremetal/SshExecutor.js'

const sshExecutor = new SshExecutor(false)

function createServerConfig(
  overrides: Partial<ServerConfig> = {},
): ServerConfig {
  return {
    host: 'host.test',
    port: 22,
    branch: 'main',
    username: 'deploy',
    path: '/var/www/app',
    repo: 'git://github.com',
    packageManagerCommand: 'yarn',
    monitorCommand: 'pm2',
    sides: ['api'],
    keepReleases: 5,
    freeSpaceRequired: 2048,
    ...overrides,
  }
}

function createBaremetalYargs(
  overrides?: Partial<BaremetalYargs>,
): BaremetalYargs {
  return {
    environment: 'production',
    releaseDir: '20220409120000',
    df: true,
    update: true,
    install: true,
    migrate: true,
    build: true,
    restart: true,
    cleanup: true,
    ...overrides,
  }
}

function createCommandConfig(
  overrides?: Partial<{
    yargs: BaremetalYargs
    ssh: SshExecutor
    serverConfig: ServerConfig
    serverLifecycle: LifecycleHooks
    cmdPath: string
  }>,
) {
  return {
    yargs: createBaremetalYargs(),
    ssh: sshExecutor,
    serverConfig: createServerConfig(),
    serverLifecycle: { before: {}, after: {} },
    cmdPath: '/var/www/app',
    ...overrides,
  }
}

describe('verifyConfig', () => {
  it('throws an error if no environment specified', () => {
    expect(() =>
      baremetal.verifyConfig(
        { production: { servers: [{ host: 'prod.server.com' }] } },
        // @ts-expect-error - testing JS code path
        { releaseDir: '' },
      ),
    ).toThrow('Must specify an environment to deploy to')
  })

  it('throws an error if environment is not found', () => {
    expect(() =>
      baremetal.verifyConfig(
        { production: { servers: [{ host: 'prod.server.com' }] } },
        { environment: 'staging', releaseDir: '' },
      ),
    ).toThrow('No servers found for environment "staging"')
  })
})

describe('verifyServerConfig', () => {
  it('throws an error if host is missing', () => {
    expect(() =>
      baremetal.verifyServerConfig(
        // @ts-expect-error - testing JS consumer path (missing required field)
        { path: '/var/www/app', repo: 'git://github.com' },
      ),
    ).toThrow(
      '"host" config option not set. See https://cedarjs.com/docs/deployment/baremetal#deploytoml',
    )
  })

  it('throws an error if path is missing', () => {
    expect(() =>
      baremetal.verifyServerConfig(
        // @ts-expect-error - testing JS consumer path (missing required field)
        { host: 'host.test', repo: 'git://github.com' },
      ),
    ).toThrow(
      '"path" config option not set. See https://cedarjs.com/docs/deployment/baremetal#deploytoml',
    )
  })

  it('throws an error if repo is missing', () => {
    expect(() =>
      baremetal.verifyServerConfig(
        // @ts-expect-error - testing JS consumer path (missing required field)
        { host: 'host.test', path: '/var/www/app' },
      ),
    ).toThrow(
      '"repo" config option not set. See https://cedarjs.com/docs/deployment/baremetal#deploytoml',
    )
  })

  it('throws an error if freeSpaceRequired is a string of letters', () => {
    expect(() =>
      baremetal.verifyServerConfig(
        createServerConfig({ freeSpaceRequired: 'not a number' }),
      ),
    ).toThrow('"freeSpaceRequired" must be an integer >= 0')
  })

  it('throws an error if freeSpaceRequired is a float (as a string)', () => {
    expect(() =>
      baremetal.verifyServerConfig(
        createServerConfig({ freeSpaceRequired: '100.5' }),
      ),
    ).toThrow('"freeSpaceRequired" must be an integer >= 0')
  })

  it('throws an error if freeSpaceRequired is a float', () => {
    expect(() =>
      baremetal.verifyServerConfig(
        createServerConfig({ freeSpaceRequired: 100.5 }),
      ),
    ).toThrow('"freeSpaceRequired" must be an integer >= 0')
  })

  it('throws an error if freeSpaceRequired includes a unit', () => {
    expect(() =>
      baremetal.verifyServerConfig(
        createServerConfig({ freeSpaceRequired: '3GB' }),
      ),
    ).toThrow('"freeSpaceRequired" must be an integer >= 0')

    expect(() =>
      baremetal.verifyServerConfig(
        createServerConfig({ freeSpaceRequired: '2048 MB' }),
      ),
    ).toThrow('"freeSpaceRequired" must be an integer >= 0')
  })

  it('throws an error if freeSpaceRequired is negative (as a string)', () => {
    expect(() =>
      baremetal.verifyServerConfig(
        createServerConfig({ freeSpaceRequired: '-1' }),
      ),
    ).toThrow('"freeSpaceRequired" must be an integer >= 0')
  })

  it('throws an error if freeSpaceRequired is negative', () => {
    expect(() =>
      baremetal.verifyServerConfig(
        createServerConfig({ freeSpaceRequired: -1 }),
      ),
    ).toThrow('"freeSpaceRequired" must be an integer >= 0')
  })

  it('allows freeSpaceRequired to be 0 (as a string)', () => {
    expect(
      baremetal.verifyServerConfig(
        createServerConfig({ freeSpaceRequired: '0' }),
      ),
    ).toEqual(true)
  })

  it('allows freeSpaceRequired to be 0', () => {
    expect(
      baremetal.verifyServerConfig(
        createServerConfig({ freeSpaceRequired: 0 }),
      ),
    ).toEqual(true)
  })

  it('returns true if no problems', () => {
    expect(
      baremetal.verifyServerConfig(
        createServerConfig({ freeSpaceRequired: 2024 }),
      ),
    ).toEqual(true)
  })
})

describe('maintenanceTasks', () => {
  it('returns tasks to put maintenance page up', () => {
    const tasks = baremetal.maintenanceTasks(
      'up',
      sshExecutor,
      createServerConfig({ processNames: ['api'] }),
    )

    expect(tasks.length).toEqual(2)
    expect(tasks[0].title).toMatch('Enabling')
    expect(tasks[1].title).toMatch('Stopping')
  })

  it('returns tasks to take maintenance page down', () => {
    const tasks = baremetal.maintenanceTasks(
      'down',
      sshExecutor,
      createServerConfig({ processNames: ['api'] }),
    )

    expect(tasks.length).toEqual(2)
    expect(tasks[0].title).toMatch('Starting')
    expect(tasks[1].title).toMatch('Disabling')
  })
})

describe('rollbackTasks', () => {
  it('returns rollback tasks', () => {
    const tasks1 = baremetal.rollbackTasks(
      1,
      sshExecutor,
      createServerConfig({ processNames: ['api'] }),
    )

    expect(tasks1.length).toEqual(2)
    expect(tasks1[0].title).toMatch('Rolling back 1')
    expect(tasks1[1].title).toMatch('Restarting')

    const tasks2 = baremetal.rollbackTasks(
      5,
      sshExecutor,
      createServerConfig({ processNames: ['api'] }),
    )

    expect(tasks2[0].title).toMatch('Rolling back 5')
  })

  it('only rolls back to release directories', async () => {
    const execSpy = vi
      .spyOn(sshExecutor, 'exec')
      .mockImplementation(async (_path, command) => {
        const stdout =
          command === 'readlink'
            ? '/var/www/app/20220409120000'
            : command === 'ls'
              ? 'current\nuploads\n20220409120000\nbackups\n20220408120000\n'
              : ''

        return { stdout, stderr: '', code: 0, signal: null }
      })

    const tasks = baremetal.rollbackTasks(1, sshExecutor, createServerConfig())

    await tasks[0].task()

    expect(execSpy.mock.calls).toEqual([
      ['/var/www/app', 'readlink', ['-f', 'current']],
      ['/var/www/app', 'ls', ['-t']],
      ['/var/www/app', 'ln', ['-nsf', '20220408120000', 'current']],
    ])
  })

  it('does not roll back past the oldest release directory', async () => {
    vi.spyOn(sshExecutor, 'exec').mockImplementation(async (_path, command) => {
      const stdout =
        command === 'readlink'
          ? '/var/www/app/20220409120000'
          : command === 'ls'
            ? 'current\n20220409120000\nuploads\n'
            : ''

      return { stdout, stderr: '', code: 0, signal: null }
    })

    const tasks = baremetal.rollbackTasks(1, sshExecutor, createServerConfig())

    await expect(() => tasks[0].task()).rejects.toThrowError(
      'Cannot rollback 1 release(s): 0 previous release(s) available',
    )
  })

  it('does not roll back when current is not a release directory', async () => {
    const execSpy = vi
      .spyOn(sshExecutor, 'exec')
      .mockImplementation(async (_path, command) => {
        const stdout =
          command === 'readlink'
            ? '/var/www/app/my-release'
            : command === 'ls'
              ? 'current\nmy-release\n20220409120000\n20220408120000\n'
              : ''

        return { stdout, stderr: '', code: 0, signal: null }
      })

    const tasks = baremetal.rollbackTasks(1, sshExecutor, createServerConfig())

    execSpy.mockClear()

    await expect(() => tasks[0].task()).rejects.toThrowError(
      '`current` points to "my-release", which is not a timestamp-named release directory',
    )
    expect(execSpy.mock.calls).toEqual([
      ['/var/www/app', 'readlink', ['-f', 'current']],
      ['/var/www/app', 'ls', ['-t']],
    ])
  })
})

describe('serverConfigWithDefaults', () => {
  it('provides some default settings', () => {
    const config = baremetal.serverConfigWithDefaults(
      {},
      createBaremetalYargs(),
    )
    expect(config).toEqual(baremetal.DEFAULT_SERVER_CONFIG)
  })

  it('allows overriding defaults with custom settings', () => {
    const serverConfig = {
      port: 12345,
      branch: 'venus',
      packageManagerCommand: 'npm',
      monitorCommand: 'god',
      sides: ['native', 'cli'],
      keepReleases: 2,
      freeSpaceRequired: 1000,
    }
    const config = baremetal.serverConfigWithDefaults(
      serverConfig,
      createBaremetalYargs(),
    )
    expect(config).toEqual(serverConfig)
  })

  it('provides default port as 22', () => {
    const config = baremetal.serverConfigWithDefaults(
      {},
      createBaremetalYargs(),
    )
    expect(config.port).toEqual(22)
  })

  it('provides default branch name', () => {
    const config = baremetal.serverConfigWithDefaults(
      {},
      createBaremetalYargs(),
    )
    expect(config.branch).toEqual('main')
  })

  it('overrides branch name from config', () => {
    const config = baremetal.serverConfigWithDefaults(
      { branch: 'earth' },
      createBaremetalYargs(),
    )
    expect(config.branch).toEqual('earth')
  })

  it('overrides branch name from yargs no matter what', () => {
    const config = baremetal.serverConfigWithDefaults(
      { branch: 'earth' },
      createBaremetalYargs({ branch: 'moon' }),
    )
    expect(config.branch).toEqual('moon')
  })

  it('provides default freeSpaceRequired', () => {
    const config = baremetal.serverConfigWithDefaults(
      {},
      createBaremetalYargs(),
    )
    expect(config.freeSpaceRequired).toEqual(2048)
  })
})

describe('parseConfig', () => {
  it('returns the config for an environment', () => {
    const { envConfig } = baremetal.parseConfig(
      createBaremetalYargs(),
      `
        [[production.servers]]
        host = 'server.com'
      `,
    )

    expect(envConfig).toEqual({ servers: [{ host: 'server.com' }] })
  })

  it('returns the proper config from multiple environments', () => {
    const { envConfig } = baremetal.parseConfig(
      createBaremetalYargs({ environment: 'staging' }),
      `
        [[production.servers]]
        host = 'prod.server.com'

        [[staging.servers]]
        host = 'staging.server.com'
      `,
    )

    expect(envConfig).toEqual({ servers: [{ host: 'staging.server.com' }] })
  })

  it('returns empty objects if no lifecycle defined', () => {
    const { envLifecycle } = baremetal.parseConfig(
      createBaremetalYargs(),
      `
        [[production.servers]]
        host = 'server.com'
      `,
    )

    expect(envLifecycle.before).toEqual({})
    expect(envLifecycle.after).toEqual({})
  })

  it('parses a single global lifecycle event', () => {
    const { envLifecycle } = baremetal.parseConfig(
      createBaremetalYargs(),
      `
        [before]
        install = 'yarn global'

        [[production.servers]]
        host = 'server.com'
      `,
    )

    expect(envLifecycle.before).toEqual({ install: ['yarn global'] })
    expect(envLifecycle.after).toEqual({})
  })

  it('parses multiple global lifecycle events', () => {
    const { envLifecycle } = baremetal.parseConfig(
      createBaremetalYargs(),
      `
        [before]
        install = 'yarn global one'
        update = 'yarn global two'

        [[production.servers]]
        host = 'server.com'
      `,
    )

    expect(envLifecycle.before).toEqual({
      install: ['yarn global one'],
      update: ['yarn global two'],
    })
    expect(envLifecycle.after).toEqual({})
  })

  it('parses an array of global lifecycle events', () => {
    const { envLifecycle } = baremetal.parseConfig(
      createBaremetalYargs(),
      `
        [before]
        install = ['yarn global one', 'yarn global two']

        [[production.servers]]
        host = 'server.com'
      `,
    )

    expect(envLifecycle.before).toEqual({
      install: ['yarn global one', 'yarn global two'],
    })
    expect(envLifecycle.after).toEqual({})
  })

  it('parses an env lifecycle event', () => {
    const { envLifecycle } = baremetal.parseConfig(
      createBaremetalYargs(),
      `
        [[production.servers]]
        host = 'server.com'

        [production.before]
        install = 'yarn env'
      `,
    )

    expect(envLifecycle.before).toEqual({ install: ['yarn env'] })
    expect(envLifecycle.after).toEqual({})
  })

  it('parses combined global and env lifecycle events', () => {
    const { envLifecycle } = baremetal.parseConfig(
      createBaremetalYargs(),
      `
        [before]
        install = 'yarn global one'

        [[production.servers]]
        host = 'server.com'

        [production.before]
        install = 'yarn env one'
        update = 'yarn env two'
      `,
    )

    expect(envLifecycle.before).toEqual({
      install: ['yarn global one', 'yarn env one'],
      update: ['yarn env two'],
    })
    expect(envLifecycle.after).toEqual({})
  })

  it('interpolates environment variables correctly', () => {
    process.env.TEST_VAR_HOST = 'staging.server.com'
    process.env.TEST_VAR_REPO = 'git://staging.github.com'
    const {
      envConfig: { servers },
    } = baremetal.parseConfig(
      createBaremetalYargs(),
      `
        [[production.servers]]
        host = '\${TEST_VAR_HOST:server.com}'
        repo = '\${TEST_VAR_REPO:git://github.com}'
        path = '\${TEST_VAR_PATH:/var/www/app}'
        privateKeyPath = '/Users/me/.ssh/id_rsa'
      `,
    )
    const server = (servers as Record<string, string>[])[0]
    expect(server.host).toEqual('staging.server.com')
    expect(server.repo).toEqual('git://staging.github.com')
    // Default value should work
    expect(server.path).toEqual('/var/www/app')
    // No substitution should work
    expect(server.privateKeyPath).toEqual('/Users/me/.ssh/id_rsa')

    delete process.env.TEST_VAR_HOST
    delete process.env.TEST_VAR_REPO
  })
})

describe('commandWithLifecycleEvents', () => {
  it('returns just the command if no lifecycle defined', () => {
    const tasks = baremetal.commandWithLifecycleEvents({
      name: 'update',
      config: createCommandConfig(),
      skip: false,
      command: {
        title: 'Some command',
        task: () => {},
      },
    })

    expect(tasks.length).toEqual(1)
    expect(tasks[0].title).toEqual('Some command')
    expect(tasks[0].skip?.()).toEqual(false)
  })

  it('copies `skip` output into task function', () => {
    const tasks = baremetal.commandWithLifecycleEvents({
      name: 'update',
      config: createCommandConfig(),
      // @ts-expect-error - using a string to make it easier to test an actual
      // copy
      skip: 'foobar',
      command: {
        title: 'Some command',
        task: () => {},
      },
    })

    expect(tasks[0].skip?.()).toEqual('foobar')
  })

  it('includes a `before` lifecycle event', () => {
    const tasks = baremetal.commandWithLifecycleEvents({
      name: 'update',
      config: createCommandConfig({
        serverLifecycle: { before: { update: ['touch'] }, after: {} },
      }),
      skip: false,
      command: {
        title: 'Some command',
        task: () => {},
      },
    })

    expect(tasks.length).toEqual(2)
    expect(tasks[0].title).toEqual('Before update: `touch`')
    expect(tasks[0].skip?.()).toEqual(false)
    expect(tasks[1].title).toEqual('Some command')
    expect(tasks[1].skip?.()).toEqual(false)
  })

  it('includes multiple `before` lifecycle events', () => {
    const tasks = baremetal.commandWithLifecycleEvents({
      name: 'update',
      config: createCommandConfig({
        serverLifecycle: {
          before: { update: ['touch1', 'touch2'] },
          after: {},
        },
      }),
      skip: false,
      command: {
        title: 'Some command',
        task: () => {},
      },
    })

    expect(tasks.length).toEqual(3)
    expect(tasks[0].title).toEqual('Before update: `touch1`')
    expect(tasks[0].skip?.()).toEqual(false)
    expect(tasks[1].title).toEqual('Before update: `touch2`')
    expect(tasks[1].skip?.()).toEqual(false)
    expect(tasks[2].title).toEqual('Some command')
    expect(tasks[2].skip?.()).toEqual(false)
  })

  it('copies `skip` output into `before` lifecycle event task function', () => {
    const tasks = baremetal.commandWithLifecycleEvents({
      name: 'update',
      config: createCommandConfig({
        serverLifecycle: { before: { update: ['touch'] }, after: {} },
      }),
      // @ts-expect-error - using a string to make it easier to test an actual
      // copy
      skip: 'foobar',
      command: {
        title: 'Some command',
        task: () => {},
      },
    })

    expect(tasks[0].skip?.()).toEqual('foobar')
    expect(tasks[1].skip?.()).toEqual('foobar')
  })

  it('includes an `after` lifecycle event', () => {
    const tasks = baremetal.commandWithLifecycleEvents({
      name: 'update',
      config: createCommandConfig({
        serverLifecycle: { before: {}, after: { update: ['touch'] } },
      }),
      skip: false,
      command: {
        title: 'Some command',
        task: () => {},
      },
    })

    expect(tasks.length).toEqual(2)
    expect(tasks[0].title).toEqual('Some command')
    expect(tasks[0].skip?.()).toEqual(false)
    expect(tasks[1].title).toEqual('After update: `touch`')
    expect(tasks[1].skip?.()).toEqual(false)
  })

  it('includes multiple `after` lifecycle events', () => {
    const tasks = baremetal.commandWithLifecycleEvents({
      name: 'update',
      config: createCommandConfig({
        serverLifecycle: {
          before: {},
          after: { update: ['touch1', 'touch2'] },
        },
      }),
      skip: false,
      command: {
        title: 'Some command',
        task: () => {},
      },
    })

    expect(tasks.length).toEqual(3)
    expect(tasks[0].title).toEqual('Some command')
    expect(tasks[0].skip?.()).toEqual(false)
    expect(tasks[1].title).toEqual('After update: `touch1`')
    expect(tasks[1].skip?.()).toEqual(false)
    expect(tasks[2].title).toEqual('After update: `touch2`')
    expect(tasks[2].skip?.()).toEqual(false)
  })

  it('copies `skip` output into `after` lifecycle event task function', () => {
    const tasks = baremetal.commandWithLifecycleEvents({
      name: 'update',
      config: createCommandConfig({
        serverLifecycle: { before: {}, after: { update: ['touch'] } },
      }),
      // @ts-expect-error - using a string to make it easier to test an actual
      // copy
      skip: 'foobar',
      command: {
        title: 'Some command',
        task: () => {},
      },
    })

    expect(tasks[0].skip?.()).toEqual('foobar')
    expect(tasks[1].skip?.()).toEqual('foobar')
  })

  it('includes both `before` and `after` lifecycle events', () => {
    const tasks = baremetal.commandWithLifecycleEvents({
      name: 'update',
      config: createCommandConfig({
        serverLifecycle: {
          before: { update: ['touch1'] },
          after: { update: ['touch2'] },
        },
      }),
      skip: false,
      command: {
        title: 'Some command',
        task: () => {},
      },
    })

    expect(tasks.length).toEqual(3)
    expect(tasks[0].title).toEqual('Before update: `touch1`')
    expect(tasks[0].skip?.()).toEqual(false)
    expect(tasks[1].title).toEqual('Some command')
    expect(tasks[1].skip?.()).toEqual(false)
    expect(tasks[2].title).toEqual('After update: `touch2`')
    expect(tasks[2].skip?.()).toEqual(false)
  })
})

describe('deployTasks', () => {
  const defaultYargs = createBaremetalYargs()
  const defaultServerConfig = createServerConfig({ processNames: ['serve'] })

  const mockTask = {
    skip: vi.fn(),
  }

  beforeEach(() => {
    vi.resetAllMocks()
  })

  it('provides a default list of tasks', () => {
    const tasks = baremetal.deployTasks(
      defaultYargs,
      sshExecutor,
      defaultServerConfig,
      { before: {}, after: {} },
    )

    expect(Object.keys(tasks).length).toEqual(9)
    expect(tasks[0].title).toEqual('Checking available disk space...')
    expect(tasks[0].skip?.()).toEqual(false)
    expect(tasks[1].title).toMatch('Cloning')
    expect(tasks[1].skip?.()).toEqual(false)
    expect(tasks[2].title).toMatch('Symlink .env')
    expect(tasks[2].skip?.()).toEqual(false)
    expect(tasks[3].title).toMatch('Installing')
    expect(tasks[3].skip?.()).toEqual(false)
    expect(tasks[4].title).toMatch('DB Migrations')
    expect(tasks[4].skip?.()).toEqual(false)
    expect(tasks[5].title).toMatch('Building api')
    expect(tasks[5].skip?.()).toEqual(false)
    expect(tasks[6].title).toMatch('Symlinking current')
    expect(tasks[6].skip?.()).toEqual(false)
    expect(tasks[7].title).toMatch('Restarting serve')
    expect(tasks[7].skip?.()).toEqual(false)
    expect(tasks[8].title).toMatch('Cleaning up')
    expect(tasks[8].skip?.()).toEqual(false)
  })

  it('skips the available space check if --no-df is passed', () => {
    const tasks = baremetal.deployTasks(
      { ...defaultYargs, df: false },
      sshExecutor,
      defaultServerConfig,
      { before: {}, after: {} },
    )

    expect(tasks[0].skip?.()).toBeTruthy()
  })

  it('skips the available space check if freeSpaceRequired is set to 0', () => {
    const tasks = baremetal.deployTasks(
      { ...defaultYargs },
      sshExecutor,
      { ...defaultServerConfig, freeSpaceRequired: 0 },
      { before: {}, after: {} },
    )

    expect(tasks[0].skip?.()).toBeTruthy()
  })

  it('throws an error if there is not enough available space on the server and freeSpaceRequired is not configured', async () => {
    vi.spyOn(sshExecutor, 'exec').mockResolvedValue({
      stdout: 'df:1875893',
      stderr: '',
      code: 0,
      signal: null,
    })

    const tasks = baremetal.deployTasks(
      defaultYargs,
      sshExecutor,
      createServerConfig({ sides: ['api', 'web'] }),
      { before: {}, after: {} },
    )

    await expect(() => tasks[0].task({}, {})).rejects.toThrowError(
      /Not enough disk space\. You need at least 2048MB free space to continue\. \(Currently 1832MB available\)/,
    )
  })

  it('throws an error if there is less available space on the server than freeSpaceRequired', async () => {
    vi.spyOn(sshExecutor, 'exec').mockResolvedValue({
      stdout: 'df:3875893',
      stderr: '',
      code: 0,
      signal: null,
    })

    const tasks = baremetal.deployTasks(
      defaultYargs,
      sshExecutor,
      {
        ...defaultServerConfig,
        sides: ['api', 'web'],
        freeSpaceRequired: 4096,
      },
      { before: {}, after: {} },
    )

    await expect(() => tasks[0].task({}, {})).rejects.toThrowError(
      /Not enough disk space\. You need at least 4096MB free space to continue/,
    )
  })

  it("warns if it can't get the available space", async () => {
    vi.spyOn(sshExecutor, 'exec').mockResolvedValue({
      stdout: '',
      stderr: 'df: command not found',
      code: 0,
      signal: null,
    })

    const tasks = baremetal.deployTasks(
      defaultYargs,
      sshExecutor,
      { ...defaultServerConfig, sides: ['api', 'web'] },
      { before: {}, after: {} },
    )

    await tasks[0].task({}, mockTask)

    expect(mockTask.skip).toHaveBeenCalledWith(
      expect.stringContaining('Warning: Could not get disk space information'),
    )
  })

  it("warns if it can't parse the output of the ssh command", async () => {
    vi.spyOn(sshExecutor, 'exec').mockResolvedValue({
      stdout: 'df:/dev/sda1',
      stderr: '',
      code: 0,
      signal: null,
    })

    const tasks = baremetal.deployTasks(
      defaultYargs,
      sshExecutor,
      { ...defaultServerConfig, sides: ['api', 'web'] },
      { before: {}, after: {} },
    )

    await tasks[0].task({}, mockTask)

    expect(mockTask.skip).toHaveBeenCalledWith(
      expect.stringContaining(
        'Warning: Could not parse disk space information',
      ),
    )
  })

  it('builds each side separately', () => {
    const tasks = baremetal.deployTasks(
      defaultYargs,
      sshExecutor,
      { ...defaultServerConfig, sides: ['api', 'web'] },
      { before: {}, after: {} },
    )

    expect(Object.keys(tasks).length).toEqual(10)
    expect(tasks[5].title).toMatch('Building api')
    expect(tasks[6].title).toMatch('Building web')
  })

  it('skips migrations if migrate = false in config', () => {
    const tasks = baremetal.deployTasks(
      defaultYargs,
      sshExecutor,
      { ...defaultServerConfig, migrate: false },
      { before: {}, after: {} },
    )

    expect(Object.keys(tasks).length).toEqual(9)
    expect(tasks[4].skip?.()).toEqual(true)
  })

  it('starts pm2 if --first-run flag set', () => {
    const tasks = baremetal.deployTasks(
      { ...defaultYargs, firstRun: true },
      sshExecutor,
      defaultServerConfig,
      { before: {}, after: {} },
    )

    expect(Object.keys(tasks).length).toEqual(10)
    expect(tasks[7].title).toMatch('Starting serve')
    expect(tasks[8].title).toMatch('Saving serve')
  })

  it('starts pm2 from ecosystem.config.js when the project has one', async () => {
    const execSpy = vi.spyOn(sshExecutor, 'exec').mockResolvedValue({
      stdout: '',
      stderr: '',
      code: 0,
      signal: null,
    })

    const tasks = baremetal.deployTasks(
      { ...defaultYargs, firstRun: true },
      sshExecutor,
      defaultServerConfig,
      { before: {}, after: {} },
    )

    await tasks[7].task({}, {})

    expect(execSpy).toHaveBeenCalledWith('/var/www/app', 'pm2', [
      'start',
      'current/ecosystem.config.js',
      '--only',
      'serve',
    ])
    execSpy.mockRestore()
  })

  it('starts pm2 from ecosystem.config.cjs when the project has one', async () => {
    const existsSpy = vi
      .spyOn(fs, 'existsSync')
      .mockImplementation((file) =>
        String(file).endsWith('ecosystem.config.cjs'),
      )
    const execSpy = vi.spyOn(sshExecutor, 'exec').mockResolvedValue({
      stdout: '',
      stderr: '',
      code: 0,
      signal: null,
    })

    const tasks = baremetal.deployTasks(
      { ...defaultYargs, firstRun: true },
      sshExecutor,
      defaultServerConfig,
      { before: {}, after: {} },
    )

    await tasks[7].task({}, {})

    expect(execSpy).toHaveBeenCalledWith('/var/www/app', 'pm2', [
      'start',
      'current/ecosystem.config.cjs',
      '--only',
      'serve',
    ])
    existsSpy.mockRestore()
    execSpy.mockRestore()
  })

  it('skips clone and symlinks if --no-update flag passed', () => {
    const tasks = baremetal.deployTasks(
      { ...defaultYargs, update: false },
      sshExecutor,
      defaultServerConfig,
      { before: {}, after: {} },
    )

    expect(tasks[1].skip?.()).toEqual(true)
    expect(tasks[2].skip?.()).toEqual(true)
    expect(tasks[6].skip?.()).toEqual(true)
  })

  it('skips install if --no-install flag passed', () => {
    const tasks = baremetal.deployTasks(
      { ...defaultYargs, install: false },
      sshExecutor,
      defaultServerConfig,
      { before: {}, after: {} },
    )

    expect(tasks[3].skip?.()).toEqual(true)
  })

  it('skips migrations if --no-migrate flag passed', () => {
    const tasks = baremetal.deployTasks(
      { ...defaultYargs, migrate: false },
      sshExecutor,
      defaultServerConfig,
      { before: {}, after: {} },
    )

    expect(tasks[4].skip?.()).toEqual(true)
  })

  it('skips build if --no-build flag passed', () => {
    const tasks = baremetal.deployTasks(
      { ...defaultYargs, build: false },
      sshExecutor,
      defaultServerConfig,
      { before: {}, after: {} },
    )

    expect(tasks[5].skip?.()).toEqual(true)
  })

  it('skips restart if --no-restart flag passed', () => {
    const tasks = baremetal.deployTasks(
      { ...defaultYargs, restart: false },
      sshExecutor,
      defaultServerConfig,
      { before: {}, after: {} },
    )

    expect(tasks[7].skip?.()).toEqual(true)
  })

  it('skips cleanup if --no-cleanup flag passed', () => {
    const tasks = baremetal.deployTasks(
      { ...defaultYargs, cleanup: false },
      sshExecutor,
      defaultServerConfig,
      { before: {}, after: {} },
    )

    expect(tasks[8].skip?.()).toEqual(true)
  })

  it('injects lifecycle events for update', () => {
    const tasks = baremetal.deployTasks(
      defaultYargs,
      sshExecutor,
      defaultServerConfig,
      { before: { update: ['touch before-update.txt'] }, after: {} },
    )

    expect(Object.keys(tasks).length).toEqual(10)
    expect(tasks[1].title).toMatch('Before update: `touch before-update.txt`')
    expect(tasks[2].title).toMatch('Cloning')
  })

  it('injects lifecycle events for install', () => {
    const tasks = baremetal.deployTasks(
      defaultYargs,
      sshExecutor,
      defaultServerConfig,
      { before: { install: ['touch before-install.txt'] }, after: {} },
    )

    expect(Object.keys(tasks).length).toEqual(10)
    expect(tasks[3].title).toMatch('Before install: `touch before-install.txt`')
    expect(tasks[4].title).toMatch('Install')
  })

  it('injects lifecycle events for migrate', () => {
    const tasks = baremetal.deployTasks(
      defaultYargs,
      sshExecutor,
      defaultServerConfig,
      { before: { migrate: ['touch before-migrate.txt'] }, after: {} },
    )

    expect(Object.keys(tasks).length).toEqual(10)
    expect(tasks[4].title).toMatch('Before migrate: `touch before-migrate.txt`')
    expect(tasks[5].title).toMatch('DB Migrations')
  })

  it('injects lifecycle events for build', () => {
    const tasks = baremetal.deployTasks(
      defaultYargs,
      sshExecutor,
      defaultServerConfig,
      { before: { build: ['touch before-build.txt'] }, after: {} },
    )

    expect(Object.keys(tasks).length).toEqual(10)
    expect(tasks[5].title).toMatch('Before build: `touch before-build.txt`')
    expect(tasks[6].title).toMatch('Building api')
  })

  it('injects lifecycle events for restart', () => {
    const tasks = baremetal.deployTasks(
      defaultYargs,
      sshExecutor,
      defaultServerConfig,
      { before: { restart: ['touch before-restart.txt'] }, after: {} },
    )

    expect(Object.keys(tasks).length).toEqual(10)
    expect(tasks[7].title).toMatch('Before restart: `touch before-restart.txt`')
    expect(tasks[8].title).toMatch('Restarting')
  })

  it('injects lifecycle events for cleanup', () => {
    const tasks = baremetal.deployTasks(
      defaultYargs,
      sshExecutor,
      defaultServerConfig,
      { before: { cleanup: ['touch before-cleanup.txt'] }, after: {} },
    )

    expect(Object.keys(tasks).length).toEqual(10)
    expect(tasks[8].title).toMatch('Before cleanup: `touch before-cleanup.txt`')
    expect(tasks[9].title).toMatch('Cleaning up')
  })

  it('only deletes release directories when cleaning up old deploys', async () => {
    const execSpy = vi.spyOn(sshExecutor, 'exec').mockResolvedValue({
      stdout: '',
      stderr: '',
      code: 0,
      signal: null,
    })

    const tasks = baremetal.deployTasks(
      defaultYargs,
      sshExecutor,
      createServerConfig({ keepReleases: 3 }),
      { before: {}, after: {} },
    )
    const cleanupTask = tasks.find((task) =>
      task.title.startsWith('Cleaning up'),
    )

    await cleanupTask?.task({}, mockTask)

    expect(execSpy).toHaveBeenCalledExactlyOnceWith(
      '/var/www/app',
      "ls -t | grep -E '^[0-9]{14}$' | tail -n +4 | xargs -r rm -rf",
    )
  })
})

describe('RELEASE_DIR_PATTERN', () => {
  const releaseDirRegExp = new RegExp(baremetal.RELEASE_DIR_PATTERN)

  it('matches release directory names', () => {
    expect(releaseDirRegExp.test('20220409120000')).toBe(true)
  })

  it.each(['current', 'uploads', '.env', '2022040912000', '202204091200000'])(
    'does not match %s',
    (name) => {
      expect(releaseDirRegExp.test(name)).toBe(false)
    },
  )
})

describe('loadDeployConfig', () => {
  it('loads and validates the resolved server configs', () => {
    const config = baremetal.loadDeployConfig(createBaremetalYargs())

    expect(
      config.serverConfigs.map(({ host, repo, branch }) => ({
        host,
        repo,
        branch,
      })),
    ).toEqual([
      { host: 'prod1.server.com', repo: 'git://github.com', branch: 'main' },
      { host: 'prod2.server.com', repo: 'git://github.com', branch: 'main' },
    ])
    expect(config.envLifecycle).toEqual({ before: {}, after: {} })
  })

  it('resolves the CLI branch override for every server', () => {
    const config = baremetal.loadDeployConfig(
      createBaremetalYargs({ branch: 'release' }),
    )

    expect(config.serverConfigs.map(({ branch }) => branch)).toEqual([
      'release',
      'release',
    ])
  })
})

describe('commands', () => {
  it('uses the supplied config without reading deploy.toml again', () => {
    const yargs = createBaremetalYargs()
    const config = baremetal.loadDeployConfig(yargs)
    const readFile = vi.spyOn(fs, 'readFileSync')

    try {
      expect(baremetal.commands(yargs, sshExecutor, config)).toHaveLength(2)
      expect(readFile).not.toHaveBeenCalled()
    } finally {
      readFile.mockRestore()
    }
  })

  it('contains a top-level task for each server in an environment', () => {
    const prodServers = baremetal.commands(
      { environment: 'production', releaseDir: '2022051120000' },
      sshExecutor,
    )
    const stagingServers = baremetal.commands(
      { environment: 'staging', releaseDir: '2022051120000' },
      sshExecutor,
    )

    expect(prodServers.length).toEqual(2)
    expect(prodServers[0].title).toEqual('prod1.server.com')
    expect(prodServers[1].title).toEqual('prod2.server.com')

    expect(stagingServers.length).toEqual(1)
    expect(stagingServers[0].title).toEqual('staging.server.com')
  })

  it('a single server contains nested deploy tasks', () => {
    const servers = baremetal.commands(
      { environment: 'staging', releaseDir: '2022051120000' },
      sshExecutor,
    )

    expect(servers[0].task()).toBeInstanceOf(Listr)
  })

  it('contains connection and disconnection tasks', () => {
    const servers = baremetal.commands(
      { environment: 'staging', releaseDir: '2022051120000' },
      sshExecutor,
    )
    const tasks = servers[0].task().tasks

    expect(tasks[0].title).toMatch('Connecting')
    expect(tasks[10].title).toMatch('Disconnecting')
  })

  it('contains deploy tasks by default', () => {
    const servers = baremetal.commands(
      { environment: 'staging', releaseDir: '2022051120000' },
      sshExecutor,
    )
    const tasks = servers[0].task().tasks

    expect(tasks[2].title).toMatch('Cloning')
  })

  it('contains maintenance tasks if yargs are set', () => {
    const servers = baremetal.commands(
      {
        environment: 'staging',
        releaseDir: '2022051120000',
        maintenance: 'up',
      },
      sshExecutor,
    )
    const tasks = servers[0].task().tasks

    expect(tasks.length).toEqual(3)
    expect(tasks[1].title).toMatch('Enabling maintenance')
  })

  it('contains rollback tasks if yargs are set', () => {
    const servers = baremetal.commands(
      {
        environment: 'staging',
        releaseDir: '2022051120000',
        rollback: 2,
      },
      sshExecutor,
    )
    const tasks = servers[0].task().tasks

    expect(tasks.length).toEqual(3)
    expect(tasks[1].title).toMatch('Rolling back 2 release(s)')
  })

  it('includes server-specific lifecycle events', () => {
    const servers = baremetal.commands(
      {
        environment: 'test',
        releaseDir: '2022051120000',
      },
      sshExecutor,
    )
    const tasks = servers[0].task().tasks

    expect(tasks[2].title).toEqual('Before update: `touch update`')
    expect(tasks[6].title).toEqual('After install: `touch install`')
  })
})

describe('findEcosystemConfigFile', () => {
  it('finds ecosystem.config.js', () => {
    expect(baremetal.findEcosystemConfigFile()).toEqual('ecosystem.config.js')
  })

  it('prefers ecosystem.config.cjs', () => {
    const existsSpy = vi.spyOn(fs, 'existsSync').mockReturnValue(true)

    expect(baremetal.findEcosystemConfigFile()).toEqual('ecosystem.config.cjs')
    existsSpy.mockRestore()
  })

  it('returns undefined when there is no ecosystem config', () => {
    const existsSpy = vi.spyOn(fs, 'existsSync').mockReturnValue(false)

    expect(baremetal.findEcosystemConfigFile()).toBeUndefined()
    existsSpy.mockRestore()
  })
})

describe('handler', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(process, 'exit').mockImplementation((number) => {
      throw new Error('process.exit: ' + number)
    })
  })

  afterEach(() => {
    vi.mocked(console).error.mockRestore?.()
    vi.mocked(process).exit.mockRestore?.()
    returnEmptyBasePath = false
  })

  it("should fail if there's no deploy.toml", async () => {
    // Set flag to make getPaths return testDir (without fixtures and deploy.toml)
    returnEmptyBasePath = true

    // Clear the memoization cache for getPaths since it's cached from previous tests
    const libModule = await import('../../../lib/index.js')
    if (
      'cache' in libModule.getPaths &&
      typeof libModule.getPaths.cache === 'object' &&
      libModule.getPaths.cache &&
      'clear' in libModule.getPaths.cache &&
      typeof libModule.getPaths.cache.clear === 'function'
    ) {
      libModule.getPaths.cache.clear()
    }

    await expect(
      baremetal.handler(createBaremetalYargs()),
    ).rejects.toThrowError('process.exit: 1')
    expect(vi.mocked(console).error).toHaveBeenCalledWith(
      expect.stringContaining('Baremetal deploy has not been properly setup'),
    )
  })
})

describe('unpushed commit confirmation', () => {
  const originalIsTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')

  beforeEach(async () => {
    returnEmptyBasePath = false

    // Clear the memoization cache for getPaths since it's cached from
    // previous tests
    const libModule = await import('../../../lib/index.js')
    if (
      'cache' in libModule.getPaths &&
      typeof libModule.getPaths.cache === 'object' &&
      libModule.getPaths.cache &&
      'clear' in libModule.getPaths.cache &&
      typeof libModule.getPaths.cache.clear === 'function'
    ) {
      libModule.getPaths.cache.clear()
    }

    gitMock.mockReset().mockImplementation(async (_cmd, args) => ({
      stdout:
        args[0] === 'fetch'
          ? ''
          : args[0] === 'ls-remote'
            ? 'abc1234\trefs/heads/main\n'
            : 'abc1234 local change\n',
    }))
    promptMock.mockReset().mockResolvedValue({ confirmed: true })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(process, 'exit').mockImplementation((number) => {
      throw new Error('process.exit: ' + number)
    })
  })

  afterEach(() => {
    if (originalIsTTY) {
      Object.defineProperty(process.stdin, 'isTTY', originalIsTTY)
    } else {
      Reflect.deleteProperty(process.stdin, 'isTTY')
    }
    vi.restoreAllMocks()
    returnEmptyBasePath = false
  })

  const setIsTTY = (value: boolean | undefined) => {
    Object.defineProperty(process.stdin, 'isTTY', {
      configurable: true,
      writable: true,
      value,
    })
  }

  it('prints config errors in the deploy error box before checking git', async () => {
    const run = vi.spyOn(Listr.prototype, 'run').mockResolvedValue({})
    vi.spyOn(console, 'error').mockImplementation(() => {})

    await expect(
      baremetal.handler(
        createBaremetalYargs({ environment: 'missing', gitCheck: true }),
      ),
    ).rejects.toThrowError('process.exit: 1')

    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('Deploy failed:'),
    )
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('No servers found for environment "missing"'),
    )
    expect(gitMock).not.toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()
  })

  it.each([false, undefined])(
    'rejects without prompting when stdin.isTTY is %s and there are unpushed commits',
    async (isTTY) => {
      setIsTTY(isTTY)
      const run = vi.spyOn(Listr.prototype, 'run').mockResolvedValue({})

      await expect(
        baremetal.handler(createBaremetalYargs({ gitCheck: true })),
      ).rejects.toThrow(/without a terminal.*--no-git-check.*--yes/s)

      expect(run).not.toHaveBeenCalled()
      expect(promptMock).not.toHaveBeenCalled()
      expect(console.warn).toHaveBeenCalledWith('  abc1234 local change')
      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining('--no-git-check'),
      )
    },
  )

  it('deploys with --yes without prompting, but still prints the warning', async () => {
    setIsTTY(false)
    const run = vi.spyOn(Listr.prototype, 'run').mockResolvedValue({})

    await expect(
      baremetal.handler(createBaremetalYargs({ gitCheck: true, yes: true })),
    ).resolves.toBeUndefined()

    expect(run).toHaveBeenCalledOnce()
    expect(promptMock).not.toHaveBeenCalled()
    expect(gitMock).toHaveBeenCalledTimes(3)
    expect(gitMock).toHaveBeenNthCalledWith(
      1,
      'git',
      ['ls-remote', 'git://github.com', 'refs/heads/main', 'refs/tags/main'],
      { cwd: `${testDir}/fixtures` },
    )
    expect(gitMock).toHaveBeenNthCalledWith(
      2,
      'git',
      ['fetch', 'git://github.com', 'refs/heads/main'],
      { cwd: `${testDir}/fixtures` },
    )
    expect(gitMock).toHaveBeenNthCalledWith(
      3,
      'git',
      ['log', 'FETCH_HEAD..HEAD', '--oneline'],
      { cwd: `${testDir}/fixtures` },
    )
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'HEAD has commits that aren\'t on the "main" branch',
      ),
    )
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('prod1.server.com prod2.server.com'),
    )
    expect(console.warn).toHaveBeenCalledWith('  abc1234 local change')
  })

  it('does not check git when gitCheck is false', async () => {
    setIsTTY(false)
    const run = vi.spyOn(Listr.prototype, 'run').mockResolvedValue({})

    await expect(
      baremetal.handler(createBaremetalYargs({ gitCheck: false })),
    ).resolves.toBeUndefined()

    expect(gitMock).not.toHaveBeenCalled()
    expect(run).toHaveBeenCalledOnce()
  })

  it.each([
    ['update is disabled', { update: false }],
    ['maintenance is requested', { maintenance: 'up' }],
    ['rollback is requested', { rollback: 1 }],
  ])(
    'does not check git when %s, even with gitCheck on',
    async (_name: string, overrides: Partial<BaremetalYargs>) => {
      setIsTTY(false)
      const run = vi.spyOn(Listr.prototype, 'run').mockResolvedValue({})

      await expect(
        baremetal.handler(
          createBaremetalYargs({ gitCheck: true, ...overrides }),
        ),
      ).resolves.toBeUndefined()

      // None of these modes clone anything, so the check would only add
      // network round-trips and failure points
      expect(gitMock).not.toHaveBeenCalled()
      expect(promptMock).not.toHaveBeenCalled()
      expect(run).toHaveBeenCalledOnce()
    },
  )

  it('does not prompt when there are no unpushed commits', async () => {
    setIsTTY(false)
    gitMock.mockResolvedValue({ stdout: '' })
    gitMock.mockImplementation(async (_cmd, args) => ({
      stdout:
        args[0] === 'ls-remote'
          ? 'abc1234\trefs/heads/main\n'
          : args[0] === 'fetch'
            ? ''
            : '',
    }))
    const run = vi.spyOn(Listr.prototype, 'run').mockResolvedValue({})

    await expect(
      baremetal.handler(createBaremetalYargs({ gitCheck: true })),
    ).resolves.toBeUndefined()

    expect(promptMock).not.toHaveBeenCalled()
    expect(run).toHaveBeenCalledOnce()
    expect(console.warn).not.toHaveBeenCalled()
  })

  it('does not call git when there are no servers', async () => {
    await expect(
      baremetal.warnIfUnpushedCommits(createBaremetalYargs(), []),
    ).resolves.toBeUndefined()

    expect(gitMock).not.toHaveBeenCalled()
    expect(console.warn).not.toHaveBeenCalled()
    expect(promptMock).not.toHaveBeenCalled()
  })

  it('prompts when stdin is a TTY and deploys on confirm', async () => {
    setIsTTY(true)
    const run = vi.spyOn(Listr.prototype, 'run').mockResolvedValue({})

    await expect(
      baremetal.handler(createBaremetalYargs({ gitCheck: true })),
    ).resolves.toBeUndefined()

    expect(promptMock).toHaveBeenCalledOnce()
    expect(promptMock).toHaveBeenCalledWith({
      type: 'confirm',
      name: 'confirmed',
      message: 'Deploy anyway?',
      initial: false,
    })
    expect(run).toHaveBeenCalledOnce()
  })

  it('aborts when the prompt is declined, mentioning --no-git-check', async () => {
    setIsTTY(true)
    promptMock.mockResolvedValue({ confirmed: false })
    const run = vi.spyOn(Listr.prototype, 'run').mockResolvedValue({})

    await expect(
      baremetal.handler(createBaremetalYargs({ gitCheck: true })),
    ).rejects.toThrowError('process.exit: 1')

    expect(run).not.toHaveBeenCalled()
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining('--no-git-check'),
    )
  })

  it.each(['fetch', 'log'])(
    'fails with a sanitized git %s error, even with --yes',
    async (step) => {
      setIsTTY(false)
      const rawMessage = `git ${step} https://deploy:secret@example.com/repo.git failed`
      const gitError = Object.assign(new Error(rawMessage), {
        exitCode: 128,
        stderr: rawMessage,
      })
      if (step === 'log') {
        // The deploy ref resolves and the fetch succeeds, so the git log
        // step is the one that fails
        gitMock
          .mockResolvedValueOnce({ stdout: 'abc1234\trefs/heads/main\n' })
          .mockResolvedValueOnce({ stdout: '' })
          .mockRejectedValueOnce(gitError)
      } else {
        // The deploy ref resolves (ls-remote prints it), so the failed
        // deploy ref fetch fails the check
        gitMock.mockResolvedValueOnce({
          stdout: 'abc1234\trefs/heads/main\n',
        })
        gitMock.mockRejectedValueOnce(gitError)
      }
      gitMock.mockRejectedValueOnce(gitError)
      const run = vi.spyOn(Listr.prototype, 'run').mockResolvedValue({})
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})

      const deploy = baremetal.handler(
        createBaremetalYargs({ gitCheck: true, yes: true }),
      )
      await expect(deploy).rejects.toMatchObject({
        message: `git ${step} failed while checking the deploy branch "main" (exit code 128). Rerun with --no-git-check to skip this check.`,
      })
      await expect(deploy).rejects.not.toHaveProperty('cause')

      expect(run).not.toHaveBeenCalled()
      expect(promptMock).not.toHaveBeenCalled()
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining(
          'Could not compare HEAD with the deploy branch',
        ),
      )
    },
  )
})

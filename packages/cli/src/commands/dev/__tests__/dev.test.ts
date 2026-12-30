import type FS from 'fs'

import type { ConcurrentlyCommandInput } from 'concurrently'
import concurrently from 'concurrently'
import find from 'lodash/find.js'
import { vi, describe, beforeEach, afterEach, it, expect } from 'vitest'
import type { MockInstance } from 'vitest'

import { getConfig } from '@cedarjs/project-config'
import type * as ProjectConfig from '@cedarjs/project-config'
import { getPackageManager } from '@cedarjs/project-config/packageManager'

import { generatePrismaClient } from '../../../lib/generatePrismaClient.js'
import { getPaths } from '../../../lib/index.js'
import { getFreePort } from '../../../lib/ports.js'
import '../../../lib/mockTelemetry.js'
import { serverFileExists } from '../../../lib/project.js'
import { handler } from '../devHandler.js'

let mockCedarToml = ''
let mockJobsDirEntries: string[] = []
// `getPaths()` resolves `jobsConfig` once and caches it, so it can point at
// a path that used to exist but has since been deleted. Lets tests exercise
// that "configured path, missing file" case independently of `readdirSync`
// (see the `existsSync` mock below).
let mockJobsConfigExists = true

vi.mock('concurrently', () => ({
  __esModule: true, // this property makes it work
  default: vi.fn().mockReturnValue({
    result: {
      then: () => new Promise(() => {}),
      catch: () => {},
    },
  }),
}))

// dev checks for existence of api/src and web/src folders
vi.mock('node:fs', async (importOriginal) => {
  const actualFs = await importOriginal<typeof FS>()

  return {
    default: {
      ...actualFs,
      readFileSync: (filePath: string) => {
        if (filePath.endsWith('.json')) {
          // For a test, using `any` will have to be good enough
          const packageJson: Record<string, any> = {
            workspaces: ['api', 'web', 'packages/*'],
          }

          if (filePath.includes('esm-project')) {
            packageJson.type = 'module'
          }

          return JSON.stringify(packageJson)
        } else if (filePath.endsWith('cedar.toml')) {
          return mockCedarToml
        }

        return 'File content'
      },
      existsSync: (filePath: string) => {
        if (filePath === '/mocked/project/api/src/lib/jobs.ts') {
          return mockJobsConfigExists
        }

        return true
      },
      readdirSync: () => mockJobsDirEntries,
    },
  }
})

vi.mock('@cedarjs/internal/dist/dev', () => {
  return {
    shutdownPort: vi.fn(),
  }
})

vi.mock('@cedarjs/project-config', async (importOriginal) => {
  const originalProjectConfig = await importOriginal<typeof ProjectConfig>()

  return {
    getConfig: vi.fn(() => {
      return originalProjectConfig.getConfig()
    }),
    getConfigPath: vi.fn(() => '/mocked/project/cedar.toml'),
  }
})

vi.mock('@cedarjs/project-config/packageManager', () => ({
  getPackageManager: vi.fn(() => 'yarn'),
}))

vi.mock('../../../lib/generatePrismaClient', () => {
  return {
    generatePrismaClient: vi.fn().mockResolvedValue(true),
  }
})

vi.mock('../packageWatchCommands.js', () => ({
  getPackageWatchCommands: vi.fn().mockResolvedValue([]),
}))

vi.mock('../../../lib/ports', () => {
  return {
    // We're not actually going to use the port, so it's fine to just say it's
    // free. It prevents the tests from failing if the ports are already in use
    // (probably by some external `yarn cedar dev` process)
    getFreePort: vi.fn((port: number) => port),
  }
})

vi.mock('../../../lib/index.js', () => ({
  getPaths: vi.fn(() => {
    return {
      base: '/mocked/project',
      api: {
        base: '/mocked/project/api',
        src: '/mocked/project/api/src',
        functions: '/mocked/project/api/src/functions',
        dist: '/mocked/project/api/dist',
        jobs: '/mocked/project/api/src/jobs',
        jobsConfig: null,
      },
      web: {
        base: '/mocked/project/web',
        src: '/mocked/project/web/src',
        dist: '/mocked/project/web/dist',
      },
      packages: '/mocked/project/packages',
      generated: {
        base: '/mocked/project/.cedar',
      },
    }
  }),
}))

vi.mock('../../../lib/project.js', () => ({
  serverFileExists: vi.fn(() => false),
}))

async function defaultConfig() {
  const actualProjectConfig = await vi.importActual<typeof ProjectConfig>(
    '@cedarjs/project-config',
  )
  const config = actualProjectConfig.getConfig()

  return config
}

/**
 * In the default (unified) dev mode, `concurrently` receives a single command
 * named 'dev' that starts both the web Vite client and the API Vite SSR server
 * in a single process.
 *
 * This function finds that command and returns it.
 */
function findUnifiedDevCommand() {
  const concurrentlyArgs = vi.mocked(concurrently).mock.lastCall![0]

  const devCommand = find(concurrentlyArgs, { name: 'dev' })

  if (!devCommand || typeof devCommand === 'string') {
    throw new Error('Missing unified dev command')
  }

  return devCommand
}

// When only one workspace is selected, or we're running in SSR mode, separate
// 'api' and 'web' commands are used.
type ConcurrentlyCommandObject = {
  command: string
  env?: Record<string, string>
  name?: string
}

function asCommandInfo(cmd: ConcurrentlyCommandInput | undefined) {
  if (!cmd || typeof cmd !== 'object' || !cmd.command) {
    return undefined
  }

  return cmd as ConcurrentlyCommandObject
}

function findSeparateCommands() {
  const concurrentlyArgs = vi.mocked(concurrently).mock.lastCall![0]

  const webCommand = asCommandInfo(find(concurrentlyArgs, { name: 'web' }))
  const apiCommand = asCommandInfo(find(concurrentlyArgs, { name: 'api' }))
  const generateCommand = asCommandInfo(find(concurrentlyArgs, { name: 'gen' }))

  return {
    webCommand,
    apiCommand,
    generateCommand,
  }
}

function findJobsCommand() {
  const concurrentlyArgs = vi.mocked(concurrently).mock.lastCall![0]

  return asCommandInfo(find(concurrentlyArgs, { name: 'jobs' }))
}

function findApiCommands() {
  const concurrentlyArgs = vi.mocked(concurrently).mock.lastCall![0]

  const apiCommand = find(concurrentlyArgs, { name: 'api' })

  if (!apiCommand) {
    throw new Error('Missing command')
  }

  if (typeof apiCommand === 'string') {
    throw new Error('Unexpected command')
  }

  return apiCommand
}

describe('yarn cedar dev', () => {
  afterEach(async () => {
    // Reset spy counters
    vi.clearAllMocks()
    vi.mocked(getPaths).mockReset()
    vi.mocked(getConfig).mockReset()
    // `mockReturnValue` (unlike `mockReset`) survives `vi.clearAllMocks()`,
    // so a test that opts into the custom-server lane (like the "reserved
    // api port" test below) would otherwise leak `serverFile: true` into
    // every test that runs after it.
    vi.mocked(serverFileExists).mockReturnValue(false)
    mockJobsConfigExists = true
    mockCedarToml = ''
    mockJobsDirEntries = []
  })

  it('Should run unified dev server when --ud is passed', async () => {
    await handler({ workspace: ['api', 'web'], ud: true })

    expect(generatePrismaClient).toHaveBeenCalledTimes(1)

    const devCommand = findUnifiedDevCommand()

    // The unified command runs cedar-unified-dev with both ports
    expect(devCommand.command).toContain('cedar-unified-dev')
    expect(devCommand.command).toContain('--port 8910')
    expect(devCommand.command).toContain('--apiPort 8911')
    expect(devCommand.env?.NODE_ENV).toEqual('development')
    expect(devCommand.env?.NODE_OPTIONS).toContain('--enable-source-maps')

    // No separate api/web commands should be present
    const { webCommand, apiCommand } = findSeparateCommands()
    expect(webCommand).toBeUndefined()
    expect(apiCommand).toBeUndefined()
  })

  it('Should fall back to separate api+web servers by default (no --ud)', async () => {
    await handler({ workspace: ['api', 'web'] })

    expect(generatePrismaClient).toHaveBeenCalledTimes(1)

    const { webCommand, apiCommand } = findSeparateCommands()
    expect(webCommand?.command).toContain('cedar-vite-dev')
    expect(apiCommand?.command).toContain('cedar-api-server-watch')

    // No unified dev command should be present
    const concurrentlyArgs = vi.mocked(concurrently).mock.lastCall![0]
    const devCommand = find(concurrentlyArgs, { name: 'dev' })
    expect(devCommand).toBeUndefined()
  })

  describe('SITE_URL', () => {
    afterEach(() => {
      vi.unstubAllEnvs()
    })

    async function siteUrls(options: Parameters<typeof handler>[0]) {
      await handler(options)

      const jobs = vi.mocked(concurrently).mock.lastCall![0]

      return Object.fromEntries(
        jobs
          .map((job) => asCommandInfo(job))
          .filter((job) => job?.name !== 'gen')
          .map((job) => [job?.name, job?.env?.SITE_URL]),
      )
    }

    it('has the port of the web side', async () => {
      vi.stubEnv('SITE_URL', undefined)

      expect(await siteUrls({ workspace: ['api', 'web'] })).toEqual({
        api: 'http://localhost:8910',
        web: 'http://localhost:8910',
      })
      expect(await siteUrls({ workspace: ['api', 'web'], ud: true })).toEqual({
        dev: 'http://localhost:8910',
      })
    })

    it('has the port from --forward', async () => {
      vi.stubEnv('SITE_URL', undefined)

      expect(
        await siteUrls({ workspace: ['api', 'web'], forward: '--port=3000' }),
      ).toEqual({
        api: 'http://localhost:3000',
        web: 'http://localhost:3000',
      })
    })

    it('keeps a value that is already set', async () => {
      vi.stubEnv('SITE_URL', 'https://my-tunnel.example.com')

      expect(await siteUrls({ workspace: ['api'] })).toEqual({
        api: 'https://my-tunnel.example.com',
      })
    })
  })

  it('Should include the gen watcher alongside the unified dev server', async () => {
    await handler({ workspace: ['api', 'web'], ud: true })

    const concurrentlyArgs = vi.mocked(concurrently).mock.lastCall![0]
    const genCommand = find(concurrentlyArgs, { name: 'gen' })

    expect(genCommand).toBeDefined()
    if (typeof genCommand !== 'string' && genCommand) {
      expect(genCommand.command).toEqual('yarn cedar-gen-watch')
    }
  })

  it('Should fall back to separate api+web servers when streaming SSR is enabled', async () => {
    const config = await defaultConfig()

    vi.mocked(getConfig).mockReturnValue({
      ...config,
      experimental: {
        ...config.experimental,
        streamingSsr: {
          enabled: true,
        },
      },
    })

    await handler({ workspace: ['api', 'web'] })

    expect(generatePrismaClient).toHaveBeenCalledTimes(1)

    const { webCommand, apiCommand, generateCommand } = findSeparateCommands()

    // In streaming SSR mode the web side uses the cedar-dev-fe server, launched
    // explicitly (like the other dev servers) so node flags apply. NODE_ENV
    // comes from the job env, not a cross-env wrapper.
    expect(webCommand?.command).toContain('yarn node ')
    expect(webCommand?.command).toContain('devFeServer.js')
    expect(webCommand?.env?.NODE_ENV).toEqual('development')

    // API side uses nodemon with cedar-api-server-watch in streaming SSR
    // fallback mode
    expect(
      apiCommand?.command
        .replace(/\s+/g, ' ')
        // Remove the --max-old-space-size flag, as it's not consistent across
        // test environments (vite sets this in their vite-ecosystem-ci tests)
        .replace(/--max-old-space-size=\d+\s/, ''),
    ).toEqual(
      'yarn nodemon --quiet --watch "/mocked/project/cedar.toml" ' +
        '--exec "yarn cedar-api-server-watch --port 8911 ' +
        '--debug-port 18911 | yarn cedar-log-formatter"',
    )
    expect(apiCommand?.env?.NODE_ENV).toEqual('development')
    expect(apiCommand?.env?.NODE_OPTIONS).toContain('--enable-source-maps')

    expect(generateCommand?.command).toEqual('yarn cedar-gen-watch')

    // No unified dev command should be present
    const concurrentlyArgs = vi.mocked(concurrently).mock.lastCall![0]
    const devCommand = find(concurrentlyArgs, { name: 'dev' })
    expect(devCommand).toBeUndefined()
  })

  it('Should fall back to separate servers when only api workspace is requested', async () => {
    await handler({ workspace: ['api'] })

    expect(generatePrismaClient).toHaveBeenCalledTimes(1)

    const { apiCommand } = findSeparateCommands()

    // API uses cedar-api-server-watch when running solo
    expect(apiCommand?.command).toContain('cedar-api-server-watch')
    expect(apiCommand?.command).toContain('--port 8911')
    expect(apiCommand?.env?.NODE_ENV).toEqual('development')
    expect(apiCommand?.env?.NODE_OPTIONS).toContain('--enable-source-maps')

    // No unified dev command should be present
    const concurrentlyArgs = vi.mocked(concurrently).mock.lastCall![0]
    const devCommand = find(concurrentlyArgs, { name: 'dev' })
    expect(devCommand).toBeUndefined()
  })

  it('Should fall back to web-only Vite dev server when only web workspace is requested', async () => {
    await handler({ workspace: ['web'] })

    const { webCommand } = findSeparateCommands()

    // The bin is launched via an explicit `node <flags> <path>` (under yarn:
    // `yarn node`) so node flags can be applied. NODE_ENV comes from the job
    // env. See `formatViteDevBinCommand`.
    // The full command will be something like:
    // yarn node "/Users/tobbe/dev/cedarjs/cedar/packages/vite/bins/cedar-vite-dev.mjs"
    expect(webCommand?.command).toContain('yarn node ')
    expect(webCommand?.command).toContain('cedar-vite-dev.mjs')
    expect(webCommand?.env?.NODE_ENV).toEqual('development')

    // No unified dev command and no api command
    const concurrentlyArgs = vi.mocked(concurrently).mock.lastCall![0]
    const devCommand = find(concurrentlyArgs, { name: 'dev' })
    const apiCommand = find(concurrentlyArgs, { name: 'api' })
    expect(devCommand).toBeUndefined()
    expect(apiCommand).toBeUndefined()
  })

  it('Should forward --node-args to the web dev server node process', async () => {
    await handler({ workspace: ['web'], nodeArgs: '--inspect' })

    const { webCommand } = findSeparateCommands()

    // Node flags must appear before the bin path (node-flag position), not
    // after.
    expect(webCommand?.command).toMatch(
      /yarn node .*--inspect.*cedar-vite-dev\.mjs/,
    )
  })

  it('Should forward --node-args to the unified dev server node process', async () => {
    await handler({
      workspace: ['api', 'web'],
      ud: true,
      nodeArgs: '--inspect',
    })

    const devCommand = findUnifiedDevCommand()

    expect(devCommand.command).toMatch(
      /yarn node .*--inspect.*cedar-unified-dev\.mjs/,
    )
  })

  it('Debug port passed in command line overrides TOML', async () => {
    await handler({ workspace: ['api'], apiDebugPort: 90909090 })

    const apiCommand = findApiCommands()

    expect(apiCommand.command.replace(/\s+/g, ' ')).toContain(
      'yarn cedar-api-server-watch --port 8911 --debug-port 90909090',
    )
  })

  it('Can disable debugger by setting toml to false', async () => {
    mockCedarToml = `
      [api]
        port = 8913
        debugPort = false
    `

    await handler({ workspace: ['api'] })

    const apiCommand = findApiCommands()

    expect(apiCommand.command).not.toContain('--debug-port')
  })

  it('Derives debug port from api port when not explicitly configured', async () => {
    mockCedarToml = `
      [api]
        port = 1337
        # no debugPort, so it should be derived to 11337
    `

    await handler({ workspace: ['api'] })

    const apiCommand = findApiCommands()

    expect(apiCommand.command.replace(/\s+/g, ' ')).toContain('--port 1337')
    expect(apiCommand.command.replace(/\s+/g, ' ')).toContain(
      '--debug-port 11337',
    )
  })

  it('Excludes the reserved api port when selecting the web port in the custom-server lane', async () => {
    vi.mocked(serverFileExists).mockReturnValue(true)

    await handler({ workspace: ['api', 'web'] })

    // Custom server files manage their own API port, so Cedar does not check
    // it — but the web port selection still excludes the configured API port.
    expect(getFreePort).toHaveBeenCalledTimes(1)
    expect(getFreePort).toHaveBeenNthCalledWith(1, 8910, [8911, 8911])

    // The configured API port must still be forwarded in the command.
    const { apiCommand } = findSeparateCommands()
    expect(apiCommand?.command).toContain('--port 8911')
  })

  describe('--ud fallback warning', () => {
    let warn: MockInstance<typeof console.warn>

    beforeEach(() => {
      warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    })

    afterEach(() => {
      warn.mockRestore()
    })

    it('Should warn when --ud falls back because of a custom server file', async () => {
      vi.mocked(serverFileExists).mockReturnValue(true)

      await handler({ workspace: ['api', 'web'], ud: true })

      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('custom server file'),
      )
    })

    it('Should warn when --ud falls back because only one workspace is requested', async () => {
      await handler({ workspace: ['web'], ud: true })

      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('both the api and web sides'),
      )
    })

    it('Should warn when --ud falls back because streaming SSR is enabled', async () => {
      const config = await defaultConfig()

      vi.mocked(getConfig).mockReturnValue({
        ...config,
        experimental: {
          ...config.experimental,
          streamingSsr: {
            enabled: true,
          },
        },
      })

      await handler({ workspace: ['api', 'web'], ud: true })

      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('streaming SSR'),
      )

      const { apiCommand, webCommand } = findSeparateCommands()
      expect(apiCommand).toBeDefined()
      expect(webCommand).toBeDefined()
    })

    it('Should not warn when the unified dev server is used', async () => {
      await handler({ workspace: ['api', 'web'], ud: true })

      expect(warn).not.toHaveBeenCalledWith(
        expect.stringContaining('--ud has no effect'),
      )
    })
  })

  it('Should not start the jobs worker when jobs are not configured', async () => {
    await handler({ workspace: ['api', 'web'] })

    expect(findJobsCommand()).toBeUndefined()
  })

  it('Should start the jobs worker when jobs are configured and at least one job exists', async () => {
    vi.mocked(getPaths).mockReturnValue({
      base: '/mocked/project',
      // @ts-expect-error - only declaring what the test needs
      api: {
        base: '/mocked/project/api',
        src: '/mocked/project/api/src',
        functions: '/mocked/project/api/src/functions',
        dist: '/mocked/project/api/dist',
        jobs: '/mocked/project/api/src/jobs',
        jobsConfig: '/mocked/project/api/src/lib/jobs.ts',
      },
      // @ts-expect-error - only declaring what the test needs
      web: {
        base: '/mocked/project/web',
        src: '/mocked/project/web/src',
        dist: '/mocked/project/web/dist',
      },
      packages: '/mocked/project/packages',
      // @ts-expect-error - only declaring what the test needs
      generated: {
        base: '/mocked/project/.cedar',
      },
    })
    mockJobsDirEntries = ['.keep', 'WelcomeNoticeJob']

    await handler({ workspace: ['api', 'web'] })

    const jobsCommand = findJobsCommand()
    expect(jobsCommand?.command).toContain('cedar-jobs work')
    // Wrapped in nodemon watching api/dist, since `cedar-jobs work` loads
    // its config from compiled dist output, which the api watcher only
    // finishes writing asynchronously after `cedar dev` starts.
    expect(jobsCommand?.command).toContain('nodemon')
    expect(jobsCommand?.command).toContain('/mocked/project/api/dist')
  })

  it('Should not start the jobs worker when jobsConfig path is set but the file no longer exists', async () => {
    // `getPaths()` resolves and caches `jobsConfig` once; if `api/src/lib/jobs.ts`
    // is deleted after that (e.g. mid dev session, or a stale cache), the
    // cached path would still look "configured" even though there's no
    // config file left for the worker to load.
    vi.mocked(getPaths).mockReturnValue({
      base: '/mocked/project',
      // @ts-expect-error - only declaring what the test needs
      api: {
        base: '/mocked/project/api',
        src: '/mocked/project/api/src',
        functions: '/mocked/project/api/src/functions',
        dist: '/mocked/project/api/dist',
        jobs: '/mocked/project/api/src/jobs',
        jobsConfig: '/mocked/project/api/src/lib/jobs.ts',
      },
      // @ts-expect-error - only declaring what the test needs
      web: {
        base: '/mocked/project/web',
        src: '/mocked/project/web/src',
        dist: '/mocked/project/web/dist',
      },
      packages: '/mocked/project/packages',
      // @ts-expect-error - only declaring what the test needs
      generated: {
        base: '/mocked/project/.cedar',
      },
    })
    mockJobsDirEntries = ['.keep', 'WelcomeNoticeJob']
    mockJobsConfigExists = false

    await handler({ workspace: ['api', 'web'] })

    expect(findJobsCommand()).toBeUndefined()
  })

  it('Should not push a separate jobs worker job under --ud (cedar-unified-dev runs jobs in-process)', async () => {
    vi.mocked(getPaths).mockReturnValue({
      base: '/mocked/project',
      // @ts-expect-error - only declaring what the test needs
      api: {
        base: '/mocked/project/api',
        src: '/mocked/project/api/src',
        functions: '/mocked/project/api/src/functions',
        dist: '/mocked/project/api/dist',
        jobs: '/mocked/project/api/src/jobs',
        jobsConfig: '/mocked/project/api/src/lib/jobs.ts',
      },
      // @ts-expect-error - only declaring what the test needs
      web: {
        base: '/mocked/project/web',
        src: '/mocked/project/web/src',
        dist: '/mocked/project/web/dist',
      },
      packages: '/mocked/project/packages',
      // @ts-expect-error - only declaring what the test needs
      generated: {
        base: '/mocked/project/.cedar',
      },
    })
    mockJobsDirEntries = ['WelcomeNoticeJob']

    await handler({ workspace: ['api', 'web'], ud: true })

    // `cedar-unified-dev` (started as the single unified dev job) loads and
    // runs jobs workers itself - see `jobsDevMiddleware.ts` in `@cedarjs/vite`.
    expect(findJobsCommand()).toBeUndefined()
  })

  it('Should forward --no-jobs to cedar-unified-dev under --ud', async () => {
    // `cedar-unified-dev` starts its own in-process jobs worker pool rather
    // than the nodemon-wrapped worker pushed as a separate job, so `--jobs
    // false` has to reach it via a CLI flag instead - it isn't otherwise
    // forwarded (unlike args the user passes after `--`).
    vi.mocked(getPaths).mockReturnValue({
      base: '/mocked/project',
      // @ts-expect-error - only declaring what the test needs
      api: {
        base: '/mocked/project/api',
        src: '/mocked/project/api/src',
        functions: '/mocked/project/api/src/functions',
        dist: '/mocked/project/api/dist',
        jobs: '/mocked/project/api/src/jobs',
        jobsConfig: '/mocked/project/api/src/lib/jobs.ts',
      },
      // @ts-expect-error - only declaring what the test needs
      web: {
        base: '/mocked/project/web',
        src: '/mocked/project/web/src',
        dist: '/mocked/project/web/dist',
      },
      packages: '/mocked/project/packages',
      // @ts-expect-error - only declaring what the test needs
      generated: {
        base: '/mocked/project/.cedar',
      },
    })
    mockJobsDirEntries = ['WelcomeNoticeJob']

    await handler({ workspace: ['api', 'web'], ud: true, jobs: false })

    const devCommand = findUnifiedDevCommand()
    expect(devCommand.command).toContain('--no-jobs')
    expect(findJobsCommand()).toBeUndefined()
  })

  it('Should not forward --no-jobs to cedar-unified-dev when jobs are not opted out', async () => {
    vi.mocked(getPaths).mockReturnValue({
      base: '/mocked/project',
      // @ts-expect-error - only declaring what the test needs
      api: {
        base: '/mocked/project/api',
        src: '/mocked/project/api/src',
        functions: '/mocked/project/api/src/functions',
        dist: '/mocked/project/api/dist',
        jobs: '/mocked/project/api/src/jobs',
        jobsConfig: '/mocked/project/api/src/lib/jobs.ts',
      },
      // @ts-expect-error - only declaring what the test needs
      web: {
        base: '/mocked/project/web',
        src: '/mocked/project/web/src',
        dist: '/mocked/project/web/dist',
      },
      packages: '/mocked/project/packages',
      // @ts-expect-error - only declaring what the test needs
      generated: {
        base: '/mocked/project/.cedar',
      },
    })
    mockJobsDirEntries = ['WelcomeNoticeJob']

    await handler({ workspace: ['api', 'web'], ud: true })

    const devCommand = findUnifiedDevCommand()
    expect(devCommand.command).not.toContain('--no-jobs')
  })

  it('Should push the classic nodemon jobs worker when --ud falls back to classic dev', async () => {
    // `--ud` was requested, but `buildUnifiedDevCommand()` still returns
    // `null` here (streaming SSR has its own dev server setup), so `cedar
    // dev` falls back to classic separate api+web servers, which do produce
    // `api/dist`. The jobs worker should follow that fallback (classic
    // nodemon+dist job) rather than treating `--ud` as if unified dev (and
    // its in-process job loading) were actually running.
    const config = await defaultConfig()

    vi.mocked(getConfig).mockReturnValue({
      ...config,
      experimental: {
        ...config.experimental,
        streamingSsr: {
          enabled: true,
        },
      },
    })

    vi.mocked(getPaths).mockReturnValue({
      base: '/mocked/project',
      // @ts-expect-error - only declaring what the test needs
      api: {
        base: '/mocked/project/api',
        src: '/mocked/project/api/src',
        functions: '/mocked/project/api/src/functions',
        dist: '/mocked/project/api/dist',
        jobs: '/mocked/project/api/src/jobs',
        jobsConfig: '/mocked/project/api/src/lib/jobs.ts',
      },
      // @ts-expect-error - only declaring what the test needs
      web: {
        base: '/mocked/project/web',
        src: '/mocked/project/web/src',
        dist: '/mocked/project/web/dist',
      },
      packages: '/mocked/project/packages',
      // @ts-expect-error - only declaring what the test needs
      generated: {
        base: '/mocked/project/.cedar',
      },
    })
    mockJobsDirEntries = ['WelcomeNoticeJob']

    await handler({ workspace: ['api', 'web'], ud: true })

    const jobsCommand = findJobsCommand()
    expect(jobsCommand?.command).toContain('cedar-jobs work')
    expect(jobsCommand?.command).toContain('nodemon')
  })

  it('Should not start the jobs worker when only a .keep placeholder exists', async () => {
    vi.mocked(getPaths).mockReturnValue({
      base: '/mocked/project',
      // @ts-expect-error - only declaring what the test needs
      api: {
        base: '/mocked/project/api',
        src: '/mocked/project/api/src',
        functions: '/mocked/project/api/src/functions',
        dist: '/mocked/project/api/dist',
        jobs: '/mocked/project/api/src/jobs',
        jobsConfig: '/mocked/project/api/src/lib/jobs.ts',
      },
      // @ts-expect-error - only declaring what the test needs
      web: {
        base: '/mocked/project/web',
        src: '/mocked/project/web/src',
        dist: '/mocked/project/web/dist',
      },
      packages: '/mocked/project/packages',
      // @ts-expect-error - only declaring what the test needs
      generated: {
        base: '/mocked/project/.cedar',
      },
    })
    mockJobsDirEntries = ['.keep']

    await handler({ workspace: ['api', 'web'] })

    expect(findJobsCommand()).toBeUndefined()
  })

  it('Should not start the jobs worker when only stray dotfiles exist (e.g. .DS_Store)', async () => {
    vi.mocked(getPaths).mockReturnValue({
      base: '/mocked/project',
      // @ts-expect-error - only declaring what the test needs
      api: {
        base: '/mocked/project/api',
        src: '/mocked/project/api/src',
        functions: '/mocked/project/api/src/functions',
        dist: '/mocked/project/api/dist',
        jobs: '/mocked/project/api/src/jobs',
        jobsConfig: '/mocked/project/api/src/lib/jobs.ts',
      },
      // @ts-expect-error - only declaring what the test needs
      web: {
        base: '/mocked/project/web',
        src: '/mocked/project/web/src',
        dist: '/mocked/project/web/dist',
      },
      packages: '/mocked/project/packages',
      // @ts-expect-error - only declaring what the test needs
      generated: {
        base: '/mocked/project/.cedar',
      },
    })
    mockJobsDirEntries = ['.keep', '.DS_Store']

    await handler({ workspace: ['api', 'web'] })

    expect(findJobsCommand()).toBeUndefined()
  })

  it('Should not start the jobs worker when --no-jobs is passed, even if configured', async () => {
    vi.mocked(getPaths).mockReturnValue({
      base: '/mocked/project',
      // @ts-expect-error - only declaring what the test needs
      api: {
        base: '/mocked/project/api',
        src: '/mocked/project/api/src',
        functions: '/mocked/project/api/src/functions',
        dist: '/mocked/project/api/dist',
        jobs: '/mocked/project/api/src/jobs',
        jobsConfig: '/mocked/project/api/src/lib/jobs.ts',
      },
      // @ts-expect-error - only declaring what the test needs
      web: {
        base: '/mocked/project/web',
        src: '/mocked/project/web/src',
        dist: '/mocked/project/web/dist',
      },
      packages: '/mocked/project/packages',
      // @ts-expect-error - only declaring what the test needs
      generated: {
        base: '/mocked/project/.cedar',
      },
    })
    mockJobsDirEntries = ['WelcomeNoticeJob']

    await handler({ workspace: ['api', 'web'], jobs: false })

    expect(findJobsCommand()).toBeUndefined()
  })

  it('Should not start the jobs worker when the api workspace is not selected', async () => {
    vi.mocked(getPaths).mockReturnValue({
      base: '/mocked/project',
      // @ts-expect-error - only declaring what the test needs
      api: {
        base: '/mocked/project/api',
        src: '/mocked/project/api/src',
        functions: '/mocked/project/api/src/functions',
        dist: '/mocked/project/api/dist',
        jobs: '/mocked/project/api/src/jobs',
        jobsConfig: '/mocked/project/api/src/lib/jobs.ts',
      },
      // @ts-expect-error - only declaring what the test needs
      web: {
        base: '/mocked/project/web',
        src: '/mocked/project/web/src',
        dist: '/mocked/project/web/dist',
      },
      packages: '/mocked/project/packages',
      // @ts-expect-error - only declaring what the test needs
      generated: {
        base: '/mocked/project/.cedar',
      },
    })
    mockJobsDirEntries = ['WelcomeNoticeJob']

    await handler({ workspace: ['web'] })

    expect(findJobsCommand()).toBeUndefined()
  })
})

describe('npm and pnpm', () => {
  afterEach(async () => {
    // Reset spy counters
    vi.clearAllMocks()
    vi.mocked(getPaths).mockReset()
    vi.mocked(getConfig).mockReset()
    mockCedarToml = ''
    mockJobsDirEntries = []
    vi.mocked(getPackageManager).mockReset()
    vi.mocked(getPackageManager).mockReturnValue('yarn')
  })

  it('can generate npm commands', async () => {
    vi.mocked(getPackageManager).mockReturnValue('npm')

    await handler({ workspace: ['api', 'web'] })

    const { webCommand, apiCommand, generateCommand } = findSeparateCommands()

    // npm uses npx for local binaries, except the web dev server, which is
    // launched with bare `node` (npm/pnpm always have a real node_modules tree,
    // so no PnP-aware `yarn node` launcher is needed).
    expect(webCommand?.command).toContain('node "')
    expect(webCommand?.command).toContain('cedar-vite-dev.mjs')
    expect(webCommand?.command).not.toContain('npx')
    expect(webCommand?.env?.NODE_ENV).toEqual('development')
    expect(apiCommand?.command).toContain('npx nodemon')
    expect(apiCommand?.command).toContain('cedar-api-server-watch')
    expect(generateCommand?.command).toEqual('npx cedar-gen-watch')
  })

  it('can generate pnpm commands', async () => {
    vi.mocked(getPackageManager).mockReturnValue('pnpm')

    await handler({ workspace: ['api', 'web'] })

    const { webCommand, apiCommand, generateCommand } = findSeparateCommands()

    // pnpm uses pnpm exec for local binaries, except the web dev server, which
    // is launched with bare `node` (npm/pnpm always have a real node_modules
    // tree, so no PnP-aware `yarn node` launcher is needed).
    expect(webCommand?.command).toContain('node "')
    expect(webCommand?.command).toContain('cedar-vite-dev.mjs')
    expect(webCommand?.command).not.toContain('pnpm exec')
    expect(webCommand?.env?.NODE_ENV).toEqual('development')
    expect(apiCommand?.command).toContain('pnpm exec nodemon')
    expect(apiCommand?.command).toContain('cedar-api-server-watch')
    expect(generateCommand?.command).toEqual('pnpm exec cedar-gen-watch')
  })
})

import fs from 'node:fs'
import path from 'path'

import { pino } from 'pino'
import build from 'pino-abstract-transport'
import {
  vi,
  beforeAll,
  afterAll,
  describe,
  afterEach,
  it,
  expect,
} from 'vitest'
import type { MockInstance } from 'vitest'

import { serializeRequest } from '@cedarjs/fastify-web/dist/serializeRequest.js'
import { getConfig } from '@cedarjs/project-config'

import type { createServer as tCreateServer } from '../createServer.js'
import {
  resolveOptions,
  getDefaultCreateServerOptions,
} from '../createServerHelpers.js'

// Set up CEDAR_CWD.
let original_CEDAR_CWD: string | undefined

let createServer: typeof tCreateServer

beforeAll(async () => {
  original_CEDAR_CWD = process.env.CEDAR_CWD
  process.env.CEDAR_CWD = path.join(__dirname, './fixtures/graphql/cedar-app')
  createServer = (await import('../createServer.js')).createServer
})

afterAll(() => {
  // Written by every server started in this file
  fs.rmSync(path.join(process.env.CEDAR_CWD ?? '', '.cedar', 'process-meta'), {
    recursive: true,
    force: true,
  })

  process.env.CEDAR_CWD = original_CEDAR_CWD
})

let consoleWarnSpy: MockInstance<typeof console.warn>
let consoleLogSpy: MockInstance<typeof console.log>

describe('createServer', () => {
  // Create a server for most tests. Some that test initialization create their own
  let server: Awaited<ReturnType<typeof createServer>>

  beforeAll(async () => {
    consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    server = await createServer()
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  afterAll(async () => {
    await server?.close()
    vi.mocked(console.log).mockRestore()
    vi.mocked(console.warn).mockRestore()
  })

  it('serves functions', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/hello',
    })

    expect(res.json()).toEqual({ data: 'hello function' })
  })

  it('warns about server.config.js', async () => {
    await createServer()

    expect(consoleWarnSpy.mock.calls[0][0]).toMatchInlineSnapshot(`
      "[33m[39m
      [33mIgnoring \`config\` and \`configureServer\` in api/server.config.js.[39m
      [33mMigrate them to api/src/server.{ts,js}:[39m
      [33m[39m
      [33m\`\`\`js title="api/src/server.{ts,js}"[39m
      [33m// Pass your config to \`createServer\`[39m
      [33mconst server = createServer({[39m
      [33m  fastifyServerOptions: myFastifyConfig[39m
      [33m})[39m
      [33m[39m
      [33m// Then inline your \`configureFastify\` logic:[39m
      [33mserver.register(myFastifyPlugin)[39m
      [33m\`\`\`[39m
      [33m[39m"
    `)
  })

  it('`apiRootPath` prefixes all routes', async () => {
    const server = await createServer({ apiRootPath: '/api' })

    const res = await server.inject({
      method: 'GET',
      url: '/api/hello',
    })

    expect(res.json()).toEqual({ data: 'hello function' })

    await server.close()
  })

  // We use `console.log` and `.warn` to output some things.
  // Meanwhile, the server gets a logger that may not output to the same place.
  // The server's logger also seems to output things out of order.
  //
  // This should be fixed so that all logs go to the same place
  it("doesn't handle logs consistently", async () => {
    // Here we create a logger that outputs to an array.
    const loggerLogs: Record<string, Record<string, string> | string>[] = []
    const stream = build(async (source) => {
      for await (const obj of source) {
        loggerLogs.push(obj)
      }
    })
    const logger = pino(stream)

    // Generate some logs.
    const server = await createServer({ logger })
    const res = await server.inject({
      method: 'GET',
      url: '/hello',
    })
    expect(res.json()).toEqual({ data: 'hello function' })
    // Bind an explicit host. Fastify defaults to `localhost`, and for that
    // host it additionally binds every address `dns.lookup('localhost')`
    // returns, logging one "Server listening at" line per binding. How many
    // addresses that is depends on the machine's `/etc/hosts` (WSL2, for
    // example, only maps `localhost` to 127.0.0.1), so the default host makes
    // the number of log lines environment dependent.
    await server.listen({ port: 8910, host: '127.0.0.1' })
    await server.close()

    // We expect console log to be called with `withFunctions` logs.
    expect(consoleLogSpy.mock.calls[0][0]).toMatch(/Importing Server Functions/)

    const lastCallIndex = consoleLogSpy.mock.calls.length - 1

    expect(consoleLogSpy.mock.calls[lastCallIndex][0]).toMatch(
      /Server listening at/,
    )

    // `console.warn` will be used if there's a `server.config.js` file.
    expect(consoleWarnSpy.mock.calls[0][0]).toMatchInlineSnapshot(`
      "[33m[39m
      [33mIgnoring \`config\` and \`configureServer\` in api/server.config.js.[39m
      [33mMigrate them to api/src/server.{ts,js}:[39m
      [33m[39m
      [33m\`\`\`js title="api/src/server.{ts,js}"[39m
      [33m// Pass your config to \`createServer\`[39m
      [33mconst server = createServer({[39m
      [33m  fastifyServerOptions: myFastifyConfig[39m
      [33m})[39m
      [33m[39m
      [33m// Then inline your \`configureFastify\` logic:[39m
      [33mserver.register(myFastifyPlugin)[39m
      [33m\`\`\`[39m
      [33m[39m"
    `)

    // Finally, the logger. Notice how the request/response logs come before the "server is listening..." logs.
    expect(loggerLogs[0]).toMatchObject({
      reqId: 'req-1',
      level: 30,
      msg: 'incoming request',
      req: {
        method: 'GET',
        remoteAddress: '127.0.0.1',
        url: '/hello',
      },
    })
    expect(loggerLogs[1]).toMatchObject({
      reqId: 'req-1',
      level: 30,
      msg: 'request completed',
      res: {
        statusCode: 200,
      },
    })

    // And last, one line saying what address the server is listening to — one
    // per bound address, and we bound exactly one above.
    expect(loggerLogs[2]).toMatchObject({
      level: 30,
      msg: 'Server listening at http://127.0.0.1:8910',
    })

    expect(loggerLogs).toHaveLength(3)
  })

  describe('`server.start`', () => {
    // Guaranteed cleanup, even when an assertion above throws — otherwise a
    // failed assertion leaks the env vars and the still-listening server into
    // later tests in this file.
    let startedServer: Awaited<ReturnType<typeof createServer>> | undefined
    const touchedEnvVars: string[] = []

    function setEnvVar(name: string, value: string) {
      touchedEnvVars.push(name)
      process.env[name] = value
    }

    afterEach(async () => {
      await startedServer?.close()
      startedServer = undefined

      touchedEnvVars.splice(0).forEach((name) => delete process.env[name])
    })

    it('starts the server using [api].port in redwood.toml if none is specified', async () => {
      startedServer = await createServer()
      await startedServer.start()

      const address = startedServer.server.address()

      if (!address || typeof address === 'string') {
        throw new Error('No address or address is a string')
      }

      expect(address.port).toBe(getConfig().api.port)
    })

    it('the `CEDAR_API_PORT` env var takes precedence over [api].port', async () => {
      setEnvVar('CEDAR_API_PORT', '8920')

      startedServer = await createServer()
      await startedServer.start()

      const address = startedServer.server.address()

      if (!address || typeof address === 'string') {
        throw new Error('No address or address is a string')
      }

      expect(address.port).toBe(8920)
    })

    it('writes the port it listens on to .cedar/process-meta/api.json', async () => {
      setEnvVar('CEDAR_API_PORT', '8925')

      startedServer = await createServer()
      await startedServer.start()

      const metaPath = path.join(
        process.env.CEDAR_CWD ?? '',
        '.cedar',
        'process-meta',
        'api.json',
      )

      expect(JSON.parse(fs.readFileSync(metaPath, 'utf-8'))).toEqual({
        version: 1,
        port: 8925,
        host: expect.any(String),
        rootPath: '/',
        pid: process.pid,
        startedAt: expect.any(String),
      })
    })

    it('the deprecated `REDWOOD_API_PORT` env var still works', async () => {
      setEnvVar('REDWOOD_API_PORT', '8921')

      startedServer = await createServer()
      await startedServer.start()

      const address = startedServer.server.address()

      if (!address || typeof address === 'string') {
        throw new Error('No address or address is a string')
      }

      expect(address.port).toBe(8921)
    })

    it('falls back to `PORT` — `createServer()` always serves the api on its own', async () => {
      setEnvVar('PORT', '8922')

      startedServer = await createServer()
      await startedServer.start()

      const address = startedServer.server.address()

      if (!address || typeof address === 'string') {
        throw new Error('No address or address is a string')
      }

      expect(address.port).toBe(8922)
    })

    it('the `CEDAR_API_PORT` env var takes precedence over `PORT`', async () => {
      setEnvVar('CEDAR_API_PORT', '8923')
      setEnvVar('PORT', '8924')

      startedServer = await createServer()
      await startedServer.start()

      const address = startedServer.server.address()

      if (!address || typeof address === 'string') {
        throw new Error('No address or address is a string')
      }

      expect(address.port).toBe(8923)
    })
  })
})

describe('resolveOptions', () => {
  it('uses defaults when no arguments are passed', () => {
    const resolvedOptions = resolveOptions()
    const defaults = getDefaultCreateServerOptions()

    expect(resolvedOptions).toEqual({
      apiRootPath: defaults.apiRootPath,
      // Can't really compare functions with toEqual() unless it's the same
      // reference. And when calling `getDefaulCreateServerOptions()` you get a
      // new function, and thus a new reference, each time
      configureServer: resolvedOptions.configureServer,
      configureApiServer: resolvedOptions.configureApiServer,
      configureGraphQLServer: resolvedOptions.configureGraphQLServer,
      fastifyServerOptions: {
        requestTimeout: defaults.fastifyServerOptions.requestTimeout,
        logger: defaults.logger,
        bodyLimit: defaults.fastifyServerOptions.bodyLimit,
      },
      discoverFunctionsGlob: defaults.discoverFunctionsGlob,
      apiHost: defaults.apiHost,
      apiPort: defaults.apiPort,
    })

    expect(resolvedOptions.configureServer.toString()).toEqual(
      defaults.configureServer.toString(),
    )
    expect(resolvedOptions.configureApiServer.toString()).toEqual(
      defaults.configureApiServer.toString(),
    )
    expect(resolvedOptions.configureGraphQLServer.toString()).toEqual(
      defaults.configureGraphQLServer.toString(),
    )
  })

  it('redacts query-string values in request logs by default', () => {
    const { fastifyServerOptions } = resolveOptions()

    expect(fastifyServerOptions.logger).toMatchObject({
      serializers: { req: serializeRequest },
    })
  })

  it('ensures `apiRootPath` has slashes', () => {
    const expected = '/v1/'

    expect(
      resolveOptions({
        apiRootPath: 'v1',
      }).apiRootPath,
    ).toEqual(expected)

    expect(
      resolveOptions({
        apiRootPath: '/v1',
      }).apiRootPath,
    ).toEqual(expected)

    expect(
      resolveOptions({
        apiRootPath: 'v1/',
      }).apiRootPath,
    ).toEqual(expected)
  })

  it('moves `logger` to `fastifyServerOptions.logger`', () => {
    const resolvedOptions = resolveOptions({
      logger: { level: 'info' },
    })

    expect(resolvedOptions).toMatchObject({
      fastifyServerOptions: {
        logger: { level: 'info' },
      },
    })
  })

  it('`logger` overwrites `fastifyServerOptions.logger`', () => {
    const resolvedOptions = resolveOptions({
      logger: false,
      fastifyServerOptions: {
        // @ts-expect-error this is invalid TS but valid JS
        logger: true,
      },
    })

    expect(resolvedOptions).toMatchObject({
      fastifyServerOptions: {
        logger: false,
      },
    })
  })

  it('`DEFAULT_CREATE_SERVER_OPTIONS` overwrites `fastifyServerOptions.logger`', () => {
    const resolvedOptions = resolveOptions({
      fastifyServerOptions: {
        // @ts-expect-error this is invalid TS but valid JS
        logger: true,
      },
    })

    expect(resolvedOptions).toMatchObject({
      fastifyServerOptions: {
        logger: getDefaultCreateServerOptions().logger,
      },
    })
  })

  it('parses `--apiPort`', () => {
    expect(
      resolveOptions({ parseArgs: true }, ['--apiPort', '8930']).apiPort,
    ).toEqual(8930)
  })

  it("throws if `--apiPort` can't be converted to an integer", () => {
    expect(() => {
      resolveOptions({ parseArgs: true }, ['--apiPort', 'eight-nine-ten'])
    }).toThrowErrorMatchingInlineSnapshot(
      `[Error: \`apiPort\` must be an integer]`,
    )
  })

  it('parses `--apiRootPath`', () => {
    expect(
      resolveOptions({ parseArgs: true }, ['--apiRootPath', 'foo']).apiRootPath,
    ).toEqual('/foo/')
  })

  it('the `--apiRootPath` flag has precedence', () => {
    expect(
      resolveOptions({ parseArgs: true, apiRootPath: 'foo' }, [
        '--apiRootPath',
        'bar',
      ]).apiRootPath,
    ).toEqual('/bar/')
  })

  it('parses `--apiHost`', () => {
    expect(
      resolveOptions({ parseArgs: true }, ['--apiHost', '127.0.0.1']).apiHost,
    ).toEqual('127.0.0.1')
  })
})

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type { APIGatewayProxyEvent } from 'aws-lambda'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createLogger } from '@cedarjs/api/logger'

import {
  createApiFetchHandler,
  createApiViteServer,
  loadApiFunctions,
  setupHmrHandlers,
} from '../apiDevMiddleware.js'

const FIXTURE_PATH = path.resolve(
  __dirname,
  '../../../../__fixtures__/cedar-ud-app',
)

function graphqlModule(fieldType: string) {
  return {
    handler: async () => ({ statusCode: 200, body: '' }),
    __cedar_graphqlOptions: {
      loggerConfig: { logger: createLogger({ options: { level: 'silent' } }) },
      sdls: {
        greeting: {
          schema: `
            directive @skipAuth on FIELD_DEFINITION

            type Query {
              greeting: ${fieldType} @skipAuth
            }
          `,
          resolvers: { Query: { greeting: () => 'hello' } },
        },
      },
      services: {},
    },
  }
}

/** Loads the api functions, with `loadGraphql` as graphql.ts */
async function load(
  loadGraphql: () => unknown,
  ssrFixStacktrace: () => void = () => {},
) {
  const viteServer = {
    ssrLoadModule: async (url: string) =>
      url.endsWith('/graphql.ts') ? loadGraphql() : { handler: () => {} },
    ssrFixStacktrace,
  }

  // These are the only parts of the Vite server that loading functions uses
  await loadApiFunctions(viteServer as never)
}

async function queryGreeting() {
  const apiUrl = 'http://localhost/.api/functions'
  const response = await createApiFetchHandler()(
    new Request(`${apiUrl}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '{ greeting }' }),
    }),
  )

  return { response, body: await response.json() }
}

describe('GraphQL in the api dev middleware', () => {
  beforeEach(() => {
    vi.stubEnv('CEDAR_CWD', FIXTURE_PATH)
    vi.stubEnv('LOG_LEVEL', 'silent')
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`process.exit(${code})`)
    })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('keeps running with an error in the schema, and works again when it is fixed', async () => {
    await load(() => graphqlModule('String'))
    expect((await queryGreeting()).body.data).toEqual({ greeting: 'hello' })

    await load(() => graphqlModule('NoSuchType'))
    const { response, body } = await queryGreeting()

    expect(process.exit).not.toHaveBeenCalled()
    expect(response.status).toBe(503)
    expect(response.headers.get('content-type')).toBe(
      'application/graphql-response+json',
    )
    expect(body.errors[0].message).toMatch(
      /The GraphQL server could not start: .*NoSuchType/,
    )
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('NoSuchType'),
    )

    await load(() => graphqlModule('String'))
    expect((await queryGreeting()).body.data).toEqual({ greeting: 'hello' })
  })

  it('says why when graphql.ts fails to load', async () => {
    await load(() => {
      throw new Error('Syntax Error: Expected Name')
    })

    expect((await queryGreeting()).body).toEqual({
      errors: [
        {
          message:
            'The GraphQL server could not start: Syntax Error: Expected Name',
        },
      ],
    })
  })

  it('handles errors with a stack trace that Vite cannot fix', async () => {
    await load(
      () => {
        throw new Error('Syntax Error: Expected Name')
      },
      () => {
        throw new Error('`line` must be greater than 0')
      },
    )

    const { response, body } = await queryGreeting()

    expect(response.status).toBe(503)
    expect(body.errors[0].message).toContain('Syntax Error: Expected Name')
  })

  it('says that there is no GraphQL server when graphql.ts has no options', async () => {
    await load(() => ({}))

    const { response, body } = await queryGreeting()

    expect(response.status).toBe(503)
    expect(body.errors[0].message).toContain('There is no GraphQL server')
  })
})

describe('functions in the api dev middleware', () => {
  beforeEach(() => {
    vi.stubEnv('CEDAR_CWD', FIXTURE_PATH)
    vi.stubEnv('LOG_LEVEL', 'silent')
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('gives legacy handlers the path without apiUrl, and native ones the full URL', async () => {
    const viteServer = {
      ssrLoadModule: async (url: string) =>
        url.endsWith('/legacyHello.ts')
          ? {
              handler: async (event: APIGatewayProxyEvent) => ({
                statusCode: 200,
                body: event.path,
              }),
            }
          : { handleRequest: (request: Request) => new Response(request.url) },
    }

    // This is the only part of the Vite server that loading functions uses
    await loadApiFunctions(viteServer as never)

    const get = async (url: string) => {
      const response = await createApiFetchHandler()(new Request(url))
      return response.text()
    }

    const apiUrl = 'http://localhost/.api/functions'
    expect(await get(`${apiUrl}/legacyHello/a/b`)).toBe('/legacyHello/a/b')
    expect(await get(`${apiUrl}/hello/a/b`)).toBe(`${apiUrl}/hello/a/b`)
  })
})

describe('graphql.ts in the api Vite server', () => {
  let projectPath: string

  beforeEach(() => {
    projectPath = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'cedar-api-dev-')),
    )
    fs.mkdirSync(path.join(projectPath, 'api/src/functions'), {
      recursive: true,
    })
    fs.writeFileSync(path.join(projectPath, 'cedar.toml'), '')
    fs.writeFileSync(
      path.join(projectPath, 'api/src/functions/graphql.ts'),
      "import { createGraphQLHandler } from '@cedarjs/graphql-server'\n" +
        'export const handler = createGraphQLHandler({ sdls: {} })\n',
    )
    vi.stubEnv('CEDAR_CWD', projectPath)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    fs.rmSync(projectPath, { recursive: true, force: true })
  })

  it('does not create a server on load when the custom Babel config fails', async () => {
    fs.writeFileSync(
      path.join(projectPath, 'api/babel.config.js'),
      "throw new Error('broken Babel config')\n",
    )

    const viteServer = await createApiViteServer()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    try {
      const result = await viteServer.transformRequest(
        path.join(projectPath, 'api/src/functions/graphql.ts'),
        { ssr: true },
      )

      expect(result?.code).toContain('__cedar_graphqlOptions')
      expect(result?.code).toContain('??= ')
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('[cedar-api-babel-transform] Failed'),
      )
    } finally {
      warn.mockRestore()
      await viteServer.close()
    }
  })
})

describe('reloading the Prisma client', () => {
  let projectPath: string

  function writeProjectFile(filePath: string, contents: string) {
    const fullPath = path.join(projectPath, filePath)
    fs.mkdirSync(path.dirname(fullPath), { recursive: true })
    fs.writeFileSync(fullPath, contents)
  }

  function writeClient(version: string) {
    writeProjectFile(
      'api/db/generated/prisma/client.ts',
      "export { version } from './internal/class'\n",
    )
    writeProjectFile(
      'api/db/generated/prisma/internal/class.ts',
      `export const version = '${version}'\n`,
    )
  }

  async function getVersion() {
    const response = await createApiFetchHandler()(
      new Request('http://localhost/.api/functions/version'),
    )

    return response.text()
  }

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})

    projectPath = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'cedar-api-dev-prisma-')),
    )
    writeProjectFile(
      'cedar.toml',
      '[web]\n  apiUrl = "/.api/functions"\n[api]\n',
    )
    writeProjectFile(
      'api/prisma.config.cjs',
      "module.exports = { schema: 'db/schema.prisma' }\n",
    )
    writeProjectFile(
      'api/db/schema.prisma',
      'datasource db {\n  provider = "sqlite"\n}\n' +
        'generator client {\n  provider = "prisma-client"\n' +
        '  output = "./generated/prisma"\n}\n',
    )
    writeProjectFile(
      'api/src/functions/version.ts',
      "import { version } from '../../db/generated/prisma/client'\n" +
        'export const handleRequest = async () => new Response(version)\n',
    )
    writeClient('old')
    vi.stubEnv('CEDAR_CWD', projectPath)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    fs.rmSync(projectPath, { recursive: true, force: true })
  })

  it('loads a new client once, when all of its files are written', async () => {
    const viteServer = await createApiViteServer()

    try {
      await loadApiFunctions(viteServer)
      await setupHmrHandlers(viteServer)
      expect(await getVersion()).toBe('old')

      const ssrLoadModule = vi.spyOn(viteServer, 'ssrLoadModule')
      const clientDir = path.join(projectPath, 'api/db/generated/prisma')

      // Emitting the events keeps the test independent of how the file system
      // reports them
      writeClient('new')
      viteServer.watcher.emit('unlink', path.join(clientDir, 'models/Old.ts'))
      viteServer.watcher.emit('change', path.join(clientDir, 'client.ts'))
      viteServer.watcher.emit(
        'change',
        path.join(clientDir, 'internal/class.ts'),
      )
      viteServer.watcher.emit('add', path.join(clientDir, 'models/New.ts'))

      await vi.waitFor(async () => expect(await getVersion()).toBe('new'), {
        timeout: 15_000,
        interval: 50,
      })
      expect(ssrLoadModule).toHaveBeenCalledOnce()
    } finally {
      await viteServer.close()
    }
  }, 30_000)

  it('loads a new client after the schema had a syntax error', async () => {
    const viteServer = await createApiViteServer()

    try {
      await loadApiFunctions(viteServer)
      await setupHmrHandlers(viteServer)

      const dbDir = path.join(projectPath, 'api/db')
      const schemaPath = path.join(dbDir, 'schema.prisma')
      const schema = fs.readFileSync(schemaPath, 'utf8')

      // Saved halfway through adding a model
      fs.writeFileSync(schemaPath, schema + 'model Quest {\n')
      viteServer.watcher.emit('change', schemaPath)
      // Long enough for the schema to be read, if the event makes that happen
      await new Promise((resolve) => setTimeout(resolve, 1_500))

      fs.writeFileSync(schemaPath, schema)
      viteServer.watcher.emit('change', schemaPath)
      writeClient('new')
      viteServer.watcher.emit(
        'change',
        path.join(dbDir, 'generated/prisma/client.ts'),
      )

      await vi.waitFor(async () => expect(await getVersion()).toBe('new'), {
        timeout: 10_000,
        interval: 50,
      })
    } finally {
      await viteServer.close()
    }
  }, 30_000)

  it('does not reload for other files in the db directory', async () => {
    const viteServer = await createApiViteServer()

    try {
      await loadApiFunctions(viteServer)
      await setupHmrHandlers(viteServer)

      const ssrLoadModule = vi.spyOn(viteServer, 'ssrLoadModule')
      const dbDir = path.join(projectPath, 'api/db')

      viteServer.watcher.emit('change', path.join(dbDir, 'dev.db'))
      viteServer.watcher.emit('change', path.join(dbDir, 'schema.prisma'))

      // Longer than the wait for more changes to the client
      await new Promise((resolve) => setTimeout(resolve, 1_500))

      expect(ssrLoadModule).not.toHaveBeenCalled()
    } finally {
      await viteServer.close()
    }
  }, 30_000)
})

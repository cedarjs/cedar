import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createLogger } from '@cedarjs/api/logger'

import { createApiFetchHandler, loadApiFunctions } from '../apiDevMiddleware.js'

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

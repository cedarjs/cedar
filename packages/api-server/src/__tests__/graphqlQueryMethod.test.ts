import path from 'node:path'

import gql from 'graphql-tag'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createLogger } from '@cedarjs/api/logger'
import { createValidatorDirective } from '@cedarjs/graphql-server'
import type { GraphQLYogaOptions } from '@cedarjs/graphql-server/types'

import { createFastifyInstance } from '../fastify.js'
import { cedarFastifyGraphQLServer } from '../plugins/graphql.js'

const setName = vi.fn(({ name }: { name: string }) => name)

const graphqlOptions: GraphQLYogaOptions = {
  loggerConfig: {
    logger: createLogger({ options: { level: 'silent' } }),
    options: {},
  },
  sdls: {
    users: {
      schema: gql`
        type Query {
          greet(name: String!): String @skipAuth
        }

        type Mutation {
          setName(name: String!): String @skipAuth
        }
      `,
      resolvers: {},
    },
  },
  directives: {
    skipAuth: {
      default: createValidatorDirective(
        gql`
          directive @skipAuth on FIELD_DEFINITION
        `,
        () => {},
      ),
    },
  },
  services: {
    users: {
      greet: ({ name }: { name: string }) => `Hello ${name}`,
      setName,
    },
  },
}

describe('GraphQL requests with the HTTP QUERY method', () => {
  let fastify: Awaited<ReturnType<typeof createFastifyInstance>>

  beforeEach(async () => {
    vi.stubEnv(
      'CEDAR_CWD',
      path.join(__dirname, './fixtures/graphql/cedar-app'),
    )
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'info').mockImplementation(() => {})
    setName.mockClear()

    fastify = await createFastifyInstance()
    await fastify.register(cedarFastifyGraphQLServer, {
      cedar: { graphql: graphqlOptions },
    })
  })

  afterEach(async () => {
    await fastify.close()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('runs queries', async () => {
    const response = await fastify.inject({
      method: 'QUERY',
      url: '/graphql',
      payload: {
        query: 'query ($name: String!) { greet(name: $name) }',
        variables: { name: 'Alice' },
      },
    })

    expect(response.statusCode).toBe(200)
    expect(response.json().data).toEqual({ greet: 'Hello Alice' })
    expect(response.headers['cache-control']).toBe('no-store')
  })

  it("doesn't run mutations", async () => {
    const response = await fastify.inject({
      method: 'QUERY',
      url: '/graphql',
      payload: { query: 'mutation { setName(name: "Mallory") }' },
    })

    expect(response.statusCode).toBe(405)
    expect(setName).not.toHaveBeenCalled()
  })

  it('checks the origin of requests with cookies', async () => {
    const response = await fastify.inject({
      method: 'QUERY',
      url: '/graphql',
      headers: { cookie: 'session=alice', origin: 'https://evil.example' },
      payload: { query: '{ greet(name: "Alice") }' },
    })

    expect(response.statusCode).toBe(403)
  })
})

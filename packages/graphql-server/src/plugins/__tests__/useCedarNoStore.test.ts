import gql from 'graphql-tag'
import type { Plugin } from 'graphql-yoga'
import { describe, expect, it } from 'vitest'

import { createLogger } from '@cedarjs/api/logger'

import { createGraphQLServer } from '../../createGraphQLServer.js'
import { createValidatorDirective } from '../../directives/makeDirectives.js'

const QUERY_URL = `http://localhost/graphql?query=${encodeURIComponent('{ me }')}`

async function send(
  url: string,
  init?: RequestInit,
  extraPlugins: Plugin[] = [],
) {
  const { yoga, buildRequestContext } = await createGraphQLServer({
    loggerConfig: {
      logger: createLogger({ options: { level: 'silent' } }),
      options: {},
    },
    sdls: {
      users: {
        schema: gql`
          type Query {
            me: String @skipAuth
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
    services: { users: { me: () => 'alice@example.com' } },
    extraPlugins,
  })
  const request = new Request(url, init)

  return yoga.handle(request, {
    request,
    cedarContext: await buildRequestContext(request),
    // Yoga's server context also has Fastify's request and reply, which
    // nothing in these tests reads
  } as Parameters<typeof yoga.handle>[1])
}

const postInit = {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ query: '{ me }' }),
}

describe('useCedarNoStore', () => {
  it.each([
    ['GET', QUERY_URL, undefined],
    ['POST', 'http://localhost/graphql', postInit],
    ['QUERY', 'http://localhost/graphql', { ...postInit, method: 'QUERY' }],
  ])('tells caches not to store %s responses', async (_method, url, init) => {
    const response = await send(url, init)

    expect(await response.json()).toMatchObject({
      data: { me: 'alice@example.com' },
    })
    expect(response.headers.get('cache-control')).toBe('no-store')
  })

  it('tells caches not to store the response to a rejected request', async () => {
    const response = await send('http://localhost/graphql', {
      ...postInit,
      headers: {
        ...postInit.headers,
        cookie: 'session=alice',
        origin: 'https://evil.example',
      },
    })

    expect(response.status).toBe(403)
    expect(response.headers.get('cache-control')).toBe('no-store')
  })

  it("keeps a Cache-Control header set by one of the app's plugins", async () => {
    const response = await send(QUERY_URL, undefined, [
      {
        onResponse({ response }) {
          response.headers.set('cache-control', 'public, max-age=60')
        },
      },
    ])

    expect(response.headers.get('cache-control')).toBe('public, max-age=60')
  })
})

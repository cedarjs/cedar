import type { APIGatewayProxyEvent, Context } from 'aws-lambda'
import gql from 'graphql-tag'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createLogger } from '@cedarjs/api/logger'

import { createGraphQLServer } from '../createGraphQLServer.js'
import { createValidatorDirective } from '../directives/makeDirectives.js'
import { createGraphQLHandler } from '../functions/graphql.js'
import type { GraphQLYogaOptions } from '../types.js'

const changeEmail = vi.fn(({ email }: { email: string }) => email)
const logger = createLogger({ options: { level: 'fatal' } })

const baseOptions: GraphQLYogaOptions = {
  loggerConfig: { logger, options: {} },
  sdls: {
    users: {
      schema: gql`
        type Query {
          me: String @skipAuth
        }

        type Mutation {
          changeEmail(email: String!): String @skipAuth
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
    users: { me: () => 'alice@example.com', changeEmail },
  },
}

const MUTATION = 'mutation { changeEmail(email: "mallory@example.com") }'

// Node doesn't accept multipart boundaries shorter than 27 characters
const BOUNDARY = '-'.repeat(30) + 'cedar'

const bodies = {
  json: {
    type: 'application/json',
    body: JSON.stringify({ query: MUTATION }),
  },
  form: {
    type: 'application/x-www-form-urlencoded',
    body: new URLSearchParams({ query: MUTATION }).toString(),
  },
  multipart: {
    type: `multipart/form-data; boundary=${BOUNDARY}`,
    body: [
      `--${BOUNDARY}`,
      'Content-Disposition: form-data; name="operations"',
      '',
      JSON.stringify({ query: MUTATION }),
      `--${BOUNDARY}`,
      'Content-Disposition: form-data; name="map"',
      '',
      '{}',
      `--${BOUNDARY}--`,
      '',
    ].join('\r\n'),
  },
}

interface SendOptions {
  url?: string
  headers?: Record<string, string>
  body?: keyof typeof bodies
}

async function send(
  options: Partial<GraphQLYogaOptions>,
  {
    url = 'https://api.example.com/graphql',
    headers,
    body = 'json',
  }: SendOptions = {},
) {
  const { yoga, buildRequestContext } = await createGraphQLServer({
    ...baseOptions,
    ...options,
  })
  const request = new Request(url, {
    method: 'POST',
    headers: {
      host: new URL(url).host,
      cookie: 'session=alice',
      'content-type': bodies[body].type,
      ...headers,
    },
    body: bodies[body].body,
  })

  return yoga.handle(request, {
    request,
    cedarContext: await buildRequestContext(request),
  } as Parameters<typeof yoga.handle>[1])
}

const evil = { origin: 'https://evil.example' }

beforeEach(() => {
  changeEmail.mockClear()
})

describe('origin check', () => {
  it.each(['cross-site', 'same-site'])(
    'rejects a %s request that claims to be forwarded from its own origin',
    async (site) => {
      const response = await send(
        { cors: { origin: true, credentials: true } },
        {
          headers: {
            ...evil,
            'sec-fetch-site': site,
            'x-forwarded-host': 'evil.example',
            'x-forwarded-proto': 'https',
          },
        },
      )

      expect(response.status).toBe(403)
      expect(changeEmail).not.toHaveBeenCalled()
    },
  )

  it.each(['json', 'form', 'multipart'] as const)(
    'rejects a %s request with cookies from another site',
    async (body) => {
      const warn = vi.spyOn(logger, 'warn')

      const response = await send({}, { body, headers: evil })

      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({
        errors: [
          {
            message: 'Request origin is not trusted',
            extensions: { code: 'UNTRUSTED_ORIGIN' },
          },
        ],
      })
      expect(changeEmail).not.toHaveBeenCalled()
      expect(warn).toHaveBeenCalledWith(
        { origin: 'https://evil.example', requestHost: 'api.example.com' },
        expect.stringContaining('trustedOrigins'),
      )
    },
  )

  // Shows that the check is what stops the requests above
  it.each(['json', 'form', 'multipart'] as const)(
    'runs the same %s request from a trusted origin',
    async (body) => {
      const response = await send(
        { trustedOrigins: evil.origin },
        { body, headers: evil },
      )

      expect(response.status).toBe(200)
      expect(changeEmail).toHaveBeenCalledTimes(1)
    },
  )

  it.each([
    ['another subdomain', 'https://blog.example.com'],
    ['an opaque origin', 'null'],
    ['the same host over plain http', 'http://api.example.com'],
  ])('rejects a request from %s', async (_name, origin) => {
    const response = await send({}, { headers: { origin } })

    expect(response.status).toBe(403)
    expect(changeEmail).not.toHaveBeenCalled()
  })

  it.each<[string, Partial<GraphQLYogaOptions>, SendOptions]>([
    ['the same origin', {}, { headers: { origin: 'https://api.example.com' } }],
    ['no origin', {}, {}],
    [
      'an origin listed in `trustedOrigins`',
      { trustedOrigins: ['https://a.example', 'https://b.example'] },
      { headers: { origin: 'https://b.example' } },
    ],
    [
      'an origin listed in `cors.origin`',
      { cors: { origin: 'https://www.example.com', credentials: true } },
      { headers: { origin: 'https://www.example.com' } },
    ],
    [
      'the same origin, through a proxy that handles TLS',
      {},
      {
        url: 'http://app.example.com/graphql',
        headers: { origin: 'https://app.example.com' },
      },
    ],
    [
      'the same origin, through a proxy that sets `X-Forwarded-Host`',
      {},
      {
        url: 'http://127.0.0.1:8911/graphql',
        headers: {
          origin: 'https://app.example.com',
          'x-forwarded-host': 'app.example.com',
          'x-forwarded-proto': 'https',
        },
      },
    ],
    [
      'the same origin, through a proxy that hides the original host',
      {},
      {
        url: 'http://127.0.0.1:8911/graphql',
        headers: {
          origin: 'https://app.example.com',
          'sec-fetch-site': 'same-origin',
        },
      },
    ],
  ])('runs a request from %s', async (_name, options, sendOptions) => {
    const response = await send(options, sendOptions)

    expect(response.status).toBe(200)
    expect(changeEmail).toHaveBeenCalledTimes(1)
  })

  it.each([true, '*'])(
    'does not trust every origin when `cors.origin` is %s',
    async (origin) => {
      const response = await send(
        { cors: { origin, credentials: true } },
        { headers: { ...evil, 'sec-fetch-site': 'cross-site' } },
      )

      expect(response.status).toBe(403)
      expect(changeEmail).not.toHaveBeenCalled()
    },
  )

  it('runs a request without cookies from another site', async () => {
    const { yoga } = await createGraphQLServer(baseOptions)

    const response = await yoga.fetch('https://api.example.com/graphql', {
      method: 'POST',
      headers: { ...evil, 'content-type': 'application/json' },
      body: bodies.json.body,
    })

    expect(response.status).toBe(200)
    expect(changeEmail).toHaveBeenCalledTimes(1)
  })

  it('answers queries sent with GET, but never runs mutations for them', async () => {
    const { yoga } = await createGraphQLServer(baseOptions)
    const get = (query: string) =>
      yoga.fetch(
        `https://api.example.com/graphql?query=${encodeURIComponent(query)}`,
        { headers: { ...evil, cookie: 'session=alice' } },
      )

    expect((await get('{ me }')).status).toBe(200)
    expect((await get(MUTATION)).status).toBe(405)
    expect(changeEmail).not.toHaveBeenCalled()
  })

  it('answers CORS preflight requests', async () => {
    const { yoga } = await createGraphQLServer({
      ...baseOptions,
      cors: { origin: 'https://www.example.com', credentials: true },
    })

    const response = await yoga.fetch('https://api.example.com/graphql', {
      method: 'OPTIONS',
      headers: {
        origin: 'https://www.example.com',
        cookie: 'session=alice',
        'access-control-request-method': 'POST',
      },
    })

    expect(response.status).toBe(204)
    expect(response.headers.get('access-control-allow-origin')).toBe(
      'https://www.example.com',
    )
  })

  it.each([
    ['rejects another site', undefined, 403],
    ['trusts `trustedOrigins`', 'https://evil.example', 200],
  ])('works for `createGraphQLHandler`: %s', async (_name, origins, status) => {
    const handler = createGraphQLHandler({
      ...baseOptions,
      trustedOrigins: origins,
    })
    const event = {
      headers: {
        Host: 'api.example.com',
        Origin: 'https://evil.example',
        Cookie: 'session=alice',
        'Content-Type': bodies.form.type,
      },
      body: bodies.form.body,
      httpMethod: 'POST',
      path: '/graphql',
      isBase64Encoded: false,
      // The handler only reads the fields above
    } as unknown as APIGatewayProxyEvent

    const response = await handler(event, {} as Context)

    expect(response.statusCode).toBe(status)
    expect(changeEmail).toHaveBeenCalledTimes(status === 200 ? 1 : 0)
  })
})

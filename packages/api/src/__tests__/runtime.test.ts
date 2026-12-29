import type { APIGatewayProxyResult } from 'aws-lambda'
import { describe, expect, it, vi } from 'vitest'

import {
  buildCedarContext,
  catchHandlerErrors,
  composeCedarMiddleware,
  legacyResultToResponse,
  logRequest,
  requestToLegacyEvent,
  routeManifestToJSON,
  wrapLegacyHandler,
} from '../runtime.js'
import type {
  CedarHandler,
  CedarMiddleware,
  CedarRouteRecord,
} from '../runtime.js'

describe('buildCedarContext', () => {
  it('builds params, query, and cookies from a Request', async () => {
    const request = new Request(
      'http://localhost:8911/graphql?hello=world&its=bugs',
      {
        headers: {
          cookie: 'session=abc123; theme=dark',
        },
      },
    )

    const ctx = await buildCedarContext(request, {
      params: {
        id: '42',
      },
    })

    expect(ctx.params).toEqual({ id: '42' })

    expect(ctx.query.get('hello')).toBe('world')
    expect(ctx.query.get('its')).toBe('bugs')

    expect(ctx.cookies.get('session')).toBe('abc123')
    expect(ctx.cookies.get('theme')).toBe('dark')
    expect(ctx.cookies.size).toBe(2)

    expect(ctx.serverAuthState).toBeUndefined()
  })

  it('returns an empty query when there is no query string', async () => {
    const request = new Request('http://localhost:8911/graphql')

    const ctx = await buildCedarContext(request)

    expect(ctx.query.size).toBe(0)
  })

  it('supports multi-value params via getAll', async () => {
    const request = new Request(
      'http://localhost:8911/api?tag=cedar&tag=framework',
    )

    const ctx = await buildCedarContext(request)

    expect(ctx.query.getAll('tag')).toEqual(['cedar', 'framework'])
  })

  // Resolving auth state parses the `Authorization` header, which throws when
  // the header is missing or malformed. A request that carries `auth-provider`
  // without a well-formed `Authorization` header would then 500 on a route
  // that doesn't use auth at all, which is what consumers that always send
  // `auth-provider` ran into. The GraphQL server resolves auth state for its
  // own requests. See https://github.com/cedarjs/cedar/pull/2270
  it('never resolves auth state, even for a request carrying auth-provider', async () => {
    const request = new Request('http://localhost:8911/tokenFromApiKey', {
      headers: {
        'auth-provider': 'custom',
      },
    })

    const ctx = await buildCedarContext(request, {
      params: { routeName: 'tokenFromApiKey' },
    })

    expect(ctx.serverAuthState).toBeUndefined()
  })
})

describe('composeCedarMiddleware', () => {
  it('composes middleware around a handler in order', async () => {
    const calls: string[] = []

    const handler: CedarHandler = async (_request, ctx) => {
      calls.push(`handler:${ctx.params.id}`)

      return new Response('ok', {
        status: 201,
        headers: {
          'x-handler': 'true',
        },
      })
    }

    const middlewareOne: CedarMiddleware = async (request, ctx, next) => {
      calls.push('mw1:before')
      ctx.params = { ...ctx.params, id: `${ctx.params.id}-one` }
      const response = await next()
      calls.push('mw1:after')
      response.headers.set('x-mw1', 'true')

      return response
    }

    const middlewareTwo: CedarMiddleware = async (request, ctx, next) => {
      calls.push('mw2:before')
      ctx.params = { ...ctx.params, id: `${ctx.params.id}-two` }
      const response = await next()
      calls.push('mw2:after')
      response.headers.set('x-mw2', 'true')

      return response
    }

    const composed = composeCedarMiddleware(handler, [
      middlewareOne,
      middlewareTwo,
    ])

    const response = await composed(new Request('http://localhost/hello'), {
      params: {
        id: 'base',
      },
      query: new URLSearchParams(),
      cookies: new Map(),
      serverAuthState: undefined,
    })

    expect(calls).toEqual([
      'mw1:before',
      'mw2:before',
      'handler:base-one-two',
      'mw2:after',
      'mw1:after',
    ])
    expect(response.status).toBe(201)
    expect(response.headers.get('x-handler')).toBe('true')
    expect(response.headers.get('x-mw1')).toBe('true')
    expect(response.headers.get('x-mw2')).toBe('true')
    expect(await response.text()).toBe('ok')
  })
})

describe('requestToLegacyEvent', () => {
  it('converts a Request and Cedar context into a lambda-style event', async () => {
    const request = new Request(
      'http://localhost:8911/functions/hello?greeting=hi&greeting=hello&name=cedar',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: 'session=abc123',
        },
        body: JSON.stringify({
          ok: true,
        }),
      },
    )

    const event = await requestToLegacyEvent(request, {
      params: {
        routeName: 'hello',
      },
      query: new URLSearchParams('greeting=hi&greeting=hello&name=cedar'),
      cookies: new Map([['session', 'abc123']]),
      serverAuthState: undefined,
    })

    expect(event.httpMethod).toBe('POST')
    expect(event.path).toBe('/functions/hello')
    expect(event.body).toBe(JSON.stringify({ ok: true }))
    expect(event.headers['content-type']).toBe('application/json')
    expect(event.pathParameters).toEqual({
      routeName: 'hello',
    })
    expect(event.queryStringParameters).toEqual({
      greeting: ['hi', 'hello'],
      name: 'cedar',
    })
    expect(event.multiValueQueryStringParameters).toEqual({
      greeting: ['hi', 'hello'],
      name: ['cedar'],
    })
  })
})

describe('legacyResultToResponse', () => {
  it('converts a lambda result into a Response', async () => {
    const result: APIGatewayProxyResult = {
      statusCode: 202,
      headers: {
        'content-type': 'application/json',
      },
      multiValueHeaders: {
        'set-cookie': ['a=1', 'b=2'],
      },
      body: JSON.stringify({
        ok: true,
      }),
    }

    const response = legacyResultToResponse(result)

    expect(response.status).toBe(202)
    expect(response.headers.get('content-type')).toBe('application/json')
    expect(response.headers.get('set-cookie')).toContain('a=1')
    expect(response.headers.get('set-cookie')).toContain('b=2')
    expect(await response.text()).toBe(JSON.stringify({ ok: true }))
  })

  it('decodes base64 encoded bodies', async () => {
    const result: APIGatewayProxyResult = {
      statusCode: 200,
      isBase64Encoded: true,
      body: Buffer.from('hello cedar').toString('base64'),
    }

    const response = legacyResultToResponse(result)

    expect(response.status).toBe(200)
    expect(await response.text()).toBe('hello cedar')
  })

  it('defaults to status 200 and an empty body', async () => {
    const response = legacyResultToResponse({} as APIGatewayProxyResult)

    expect(response.status).toBe(200)
    expect(await response.text()).toBe('')
  })

  it('sends no body for status 204', async () => {
    const result: APIGatewayProxyResult = {
      statusCode: 204,
      headers: {
        'x-test': 'true',
      },
      body: 'this body should be dropped',
    }

    const response = legacyResultToResponse(result)

    expect(response.status).toBe(204)
    expect(response.headers.get('x-test')).toBe('true')
    expect(response.body).toBeNull()
    expect(await response.text()).toBe('')
  })

  it('sends no body for status 205', async () => {
    const result: APIGatewayProxyResult = {
      statusCode: 205,
      headers: {
        'x-test': 'true',
      },
      body: 'this body should be dropped',
    }

    const response = legacyResultToResponse(result)

    expect(response.status).toBe(205)
    expect(response.headers.get('x-test')).toBe('true')
    expect(response.body).toBeNull()
    expect(await response.text()).toBe('')
  })

  it('sends no body for status 304', async () => {
    const result: APIGatewayProxyResult = {
      statusCode: 304,
      headers: {
        'x-test': 'true',
      },
      body: 'this body should be dropped',
    }

    const response = legacyResultToResponse(result)

    expect(response.status).toBe(304)
    expect(response.headers.get('x-test')).toBe('true')
    expect(response.body).toBeNull()
    expect(await response.text()).toBe('')
  })

  it('sends no body for status 204 even when base64 encoded', async () => {
    const result: APIGatewayProxyResult = {
      statusCode: 204,
      isBase64Encoded: true,
      body: Buffer.from('this body should be dropped').toString('base64'),
    }

    const response = legacyResultToResponse(result)

    expect(response.status).toBe(204)
    expect(response.body).toBeNull()
    expect(await response.text()).toBe('')
  })

  it('sends no body for status 205 even when base64 encoded', async () => {
    const result: APIGatewayProxyResult = {
      statusCode: 205,
      isBase64Encoded: true,
      body: Buffer.from('this body should be dropped').toString('base64'),
    }

    const response = legacyResultToResponse(result)

    expect(response.status).toBe(205)
    expect(response.body).toBeNull()
    expect(await response.text()).toBe('')
  })

  it('sends no body for status 304 even when base64 encoded', async () => {
    const result: APIGatewayProxyResult = {
      statusCode: 304,
      isBase64Encoded: true,
      body: Buffer.from('this body should be dropped').toString('base64'),
    }

    const response = legacyResultToResponse(result)

    expect(response.status).toBe(304)
    expect(response.body).toBeNull()
    expect(await response.text()).toBe('')
  })

  it('returns a Response unchanged when given one', async () => {
    const response = new Response('hello', {
      status: 200,
      headers: {
        'x-test': 'true',
      },
    })

    const result = legacyResultToResponse(response)

    expect(result).toBe(response)
    expect(result.status).toBe(200)
    expect(result.headers.get('x-test')).toBe('true')
  })
})

describe('wrapLegacyHandler', () => {
  it('wraps a legacy handler in the Cedar handler contract', async () => {
    const legacyHandler = vi.fn(async (event) => {
      expect(event.httpMethod).toBe('POST')
      expect(event.path).toBe('/hello')
      expect(event.queryStringParameters).toEqual({
        name: 'cedar',
      })

      return {
        statusCode: 200,
        headers: {
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          data: 'wrapped',
        }),
      }
    })

    const response = await wrapLegacyHandler(legacyHandler)(
      new Request('http://localhost/hello?name=cedar', {
        method: 'POST',
        body: JSON.stringify({
          ok: true,
        }),
      }),
      {
        params: {},
        query: new URLSearchParams('name=cedar'),
        cookies: new Map(),
        serverAuthState: undefined,
      },
    )

    expect(legacyHandler).toHaveBeenCalledTimes(1)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/json')
    expect(await response.json()).toEqual({
      data: 'wrapped',
    })
  })
})

describe('wrapLegacyHandler with a pathPrefix', () => {
  async function getEventPath(pathname: string) {
    const handler = wrapLegacyHandler(
      async (event) => ({ statusCode: 200, body: event.path }),
      { pathPrefix: '/.api/functions' },
    )
    const request = new Request('http://localhost' + pathname)
    const response = await handler(request, await buildCedarContext(request))

    return response.text()
  }

  it('leaves the prefix out of event.path', async () => {
    expect(await getEventPath('/.api/functions/auth/signin')).toBe(
      '/auth/signin',
    )
  })

  it('keeps a path that is not under the prefix', async () => {
    expect(await getEventPath('/.api/functionsFoo')).toBe('/.api/functionsFoo')
  })
})

describe('routeManifestToJSON', () => {
  it('serializes route records as pretty-printed JSON', () => {
    const routes: CedarRouteRecord[] = [
      {
        id: '/graphql',
        path: '/graphql',
        methods: ['GET', 'POST'],
        type: 'graphql',
        entry: 'api/dist/functions/graphql.js',
      },
      {
        id: '/health',
        path: '/health',
        methods: ['GET'],
        type: 'health',
        entry: 'api/dist/functions/health.js',
      },
    ]

    expect(routeManifestToJSON(routes)).toBe(`[
  {
    "id": "/graphql",
    "path": "/graphql",
    "methods": [
      "GET",
      "POST"
    ],
    "type": "graphql",
    "entry": "api/dist/functions/graphql.js"
  },
  {
    "id": "/health",
    "path": "/health",
    "methods": [
      "GET"
    ],
    "type": "health",
    "entry": "api/dist/functions/health.js"
  }
]`)
  })
})

describe('catchHandlerErrors', () => {
  function createLogger() {
    return { error: vi.fn() }
  }

  it('returns the response when nothing throws', async () => {
    const logger = createLogger()
    const request = new Request('http://localhost/hello')

    const response = await catchHandlerErrors(logger, request, () => {
      return new Response('hello', { status: 201 })
    })

    expect(response.status).toBe(201)
    expect(await response.text()).toBe('hello')
    expect(logger.error).not.toHaveBeenCalled()
  })

  it('logs a thrown error and returns an empty 500', async () => {
    const logger = createLogger()
    const error = new Error('boom')
    const request = new Request('http://localhost/boom', { method: 'POST' })

    const response = await catchHandlerErrors(logger, request, () => {
      throw error
    })

    expect(response.status).toBe(500)
    expect(await response.text()).toBe('')
    expect(logger.error).toHaveBeenCalledTimes(1)
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        err: error,
        req: { method: 'POST', url: '/boom' },
      }),
      'Unhandled error while handling a request',
    )
  })

  it('logs a rejected promise', async () => {
    const logger = createLogger()
    const request = new Request('http://localhost/boom')

    const response = await catchHandlerErrors(logger, request, async () => {
      throw new Error('async boom')
    })

    expect(response.status).toBe(500)
    expect(logger.error.mock.calls[0][0].err.message).toBe('async boom')
  })

  it('wraps a thrown value that is not an Error', async () => {
    const logger = createLogger()
    const request = new Request('http://localhost/boom')

    await catchHandlerErrors(logger, request, () => {
      // Handlers can throw anything, and this test covers a value that isn't
      // an Error
      // eslint-disable-next-line @typescript-eslint/only-throw-error
      throw 'a string'
    })

    const { err } = logger.error.mock.calls[0][0]
    expect(err).toBeInstanceOf(Error)
    expect(err.message).toBe('a string')
  })

  it('logs a thrown value that cannot be converted to a string', async () => {
    const logger = createLogger()
    const request = new Request('http://localhost/boom')

    const response = await catchHandlerErrors(logger, request, () => {
      // An object without a prototype has no toString, so String() throws
      throw Object.create(null)
    })

    expect(response.status).toBe(500)
    expect(logger.error.mock.calls[0][0].err.message).toBe(
      'A value that is not an Error was thrown',
    )
  })

  it('logs a thrown revoked Proxy', async () => {
    const logger = createLogger()
    const request = new Request('http://localhost/boom')
    const { proxy, revoke } = Proxy.revocable({}, {})
    revoke()

    const response = await catchHandlerErrors(logger, request, () => {
      // `instanceof` throws for a revoked Proxy
      // eslint-disable-next-line @typescript-eslint/only-throw-error
      throw proxy
    })

    expect(response.status).toBe(500)
    expect(logger.error.mock.calls[0][0].err.message).toBe(
      'A value that is not an Error was thrown',
    )
  })

  it('returns the 500 even when logging throws', async () => {
    const logger = {
      error: vi.fn(() => {
        throw new Error('logger failed')
      }),
    }
    const request = new Request('http://localhost/boom')

    const response = await catchHandlerErrors(logger, request, () => {
      throw new Error('boom')
    })

    expect(response.status).toBe(500)
    expect(logger.error).toHaveBeenCalledTimes(1)
  })

  it('redacts query-string values in the logged URL', async () => {
    const logger = createLogger()
    const request = new Request(
      'http://localhost/unsubscribe?token=secret-token&list=news',
    )

    await catchHandlerErrors(logger, request, () => {
      throw new Error('boom')
    })

    const logged = logger.error.mock.calls[0][0]
    expect(logged.req.url).toBe('/unsubscribe?token=[Redacted]&list=[Redacted]')
    expect(JSON.stringify(logged)).not.toContain('secret-token')
  })

  it.each([
    ['x-nf-request-id', 'netlify-request-id'],
    ['x-vercel-id', 'vercel-request-id'],
  ])('logs the %s header as the request id', async (header, value) => {
    const logger = createLogger()
    const request = new Request('http://localhost/boom', {
      headers: { [header]: value },
    })

    await catchHandlerErrors(logger, request, () => {
      throw new Error('boom')
    })

    expect(logger.error.mock.calls[0][0].reqId).toBe(value)
  })

  it('logs a random request id when the platform sets none', async () => {
    const logger = createLogger()

    await catchHandlerErrors(
      logger,
      new Request('http://localhost/boom'),
      () => {
        throw new Error('boom')
      },
    )
    await catchHandlerErrors(
      logger,
      new Request('http://localhost/boom'),
      () => {
        throw new Error('boom')
      },
    )

    const [first, second] = logger.error.mock.calls.map(([log]) => log.reqId)
    expect(first).toMatch(/^[0-9a-f-]{36}$/)
    expect(second).toMatch(/^[0-9a-f-]{36}$/)
    expect(first).not.toBe(second)
  })
})

describe('logRequest', () => {
  function createLogger() {
    return { error: vi.fn(), info: vi.fn() }
  }

  it('logs a completed request with its status and response time', async () => {
    const logger = createLogger()
    const request = new Request('http://localhost/hello?name=world', {
      method: 'POST',
      headers: { 'x-nf-request-id': 'netlify-request-id' },
    })

    const response = await logRequest(logger, request, () => {
      return new Response('hello', { status: 201 })
    })

    expect(response.status).toBe(201)
    expect(await response.text()).toBe('hello')
    expect(logger.info).toHaveBeenCalledTimes(1)
    expect(logger.info).toHaveBeenCalledWith(
      {
        req: { method: 'POST', url: '/hello?name=[Redacted]' },
        res: { statusCode: 201 },
        responseTime: expect.any(Number),
        reqId: 'netlify-request-id',
      },
      'request completed',
    )
  })

  it('passes on an error from run without logging the request', async () => {
    const logger = createLogger()
    const request = new Request('http://localhost/boom')

    await expect(
      logRequest(logger, request, () => {
        throw new Error('boom')
      }),
    ).rejects.toThrow('boom')
    expect(logger.info).not.toHaveBeenCalled()
  })

  it('logs a request whose error catchHandlerErrors caught as a 500 with the same request id', async () => {
    const logger = createLogger()
    const request = new Request('http://localhost/boom')

    await logRequest(logger, request, () =>
      catchHandlerErrors(logger, request, () => {
        throw new Error('boom')
      }),
    )

    const [errorLog] = logger.error.mock.calls[0]
    const [requestLog] = logger.info.mock.calls[0]
    expect(requestLog.res).toEqual({ statusCode: 500 })
    expect(requestLog.reqId).toMatch(/^[0-9a-f-]{36}$/)
    expect(requestLog.reqId).toBe(errorLog.reqId)
  })

  it('returns the response even when logging it throws', async () => {
    const logger = {
      info: vi.fn(() => {
        throw new Error('logger failed')
      }),
    }
    const request = new Request('http://localhost/hello')

    const response = await logRequest(logger, request, () => {
      return new Response('hello')
    })

    expect(response.status).toBe(200)
    expect(await response.text()).toBe('hello')
  })
})

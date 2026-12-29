import type {
  APIGatewayProxyEvent,
  APIGatewayProxyEventQueryStringParameters,
  APIGatewayProxyResult,
  Context as LambdaContext,
} from 'aws-lambda'
import * as cookie from 'cookie'
import { parse } from 'picoquery'

import type { AuthContextPayload } from './auth/index.js'
import type { Logger } from './logger/index.js'
import { redactQueryString } from './logger/redactQueryString.js'
import { requestToBaseEvent } from './transforms.js'
import type { RequestToEventOptions } from './transforms.js'

export interface CedarRequestContext {
  params: Record<string, string>
  query: URLSearchParams
  cookies: ReadonlyMap<string, string>
  /**
   * The auth state the request carries, for `getCurrentUser` to turn into a
   * current user. Only GraphQL requests have one: the GraphQL server resolves
   * it, through the `buildRequestContext` that `createGraphQLServer` returns,
   * because it's the only thing that reads it. `buildCedarContext` leaves it
   * unset.
   */
  serverAuthState?: AuthContextPayload
}

export type CedarHandler = (
  request: Request,
  ctx: CedarRequestContext,
) => Promise<Response> | Response

export type CedarMiddleware = (
  request: Request,
  ctx: CedarRequestContext,
  next: () => Promise<Response>,
) => Promise<Response>

export interface CedarRouteRecord {
  /**
   * Unique identifier for this route, typically the URL path (e.g. `/graphql`).
   * Used to derive the UD `EntryMeta.id`.
   */
  id: string
  path: string
  methods: string[]
  type: 'graphql' | 'auth' | 'function' | 'health'
  entry: string
}

export interface BuildCedarContextOptions {
  params?: Record<string, string>
  lambdaContext?: LambdaContext
}

export interface WrapLegacyHandlerOptions
  extends BuildCedarContextOptions, RequestToEventOptions {}

export interface LegacyHandlerContext {
  event: APIGatewayProxyEvent
  context: LambdaContext
  request: Request
  cedarContext: CedarRequestContext
}

export type LegacyHandlerResult = APIGatewayProxyResult | Response

export type LegacyHandler = (
  event: APIGatewayProxyEvent,
  context: LambdaContext,
) => Promise<LegacyHandlerResult> | LegacyHandlerResult

const DEFAULT_LAMBDA_CONTEXT: LambdaContext = {
  callbackWaitsForEmptyEventLoop: false,
  functionName: 'cedar',
  functionVersion: '$LATEST',
  invokedFunctionArn: 'cedar',
  memoryLimitInMB: '0',
  awsRequestId: 'cedar-request',
  logGroupName: 'cedar',
  logStreamName: 'cedar',
  getRemainingTimeInMillis() {
    return 0
  },
  done() {
    return undefined
  },
  fail() {
    return undefined
  },
  succeed() {
    return undefined
  },
}

export async function buildCedarContext(
  request: Request,
  options: BuildCedarContextOptions = {},
): Promise<CedarRequestContext> {
  const url = new URL(request.url)
  const query = url.searchParams
  const cookies: ReadonlyMap<string, string> = new Map(
    Object.entries(cookie.parse(request.headers.get('cookie') ?? '')).filter(
      (entry): entry is [string, string] => {
        return entry[1] !== undefined
      },
    ),
  )
  const params = options.params ?? {}

  // Auth state is deliberately not resolved here. Plain function routes never
  // read it, and resolving it parses the `Authorization` header, which throws
  // when that header is missing or malformed. A request carrying
  // `auth-provider` without a well-formed `Authorization` header would then
  // 500 on a function that doesn't use auth at all.
  // See https://github.com/cedarjs/cedar/pull/2270
  return {
    params,
    query,
    cookies,
  }
}

export function composeCedarMiddleware(
  handler: CedarHandler,
  middleware: CedarMiddleware[],
): CedarHandler {
  return middleware.reduceRight<CedarHandler>((next, current) => {
    return (request, ctx) => {
      return current(request, ctx, async () => next(request, ctx))
    }
  }, handler)
}

export function createRouteManifest(
  routes: CedarRouteRecord[],
): CedarRouteRecord[] {
  return routes.map((route) => {
    return {
      ...route,
      methods: [...route.methods],
    }
  })
}

/**
 * Headers that hosting platforms set to identify a request in their own logs.
 * Logging the same id lets a Cedar log line be matched with the platform's.
 */
const PLATFORM_REQUEST_ID_HEADERS = ['x-nf-request-id', 'x-vercel-id']

/**
 * Turns a thrown value into an `Error` for the log. Inspecting a value that
 * isn't an `Error` can itself throw: `String(Object.create(null))` does, and
 * so does `instanceof` on a revoked Proxy. Those values are logged with a
 * fixed message instead.
 */
function toError(thrown: unknown): Error {
  try {
    return thrown instanceof Error ? thrown : new Error(String(thrown))
  } catch {
    return new Error('A value that is not an Error was thrown')
  }
}

/**
 * The id each request is logged with, so that every line logged for one
 * request carries the same id, even when it's a random UUID
 */
const requestIds = new WeakMap<Request, string>()

/**
 * Returns the id to log `request` with: the hosting platform's (Netlify's
 * `x-nf-request-id` or Vercel's `x-vercel-id`) when there is one, and a random
 * UUID otherwise. Repeated calls for the same request return the same id.
 */
function getRequestId(request: Request): string {
  let requestId = requestIds.get(request)

  if (!requestId) {
    requestId = getPlatformRequestId(request) ?? crypto.randomUUID()
    requestIds.set(request, requestId)
  }

  return requestId
}

function getPlatformRequestId(request: Request): string | undefined {
  for (const header of PLATFORM_REQUEST_ID_HEADERS) {
    const value = request.headers.get(header)

    if (value) {
      return value
    }
  }

  return undefined
}

function describeRequest(request: Request) {
  const url = new URL(request.url)

  return {
    method: request.method,
    url: redactQueryString(url.pathname + url.search),
  }
}

/**
 * Calls `log`, ignoring anything it throws. Logging must never change the
 * response a request gets.
 */
function logSafely(log: () => void) {
  try {
    log()
  } catch {
    // The response is all that matters to the client
  }
}

/**
 * Calls `run` and returns its response. If `run` throws, logs the error with
 * the request's method, URL path and request id, and returns an empty `500`
 * response, so no details about the error reach the client. The `500` is
 * returned even when logging fails.
 *
 * Query-string values in the logged URL are redacted. The request id is the
 * hosting platform's (Netlify's `x-nf-request-id` or Vercel's `x-vercel-id`)
 * when there is one, and a random UUID otherwise.
 */
export async function catchHandlerErrors(
  logger: Pick<Logger, 'error'>,
  request: Request,
  run: () => Promise<Response> | Response,
): Promise<Response> {
  try {
    return await run()
  } catch (e) {
    // Nothing about the thrown value or the logger may stop the 500 below
    logSafely(() => {
      logger.error(
        {
          err: toError(e),
          req: describeRequest(request),
          reqId: getRequestId(request),
        },
        'Unhandled error while handling a request',
      )
    })

    return new Response(null, { status: 500 })
  }
}

/**
 * Calls `run` and returns its response, then logs the request at `info` level
 * with its status and response time, in the same shape as Fastify's
 * `request completed` line. The logger's level decides whether the line is
 * written, and a logger that throws doesn't change the response.
 *
 * If `run` throws, the error is passed on and nothing is logged. Wrap
 * `catchHandlerErrors` in this function to log such a request as the `500` it
 * gets. Both lines then have the same request id.
 *
 * Query-string values in the logged URL are redacted. The response time is
 * measured until `run` returns its response, so for a streamed body it doesn't
 * include the time spent sending the body.
 */
export async function logRequest(
  logger: Pick<Logger, 'info'>,
  request: Request,
  run: () => Promise<Response> | Response,
): Promise<Response> {
  const start = performance.now()
  const response = await run()

  logSafely(() => {
    logger.info(
      {
        req: describeRequest(request),
        res: { statusCode: response.status },
        responseTime: performance.now() - start,
        reqId: getRequestId(request),
      },
      'request completed',
    )
  })

  return response
}

export function routeManifestToJSON(routes: CedarRouteRecord[]): string {
  return JSON.stringify(createRouteManifest(routes), null, 2)
}

export function wrapLegacyHandler(
  legacyHandler: LegacyHandler,
  options: WrapLegacyHandlerOptions = {},
): CedarHandler {
  return async (request, ctx) => {
    const lambdaContext = options.lambdaContext ?? DEFAULT_LAMBDA_CONTEXT
    const event = await requestToLegacyEvent(request, ctx, {
      pathPrefix: options.pathPrefix,
    })
    const result = await legacyHandler(event, lambdaContext)

    return legacyResultToResponse(result)
  }
}

export async function requestToLegacyEvent(
  request: Request,
  ctx: CedarRequestContext,
  options: RequestToEventOptions = {},
): Promise<APIGatewayProxyEvent> {
  const url = new URL(request.url)
  const base = await requestToBaseEvent(request, options)
  // @ts-expect-error - picoquery returns nested objects and arrays for
  // bracket-notation params (e.g. ids[]=1&ids[]=2, user[name]=alice).
  // APIGatewayProxyEventQueryStringParameters is too narrow for this richer
  // structure, but legacy handlers depend on it.
  const queryStringParameters: APIGatewayProxyEventQueryStringParameters =
    parse(url.search ? url.search.slice(1) : '', {
      nestingSyntax: 'index',
      arrayRepeat: true,
      arrayRepeatSyntax: 'bracket',
    })

  return {
    ...base,
    queryStringParameters,
    pathParameters:
      Object.keys(ctx.params).length > 0 ? ctx.params : base.pathParameters,
  }
}

export function legacyResultToResponse(result: LegacyHandlerResult): Response {
  if (result instanceof Response) {
    return result
  }

  const headers = new Headers()

  if (result.headers) {
    for (const [name, value] of Object.entries(result.headers)) {
      if (Array.isArray(value)) {
        for (const item of value) {
          headers.append(name, item)
        }
      } else if (value !== undefined) {
        headers.set(name, String(value))
      }
    }
  }

  if (result.multiValueHeaders) {
    for (const [name, values] of Object.entries(result.multiValueHeaders)) {
      if (!values) {
        continue
      }

      for (const value of values) {
        headers.append(name, String(value))
      }
    }
  }

  const status = result.statusCode ?? 200

  // The `Response` constructor throws a TypeError if a "null body status" is
  // given a non-null body. Per the WHATWG Fetch spec those statuses are 101,
  // 103, 204, 205 and 304. The 1xx ones are unreachable here because the same
  // constructor throws a RangeError for any status outside 200-599.
  // See: https://fetch.spec.whatwg.org/#null-body-status and
  // https://fetch.spec.whatwg.org/#response-class ('If init["status"] is not in
  // the range 200 to 599, inclusive, then throw a RangeError.')
  const isNoBodyStatus = status === 204 || status === 205 || status === 304
  const body = isNoBodyStatus ? null : (result.body ?? '')

  if (result.isBase64Encoded && !isNoBodyStatus) {
    return new Response(Buffer.from(body || '', 'base64'), {
      status,
      headers,
    })
  }

  return new Response(body, {
    status,
    headers,
  })
}

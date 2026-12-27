export * from './parseJWT.js'

import type { APIGatewayProxyEvent, Context as LambdaContext } from 'aws-lambda'
import * as cookie from 'cookie'

import { getEventHeader } from '../event.js'
import { isFetchApiRequest, requestToBaseEvent } from '../transforms.js'

import type { Decoded } from './parseJWT.js'
export type { Decoded }

// This is shared by `@cedarjs/web` as well as used on auth middleware
export const AUTH_PROVIDER_HEADER = 'auth-provider'

export const getAuthProviderHeader = (
  event: APIGatewayProxyEvent | Request,
) => {
  // Fetch `Request.headers` is a `Headers` instance — `Object.keys()` returns
  // `[]` for it, so we have to dispatch on the event type. `isFetchApiRequest`
  // is the canonical dispatch helper, also used by `getEventHeader`.
  if (isFetchApiRequest(event)) {
    return event.headers.get(AUTH_PROVIDER_HEADER) ?? undefined
  }

  // Lambda `event.headers` is a plain object. API Gateway preserves the header
  // case the client sent, so we need to match case-insensitively
  const authProviderKey = Object.keys(event.headers ?? {}).find(
    (key) => key.toLowerCase() === AUTH_PROVIDER_HEADER,
  )

  if (authProviderKey) {
    return event.headers[authProviderKey]
  }

  return undefined
}

export interface AuthorizationHeader {
  schema: 'Bearer' | 'Basic' | string
  token: string
}

export type AuthorizationCookies = {
  parsedCookie: Record<string, string | undefined>
  rawCookie: string
  type: string | undefined
} | null

export const parseAuthorizationCookie = (
  event: APIGatewayProxyEvent | Request,
): AuthorizationCookies => {
  const cookieHeader = getEventHeader(event, 'Cookie')

  // Unauthenticated request
  if (!cookieHeader) {
    return null
  }

  const parsedCookie = cookie.parse(cookieHeader)

  return {
    parsedCookie,
    rawCookie: cookieHeader,
    // When not unauthenticated, this will be null/undefined
    // Remember that the cookie header could contain other (unrelated) values!
    type: parsedCookie[AUTH_PROVIDER_HEADER],
  }
}

/**
 * Split the `Authorization` header into a schema and token part.
 */
export const parseAuthorizationHeader = (
  event: APIGatewayProxyEvent | Request,
): AuthorizationHeader => {
  const parts = getEventHeader(event, 'Authorization')?.split(' ')
  if (parts?.length !== 2) {
    throw new Error('The `Authorization` header is not valid.')
  }
  const [schema, token] = parts
  if (!schema.length || !token.length) {
    throw new Error('The `Authorization` header is not valid.')
  }
  return { schema, token }
}

/** @MARK Note that we do not send LambdaContext when making fetch requests
 *
 * This part is incomplete, as we need to decide how we will make the breaking change to
 * 1. getCurrentUser
 * 2. authDecoders

 */

export type AuthContextPayload = [
  Decoded,
  { type: string } & AuthorizationHeader,
  // @MARK: Context is not passed when using middleware auth
  {
    /**
     * The Lambda-style event. On serverless deploys this is the canonical
     * request object; on fetch-native paths a synthetic one is provided for
     * backwards compatibility with existing `event.headers['key']` access.
     */
    event: APIGatewayProxyEvent | Request
    /**
     * The native fetch `Request`, available on fetch-native paths. Prefer
     * this when available.
     * Do `request.headers.get('key')` to access headers
     */
    request?: Request
    context?: LambdaContext
  },
]

/**
 * Turns the token, or the cookies, in a request into what `getCurrentUser()` gets
 * as its first argument.
 *
 * Returns `null` if it can't tell who the user is, for example because the request
 * uses another auth provider. The next decoder is then tried, and
 * `getCurrentUser()` is called even if there are no more decoders.
 *
 * Returns `false` if it knows that nobody is logged in, for example because the
 * session has ended. The request is then handled like one without any
 * credentials, and `getCurrentUser()` isn't called.
 */
export type Decoder = (
  token: string,
  type: string,
  req: {
    /** The Lambda-style request event */
    event: APIGatewayProxyEvent | Request
    request?: Request
    context?: LambdaContext
  },
) => Promise<Decoded | false>

/**
 * Get the authorization information from the request headers and request context.
 * @returns [decoded, { type, schema, token }, { event, context }], or `undefined`
 * if the request has no credentials, or if a decoder says that nobody is logged in
 **/
export const getAuthenticationContext = async ({
  authDecoder,
  event,
  context,
}: {
  authDecoder?: Decoder | Decoder[]
  event: APIGatewayProxyEvent | Request
  context?: LambdaContext
}): Promise<undefined | AuthContextPayload> => {
  const cookieHeader = parseAuthorizationCookie(event)
  const typeFromHeader = getAuthProviderHeader(event)

  // Short-circuit - if no auth-provider or cookie header, its
  // an unauthenticated request
  if (!typeFromHeader && !cookieHeader) {
    return undefined
  }

  // The actual session parsing is done by the auth decoder

  let token: string | undefined
  let type: string | undefined
  let schema: string | undefined

  // If there is a cookie header and the auth type is set in the cookie, use that
  // There can be cases, such as with Supabase where its auth client sets the cookie and Bearer token
  // but the project is not using cookie auth with an auth-provider cookie set
  // So, cookie/ssr auth needs both the token and the auth-provider in cookies
  if (cookieHeader?.type) {
    token = cookieHeader.rawCookie
    type = cookieHeader.type
    schema = 'cookie'
    // If type is set in the header, use Bearer token auth (priority 2)
  } else if (typeFromHeader) {
    const parsedAuthHeader = parseAuthorizationHeader(event)
    token = parsedAuthHeader.token
    type = typeFromHeader
    schema = parsedAuthHeader.schema
  }

  // Unauthenticated request
  if (!token || !type || !schema) {
    return undefined
  }

  // Run through decoders until one returns a decoded payload
  let authDecoders: Decoder[] = []

  if (Array.isArray(authDecoder)) {
    authDecoders = authDecoder
  } else if (authDecoder) {
    authDecoders = [authDecoder]
  }

  let decoded: Decoded = null

  const normalizedEvent = isFetchApiRequest(event)
    ? await requestToBaseEvent(event)
    : event
  const underlyingRequest = isFetchApiRequest(event) ? event : undefined

  let i = 0
  while (!decoded && i < authDecoders.length) {
    const result = await authDecoders[i](token, type, {
      event: normalizedEvent,
      request: underlyingRequest,
      context,
    })

    if (result === false) {
      return undefined
    }

    decoded = result
    i++
  }

  // @TODO should we rename token? It's not actually the token - its the cookie header -because
  // some auth providers will have a cookie where we don't know the key
  return [
    decoded,
    { type, schema, token },
    {
      event: normalizedEvent,
      request: underlyingRequest,
      context,
    },
  ]
}

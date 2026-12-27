import type { Plugin } from 'graphql-yoga'

import {
  isProxiedRequest,
  isRequestOriginTrusted,
  requiresOriginValidation,
  resolveRequestHost,
  resolveRequestProtocol,
} from '@cedarjs/api'
import type { OriginValidationConfig } from '@cedarjs/api'
import type { Logger } from '@cedarjs/api/logger'

/**
 * The parts of the `onRequest` payload used here. `ambient.d.ts` replaces the
 * types that Yoga's own type for it is built on, which makes it `any`.
 */
interface OnRequestPayload {
  request: Request
  fetchAPI: Pick<typeof globalThis, 'Response'>
  endResponse: (response: Response) => void
}

/**
 * Protects cookie-based auth against CSRF: a request with cookies that comes
 * from another site is rejected before its body is read, unless its origin is
 * trusted.
 *
 * Requests without cookies are let through, because they don't carry the
 * user's session. `GET` requests are let through too: they can't run mutations,
 * and the browser only shows another site the response if CORS allows it.
 */
export const useCedarOriginCheck = (
  logger: Logger,
  config: OriginValidationConfig,
): Plugin => {
  return {
    onRequest({ request, fetchAPI, endResponse }: OnRequestPayload) {
      // Browsers send CORS preflight requests with the `OPTIONS` method. They
      // never have cookies, and never run a GraphQL operation
      if (
        request.method === 'OPTIONS' ||
        !requiresOriginValidation(request.method) ||
        !request.headers.has('cookie')
      ) {
        return
      }

      const host = resolveRequestHost(request.headers, request.url)

      const isTrusted = isRequestOriginTrusted(
        {
          method: request.method,
          headers: request.headers,
          host,
          protocol: resolveProtocol(request),
          proxied: isProxiedRequest(request.headers),
        },
        config,
      )

      if (isTrusted) {
        return
      }

      logger.warn(
        { origin: request.headers.get('origin'), requestHost: host },
        'Rejected a GraphQL request from an untrusted origin. If the origin ' +
          'is one of your own, add it to `trustedOrigins` in ' +
          'api/src/functions/graphql',
      )

      endResponse(
        fetchAPI.Response.json(
          {
            errors: [
              {
                message: 'Request origin is not trusted',
                extensions: { code: 'UNTRUSTED_ORIGIN' },
              },
            ],
          },
          { status: 403 },
        ),
      )
    },
  }
}

/**
 * An `http:` request URL doesn't say what scheme the browser used: a proxy
 * that handles TLS often talks plain http to the api side. An `https:` one
 * does, and so does `X-Forwarded-Proto`.
 */
function resolveProtocol(request: Request) {
  const url = request.url.startsWith('https:') ? request.url : undefined

  return resolveRequestProtocol(request.headers, url)
}

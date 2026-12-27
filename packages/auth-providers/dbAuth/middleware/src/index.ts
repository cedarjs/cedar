import type { APIGatewayProxyEvent, Context } from 'aws-lambda'

import type {
  DbAuthResponse,
  DbAuthSessions,
} from '@cedarjs/auth-dbauth-api' with {
  'resolution-mode': 'import',
}
import type { GetCurrentUser } from '@cedarjs/graphql-server/types'
import { MiddlewareResponse } from '@cedarjs/web/ssr-middleware'
import type { Middleware, MiddlewareRequest } from '@cedarjs/web/ssr-middleware'

import { defaultGetRoles } from './defaultGetRoles.js'

export interface DbAuthMiddlewareOptions {
  cookieName?: string
  dbAuthUrl?: string
  // @NOTE: we never pass lambda event or contexts, when using middleware
  // this is because in existing projects have it typed api/src/functions/auth.ts
  dbAuthHandler: (
    req: Request | APIGatewayProxyEvent,
    context?: Context,
  ) => DbAuthResponse
  /**
   * Handler for dbAuth's OAuth routes (`/auth/oauth/...` by default),
   * mirroring `dbAuthHandler`. Typically built by wrapping `OAuthHandler`
   * from `@cedarjs/auth-dbauth-oauth`:
   *
   * ```ts
   * oauthHandler: (req, context) =>
   *   new OAuthHandler(req, context, oauthOptions).invoke()
   * ```
   *
   * Omitting this option leaves OAuth routing disabled entirely — requests
   * under `oauthUrl` simply fall through to the normal dbAuth handling
   * below.
   */
  oauthHandler?: (
    req: Request | APIGatewayProxyEvent,
    context?: Context,
  ) => DbAuthResponse
  /**
   * URL segment routed to `oauthHandler`. Defaults to `/auth/oauth`,
   * matching `OAuthHandlerOptions.basePath`'s default in
   * `@cedarjs/auth-dbauth-oauth`. Only takes effect when `oauthHandler` is
   * set.
   */
  oauthUrl?: string
  getRoles?: (decoded: Parameters<GetCurrentUser>[0]) => string[]
  getCurrentUser: GetCurrentUser
  /**
   * The return value of `createSessions()`. Pass it here if you pass it to
   * `DbAuthHandler`
   */
  sessions?: DbAuthSessions
}

/**
 * Converts a dbAuth-shaped handler response (the format both `DbAuthHandler`
 * and `OAuthHandler` return, via `getDbAuthResponseBuilder`) into a
 * `MiddlewareResponse`, faithfully carrying over multi-value headers such as
 * `Set-Cookie`.
 */
function toMiddlewareResponse(output: {
  headers: Record<string, string | string[]>
  body?: string
  statusCode: number
}): MiddlewareResponse {
  const finalHeaders = new Headers()

  Object.entries(output.headers).forEach(([key, value]) => {
    if (Array.isArray(value)) {
      value.forEach((mvhHeader) => finalHeaders.append(key, mvhHeader))
    } else {
      finalHeaders.append(key, value)
    }
  })

  return new MiddlewareResponse(output.body, {
    headers: finalHeaders,
    status: output.statusCode,
  })
}

export const initDbAuthMiddleware = ({
  dbAuthHandler,
  oauthHandler,
  oauthUrl = '/auth/oauth',
  getCurrentUser,
  getRoles = defaultGetRoles,
  cookieName,
  dbAuthUrl = '/middleware/dbauth',
  sessions,
}: DbAuthMiddlewareOptions): [Middleware, '*'] => {
  const mw: Middleware = async (req, res = MiddlewareResponse.next()) => {
    // Handoff redirect-flow OAuth requests (authorize/callback/unlink) to
    // the OAuth handler. This is opt-in: apps that don't configure
    // `oauthHandler` never take this branch, so their requests fall through
    // to the normal dbAuth handling below unchanged.
    //
    // Matched against the parsed pathname, not a substring check against
    // the full URL, and only at a `/` route boundary -- a plain
    // `req.url.includes(oauthUrl)` would also match an unrelated route like
    // `/auth/oauthx` or a query-string value that happens to contain
    // `oauthUrl`.
    const pathname = new URL(req.url).pathname
    // Trailing slashes in the configured `oauthUrl` are tolerated so
    // `/auth/oauth/` and `/auth/oauth` configure the same route.
    let oauthBasePath = oauthUrl
    while (oauthBasePath.length > 1 && oauthBasePath.endsWith('/')) {
      oauthBasePath = oauthBasePath.slice(0, -1)
    }
    if (
      oauthHandler &&
      (pathname === oauthBasePath || pathname.startsWith(`${oauthBasePath}/`))
    ) {
      const output = await oauthHandler(req)
      return toMiddlewareResponse(output)
    }

    // Handoff POST and some GET requests to the dbAuthHandler. The url is
    // configurable on the dbAuth client side.
    // This is where we handle login, logout, and signup, etc., no need to
    // enrich the context
    if (req.url.includes(dbAuthUrl)) {
      // Short circuit here ...
      // if the call came from packages/auth-providers/dbAuth/web/src/getCurrentUserFromMiddleware.ts
      if (req.url.includes(`${dbAuthUrl}/currentUser`)) {
        const validatedSession = await validateSession({
          req,
          cookieName,
          getCurrentUser,
          sessions,
        })

        if (validatedSession) {
          return new MiddlewareResponse(
            JSON.stringify({ currentUser: validatedSession.currentUser }),
          )
        } else {
          return new MiddlewareResponse(JSON.stringify({ currentUser: null }))
        }
      } else {
        const output = await dbAuthHandler(req)
        return toMiddlewareResponse(output)
      }
    }

    const cookieHeader = req.headers.get('Cookie')

    // If there is no 'auth-provider' cookie, then the user is not
    // authenticated
    if (!cookieHeader?.includes('auth-provider')) {
      // Let the AuthContext fallback to its default value
      return res
    }

    // At this point there might, or might not, be a dbAuth session cookie
    // available.
    // We treat the absence of the dbAuth session cookie the same way we treat
    // an invalid session cookie – we clear server auth state and auth related
    // cookies

    // Call the dbAuth auth decoder. For dbAuth we have direct access to the
    // `dbAuthSession` function.
    // Other providers will be slightly different.
    const validatedSession = await validateSession({
      req,
      cookieName,
      getCurrentUser,
      sessions,
    })

    if (validatedSession) {
      const { currentUser, decryptedSession } = validatedSession

      req.serverAuthState.set({
        currentUser,
        loading: false,
        isAuthenticated: !!currentUser,
        hasError: false,
        userMetadata: currentUser, // dbAuth doesn't have userMetadata
        cookieHeader,
        roles: getRoles(decryptedSession),
      })
    } else {
      // Clear server auth context
      req.serverAuthState.clear()

      // Note we have to use ".unset" and not ".clear"
      // because we want to remove these cookies from the browser
      const { generateCookieName } = await import('@cedarjs/auth-dbauth-api')
      res.cookies.unset(generateCookieName(cookieName))
      res.cookies.unset('auth-provider')
    }

    return res
  }

  // Return a tuple and wildcard route pattern
  // Just to make it more difficult for user to accidentally misconfigure
  return [mw, '*']
}

interface ValidateParams {
  req: MiddlewareRequest
  getCurrentUser: GetCurrentUser
  cookieName?: string
  sessions?: DbAuthSessions
}

async function validateSession({
  req,
  cookieName,
  getCurrentUser,
  sessions,
}: ValidateParams) {
  let decryptedSession: any

  const { dbAuthSession, generateCookieName, SessionDecryptionError } =
    await import('@cedarjs/auth-dbauth-api')

  try {
    // If there's no session cookie the return value will be `null`.
    // If there is a session cookie, but it can't be decrypted, an error will
    // be thrown
    decryptedSession = sessions
      ? await sessions.read(req)
      : dbAuthSession(req, generateCookieName(cookieName))
  } catch (e) {
    // The session might be fine. The database can be down, or the app can be
    // missing `sessions`, and logging the user out would hide that
    if (!(e instanceof SessionDecryptionError)) {
      throw e
    }

    if (process.env.NODE_ENV === 'development') {
      console.debug('Could not decrypt dbAuth session', e)
    }

    return undefined
  }

  if (!decryptedSession) {
    if (process.env.NODE_ENV === 'development') {
      console.debug(
        'No dbAuth session cookie found. Looking for a cookie named:',
        cookieName,
      )
    }

    return undefined
  }

  const currentUser = await getCurrentUser(
    decryptedSession,
    {
      type: 'dbAuth',
      schema: 'cookie',
      // @MARK: We pass the entire cookie header as a token. This isn't
      // actually the token!
      // At this point the Cookie header is guaranteed, because otherwise a
      // decryptionError would have been thrown
      token: req.headers.get('Cookie') as string,
    },
    {
      event: req,
      request: req,
    },
  )

  return { currentUser, decryptedSession }
}

export default initDbAuthMiddleware

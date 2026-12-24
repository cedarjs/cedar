import type { CurrentUser, CustomProviderHooks } from '@cedarjs/auth'
import {
  createAuthentication,
  getCurrentUserFromMiddleware,
} from '@cedarjs/auth'

import type {
  WebAuthnClientType,
  WebAuthnLoginErrorCode,
  WebAuthnSignupErrorCode,
} from './webAuthn.js'

export interface LoginAttributes {
  username: string
  password: string
}

/** Log in with a passkey. The user picks which one, so there's no username */
export interface WebAuthnLoginAttributes {
  webAuthn: true
}

/**
 * Log in with a passkey that the user picks in the browser's autofill. The login
 * is pending until they do, and it rejects if that can't happen
 */
export interface WebAuthnAutofillLoginAttributes {
  webAuthn: 'autofill'
  /** Stops offering passkeys when it's aborted */
  signal?: AbortSignal
}

export interface WebAuthnLoginResponse {
  /** A message that can be shown to the user */
  error?: string
  /** Tells the reasons for a failed login apart. Set when `error` is */
  errorCode?: WebAuthnLoginErrorCode
}

export interface ResetPasswordAttributes {
  resetToken: string
  password: string
}

export interface ChangePasswordAttributes {
  currentPassword: string
  newPassword: string
}

export type SignupAttributes = Record<string, unknown> & LoginAttributes

/** Sign up with a passkey. The user doesn't get a password */
export type WebAuthnSignupAttributes = Record<string, unknown> & {
  username: string
  webAuthn: true
}

export interface WebAuthnSignupResponse {
  /** What `signup.handler()` returned, if it didn't return a user to log in */
  message?: string
  /** A message that can be shown to the user */
  error?: string
  /** Tells the reasons for a failed signup apart. Set when `error` is */
  errorCode?: WebAuthnSignupErrorCode
}

const TOKEN_CACHE_TIME = 5000
const MIDDLEWARE_URL = '/middleware/dbauth'

// Checks the value and not the class, because importing the class would add the
// WebAuthn client to the bundles of apps that don't use it
function getWebAuthnLoginErrorCode(e: unknown): WebAuthnLoginErrorCode {
  const code = e instanceof Error && 'code' in e ? e.code : undefined

  return code === 'canceled' || code === 'passkey_not_found' ? code : 'failed'
}

function isWebAuthnSignup(
  attributes: SignupAttributes | WebAuthnSignupAttributes,
): attributes is WebAuthnSignupAttributes {
  return attributes.webAuthn === true
}

// This is the middleware-edition auth function
// Overrides the default getCurrentUser to fetch it from middleware instead
function createMiddlewareAuth(
  dbAuthClient: ReturnType<typeof createDbAuthClient>,
  customProviderHooks?: CustomProviderHooks,
) {
  return createAuthentication(dbAuthClient, {
    ...customProviderHooks,
    useCurrentUser:
      customProviderHooks?.useCurrentUser ??
      (() => getCurrentUserFromMiddleware(dbAuthClient.getAuthUrl())),
  })
}

export function createAuth(
  dbAuthClient: ReturnType<typeof createDbAuthClient>,
  customProviderHooks?: {
    useCurrentUser?: () => Promise<CurrentUser>
    useHasRole?: (
      currentUser: CurrentUser,
    ) => (rolesToCheck: string | string[]) => boolean
  },
) {
  if (dbAuthClient.middlewareAuthEnabled) {
    return createMiddlewareAuth(dbAuthClient, customProviderHooks)
  }

  return createAuthentication(dbAuthClient, customProviderHooks)
}

export interface DbAuthClientArgs {
  webAuthn?: InstanceType<WebAuthnClientType>
  dbAuthUrl?: string
  fetchConfig?: {
    credentials?: 'include' | 'same-origin'
  }
  middleware?: boolean
}

export function createDbAuthClient({
  webAuthn,
  dbAuthUrl,
  fetchConfig,
  middleware = RWJS_ENV.RWJS_EXP_STREAMING_SSR,
}: DbAuthClientArgs = {}) {
  const credentials = fetchConfig?.credentials || 'same-origin'
  // Passkey requests have to go to the same place as the other requests. The
  // browser only sends the session cookie to the host that set it, and the
  // middleware is on the web side's host
  webAuthn?.setAuthApiUrl(
    dbAuthUrl || (middleware ? MIDDLEWARE_URL : undefined),
  )

  let getTokenPromise: null | Promise<string | null>
  let lastTokenCheckAt = new Date('1970-01-01T00:00:00')
  let cachedToken: string | null

  const getDbAuthUrl = () => {
    if (dbAuthUrl) {
      return dbAuthUrl
    }

    return middleware ? MIDDLEWARE_URL : `${RWJS_API_URL}/auth`
  }

  const resetAndFetch = async (...params: Parameters<typeof fetch>) => {
    // A token that's fetched while this request is on its way is for the old
    // auth state, so the cache has to be reset when the request is done
    try {
      return await fetch(...params)
    } finally {
      resetTokenCache()
    }
  }

  const isTokenCacheExpired = () => {
    const now = new Date()
    return now.getTime() - lastTokenCheckAt.getTime() > TOKEN_CACHE_TIME
  }

  const resetTokenCache = () => {
    lastTokenCheckAt = new Date('1970-01-01T00:00:00')
    cachedToken = null
    // A request that's already on its way was sent with the old cookies, so
    // the next `getToken()` has to send a new one
    getTokenPromise = null
  }

  // The WebAuthn client makes its own requests. Without this, a passkey login
  // right after the page has loaded would look like it failed, because the
  // cached token says that nobody is logged in
  webAuthn?.setOnAuthenticated(resetTokenCache)

  const changePassword = async (attributes: ChangePasswordAttributes) => {
    const response = await resetAndFetch(getDbAuthUrl(), {
      credentials,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...attributes, method: 'changePassword' }),
    })

    return response.json()
  }

  const forgotPassword = async (username: string) => {
    const response = await resetAndFetch(getDbAuthUrl(), {
      credentials,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, method: 'forgotPassword' }),
    })

    return response.json()
  }

  const getToken = async (): Promise<string | null> => {
    // Middleware auth providers doesn't need a token
    if (middleware) {
      return null
    }

    // Return the existing fetch promise, so that parallel calls
    // to getToken only cause a single fetch
    if (getTokenPromise) {
      return getTokenPromise
    }

    if (isTokenCacheExpired()) {
      const tokenPromise: Promise<string | null> = fetch(
        `${getDbAuthUrl()}?method=getToken`,
        {
          credentials,
        },
      )
        .then((response) => response.text())
        .then((tokenText) => {
          // The cache was reset while waiting for this response, so it's for
          // the old auth state
          if (getTokenPromise !== tokenPromise) {
            return getToken()
          }

          lastTokenCheckAt = new Date()
          cachedToken = tokenText.length === 0 ? null : tokenText
          return cachedToken
        })
        .catch(() => {
          return getTokenPromise === tokenPromise ? null : getToken()
        })
        .finally(() => {
          if (getTokenPromise === tokenPromise) {
            getTokenPromise = null
          }
        })

      getTokenPromise = tokenPromise

      return tokenPromise
    }

    return cachedToken
  }

  const webAuthnLogin = async (
    attributes: WebAuthnLoginAttributes | WebAuthnAutofillLoginAttributes,
  ): Promise<WebAuthnLoginResponse> => {
    if (!webAuthn) {
      throw new Error(
        'To log in with a passkey you have to pass a `WebAuthnClient` as ' +
          '`webAuthn` to `createDbAuthClient()`',
      )
    }

    // Errors are returned, like they are for a login with a password
    try {
      if (attributes.webAuthn === 'autofill') {
        await webAuthn.authenticateWithAutofill({ signal: attributes.signal })
      } else {
        await webAuthn.authenticate()
      }

      return {}
    } catch (e) {
      // The user hasn't tried to log in, so there is no result to return
      if (e instanceof Error && e.name === 'WebAuthnAutofillError') {
        throw e
      }

      return {
        error: e instanceof Error ? e.message : String(e),
        errorCode: getWebAuthnLoginErrorCode(e),
      }
    }
  }

  const login = async (
    attributes:
      | LoginAttributes
      | WebAuthnLoginAttributes
      | WebAuthnAutofillLoginAttributes,
  ) => {
    if ('webAuthn' in attributes) {
      return webAuthnLogin(attributes)
    }

    const { username, password } = attributes
    const response = await resetAndFetch(getDbAuthUrl(), {
      credentials,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password, method: 'login' }),
    })

    return response.json()
  }

  const logout = async () => {
    await resetAndFetch(getDbAuthUrl(), {
      credentials,
      method: 'POST',
      body: JSON.stringify({ method: 'logout' }),
    })

    return true
  }

  const resetPassword = async (attributes: ResetPasswordAttributes) => {
    const response = await resetAndFetch(getDbAuthUrl(), {
      credentials,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...attributes, method: 'resetPassword' }),
    })

    return response.json()
  }

  const webAuthnSignup = async ({
    webAuthn: _webAuthn,
    ...attributes
  }: WebAuthnSignupAttributes): Promise<WebAuthnSignupResponse> => {
    if (!webAuthn) {
      throw new Error(
        'To sign up with a passkey you have to pass a `WebAuthnClient` as ' +
          '`webAuthn` to `createDbAuthClient()`',
      )
    }

    // Errors are returned, like they are for a signup with a password
    try {
      return await webAuthn.signUp(attributes)
    } catch (e) {
      const isCanceled =
        e instanceof Error && 'code' in e && e.code === 'canceled'

      return {
        error: e instanceof Error ? e.message : String(e),
        errorCode: isCanceled ? 'canceled' : 'failed',
      }
    }
  }

  const signup = async (
    attributes: SignupAttributes | WebAuthnSignupAttributes,
  ) => {
    if (isWebAuthnSignup(attributes)) {
      return webAuthnSignup(attributes)
    }

    const response = await resetAndFetch(getDbAuthUrl(), {
      credentials,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...attributes, method: 'signup' }),
    })

    return response.json()
  }

  const validateResetToken = async (resetToken: string | null) => {
    const response = await resetAndFetch(getDbAuthUrl(), {
      credentials,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resetToken, method: 'validateResetToken' }),
    })

    return response.json()
  }

  /**
   * dbAuth doesn't implement the concept of userMetadata. We used to return the
   * token (i.e. userId) as the userMetadata.
   */
  const getUserMetadata = async () => {
    return middleware ? () => {} : getToken()
  }

  return {
    type: 'dbAuth',
    client: webAuthn,
    login,
    logout,
    signup,
    getToken,
    getUserMetadata,
    forgotPassword,
    resetPassword,
    validateResetToken,
    changePassword,
    // New methods for middleware auth:
    // This is so we can get the dbAuthUrl in getCurrentUserFromMiddleware
    getAuthUrl: getDbAuthUrl,
    // This is so that we can skip fetching getCurrentUser in reauthenticate
    middlewareAuthEnabled: middleware,
  }
}

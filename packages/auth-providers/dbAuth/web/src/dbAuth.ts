import type { CurrentUser, CustomProviderHooks } from '@cedarjs/auth'
import {
  createAuthentication,
  getCurrentUserFromMiddleware,
} from '@cedarjs/auth'

import { toErrorCode } from './errorCode.js'
import type { DbAuthErrorCode } from './errorCode.js'
import type { PasskeyClientType } from './passkeys.js'

export type { DbAuthErrorCode } from './errorCode.js'

/** What the functions that log in, sign up and handle passwords resolve with */
export interface DbAuthResponse {
  /** A message that can be shown to the user. Set when the call failed */
  error?: string
  /** Tells the reasons for a failed call apart. Set when `error` is */
  errorCode?: DbAuthErrorCode
  /** What `signup.handler()` returned, if it didn't return a user to log in */
  message?: string
  /**
   * The user's fields. Your app decides what's in them
   */
  [field: string]: unknown
}

/**
 * What `forgotPassword()` resolves with. It's the same whether the user exists or
 * not, and whether the reset link could be sent or not
 */
export type ForgotPasswordResponse = Pick<DbAuthResponse, 'error' | 'errorCode'>

export interface LoginAttributes {
  username: string
  password: string
}

/** Log in with a passkey. The user picks which one, so there's no username */
export interface PasskeyLoginAttributes {
  passkey: true
}

/**
 * Log in with a passkey that the user picks in the browser's autofill. The login
 * is pending until they do, and it rejects if that can't happen
 */
export interface PasskeyAutofillLoginAttributes {
  passkey: 'autofill'
  /** Stops offering passkeys when it's aborted */
  signal?: AbortSignal
}

/**
 * Log in with a link that the user got by email. If they don't have an account,
 * this creates one, with the password and the other fields that you pass here
 */
export type EmailLinkLoginAttributes = Record<string, unknown> & {
  /** The token in the link */
  emailLinkToken: string
  password?: string
}

/**
 * Finish a login that failed with the error code `second_factor_required`, with
 * the code that the user entered
 */
export interface SecondFactorLoginAttributes {
  secondFactorCode: string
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
export type PasskeySignupAttributes = Record<string, unknown> & {
  username: string
  passkey: true
}

const TOKEN_CACHE_TIME = 5000
const MIDDLEWARE_URL = '/middleware/dbauth'

// Checks the value and not the class, because importing the class would add the
// passkey client to the bundles of apps that don't use it
function toErrorResponse(e: unknown): DbAuthResponse {
  return {
    error: e instanceof Error ? e.message : String(e),
    errorCode: toErrorCode(
      e instanceof Error && 'code' in e ? e.code : undefined,
    ),
  }
}

function isEmailLinkLogin(
  attributes: object,
): attributes is EmailLinkLoginAttributes {
  return 'emailLinkToken' in attributes
}

function isPasskeySignup(
  attributes: SignupAttributes | PasskeySignupAttributes,
): attributes is PasskeySignupAttributes {
  return attributes.passkey === true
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
  passkeys?: InstanceType<PasskeyClientType>
  dbAuthUrl?: string
  fetchConfig?: {
    credentials?: 'include' | 'same-origin'
  }
  middleware?: boolean
}

export function createDbAuthClient({
  passkeys,
  dbAuthUrl,
  fetchConfig,
  middleware = RWJS_ENV.RWJS_EXP_STREAMING_SSR,
}: DbAuthClientArgs = {}) {
  const credentials = fetchConfig?.credentials || 'same-origin'
  // Passkey requests have to go to the same place as the other requests. The
  // browser only sends the session cookie to the host that set it, and the
  // middleware is on the web side's host
  passkeys?.setAuthApiUrl(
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

  // The passkey client makes its own requests. Without this, a passkey login
  // right after the page has loaded would look like it failed, because the
  // cached token says that nobody is logged in
  passkeys?.setOnAuthenticated(resetTokenCache)

  const changePassword = async (
    attributes: ChangePasswordAttributes,
  ): Promise<DbAuthResponse> => {
    const response = await resetAndFetch(getDbAuthUrl(), {
      credentials,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...attributes, method: 'changePassword' }),
    })

    return response.json()
  }

  const forgotPassword = async (
    username: string,
  ): Promise<ForgotPasswordResponse> => {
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

  const passkeyLogin = async (
    attributes: PasskeyLoginAttributes | PasskeyAutofillLoginAttributes,
  ): Promise<DbAuthResponse> => {
    if (!passkeys) {
      throw new Error(
        'To log in with a passkey you have to pass a `PasskeyClient` as ' +
          '`passkeys` to `createDbAuthClient()`',
      )
    }

    // Errors are returned, like they are for a login with a password
    try {
      if (attributes.passkey === 'autofill') {
        await passkeys.authenticateWithAutofill({ signal: attributes.signal })
      } else {
        await passkeys.authenticate()
      }

      return {}
    } catch (e) {
      // The user hasn't tried to log in, so there is no result to return
      if (e instanceof Error && e.name === 'PasskeyAutofillError') {
        throw e
      }

      return toErrorResponse(e)
    }
  }

  const login = async (
    attributes:
      | LoginAttributes
      | PasskeyLoginAttributes
      | PasskeyAutofillLoginAttributes
      | EmailLinkLoginAttributes
      | SecondFactorLoginAttributes,
  ): Promise<DbAuthResponse> => {
    let body

    if (isEmailLinkLogin(attributes)) {
      body = { ...attributes, method: 'emailLinkLogin' }
    } else if ('secondFactorCode' in attributes) {
      const { secondFactorCode } = attributes
      body = { secondFactorCode, method: 'secondFactorLogin' }
    } else if ('passkey' in attributes) {
      return passkeyLogin(attributes)
    } else {
      const { username, password } = attributes
      body = { username, password, method: 'login' }
    }

    const response = await resetAndFetch(getDbAuthUrl(), {
      credentials,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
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

  const resetPassword = async (
    attributes: ResetPasswordAttributes,
  ): Promise<DbAuthResponse> => {
    const response = await resetAndFetch(getDbAuthUrl(), {
      credentials,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...attributes, method: 'resetPassword' }),
    })

    return response.json()
  }

  const passkeySignup = async ({
    passkey: _passkey,
    ...attributes
  }: PasskeySignupAttributes): Promise<DbAuthResponse> => {
    if (!passkeys) {
      throw new Error(
        'To sign up with a passkey you have to pass a `PasskeyClient` as ' +
          '`passkeys` to `createDbAuthClient()`',
      )
    }

    // Errors are returned, like they are for a signup with a password
    try {
      return await passkeys.signUp(attributes)
    } catch (e) {
      return toErrorResponse(e)
    }
  }

  const signup = async (
    attributes: SignupAttributes | PasskeySignupAttributes,
  ): Promise<DbAuthResponse> => {
    if (isPasskeySignup(attributes)) {
      return passkeySignup(attributes)
    }

    const response = await resetAndFetch(getDbAuthUrl(), {
      credentials,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...attributes, method: 'signup' }),
    })

    return response.json()
  }

  const validateResetToken = async (
    resetToken: string | null,
  ): Promise<DbAuthResponse> => {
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
    client: passkeys,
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

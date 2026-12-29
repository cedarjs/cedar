/**
 * Web client for dbAuth's OAuth routes.
 *
 * The OAuth handler lives in the same auth function as the rest of dbAuth,
 * under the `/oauth` sub-path (e.g. `${RWJS_API_URL}/auth/oauth`). This
 * module derives that base URL exactly the way `dbAuth.ts` does, and offers
 * the same `dbAuthUrl` override affordance.
 */

import { toErrorCode } from './errorCode.js'
import type { DbAuthErrorCode } from './errorCode.js'

/**
 * The account flows the server distinguishes between, so a user can never
 * accidentally create a duplicate account by logging in with a provider.
 *
 * `link` requires that the logged in user has confirmed who they are. `confirm`
 * is how they do that with a provider they have already linked.
 */
export type OAuthFlow = 'login' | 'signup' | 'link' | 'confirm'

/**
 * Error codes the OAuth handler's redirect can carry as `?error=<code>`.
 */
export type OAuthErrorCode =
  | 'unknown_provider'
  | 'invalid_state'
  | 'provider_error'
  | 'unknown_identity'
  | 'login_rejected'
  | 'second_factor_required'
  | 'email_in_use'
  | 'identity_in_use'
  | 'not_authenticated'
  | 'account_changed'
  | 'confirmation_required'
  | 'flow_not_enabled'
  | 'cannot_unlink_last_identity'
  | 'untrusted_origin'
  | 'server_error'

const OAUTH_ERROR_CODES: readonly OAuthErrorCode[] = [
  'unknown_provider',
  'invalid_state',
  'provider_error',
  'unknown_identity',
  'login_rejected',
  'second_factor_required',
  'email_in_use',
  'identity_in_use',
  'not_authenticated',
  'account_changed',
  'confirmation_required',
  'flow_not_enabled',
  'cannot_unlink_last_identity',
  'untrusted_origin',
  'server_error',
]

function isOAuthErrorCode(value: string): value is OAuthErrorCode {
  // `Array#includes` requires its argument to match the array's element
  // type. Widening to `readonly string[]` lets us test an arbitrary string
  // against the known codes; the type guard return narrows it back down.
  return (OAUTH_ERROR_CODES as readonly string[]).includes(value)
}

export interface OAuthClientOptions {
  /**
   * Overrides the derived dbAuth base URL (the same override `dbAuth.ts`
   * offers via `DbAuthClientArgs.dbAuthUrl`).
   */
  dbAuthUrl?: string
}

export type GetOAuthUrlOptions = OAuthClientOptions &
  (
    | {
        /** Which account flow to start. Defaults to `'login'`. */
        flow?: Extract<OAuthFlow, 'login' | 'signup'>
        returnTo?: never
      }
    | {
        flow: Extract<OAuthFlow, 'link' | 'confirm'>
        /**
         * The path of the page to come back to, for example `routes.account()`.
         * If the flow fails, or the user cancels it, the page gets the error in
         * its URL. Read it with `getOAuthError()`.
         *
         * Defaults to `redirects.afterLink` in the `OAuthHandler` options, and to
         * `redirects.error` for errors.
         */
        returnTo?: string
      }
  )

export interface UnlinkOAuthProviderSuccess {
  ok: true
}

export interface UnlinkOAuthProviderFailure {
  error: string
}

export type UnlinkOAuthProviderResult =
  UnlinkOAuthProviderSuccess | UnlinkOAuthProviderFailure

function getDbAuthUrl(dbAuthUrl?: string) {
  return dbAuthUrl || `${RWJS_API_URL}/auth`
}

/**
 * Builds the absolute URL for a provider's `authorize` route. Navigate the
 * full page to this URL (e.g. `window.location.href = getOAuthUrl(...)`) —
 * it starts a browser redirect flow, so it must not be `fetch`ed.
 */
export function getOAuthUrl(
  provider: string,
  options?: GetOAuthUrlOptions,
): string {
  const params = new URLSearchParams({ flow: options?.flow ?? 'login' })

  if (options?.returnTo) {
    params.set('returnTo', options.returnTo)
  }

  const baseUrl = getDbAuthUrl(options?.dbAuthUrl)

  return `${baseUrl}/oauth/${encodeURIComponent(provider)}/authorize?${params}`
}

/**
 * Unlinks a provider identity from the current dbAuth session. Requires the
 * dbAuth session cookie, so the request is sent with credentials included.
 * The user has to confirm who they are first, or the result has the error
 * `confirmation_required`.
 *
 * The server only accepts this request from a trusted `Origin` (the app's
 * own origin by default, or one listed in `trustedOrigins`/`cors.origin`) —
 * see the `trustedOrigins` option on `OAuthHandlerOptions`.
 */
export async function unlinkOAuthProvider(
  provider: string,
  options?: OAuthClientOptions,
): Promise<UnlinkOAuthProviderResult> {
  const baseUrl = getDbAuthUrl(options?.dbAuthUrl)

  const response = await fetch(
    `${baseUrl}/oauth/${encodeURIComponent(provider)}/unlink`,
    {
      method: 'POST',
      credentials: 'include',
    },
  )

  try {
    return await response.json()
  } catch {
    // An empty or non-JSON response (e.g. a proxy/gateway error page, or a
    // network failure surfaced as an unexpected body) can't be parsed --
    // treat that the same as the server's own `server_error` code rather
    // than throwing out of this function.
    return { error: 'server_error' }
  }
}

export interface ConfirmPasswordFailure {
  /** A message that can be shown to the user */
  error: string
  /** Tells the reasons apart, for example `invalid_credentials` */
  errorCode: DbAuthErrorCode
}

/**
 * Lets the logged in user confirm who they are with their password, before they
 * link or unlink a provider. If your app uses passkeys you can also call
 * `client.confirmIdentity()`.
 */
export async function confirmPassword(
  password: string,
  options?: OAuthClientOptions,
): Promise<{ ok: true } | ConfirmPasswordFailure> {
  const response = await fetch(getDbAuthUrl(options?.dbAuthUrl), {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method: 'confirmPassword', password }),
  })

  try {
    // The body is empty when the session is invalid. Then the server logs the user
    // out, without checking the password, and this throws
    const json = await response.json()

    return response.ok
      ? { ok: true }
      : { error: json.error, errorCode: toErrorCode(json.errorCode) }
  } catch {
    return { error: 'Could not confirm who you are', errorCode: 'failed' }
  }
}

/**
 * Extracts and narrows the `error` query param the OAuth handler's redirect
 * carries after a failed flow. Returns `null` when there is no `error`
 * param, or when its value isn't one of the known OAuth error codes.
 */
export function getOAuthError(
  searchParams: URLSearchParams | string,
): OAuthErrorCode | null {
  const params =
    typeof searchParams === 'string'
      ? new URLSearchParams(searchParams)
      : searchParams

  const error = params.get('error')

  if (error && isOAuthErrorCode(error)) {
    return error
  }

  return null
}

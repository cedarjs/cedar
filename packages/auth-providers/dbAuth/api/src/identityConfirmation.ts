import type { APIGatewayProxyEvent } from 'aws-lambda'

import { decodeChallenge, encodeChallenge } from './challengeCookie.js'
import { IdentityNotConfirmedError } from './errors.js'
import { buildCookieAttributes } from './session.js'
import type { DbAuthCookieConfig } from './session.js'
import {
  decryptSession,
  extractCookie,
  getSession,
  hashToken,
} from './shared.js'

/** The cookie that says that the user has confirmed who they are */
export const IDENTITY_CONFIRMATION_COOKIE_NAME = 'identity-confirmation'

const PURPOSE = 'identity-confirmation'

// In seconds. The confirmation is made right before it's used, so this only has
// to be long enough to come back from an OAuth provider and continue
const DEFAULT_EXPIRES = 60

type RequestOrEvent = APIGatewayProxyEvent | Request

/** What a logged in user has to confirm who they are for */
export type ConfirmedOperation =
  'addPasskey' | 'deletePasskey' | 'linkOAuthAccount' | 'unlinkOAuthAccount'

export interface IsConfirmedOptions<TUser = Record<string | number, any>> {
  /** What the user is trying to do */
  operation: ConfirmedOperation
  /** The logged in user, from the database */
  user: TUser
  /**
   * What the session cookie holds. That's the fields in `allowedUserFields`, with
   * the values they had when the user logged in. It can include values that
   * `login.handler()` adds to the user it returns
   */
  session: Record<string, unknown>
  /** The request, or the Lambda event */
  request: RequestOrEvent
  /**
   * When the user last confirmed who they are, in this session. `undefined` if
   * they haven't, or if it was more than `identityConfirmation.expires` ago
   */
  confirmedAt: Date | undefined
}

/**
 * How users confirm who they are before they add or delete a passkey, or link or
 * unlink an OAuth account. Pass the same object to `DbAuthHandler` and
 * `OAuthHandler`.
 */
export interface IdentityConfirmationOptions<
  TUser = Record<string | number, any>,
> {
  /**
   * How long a confirmation is valid, in seconds. Defaults to 60
   */
  expires?: number
  /**
   * Decides if the user can go ahead. Return `true` to let them, and `false` to
   * make them confirm who they are.
   *
   * Without this function every operation needs a confirmation of its own. This
   * function replaces that rule, so dbAuth doesn't remove the confirmation when
   * it has been used
   */
  isConfirmed?: (
    options: IsConfirmedOptions<TUser>,
  ) => boolean | Promise<boolean>
}

const isRequestOrEvent = (value: unknown): value is RequestOrEvent => {
  return typeof value === 'object' && value !== null && 'headers' in value
}

function getConfirmedAt(
  request: RequestOrEvent,
  cookieName: string | undefined,
): Date | undefined {
  const cookie = extractCookie(request)
  const encryptedSession = getSession(cookie, cookieName)

  if (!encryptedSession) {
    return undefined
  }

  const confirmation = decodeChallenge(
    PURPOSE,
    getSession(cookie, IDENTITY_CONFIRMATION_COOKIE_NAME),
  )

  if (confirmation?.sessionHash !== hashToken(encryptedSession)) {
    return undefined
  }

  return new Date(Number(confirmation.confirmedAt))
}

/**
 * Returns `true` if the logged in user has recently confirmed who they are.
 *
 * This only tells that the confirmation belongs to the session in the request.
 * It doesn't replace the checks for who is logged in, like `requireAuth()`.
 *
 * @param request `context.request` in a service, or the request or Lambda event
 * that a function gets. It's `unknown` because that's what the type is in
 * `context`. The result is `false` for anything that isn't a request
 * @param cookieName The same `cookie.name` that you give to `DbAuthHandler`
 */
export function isIdentityConfirmed(
  request: unknown,
  cookieName: string | undefined,
): boolean {
  return (
    isRequestOrEvent(request) &&
    getConfirmedAt(request, cookieName) !== undefined
  )
}

// The attributes are the ones the app has configured, but the cookie can never be
// read by scripts. `Path` defaults to `/`, because a user can confirm on one path,
// like `/auth/oauth/google/callback`, and use the confirmation on another
function confirmationCookie(
  value: string,
  expires: string,
  cookieConfig: DbAuthCookieConfig | undefined,
) {
  const { Path = '/' } = cookieConfig?.attributes ?? cookieConfig ?? {}

  return [
    `${IDENTITY_CONFIRMATION_COOKIE_NAME}=${value}`,
    ...buildCookieAttributes({
      cookieConfig,
      expires,
      overrideAttributes: { Path, HttpOnly: true },
    }),
  ].join(';')
}

/**
 * Returns the `Set-Cookie` header that says that the logged in user has confirmed
 * who they are. It's only valid together with the session cookie in the request,
 * so it doesn't work for other users, or when the user has logged out and in
 * again.
 *
 * Only call this when the user in the session has been verified.
 */
export function createIdentityConfirmationCookie({
  request,
  cookie: cookieConfig,
  identityConfirmation,
}: {
  request: RequestOrEvent
  cookie: DbAuthCookieConfig | undefined
  identityConfirmation: Pick<IdentityConfirmationOptions, 'expires'> | undefined
}): string {
  return createIdentityConfirmationCookieForSession({
    encryptedSession: getSession(extractCookie(request), cookieConfig?.name),
    cookie: cookieConfig,
    identityConfirmation,
  })
}

/**
 * Like `createIdentityConfirmationCookie()`, but for a session that isn't in the
 * request, because the user is just being logged in
 */
export function createIdentityConfirmationCookieForSession({
  encryptedSession,
  cookie: cookieConfig,
  identityConfirmation,
}: {
  /** The value of the session cookie */
  encryptedSession: string | null
  cookie: DbAuthCookieConfig | undefined
  identityConfirmation: Pick<IdentityConfirmationOptions, 'expires'> | undefined
}): string {
  if (!encryptedSession) {
    throw new IdentityNotConfirmedError()
  }

  const maxAge = Math.ceil(identityConfirmation?.expires || DEFAULT_EXPIRES)
  const confirmedAt = Date.now()
  const expiresAt = new Date(confirmedAt + maxAge * 1000)
  const value = encodeChallenge(
    PURPOSE,
    {
      sessionHash: hashToken(encryptedSession),
      confirmedAt: String(confirmedAt),
    },
    expiresAt,
  )

  return [
    confirmationCookie(value, expiresAt.toUTCString(), cookieConfig),
    // `Expires` is compared to the visitor's clock, which can be wrong by more
    // than the short time this cookie lives. `Max-Age` isn't, and it takes
    // precedence
    `Max-Age=${maxAge}`,
  ].join(';')
}

/**
 * Throws an `IdentityNotConfirmedError` if the logged in user has to confirm who
 * they are before `operation`.
 *
 * Returns headers that have to be in the response when the operation is allowed.
 * They remove the confirmation, so that it can't be used for something else.
 */
export async function requireIdentityConfirmation<TUser>({
  operation,
  request,
  cookie,
  identityConfirmation,
  getUser,
}: {
  operation: ConfirmedOperation
  request: RequestOrEvent
  cookie: DbAuthCookieConfig | undefined
  identityConfirmation: IdentityConfirmationOptions<TUser> | undefined
  getUser: () => Promise<TUser | null>
}): Promise<Headers> {
  const confirmedAt = getConfirmedAt(request, cookie?.name)

  if (identityConfirmation?.isConfirmed) {
    // The callers have already checked that the session hasn't ended
    const [session] = decryptSession(
      getSession(extractCookie(request), cookie?.name),
    )
    const user = await getUser()

    if (
      !session ||
      !user ||
      !(await identityConfirmation.isConfirmed({
        operation,
        user,
        session,
        request,
        confirmedAt,
      }))
    ) {
      throw new IdentityNotConfirmedError()
    }

    return new Headers()
  }

  if (!confirmedAt) {
    throw new IdentityNotConfirmedError()
  }

  return new Headers([['set-cookie', confirmationCookie('', 'now', cookie)]])
}

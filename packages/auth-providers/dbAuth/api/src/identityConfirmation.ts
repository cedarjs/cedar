import type { APIGatewayProxyEvent } from 'aws-lambda'

import { decodeChallenge, encodeChallenge } from './challengeCookie.js'
import { extractCookie, getSession, hashToken } from './shared.js'

/** The cookie that says that the user has confirmed who they are */
export const IDENTITY_CONFIRMATION_COOKIE_NAME = 'passkey-confirmation'

const PURPOSE = 'passkey-confirmation'

/**
 * Creates the value of the confirmation cookie. It's only valid together with
 * the session cookie that has the value `encryptedSession`, so it doesn't work
 * for other users, or when the user has logged out and in again.
 */
export function encodeIdentityConfirmation(
  encryptedSession: string,
  expiresAt: Date,
) {
  return encodeChallenge(
    PURPOSE,
    { sessionHash: hashToken(encryptedSession) },
    expiresAt,
  )
}

type RequestOrEvent = APIGatewayProxyEvent | Request

const isRequestOrEvent = (value: unknown): value is RequestOrEvent => {
  return typeof value === 'object' && value !== null && 'headers' in value
}

/**
 * Returns `true` if the logged in user has recently confirmed who they are with
 * their passkey, by calling `client.confirmIdentity()` on the web side.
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
  if (!isRequestOrEvent(request)) {
    return false
  }

  const cookie = extractCookie(request)
  const encryptedSession = getSession(cookie, cookieName)

  if (!encryptedSession) {
    return false
  }

  const confirmation = decodeChallenge(
    PURPOSE,
    getSession(cookie, IDENTITY_CONFIRMATION_COOKIE_NAME),
  )

  return confirmation?.sessionHash === hashToken(encryptedSession)
}

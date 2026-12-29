import { buildCookieAttributes } from './session.js'
import type { DbAuthCookieConfig } from './session.js'
import { decryptSession, encryptSession } from './shared.js'

// The attributes are the ones the app has configured, but the cookie can never be
// read by scripts. `Path` defaults to `/`, because a cookie that is set on one
// path, like `/auth/oauth/google/callback`, can be needed on another
function cookieString(
  name: string,
  value: string,
  expires: string,
  cookieConfig: DbAuthCookieConfig | undefined,
) {
  const { Path = '/' } = cookieConfig?.attributes ?? cookieConfig ?? {}

  return [
    `${name}=${value}`,
    ...buildCookieAttributes({
      cookieConfig,
      expires,
      overrideAttributes: { Path, HttpOnly: true },
    }),
  ].join(';')
}

/**
 * Returns the `Set-Cookie` header for a cookie that is valid on the whole site.
 * `encode` returns its value, and `maxAge` is in seconds
 */
export function createChallengeCookie({
  name,
  encode,
  maxAge,
  cookie,
}: {
  name: string
  encode: (expiresAt: Date) => string
  maxAge: number
  cookie: DbAuthCookieConfig | undefined
}) {
  const seconds = Math.ceil(maxAge)
  const expiresAt = new Date(Date.now() + seconds * 1000)

  return [
    cookieString(name, encode(expiresAt), expiresAt.toUTCString(), cookie),
    // `Expires` is compared to the visitor's clock, which can be wrong by more
    // than the short time this cookie lives. `Max-Age` isn't, and it takes
    // precedence
    `Max-Age=${seconds}`,
  ].join(';')
}

/** Returns the header that makes the browser delete the cookie */
export function clearChallengeCookie(
  name: string,
  cookie: DbAuthCookieConfig | undefined,
) {
  return cookieString(name, '', 'now', cookie)
}

/**
 * Creates the value of a cookie that holds a passkey challenge, or the result of
 * one. It's encrypted and authenticated by `encryptSession`, like the session
 * cookie and the OAuth transaction cookie are.
 *
 * All of these cookies use the same key, so what tells them apart is their
 * contents. The part that holds the user in a session is `null` here, which
 * means that code that reads this value as a session finds that nobody is
 * logged in. `decodeChallenge` checks for that `null`, and for the purpose, so
 * it doesn't accept the other cookies.
 */
export function encodeChallenge(
  purpose: string,
  data: Record<string, string>,
  expiresAt: Date,
) {
  // The parts are separated by `;`, so it has to be escaped in the data
  const payload = JSON.stringify({
    ...data,
    purpose,
    expiresAt: expiresAt.getTime(),
  }).replaceAll(';', '\\u003b')

  return encryptSession(`null;${payload}`)
}

/**
 * Returns the data from a value created by `encodeChallenge`, or `null` if the
 * value is missing, has been modified, was created for another purpose or has
 * expired.
 *
 * The browser decides when to delete a cookie, so the expiry time is part of
 * the encrypted value and is checked here.
 */
export function decodeChallenge(
  purpose: string,
  value: string | null,
): Record<string, unknown> | null {
  try {
    const [session, payload] = decryptSession(value)

    if (session !== null || typeof payload !== 'string') {
      return null
    }

    const data: unknown = JSON.parse(payload)

    if (
      typeof data !== 'object' ||
      data === null ||
      !('purpose' in data) ||
      !('expiresAt' in data) ||
      data.purpose !== purpose ||
      typeof data.expiresAt !== 'number' ||
      data.expiresAt <= Date.now()
    ) {
      return null
    }

    return { ...data }
  } catch {
    return null
  }
}

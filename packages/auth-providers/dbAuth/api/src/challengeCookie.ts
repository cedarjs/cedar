import { decryptSession, encryptSession } from './shared.js'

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
  const payload = JSON.stringify({
    ...data,
    purpose,
    expiresAt: expiresAt.getTime(),
  })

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

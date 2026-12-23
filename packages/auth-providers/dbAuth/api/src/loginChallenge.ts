import { decryptSession, encryptSession } from './shared.js'

/** The cookie that holds the challenge for a login that starts without a user */
export const LOGIN_CHALLENGE_COOKIE_NAME = 'passkey-login-challenge'

const PURPOSE = 'passkey-login-challenge'

/**
 * Creates the value of the login challenge cookie. It's encrypted and
 * authenticated by `encryptSession`, like the session cookie and the OAuth
 * transaction cookie are.
 *
 * All of these cookies use the same key, so what tells them apart is their
 * contents. The part that holds the user in a session is `null` here, which
 * means that code that reads this value as a session finds that nobody is
 * logged in. `decodeLoginChallenge` checks for that `null`, and for the
 * purpose, so it doesn't accept the other cookies.
 */
export function encodeLoginChallenge(challenge: string, expiresAt: Date) {
  const payload = JSON.stringify({
    purpose: PURPOSE,
    challenge,
    expiresAt: expiresAt.getTime(),
  })

  return encryptSession(`null;${payload}`)
}

/**
 * Returns the challenge from a value created by `encodeLoginChallenge`, or
 * `null` if the value is missing, has been modified, was created for another
 * purpose or has expired.
 *
 * The browser decides when to delete a cookie, so the expiry time is part of
 * the encrypted value and is checked here.
 */
export function decodeLoginChallenge(value: string | null): string | null {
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
      !('challenge' in data) ||
      !('expiresAt' in data) ||
      data.purpose !== PURPOSE ||
      typeof data.challenge !== 'string' ||
      typeof data.expiresAt !== 'number' ||
      data.expiresAt <= Date.now()
    ) {
      return null
    }

    return data.challenge
  } catch {
    return null
  }
}

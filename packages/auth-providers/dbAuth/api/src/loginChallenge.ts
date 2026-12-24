import { decodeChallenge, encodeChallenge } from './challengeCookie.js'

/** The cookie that holds the challenge for a login that starts without a user */
export const LOGIN_CHALLENGE_COOKIE_NAME = 'passkey-login-challenge'

const PURPOSE = 'passkey-login-challenge'

/** Creates the value of the login challenge cookie */
export function encodeLoginChallenge(challenge: string, expiresAt: Date) {
  return encodeChallenge(PURPOSE, { challenge }, expiresAt)
}

/**
 * Returns the challenge from a value created by `encodeLoginChallenge`, or
 * `null` if the value isn't valid
 */
export function decodeLoginChallenge(value: string | null): string | null {
  const challenge = decodeChallenge(PURPOSE, value)?.challenge

  return typeof challenge === 'string' ? challenge : null
}

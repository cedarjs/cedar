import { decodeChallenge, encodeChallenge } from './challengeCookie.js'

/** The cookie that holds the challenge for a signup with a passkey */
export const SIGNUP_CHALLENGE_COOKIE_NAME = 'passkey-signup-challenge'

const PURPOSE = 'passkey-signup-challenge'

interface SignupChallenge {
  challenge: string
  /**
   * What the passkey identifies its user with, base64url encoded. The browser
   * doesn't send it back when it has created the passkey, so it's kept here
   */
  userHandle: string
}

/** Creates the value of the signup challenge cookie */
export function encodeSignupChallenge(
  { challenge, userHandle }: SignupChallenge,
  expiresAt: Date,
) {
  return encodeChallenge(PURPOSE, { challenge, userHandle }, expiresAt)
}

/**
 * Returns the data from a value created by `encodeSignupChallenge`, or `null` if
 * the value isn't valid
 */
export function decodeSignupChallenge(
  value: string | null,
): SignupChallenge | null {
  const { challenge, userHandle } = decodeChallenge(PURPOSE, value) ?? {}

  return typeof challenge === 'string' && typeof userHandle === 'string'
    ? { challenge, userHandle }
    : null
}

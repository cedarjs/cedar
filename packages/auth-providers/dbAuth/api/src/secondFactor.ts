import {
  createChallengeCookie,
  decodeChallenge,
  encodeChallenge,
} from './challengeCookie.js'
import type { DbAuthCookieConfig } from './session.js'
import { getSession, hashToken } from './shared.js'

/** The cookie that holds a login that still needs a code */
export const PENDING_LOGIN_COOKIE_NAME = 'pending-login'

const PURPOSE = 'pending-login'

// In seconds. Long enough to wait for a code in a text message
const DEFAULT_EXPIRES = 5 * 60

const LOGIN_METHODS = ['password', 'passkey', 'emailLink', 'oauth'] as const

/** How the user has shown who they are, before they enter a code */
export type LoginMethod = (typeof LOGIN_METHODS)[number]

/**
 * Makes users enter a code before they are logged in. It's part of the `login`
 * options. Pass the same ones to `DbAuthHandler` and `OAuthHandler`.
 */
export interface SecondFactorOptions<TUser = Record<string | number, any>> {
  /**
   * Decides if the user has to enter a code. They're only logged in without one if
   * this returns `false`.
   *
   * A passkey is two factors on its own: the device it's on, and the fingerprint,
   * face or PIN that unlocks it. Most apps return `false` when `loginMethod` is
   * `'passkey'`
   */
  isRequired: (params: {
    user: TUser
    loginMethod: LoginMethod
  }) => boolean | Promise<boolean>
  /**
   * Called when the user has to enter a code. Only needed for codes that you send
   * to the user, and not for the ones they get from an authenticator app. If it
   * throws, `logIn()` returns the message
   */
  sendCode?: (params: { user: TUser }) => unknown
  /**
   * Checks the code. The user is only logged in if this returns `true`. They can
   * try again if it returns `false`.
   *
   * dbAuth doesn't limit the number of attempts, and doesn't know which codes have
   * been used. This function has to do both. If it throws, `logIn()` returns the
   * message
   */
  verify: (params: { user: TUser; code: string }) => boolean | Promise<boolean>
  /**
   * How long the user has to enter the code, in seconds. Defaults to 300
   */
  expires?: number
}

interface AuthFields {
  id: string
  username: string
  hashedPassword: string
}

// Changes when the password does. It also changes with the username, because
// `login.handler()` is told if the user has shown that the address in it is theirs
const hashUser = (user: Record<string, unknown>, authFields: AuthFields) => {
  const { id, username, hashedPassword } = authFields

  return hashToken(
    JSON.stringify([user[id], user[username], user[hashedPassword]]),
  )
}

// Only `false` counts, so that a function that forgets to return something doesn't
// let users in without a code
export async function isSecondFactorRequired<TUser>(
  secondFactor: SecondFactorOptions<TUser> | undefined,
  params: { user: TUser; loginMethod: LoginMethod },
) {
  return !!secondFactor && (await secondFactor.isRequired(params)) !== false
}

/**
 * Returns the `Set-Cookie` header for a login that needs a code, or `undefined` if
 * the user can be logged in without one.
 *
 * The cookie doesn't log the user in. It only says who has to enter a code.
 *
 * @param user The user from the database
 */
export async function startSecondFactor<TUser extends Record<string, any>>({
  user,
  loginMethod,
  emailConfirmed = false,
  secondFactor,
  authFields,
  cookie,
}: {
  user: TUser
  loginMethod: LoginMethod
  /** What `login.handler()` gets when the user has entered the code */
  emailConfirmed?: boolean
  secondFactor: SecondFactorOptions<TUser> | undefined
  authFields: AuthFields
  cookie: DbAuthCookieConfig | undefined
}): Promise<string | undefined> {
  if (!(await isSecondFactorRequired(secondFactor, { user, loginMethod }))) {
    return undefined
  }

  await secondFactor?.sendCode?.({ user })

  const data = {
    userId: JSON.stringify(user[authFields.id]),
    userHash: hashUser(user, authFields),
    loginMethod,
    emailConfirmed: String(emailConfirmed),
  }

  return createChallengeCookie({
    name: PENDING_LOGIN_COOKIE_NAME,
    encode: (expiresAt) => encodeChallenge(PURPOSE, data, expiresAt),
    maxAge: secondFactor?.expires || DEFAULT_EXPIRES,
    cookie,
  })
}

export interface PendingLogin {
  userId: string | number
  loginMethod: LoginMethod
  emailConfirmed: boolean
  /** `false` if it's another user, or if the username or password has changed */
  isFor: (user: Record<string, unknown>) => boolean
}

/** Returns `null` if there is no login to finish, or if it has expired */
export function getPendingLogin(
  cookieHeader: string | undefined,
  authFields: AuthFields,
): PendingLogin | null {
  const { userId, userHash, loginMethod, emailConfirmed } =
    decodeChallenge(
      PURPOSE,
      getSession(cookieHeader, PENDING_LOGIN_COOKIE_NAME),
    ) ?? {}
  const method = LOGIN_METHODS.find((name) => name === loginMethod)

  if (typeof userId !== 'string' || !method) {
    return null
  }

  return {
    userId: JSON.parse(userId),
    loginMethod: method,
    emailConfirmed: emailConfirmed === 'true',
    isFor: (user) => hashUser(user, authFields) === userHash,
  }
}

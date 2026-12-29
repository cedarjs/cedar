import crypto from 'node:crypto'

import type {
  AuthenticationResponseJSON,
  GenerateRegistrationOptionsOpts,
  RegistrationResponseJSON,
  VerifiedAuthenticationResponse,
  VerifiedRegistrationResponse,
  VerifyAuthenticationResponseOpts,
  VerifyRegistrationResponseOpts,
} from '@simplewebauthn/server'
import type { APIGatewayProxyEvent, Context as LambdaContext } from 'aws-lambda'
import md5 from 'md5'
import { v4 as uuidv4 } from 'uuid'

import type { CorsConfig, CorsContext, PartialRequest } from '@cedarjs/api'
import {
  createCorsContext,
  isFetchApiRequest,
  isProxiedRequest,
  isRequestOriginTrusted,
  normalizeRequest,
  requiresOriginValidation,
  resolveRequestHost,
  resolveRequestProtocol,
} from '@cedarjs/api'

import { clearChallengeCookie } from './challengeCookie.js'
import {
  consumeEmailLink,
  createEmailLink,
  deleteEmailLink,
  findEmailLink,
  isEmailAddress,
  isSameEmailAddress,
  lowerCaseEmail,
} from './emailLinks.js'
import type { EmailLinkModel } from './emailLinks.js'
import * as DbAuthError from './errors.js'
import type { DbAuthErrorCode } from './errors.js'
import {
  createIdentityConfirmationCookie,
  createIdentityConfirmationCookieForSession,
  requireIdentityConfirmation,
} from './identityConfirmation.js'
import type {
  ConfirmedOperation,
  IdentityConfirmationOptions,
} from './identityConfirmation.js'
import {
  decodeLoginChallenge,
  encodeLoginChallenge,
  LOGIN_CHALLENGE_COOKIE_NAME,
} from './loginChallenge.js'
import { isWeakerThanDefault } from './scryptOptions.js'
import {
  getPendingLogin,
  isSecondFactorRequired,
  PENDING_LOGIN_COOKIE_NAME,
  startSecondFactor,
} from './secondFactor.js'
import type { LoginMethod, SecondFactorOptions } from './secondFactor.js'
import {
  buildCookieAttributes,
  createAuthProviderCookieString,
  createCsrfToken,
  createExpiresAtDate,
  createLoginResponse,
  createSessionCookieString,
  DEFAULT_ALLOWED_USER_FIELDS,
  sanitizeUser,
} from './session.js'
import type { DbAuthCookieConfig } from './session.js'
import type { DbAuthSessions } from './sessions.js'
import {
  decryptSession,
  extractCookie,
  extractHashingOptions,
  generateCookieName,
  getDbAuthResponseBuilder,
  getSession,
  hashPassword,
  hashToken,
  legacyHashPassword,
} from './shared.js'
import {
  decodeSignupChallenge,
  encodeSignupChallenge,
  SIGNUP_CHALLENGE_COOKIE_NAME,
} from './signupChallenge.js'

// How long a login can take, in milliseconds, when it's started for the browser's
// autofill. It starts when the page loads, and then waits for the user to pick a
// passkey, so it needs more time than a login that opens a prompt right away
const AUTOFILL_TIMEOUT = 10 * 60 * 1000

// Tells the challenge of a registration apart from the one of a confirmation. Both
// are saved in the same field
const REGISTRATION_CHALLENGE_PREFIX = 'register:'

interface SignupFlowOptions<TUserAttributes = Record<string, unknown>> {
  /**
   * Allow users to sign up. Defaults to true.
   * Needs to be explicitly set to false to disable the flow
   */
  enabled?: boolean
  /**
   * Only used together with `emailLink`. Users then have to use a link to sign up,
   * which shows that the address is theirs. Set this to `true` to also let them
   * sign up without a link. That reveals who has an account, because users are
   * told if the username is taken. Defaults to `false`
   */
  allowUnconfirmedEmail?: boolean
  /**
   * Called before dbAuth checks if the username is taken. Throw an error to stop
   * the signup, for example when there have been too many attempts. `signUp()`
   * returns the message.
   *
   * A signup with a passkey checks the username twice, and calls this both times
   */
  beforeLookup?: (params: { username: string }) => void | Promise<void>
  /**
   * Whatever you want to happen to your data on new user signup. Redwood will
   * check for duplicate usernames before calling this handler. At a minimum
   * you need to save the `username`, `hashedPassword` and `salt` to your
   * user table. `userAttributes` contains any additional object members that
   * were included in the object given to the `signUp()` function you got
   * from `useAuth()`
   *
   * For a user who signs up with a passkey, `hashedPassword` is an empty string,
   * and you also have to save `passkey`. It's `undefined` for everyone else
   */
  handler: (signupHandlerOptions: SignupHandlerOptions<TUserAttributes>) => any

  /**
   * Validate the user-supplied password with whatever logic you want. Return
   * `true` if valid, throw `PasswordValidationError` if not. Can be async.
   */
  passwordValidation?: (password: string) => boolean | Promise<boolean>

  /**
   * Object containing error strings
   */
  errors?: {
    fieldMissing?: string
    usernameTaken?: string
    flowNotEnabled?: string
  }

  /**
   * Allows the user to define if the UserCheck for their selected db provider should use case insensitive
   */
  usernameMatch?: string
}

interface ForgotPasswordFlowOptions<TUser = UserType> {
  /**
   * Allow users to request a new password via a call to forgotPassword. Defaults to true.
   * Needs to be explicitly set to false to disable the flow
   */
  enabled?: boolean
  /**
   * Called before dbAuth looks for the user. Throw an error to stop the request,
   * for example when there have been too many attempts. `forgotPassword()` returns
   * the message
   */
  beforeLookup?: (params: { username: string }) => void | Promise<void>
  /**
   * Send the user a link with the token. Only called if the user exists. To not
   * reveal that, what it returns isn't sent to the browser, and errors are only
   * logged on the server
   */
  handler: (user: TUser, token: string) => unknown
  errors?: {
    usernameRequired?: string
    flowNotEnabled?: string
  }
  expires: number
}

/** What `login.handler()` gets to know about the login */
export interface LoginHandlerInfo {
  /**
   * `true` if the user logs in with an email link to the address in
   * `authFields.username`, which shows that the address is theirs
   */
  emailConfirmed: boolean
}

interface EmailOwner<TUser = UserType> {
  user: TUser
  email: string
}

interface EmailLinkFlowOptions<TUser = UserType> {
  /**
   * Let users log in, and sign up, with a link that they get by email. Defaults to
   * true. Needs to be explicitly set to false to disable the flow
   */
  enabled?: boolean
  /**
   * Called before a link is created. Throw an error to stop it, for example when
   * there have been too many attempts. `sendEmailLink()` returns the message
   */
  beforeSend?: (params: { email: string }) => void | Promise<void>
  /**
   * Lets users log in with a link to another address than the one in
   * `authFields.username`, like a backup address. Called with an address that no
   * user has as their username, in lower case. Return the user it belongs to, and
   * the address as it's saved.
   *
   * Only return addresses that the user has shown are theirs. Whoever gets the
   * email can log in
   */
  findUser?: (params: {
    email: string
  }) => EmailOwner<TUser> | null | Promise<EmailOwner<TUser> | null>
  /**
   * Send the email. This is called for all addresses, also those that don't have
   * an account, because using the link creates one. `token` is `undefined` if the
   * address doesn't have an account and signup is turned off.
   *
   * `sendEmailLink()` returns the message of errors that are thrown here. Don't
   * throw just because `token` is `undefined`. That would reveal who has an
   * account
   */
  handler: (params: { email: string; token: string | undefined }) => unknown
  /** How long a link can be used, in seconds */
  expires: number
}

interface LoginFlowOptions<TUser = UserType> {
  /**
   * Called before dbAuth looks for the user. Throw an error to stop the login, for
   * example when there have been too many attempts. `logIn()` returns the message.
   *
   * Called for both username/password logins and passkey logins. `username` is
   * `undefined` for passkey logins, because the passkey tells who the user is.
   *
   * Not called for logins with an email link. Limit those with
   * `emailLink.beforeSend()`
   */
  beforeLookup?: (params: { username?: string }) => void | Promise<void>
  /**
   * Anything you want to happen before logging the user in. This can include
   * throwing an error to prevent login. If you do want to allow login, this
   * function must return an object representing the user you want to be logged
   * in, containing at least an `id` field (whatever named field was provided
   * for `authFields.id`). For example: `return { id: user.id }`
   *
   * Called for logins with a password, a passkey or an email link. Pass the same
   * function to `OAuthHandler` to also have it called for OAuth logins.
   */
  handler: (user: TUser, info: LoginHandlerInfo) => any
  /**
   * Object containing error strings
   */
  errors?: {
    usernameOrPasswordMissing?: string
    /**
     * Used both when the username doesn't exist and when the password is wrong, to
     * not reveal which usernames exist
     */
    invalidCredentials?: string
  }
  /**
   * How long a user will remain logged in, in seconds
   */
  expires: number
  /**
   * Makes users enter a code before they are logged in. Used for all the ways to
   * log in
   */
  secondFactor?: SecondFactorOptions<TUser>

  /**
   * Allows the user to define if the UserCheck for their selected db provider should use case insensitive
   */
  usernameMatch?: string
}

interface ResetPasswordFlowOptions<TUser = UserType> {
  /**
   * Allow users to reset their password via a code from a call to forgotPassword. Defaults to true.
   * Needs to be explicitly set to false to disable the flow
   */
  enabled?: boolean
  handler: (user: TUser) => boolean | Promise<boolean>
  allowReusedPassword: boolean
  errors?: {
    resetTokenExpired?: string
    resetTokenInvalid?: string
    resetTokenRequired?: string
    reusedPassword?: string
    flowNotEnabled?: string
  }
}

interface ChangePasswordFlowOptions<TUser = UserType> {
  /**
   * Allow logged in users to change their password by providing their current
   * one. Defaults to true.
   * Needs to be explicitly set to false to disable the flow
   */
  enabled?: boolean
  /**
   * Invoked after the new password has been saved. This is where you can
   * notify the user that their password was changed. Returning anything
   * truthy keeps the user logged in. Returning anything falsy logs them out.
   */
  handler: (user: TUser) => boolean | Promise<boolean>
  /**
   * If `false` (the default) the new password MUST be different from the
   * current one
   */
  allowReusedPassword?: boolean
  errors?: {
    currentPasswordRequired?: string
    newPasswordRequired?: string
    incorrectCurrentPassword?: string
    passwordNotSet?: string
    reusedPassword?: string
    flowNotEnabled?: string
  }
}

interface PasskeyFlowOptions<TUser = UserType> {
  enabled: boolean
  name: string
  domain: string
  origin: string
  timeout?: number
  type: 'any' | 'platform' | 'cross-platform'
  credentialFields: {
    id: string
    userId: string
    publicKey: string
    transports: string
    counter: string
    /**
     * Holds the passkey's AAGUID, which identifies the password manager or type
     * of security key that it's in. Optional, and not saved without this
     */
    aaguid?: string
    /**
     * Holds the name that the user has given the passkey. Optional, and users
     * can't name their passkeys without this
     */
    name?: string
  }
  /**
   * Fields of your credential model that logged in users get when they list their
   * own passkeys, in addition to `id` and `transports`. These are the names in
   * your database, for example `['createdAt']`
   */
  allowedCredentialFields?: string[]
  /**
   * Users who don't have a password can't delete their last passkey, because then
   * they couldn't log in. Return `true` for users who can log in some other way
   * that `DbAuthHandler` doesn't know about, like OAuth, to let them delete it
   */
  hasOtherLoginMethod?: (user: TUser) => boolean | Promise<boolean>
}

export type UserType = Record<string | number, any>

export type DbAuthResponse = Promise<{
  headers: {
    [x: string]: string | string[]
  }
  body?: string | undefined
  statusCode: number
}>

type AuthMethodOutput = [
  string | Record<string, any> | boolean | undefined, // body
  Headers?,
  { statusCode: number }?,
]

export interface DbAuthHandlerOptions<
  TUser = UserType,
  TUserAttributes = Record<string, unknown>,
  TDb extends object = Record<string, unknown>,
> {
  /**
   * Provide prisma db client
   *
   * Typed generically so that `authModelAccessor` and `credentialModelAccessor`
   * below are constrained to the model names that actually exist in the user's
   * schema, without importing @prisma/client. A real PrismaClient instance
   * always satisfies `Record<string, unknown>`.
   */
  db: TDb
  /**
   * The name of the property you'd call on `db` to access your user table.
   * ie. if your Prisma model is named `User` this value would be `user`, as in `db.user`
   */
  authModelAccessor: keyof TDb
  /**
   * The name of the property you'd call on `db` to access your user credentials table.
   * ie. if your Prisma model is named `UserCredential` this value would be `userCredential`, as in `db.userCredential`
   */
  credentialModelAccessor?: keyof TDb
  /**
   * The fields that are allowed to be returned from the user table when
   * invoking handlers that return a user object (like forgotPassword and signup)
   * Defaults to `id` and `email` if not set at all.
   */
  allowedUserFields?: string[]
  /**
   *  A map of what dbAuth calls a field to what your database calls it.
   * `id` is whatever column you use to uniquely identify a user (probably
   * something like `id` or `userId` or even `email`)
   */
  authFields: {
    id: string
    username: string
    hashedPassword: string
    salt: string
    resetToken: string
    resetTokenExpiresAt: string
    challenge?: string
    /**
     * An optional string field that holds what passkeys identify the user with,
     * base64url encoded. It's saved for users who sign up with a passkey, which
     * is only possible when this is set. Passkeys identify other users with
     * their id
     */
    userHandle?: string
  }
  /**
   * Object containing change password options
   */
  changePassword: ChangePasswordFlowOptions<TUser> | { enabled: false }
  /**
   * Object containing cookie config options
   */
  cookie?: DbAuthCookieConfig
  /**
   * Lets users log in and sign up with a link that they get by email.
   * `authFields.username` has to be the email address
   */
  emailLink?: EmailLinkFlowOptions<TUser> | { enabled: false }
  /**
   * The name of the property you'd call on `db` to access the model that holds
   * the email links. If your Prisma model is named `EmailLink` it's `emailLink`,
   * as in `db.emailLink`. Required together with `emailLink`
   */
  emailLinkModelAccessor?: keyof TDb
  /**
   * Object containing forgot password options
   */
  forgotPassword: ForgotPasswordFlowOptions<TUser> | { enabled: false }
  /**
   * How logged in users confirm who they are before they add or delete a passkey.
   * By default they have to do it every time
   */
  identityConfirmation?: IdentityConfirmationOptions<TUser>
  /**
   * Object containing login options
   */
  login: LoginFlowOptions<TUser>
  /**
   * Set `enabled` to `false` to turn off everything that uses a password: login,
   * signup with a password, forgot, reset and change password, and confirming who
   * you are with a password. Passkeys and OAuth still work. Defaults to `true`.
   *
   * Pass the same object to `OAuthHandler`
   */
  passwords?: { enabled?: boolean }
  /**
   * Object containing reset password options
   */
  resetPassword: ResetPasswordFlowOptions<TUser> | { enabled: false }
  /**
   * The return value of `createSessions()`. Saves the sessions in the database,
   * which makes it possible to end them. Without this, a session cookie is valid
   * until the browser deletes it, also after the user has logged out or changed
   * their password
   */
  sessions?: DbAuthSessions
  /**
   * Object containing login options
   */
  signup: SignupFlowOptions<TUserAttributes> | { enabled: false }

  /**
   * Object containing passkey options
   */
  passkeys?: PasskeyFlowOptions<TUser> | { enabled: false }

  /**
   * CORS settings, same as in createGraphqlHandler
   */
  cors?: CorsConfig

  /**
   * Extra origins that are trusted for state-changing (non-GET) requests,
   * on top of the request's own host and any origins already listed in
   * `cors.origin`.
   *
   * Needed when the web side and API are on different origins and
   * `cors.origin` isn't set to those origins, or when `cors.origin` is set
   * to `true` -- reflecting any request origin is never treated as trust,
   * so that combination requires listing trusted origins here explicitly.
   */
  trustedOrigins?: string | string[]
}

/**
 * The options for an app that doesn't use passwords. The ones that are only about
 * passwords can be left out
 */
export interface DbAuthHandlerOptionsWithoutPasswords<
  TUser = UserType,
  TUserAttributes = Record<string, unknown>,
  TDb extends object = Record<string, unknown>,
> extends Omit<
  DbAuthHandlerOptions<TUser, TUserAttributes, TDb>,
  'passwords' | 'forgotPassword' | 'resetPassword' | 'changePassword'
> {
  passwords: { enabled: false }
}

export interface SignupHandlerOptions<TUserAttributes> {
  username: string
  hashedPassword: string
  salt: string
  userAttributes?: TUserAttributes
  /**
   * `true` if the user signs up with an email link, which shows that the address in
   * `username` is theirs. `hashedPassword` is then an empty string if they didn't
   * choose a password
   */
  emailConfirmed: boolean
  /** Only set when the user signs up with a passkey */
  passkey?: SignupPasskey
}

/** What `signup.handler()` has to save for a user who signs up with a passkey */
export interface SignupPasskey {
  /** Save this in the user field that `authFields.userHandle` is the name of */
  userHandle: string
  /**
   * Save this as a credential that belongs to the user. The names are the ones in
   * the `UserCredential` model that `yarn cedar setup auth dbAuth --passkeys`
   * creates, also when `passkeys.credentialFields` has other names
   */
  credential: {
    id: string
    publicKey: Uint8Array<ArrayBuffer>
    transports: string
    counter: number
    /** Only set when `passkeys.credentialFields.aaguid` is */
    aaguid?: string
  }
}

export type AuthMethodNames =
  | 'changePassword'
  | 'confirmPassword'
  | 'emailLinkLogin'
  | 'forgotPassword'
  | 'getToken'
  | 'login'
  | 'logout'
  | 'passkeyAuthenticate'
  | 'passkeyAuthOptions'
  | 'passkeyConfirm'
  | 'passkeyConfirmOptions'
  | 'passkeyCredentials'
  | 'passkeyDeleteCredential'
  | 'passkeyRegOptions'
  | 'passkeyRegister'
  | 'passkeyRenameCredential'
  | 'passkeySignup'
  | 'passkeySignupOptions'
  | 'resetPassword'
  | 'secondFactorLogin'
  | 'sendEmailLink'
  | 'signup'
  | 'validateEmailLink'
  | 'validateResetToken'

// The methods that are refused when passwords are turned off. `signup` is only for
// signups with a password. `passkeySignup` is for the ones with a passkey
const PASSWORD_METHODS: AuthMethodNames[] = [
  'changePassword',
  'confirmPassword',
  'forgotPassword',
  'login',
  'resetPassword',
  'signup',
  'validateResetToken',
]

type Params = AuthenticationResponseJSON &
  RegistrationResponseJSON & {
    username?: string
    password?: string
    resetToken?: string
    currentPassword?: string
    newPassword?: string
    passkey?: RegistrationResponseJSON
    method: AuthMethodNames
    [key: string]: any
  }

type RegistrationInfo = NonNullable<
  VerifiedRegistrationResponse['registrationInfo']
>

type RegisteredCredential = RegistrationInfo['credential'] &
  Pick<RegistrationInfo, 'aaguid'>

type AuthenticationInfo = VerifiedAuthenticationResponse['authenticationInfo']

type DbAuthSession<T = unknown> = Record<string, T>
type CorsHeaders = Record<string, string>

export class DbAuthHandler<
  TUser extends UserType,
  TUserAttributes = Record<string, unknown>,
  TDb extends object = Record<string, unknown>,
> {
  event: Request | APIGatewayProxyEvent
  _normalizedRequest: PartialRequest<Params> | undefined
  httpMethod: string
  options: DbAuthHandlerOptions<TUser, TUserAttributes, TDb>
  cookie: string
  db: TDb
  dbAccessor: any
  dbCredentialAccessor: any
  allowedUserFields: string[]
  hasInvalidSession: boolean
  session: DbAuthSession | undefined
  sessionCsrfToken: string | undefined
  corsContext: CorsContext | undefined
  sessionExpiresDate: string
  encryptedSession: string | null = null
  createResponse: (
    response: {
      body?: string
      statusCode: number
      headers?: Headers
    },
    corsHeaders: CorsHeaders,
  ) => {
    headers: Record<string, string | string[]>
    body?: string | undefined
    statusCode: number
  }

  public get normalizedRequest() {
    if (!this._normalizedRequest) {
      // This is a dev time error, no need to throw a specialized error
      throw new Error(
        'dbAuthHandler has not been initialized. Either await ' +
          'dbAuthHandler.invoke() or call await dbAuth.init()',
      )
    }
    return this._normalizedRequest
  }

  // class constant: list of auth methods that are supported
  static get METHODS(): AuthMethodNames[] {
    return [
      'changePassword',
      'confirmPassword',
      'emailLinkLogin',
      'forgotPassword',
      'getToken',
      'login',
      'logout',
      'resetPassword',
      'secondFactorLogin',
      'sendEmailLink',
      'signup',
      'validateEmailLink',
      'validateResetToken',
      'passkeyRegOptions',
      'passkeyRegister',
      'passkeySignup',
      'passkeySignupOptions',
      'passkeyAuthOptions',
      'passkeyAuthenticate',
      'passkeyConfirm',
      'passkeyConfirmOptions',
      'passkeyCredentials',
      'passkeyDeleteCredential',
      'passkeyRenameCredential',
    ]
  }

  // class constant: maps the auth functions to their required HTTP verb for access
  static get VERBS() {
    return {
      changePassword: 'POST',
      confirmPassword: 'POST',
      emailLinkLogin: 'POST',
      forgotPassword: 'POST',
      getToken: 'GET',
      login: 'POST',
      logout: 'POST',
      resetPassword: 'POST',
      secondFactorLogin: 'POST',
      sendEmailLink: 'POST',
      signup: 'POST',
      validateEmailLink: 'POST',
      validateResetToken: 'POST',
      passkeyRegOptions: 'GET',
      passkeyRegister: 'POST',
      passkeySignup: 'POST',
      passkeySignupOptions: 'POST',
      passkeyAuthOptions: 'GET',
      passkeyAuthenticate: 'POST',
      passkeyConfirm: 'POST',
      passkeyConfirmOptions: 'GET',
      passkeyCredentials: 'GET',
      passkeyDeleteCredential: 'POST',
      passkeyRenameCredential: 'POST',
    }
  }

  // default to epoch when we want to expire
  static get PAST_EXPIRES_DATE() {
    return new Date('1970-01-01T00:00:00.000+00:00').toUTCString()
  }

  // generate a new token (standard UUID)
  static get CSRF_TOKEN() {
    return createCsrfToken()
  }

  static get AVAILABLE_WEBAUTHN_TRANSPORTS() {
    return ['usb', 'ble', 'nfc', 'internal']
  }

  /**
   * Returns the set-cookie header to mark the cookie as expired ("deletes" the session)
   *
   * The header keys are case insensitive, but Fastify prefers these to be lowercase.
   * Therefore, we want to ensure that the headers are always lowercase and unique
   * for compliance with HTTP/2.
   *
   * @see: https://www.rfc-editor.org/rfc/rfc7540#section-8.1.2
   */
  get _deleteSessionHeader(): Headers {
    const deleteHeaders = new Headers()

    deleteHeaders.append(
      'set-cookie',
      [
        `${generateCookieName(this.options.cookie?.name)}=`,
        ...this._cookieAttributes({ expires: 'now' }),
      ].join(';'),
    )

    deleteHeaders.append(
      'set-cookie',
      [`auth-provider=`, ...this._cookieAttributes({ expires: 'now' })].join(
        ';',
      ),
    )

    return deleteHeaders
  }

  constructor(
    event: APIGatewayProxyEvent | Request,
    _context: LambdaContext, // @TODO:
    options:
      | DbAuthHandlerOptions<TUser, TUserAttributes, TDb>
      | DbAuthHandlerOptionsWithoutPasswords<TUser, TUserAttributes, TDb>,
  ) {
    // The options that can be missing are only read by `PASSWORD_METHODS`, and
    // `invoke()` refuses those when passwords are turned off
    this.options = options as DbAuthHandlerOptions<TUser, TUserAttributes, TDb>
    this.event = event
    this.httpMethod = isFetchApiRequest(event) ? event.method : event.httpMethod

    this.cookie = extractCookie(event) || ''

    this.createResponse = getDbAuthResponseBuilder(event)

    this._validateOptions()

    this.db = this.options.db
    this.dbAccessor = this.db[this.options.authModelAccessor]
    this.dbCredentialAccessor = this.options.credentialModelAccessor
      ? this.db[this.options.credentialModelAccessor]
      : null
    this.hasInvalidSession = false
    this.allowedUserFields =
      this.options.allowedUserFields || DEFAULT_ALLOWED_USER_FIELDS

    this.sessionExpiresDate = createExpiresAtDate(this.options.login.expires)

    // Note that we handle these headers differently in functions/graphql.ts
    // because it's handled by graphql-yoga, so we map the cors config to yoga config
    // See packages/graphql-server/src/__tests__/mapRwCorsToYoga.test.ts
    if (options.cors) {
      this.corsContext = createCorsContext(options.cors)
    }

    try {
      this.encryptedSession = getSession(this.cookie, this.options.cookie?.name)

      const [session, csrfToken, sessionId] = decryptSession(
        this.encryptedSession,
      )
      this.sessionCsrfToken = csrfToken

      // `init()` sets the session when it has to be looked up in the database. A
      // session with an id can't be checked without `sessions`, so then the user
      // has to log in again
      if (!this.options.sessions && !sessionId) {
        this.session = session
      }
    } catch (e) {
      // if session can't be decrypted, keep track so we can log them out when
      // the auth method is called
      if (e instanceof DbAuthError.SessionDecryptionError) {
        this.hasInvalidSession = true
      } else {
        throw e
      }
    }
  }

  // Initialize the request object. This is async now, because body in Fetch Request
  // is parsed async. It also looks up the session in the database
  async init() {
    if (!this._normalizedRequest) {
      this._normalizedRequest = (await normalizeRequest(
        this.event,
      )) as PartialRequest<Params>

      // Logging out has to work also when the session can't be looked up
      if (
        this.options.sessions &&
        !this.hasInvalidSession &&
        (await this._getAuthMethod()) !== 'logout'
      ) {
        this.session =
          (await this.options.sessions.read(this.event)) ?? undefined
      }
    }
  }

  // Actual function that triggers everything else to happen: `login`, `signup`,
  // etc. is called from here, after some checks to make sure the request is good
  async invoke() {
    let corsHeaders = {}
    await this.init()
    if (this.corsContext) {
      corsHeaders = this.corsContext.getRequestHeaders(this.normalizedRequest)
      // Return CORS headers for OPTIONS requests
      if (this.corsContext.shouldHandleCors(this.normalizedRequest)) {
        return this.createResponse({ body: '', statusCode: 200 }, corsHeaders)
      }
    }

    // if there was a problem decryption the session, just return the logout
    // response immediately
    if (this.hasInvalidSession) {
      return this.createResponse(
        this._ok(...this._logoutResponse()),
        corsHeaders,
      )
    }

    try {
      const method = await this._getAuthMethod()

      // get the auth method the incoming request is trying to call
      if (!method) {
        return this.createResponse(this._notFound(), corsHeaders)
      }

      // make sure it's using the correct verb, GET vs POST
      if (this.httpMethod !== DbAuthHandler.VERBS[method]) {
        return this.createResponse(this._notFound(), corsHeaders)
      }

      // state-changing (non-GET) requests must come from a trusted Origin.
      // `SameSite` cookies alone don't protect apps that relax that
      // attribute, or bodies delivered via a content type that doesn't
      // trigger a CORS preflight
      if (
        requiresOriginValidation(this.httpMethod) &&
        !isRequestOriginTrusted(
          {
            method: this.httpMethod,
            headers: this.normalizedRequest.headers,
            host: this._requestHost(),
            protocol: this._requestProtocol(),
            proxied: isProxiedRequest(this.normalizedRequest.headers),
          },
          {
            trustedOrigins: this.options.trustedOrigins,
            corsOrigin: this.options.cors?.origin,
          },
        )
      ) {
        throw new DbAuthError.UntrustedOriginError()
      }

      if (!this._passwordsEnabled() && PASSWORD_METHODS.includes(method)) {
        throw new DbAuthError.FlowNotEnabledError('Passwords are not enabled')
      }

      // call whatever auth method was requested and return the body and headers
      const [body, headers, options = { statusCode: 200 }] =
        await this[method]()

      return this.createResponse(this._ok(body, headers, options), corsHeaders)
    } catch (e) {
      if (e instanceof DbAuthError.WrongVerbError) {
        return this.createResponse(this._notFound(), corsHeaders)
      }

      const message = (e instanceof Error && e.message) || String(e)
      const errorCode = DbAuthError.getErrorCode(e)
      const isForbidden =
        e instanceof DbAuthError.UntrustedOriginError ||
        e instanceof DbAuthError.IdentityNotConfirmedError

      const response = isForbidden
        ? this._forbidden(message, errorCode)
        : this._badRequest(message, errorCode)

      if (e instanceof DbAuthError.SecondFactorRequiredError) {
        response.headers.append('set-cookie', e.cookie)
      }

      return this.createResponse(response, corsHeaders)
    }
  }

  // best-effort host the request was sent to, used by origin validation to
  // allow same-origin requests through with no extra configuration. Prefers
  // `X-Forwarded-Host` over the connection-level host/URL -- see
  // `resolveRequestHost` for why that's safe behind a proxy
  _requestHost(): string | null {
    return resolveRequestHost(
      this.normalizedRequest.headers,
      isFetchApiRequest(this.event) ? this.event.url : undefined,
    )
  }

  // best-effort scheme the request arrived over, used alongside
  // `_requestHost` for origin validation. See `resolveRequestProtocol` for
  // when it can and can't be determined reliably
  _requestProtocol(): string | null {
    return resolveRequestProtocol(
      this.normalizedRequest.headers,
      isFetchApiRequest(this.event) ? this.event.url : undefined,
    )
  }

  async changePassword(): Promise<AuthMethodOutput> {
    // Read as the non-generic options shape, like the other flows do, because
    // the handler is called with a sanitized user rather than a full `TUser`.
    // The `{ enabled: false }` variant is handled by the check right below, and
    // so is a missing option, which only JavaScript apps can end up with
    const options = this.options.changePassword as
      ChangePasswordFlowOptions | undefined

    if (!options || options.enabled === false) {
      throw new DbAuthError.FlowNotEnabledError(
        options?.errors?.flowNotEnabled ||
          `Change password flow is not enabled`,
      )
    }

    const sessionUserId = this.session?.[this.options.authFields.id]

    if (!sessionUserId) {
      throw new DbAuthError.NotLoggedInError()
    }

    const { currentPassword, newPassword } =
      this.normalizedRequest.jsonBody || {}

    if (currentPassword == null || String(currentPassword).trim() === '') {
      throw new DbAuthError.PasswordRequiredError(
        options.errors?.currentPasswordRequired ||
          'Current password is required',
      )
    }

    if (newPassword == null || String(newPassword).trim() === '') {
      throw new DbAuthError.PasswordRequiredError(
        options.errors?.newPasswordRequired || 'New password is required',
      )
    }

    // check if the new password is valid using signup criteria
    await (this.options.signup as SignupFlowOptions).passwordValidation?.(
      newPassword,
    )

    let user

    try {
      user = await this.dbAccessor.findUnique({
        where: { [this.options.authFields.id]: sessionUserId },
      })
    } catch {
      throw new DbAuthError.GenericError()
    }

    if (!user) {
      throw new DbAuthError.UserNotFoundError()
    }

    // Accounts created through OAuth or with a passkey can exist without a password
    if (!user[this.options.authFields.hashedPassword]) {
      throw new DbAuthError.PasswordNotSetError(options.errors?.passwordNotSet)
    }

    if (!(await this._verifyPassword(user, currentPassword))) {
      throw new DbAuthError.IncorrectPasswordError(
        user[this.options.authFields.username],
        options.errors?.incorrectCurrentPassword ||
          'Current password is incorrect',
      )
    }

    if (
      !options.allowReusedPassword &&
      (await this._passwordMatches(user, newPassword))
    ) {
      throw new DbAuthError.ReusedPasswordError(options.errors?.reusedPassword)
    }

    const [hashedPassword, salt] = await hashPassword(newPassword)

    // A reset token that is still outstanding would let whoever holds it
    // replace the password that was just chosen, so it is cleared here too
    const data = {
      [this.options.authFields.hashedPassword]: hashedPassword,
      [this.options.authFields.salt]: salt,
      [this.options.authFields.resetToken]: null,
      [this.options.authFields.resetTokenExpiresAt]: null,
    }

    // Only replaces the password that was checked above. It can have been reset
    // since then, and then the current password is no longer the correct one
    let passwordWasCurrent: boolean

    try {
      const { count } = await this.dbAccessor.updateMany({
        where: {
          [this.options.authFields.id]: user[this.options.authFields.id],
          [this.options.authFields.hashedPassword]:
            user[this.options.authFields.hashedPassword],
        },
        data,
      })
      passwordWasCurrent = count > 0
    } catch {
      throw new DbAuthError.GenericError()
    }

    if (!passwordWasCurrent) {
      throw new DbAuthError.IncorrectPasswordError(
        user[this.options.authFields.username],
        options.errors?.incorrectCurrentPassword ||
          'Current password is incorrect',
      )
    }

    user = { ...user, ...data }

    // Someone who knows the old password can be logged in somewhere else. This also
    // ends the session in this browser, which gets a new one below. `endOthers()`
    // wouldn't end anything if the session in this browser has just been ended
    await this.options.sessions?.endAll(user[this.options.authFields.id])

    // call the user-defined handler so they can decide what to do with this user
    const response = await options.handler(this._sanitizeUser(user))

    // returning anything truthy from the handler keeps the user logged in, with
    // a freshly issued session cookie
    if (response) {
      return this._passwordLoginResponse(user, user, newPassword)
    } else {
      return [JSON.stringify({}), await this._endSession()]
    }
  }

  async forgotPassword(): Promise<AuthMethodOutput> {
    const { enabled = true } = this.options.forgotPassword

    if (!enabled) {
      throw new DbAuthError.FlowNotEnabledError(
        (this.options.forgotPassword as ForgotPasswordFlowOptions)?.errors
          ?.flowNotEnabled || `Forgot password flow is not enabled`,
      )
    }

    const { username } = this.normalizedRequest.jsonBody || {}
    // was the username sent in at all?
    if (typeof username !== 'string' || username.trim() === '') {
      throw new DbAuthError.UsernameRequiredError(
        (this.options.forgotPassword as ForgotPasswordFlowOptions)?.errors
          ?.usernameRequired || `Username is required`,
      )
    }

    await (
      this.options.forgotPassword as ForgotPasswordFlowOptions
    ).beforeLookup?.({ username })

    let user

    try {
      user = await this.dbAccessor.findUnique({
        where: { [this.options.authFields.username]: username },
      })
    } catch {
      throw new DbAuthError.GenericError()
    }

    if (user) {
      // An error here would reveal that the user exists
      try {
        await this._sendResetToken(user)
      } catch (e) {
        console.error('dbAuth could not send a password reset link', e)
      }
    }

    // The same response whether the user exists or not. The web side parses the
    // body as JSON, so it can't be empty
    return [JSON.stringify({}), await this._endSession()]
  }

  // Saves a new reset token for the user, and lets the app send it to them
  async _sendResetToken(user: Record<string, any>) {
    const { id, resetToken, resetTokenExpiresAt } = this.options.authFields
    const { expires, handler } = this.options
      .forgotPassword as ForgotPasswordFlowOptions

    const tokenExpires = new Date()
    tokenExpires.setSeconds(tokenExpires.getSeconds() + expires)

    // generate a token
    let token = md5(uuidv4())
    const buffer = Buffer.from(token)
    token = buffer.toString('base64').replace('=', '').substring(0, 16)

    const updatedUser = await this.dbAccessor.update({
      where: { [id]: user[id] },
      data: {
        // Store the token hash in the database so we can verify it later
        [resetToken]: hashToken(token),
        [resetTokenExpiresAt]: tokenExpires,
      },
    })

    await handler(this._sanitizeUser(updatedUser), token)
  }

  async getToken(): Promise<AuthMethodOutput> {
    try {
      const user = await this._getCurrentUser()

      return [user[this.options.authFields.id], new Headers()]
    } catch (e) {
      if (e instanceof DbAuthError.NotLoggedInError) {
        return this._logoutResponse()
      } else {
        return this._logoutResponse({
          error: e instanceof Error ? e.message : String(e),
        })
      }
    }
  }

  async login(): Promise<AuthMethodOutput> {
    const { username, password } = this.normalizedRequest.jsonBody || {}
    const dbUser = await this._verifyUser(username, password)
    const handlerUser = await this._approveLogin(dbUser, 'password')

    return this._passwordLoginResponse(
      handlerUser,
      dbUser,
      // `_verifyUser()` throws if it isn't a string
      password as string,
    )
  }

  // Lets the app stop a login before the user is looked up. Passkey logins don't
  // have a username
  async _callLoginBeforeLookup(username?: string) {
    try {
      await this.options.login.beforeLookup?.({ username })
    } catch (e) {
      throw new DbAuthError.LoginRejectedError(
        e instanceof Error ? e.message : String(e),
      )
    }
  }

  // Returns the user to log in, when they have shown who they are with
  // `loginMethod`. Throws if they should be kept out, or have to enter a code first.
  // Everything that logs in an existing user has to go through here
  async _approveLogin(
    user: Record<string, any>,
    loginMethod: LoginMethod,
    emailConfirmed = false,
  ) {
    const cookie = await startSecondFactor({
      user,
      loginMethod,
      emailConfirmed,
      secondFactor: (this.options.login as LoginFlowOptions).secondFactor,
      authFields: this.options.authFields,
      cookie: this.options.cookie,
    })

    if (cookie) {
      throw new DbAuthError.SecondFactorRequiredError(cookie)
    }

    return this._callLoginHandler(user, { emailConfirmed })
  }

  // Finishes a login that needs a code
  async secondFactorLogin(): Promise<AuthMethodOutput> {
    const { authFields, cookie } = this.options
    const { secondFactor } = this.options.login as LoginFlowOptions

    if (!secondFactor) {
      throw new DbAuthError.FlowNotEnabledError(
        'Two-factor login is not enabled',
      )
    }

    const pendingLogin = getPendingLogin(this.cookie, authFields)
    const findUser = (): Promise<Record<string, any> | null> => {
      return this.dbAccessor.findFirst({
        where: { [authFields.id]: pendingLogin?.userId },
      })
    }
    const user = pendingLogin && (await findUser())

    if (!user || !pendingLogin.isFor(user)) {
      throw new DbAuthError.SecondFactorExpiredError()
    }

    if (!(await this._isSecondFactorCorrect(secondFactor, user))) {
      throw new DbAuthError.SecondFactorInvalidError()
    }

    const { loginMethod, emailConfirmed } = pendingLogin
    const handlerUser = await this._callLoginHandler(user, { emailConfirmed })
    const [body, headers, options] = await this._loginResponseIf(
      handlerUser,
      async () => pendingLogin.isFor((await findUser()) ?? {}),
      new DbAuthError.SecondFactorExpiredError(),
    )

    headers.append(
      'set-cookie',
      clearChallengeCookie(PENDING_LOGIN_COOKIE_NAME, cookie),
    )

    if (loginMethod === 'emailLink') {
      this._confirmIdentity(headers)
    }

    return [body, headers, options]
  }

  async _isSecondFactorCorrect(
    secondFactor: SecondFactorOptions,
    user: Record<string, any>,
  ) {
    const { secondFactorCode: code } = this.normalizedRequest.jsonBody || {}

    if (typeof code !== 'string' || code.trim() === '') {
      return false
    }

    try {
      return (await secondFactor.verify({ user, code })) === true
    } catch (e) {
      throw new DbAuthError.LoginRejectedError(
        e instanceof Error ? e.message : String(e),
      )
    }
  }

  // Lets the app decide if a user that has proven who they are can log in.
  // Returns the user to log in, and throws if they should be kept out
  async _callLoginHandler(
    user: Record<string, any>,
    info: LoginHandlerInfo,
  ): Promise<Record<string, any>> {
    const { handler } = this.options.login as LoginFlowOptions

    let handlerUser: Awaited<ReturnType<typeof handler>>

    try {
      handlerUser = await handler(user, info)
    } catch (e) {
      throw new DbAuthError.LoginRejectedError(
        e instanceof Error ? e.message : String(e),
      )
    }

    if (handlerUser?.[this.options.authFields.id] == null) {
      throw new DbAuthError.NoUserIdError()
    }

    return handlerUser
  }

  async logout(): Promise<AuthMethodOutput> {
    return ['', await this._endSession()]
  }

  async resetPassword(): Promise<AuthMethodOutput> {
    const { enabled = true } = this.options.resetPassword
    if (!enabled) {
      throw new DbAuthError.FlowNotEnabledError(
        (this.options.resetPassword as ResetPasswordFlowOptions)?.errors
          ?.flowNotEnabled || `Reset password flow is not enabled`,
      )
    }

    const { password, resetToken } = this.normalizedRequest.jsonBody || {}

    // is the resetToken present?
    if (resetToken == null || String(resetToken).trim() === '') {
      throw new DbAuthError.ResetTokenRequiredError(
        (this.options.resetPassword as ResetPasswordFlowOptions)?.errors
          ?.resetTokenRequired,
      )
    }

    // is password present?
    if (password == null || String(password).trim() === '') {
      throw new DbAuthError.PasswordRequiredError()
    }

    // check if password is valid using signup criteria
    await (this.options.signup as SignupFlowOptions).passwordValidation?.(
      password,
    )

    let user = await this._findUserByToken(resetToken)

    if (
      !(this.options.resetPassword as ResetPasswordFlowOptions)
        .allowReusedPassword &&
      (await this._passwordMatches(user, password))
    ) {
      throw new DbAuthError.ReusedPasswordError(
        (this.options.resetPassword as ResetPasswordFlowOptions)?.errors
          ?.reusedPassword,
      )
    }

    // Users created through OAuth can exist without a password and salt.
    // `hashPassword` generates a salt when it's `undefined`
    const [hashedPassword, salt] = await hashPassword(password, {
      salt: user[this.options.authFields.salt] ?? undefined,
    })

    const data = {
      [this.options.authFields.hashedPassword]: hashedPassword,
      [this.options.authFields.salt]: salt,
      [this.options.authFields.resetToken]: null,
      [this.options.authFields.resetTokenExpiresAt]: null,
    }

    // if we got here then we can update the password in the database
    const tokenWasCurrent = await this._updateUserWithResetToken(user, data)

    // Another request has used, replaced or cleared the token since it was read
    if (!tokenWasCurrent) {
      throw new DbAuthError.ResetTokenInvalidError(
        (this.options.resetPassword as ResetPasswordFlowOptions)?.errors
          ?.resetTokenInvalid,
      )
    }

    user = { ...user, ...data }

    // The user might have reset the password to get rid of someone who is logged
    // in to their account
    await this.options.sessions?.endAll(user[this.options.authFields.id])

    // call the user-defined handler so they can decide what to do with this user
    const response = await (
      this.options.resetPassword as ResetPasswordFlowOptions
    ).handler(this._sanitizeUser(user))

    const needsCode = await isSecondFactorRequired(
      (this.options.login as LoginFlowOptions).secondFactor,
      { user, loginMethod: 'password' },
    )

    // Returning the user from the handler means to log them in automatically. Users
    // who need a code have to log in with their new password instead
    if (response && !needsCode) {
      return this._passwordLoginResponse(user, user, password)
    } else {
      return [JSON.stringify({}), await this._endSession()]
    }
  }

  async signup(): Promise<AuthMethodOutput> {
    this._requireSignupWithoutLink()

    const { username, password } = this.normalizedRequest.jsonBody || {}

    // `passwordValidation` is only called when there is a password to check
    if (
      this._validateField('username', username) &&
      this._validateField('password', password)
    ) {
      await (this.options.signup as SignupFlowOptions).passwordValidation?.(
        password,
      )
    }

    return this._signupResponse(await this._createUser())
  }

  // Throws if users can't sign up
  _requireSignup() {
    const { enabled = true } = this.options.signup

    if (!enabled) {
      throw new DbAuthError.FlowNotEnabledError(
        (this.options.signup as SignupFlowOptions)?.errors?.flowNotEnabled ||
          `Signup flow is not enabled`,
      )
    }
  }

  // Throws if users can't sign up, or if they need an email link to do it
  _requireSignupWithoutLink() {
    this._requireSignup()

    if (
      this._emailLinksEnabled() &&
      !(this.options.signup as SignupFlowOptions).allowUnconfirmedEmail
    ) {
      throw new DbAuthError.UnconfirmedEmailError()
    }
  }

  // Takes what `signup.handler()` returned
  _signupResponse(
    userOrMessage: any,
  ): AuthMethodOutput | Promise<AuthMethodOutput> {
    // at this point `user` is either an actual user, in which case log the
    // user in automatically, or it's a string, which is a message to show
    // the user (something like "please verify your email")
    if (typeof userOrMessage === 'object') {
      const user = userOrMessage
      return this._loginResponse(user, 201)
    } else {
      const message = userOrMessage
      return [JSON.stringify({ message }), new Headers(), { statusCode: 201 }]
    }
  }

  // Sends a link that logs the user in, or signs them up. The response is the same
  // whether or not there is an account
  async sendEmailLink(): Promise<AuthMethodOutput> {
    const model = this._emailLinkModel()
    // `_emailLinkModel()` has checked that email links are enabled
    const { beforeSend, expires, handler } = this.options
      .emailLink as EmailLinkFlowOptions

    const { email: typedEmail } = this.normalizedRequest.jsonBody || {}

    if (!isEmailAddress(typedEmail)) {
      throw new DbAuthError.InvalidEmailAddressError()
    }

    await beforeSend?.({ email: typedEmail })

    const owner = await this._findEmailOwner(typedEmail)
    // `Ada@example.com` and `ada@example.com` get links for the same account, and
    // share the limit for how many links there can be
    const email = owner?.email ?? lowerCaseEmail(typedEmail)

    const token = await createEmailLink(model, { email, expires })
    const canUseLink = this.options.signup.enabled !== false || Boolean(owner)

    try {
      await handler({ email, token: canUseLink ? token : undefined })
    } catch (e) {
      // Links that were never sent shouldn't count towards the limit
      await deleteEmailLink(model, token)
      throw e
    }

    return [JSON.stringify({}), new Headers()]
  }

  // Tells who a link is for, without using it up. Email scanners open links, so
  // the page that a link goes to can't log the user in before they click a button
  async validateEmailLink(): Promise<AuthMethodOutput> {
    const { email } = await findEmailLink(
      this._emailLinkModel(),
      this.normalizedRequest.jsonBody?.emailLinkToken,
    )
    const owner = await this._findEmailOwner(email)

    return [JSON.stringify({ email, isNewUser: !owner }), new Headers()]
  }

  // Uses up the link and logs the user in. Creates them first if they don't have
  // an account
  async emailLinkLogin(): Promise<AuthMethodOutput> {
    const model = this._emailLinkModel()
    const {
      method: _method,
      emailLinkToken,
      // The link decides who the user is
      username: _username,
      password,
      ...userAttributes
    } = this.normalizedRequest.jsonBody || {}

    const link = await findEmailLink(model, emailLinkToken)
    const owner = await this._findEmailOwner(link.email)

    // Done before the link is used up, so that a user who chooses a password that
    // isn't accepted can try again
    const newUser = owner
      ? undefined
      : await this._newEmailLinkUser(link.email, password)

    await consumeEmailLink(model, link)
    await model.deleteMany({ where: { email: link.email } })

    let response: AuthMethodOutput

    if (newUser) {
      let userOrMessage

      try {
        userOrMessage = await (
          this.options.signup as SignupFlowOptions
        ).handler({ ...newUser, userAttributes, emailConfirmed: true })
      } catch (e) {
        // Lets the user correct what they entered, and try again with the same
        // link
        await model.create({ data: link })
        throw e
      }

      response = await this._signupResponse(userOrMessage)
    } else {
      // There's always an owner when there's no new user
      const { user, isUsername } = owner as NonNullable<typeof owner>

      response = await this._loginResponse(
        await this._approveLogin(user, 'emailLink', isUsername),
      )
    }

    const [body, headers = new Headers(), options] = response

    // The user has just shown that the address is theirs. On a new device that can
    // be the only way they have to confirm who they are
    this._confirmIdentity(headers)

    return [body, headers, options]
  }

  // Makes a login count as confirming who the user is. `headers` are the ones that
  // log them in
  _confirmIdentity(headers: Headers) {
    const encryptedSession = this._sessionFromHeaders(headers)

    // `signup.handler()` can return a message instead of a user to log in
    if (encryptedSession) {
      headers.append(
        'set-cookie',
        createIdentityConfirmationCookieForSession({
          encryptedSession,
          cookie: this.options.cookie,
          identityConfirmation: this.options.identityConfirmation,
        }),
      )
    }
  }

  _emailLinksEnabled() {
    return !!this.options.emailLink && this.options.emailLink.enabled !== false
  }

  // Throws if email links are turned off
  _emailLinkModel() {
    if (!this._emailLinksEnabled()) {
      throw new DbAuthError.FlowNotEnabledError('Email links are not enabled')
    }

    // `keyof TDb` is all that's known about the models. `_validateOptions()` has
    // checked that this one exists, and the documentation tells which fields it
    // has to have
    return this.db[
      this.options.emailLinkModelAccessor as keyof TDb
    ] as EmailLinkModel
  }

  // `isUsername` is `false` for another address than the one the user has as their
  // username
  async _findEmailOwner(email: string) {
    // Not all databases ignore case. New users get their address in lower case, so
    // that finds the ones who type it differently when they log in
    for (const username of new Set([email, lowerCaseEmail(email)])) {
      const user = await this.dbAccessor.findFirst({
        where: this._getUserMatchCriteriaOptions(
          username,
          this.options.login.usernameMatch,
        ),
      })

      const savedEmail = user?.[this.options.authFields.username]

      if (isSameEmailAddress(savedEmail, email)) {
        return { user, email: savedEmail, isUsername: true }
      }
    }

    const { findUser } = this.options.emailLink as EmailLinkFlowOptions
    const owner = await findUser?.({ email: lowerCaseEmail(email) })

    // The app's database can find an address that only looks the same
    return owner && isSameEmailAddress(owner.email, email)
      ? { ...owner, isUsername: false }
      : null
  }

  // Returns what `signup.handler()` needs. Throws if the user can't sign up
  async _newEmailLinkUser(email: string, password: unknown) {
    this._requireSignup()

    // Users don't have to choose a password
    if (password === undefined) {
      return {
        username: await this._validateNewUsername(email),
        // No password matches the empty hash. The user can still set a password
        // with the forgot password flow, which uses the salt
        hashedPassword: '',
        salt: crypto.randomBytes(32).toString('hex'),
      }
    }

    if (!this._passwordsEnabled()) {
      throw new DbAuthError.FlowNotEnabledError('Passwords are not enabled')
    }

    // This throws if it isn't a string. The fallback is only for the type
    const newPassword = this._validateField('password', password)
      ? password
      : ''

    await (this.options.signup as SignupFlowOptions).passwordValidation?.(
      newPassword,
    )

    const username = await this._validateNewUsername(email)
    const [hashedPassword, salt] = await hashPassword(newPassword)

    return { username, hashedPassword, salt }
  }

  // Returns the value of the session cookie in the response, or `null` if it
  // doesn't log anyone in
  _sessionFromHeaders(headers: Headers) {
    const setCookies = headers.getSetCookie()

    return (
      setCookies
        .map((setCookie) => getSession(setCookie, this.options.cookie?.name))
        .find(Boolean) ?? null
    )
  }

  async validateResetToken(): Promise<AuthMethodOutput> {
    const { resetToken } = this.normalizedRequest.jsonBody || {}
    // is token present at all?
    if (!resetToken || String(resetToken).trim() === '') {
      throw new DbAuthError.ResetTokenRequiredError(
        (this.options.resetPassword as ResetPasswordFlowOptions)?.errors
          ?.resetTokenRequired,
      )
    }

    const user = await this._findUserByToken(resetToken)

    return [JSON.stringify(this._sanitizeUser(user)), await this._endSession()]
  }

  // Completes a login that was started by `passkeyAuthOptions`. The credential
  // decides who the user is
  async passkeyAuthenticate(): Promise<AuthMethodOutput> {
    if (!this.options.passkeys?.enabled) {
      throw new DbAuthError.FlowNotEnabledError('Passkeys are not enabled')
    }

    // Sent whether it works or fails, so that the browser starts every attempt
    // with a new challenge. The server doesn't keep track of used challenges, so
    // a copy of the cookie can be replayed, together with the assertion that was
    // made for it, until the challenge expires. Only a credential with a
    // signature counter is protected from that, and synced passkeys usually
    // don't have one
    const clearChallengeCookie = this._httpOnlyCookie(
      LOGIN_CHALLENGE_COOKIE_NAME,
      '',
      'now',
    )

    try {
      const expectedChallenge = decodeLoginChallenge(
        getSession(this.cookie, LOGIN_CHALLENGE_COOKIE_NAME),
      )

      if (!expectedChallenge) {
        throw new DbAuthError.PasskeyError(
          'The passkey login has expired, please try again',
        )
      }

      await this._callLoginBeforeLookup()

      const { credential, user } = await this._findAssertionOwner()

      const authenticationInfo = await this._verifyAssertion({
        credential,
        expectedChallenge,
      })

      this._verifyUserHandle(user)

      const [body, headers] = await this._assertionLoginResponse(
        credential,
        user,
        authenticationInfo,
      )
      headers.append('set-cookie', clearChallengeCookie)

      return [body, headers]
    } catch (e) {
      const headers = new Headers([['set-cookie', clearChallengeCookie]])

      if (e instanceof DbAuthError.SecondFactorRequiredError) {
        headers.append('set-cookie', e.cookie)
      }

      return [
        {
          error: e instanceof Error ? e.message : String(e),
          errorCode: DbAuthError.getErrorCode(e),
        },
        headers,
        { statusCode: 400 },
      ]
    }
  }

  // finds the credential in the request, and the user it belongs to
  async _findAssertionOwner() {
    // `passkeyAuthenticate` has already checked that passkeys are enabled
    const { credentialFields } = this.options.passkeys as PasskeyFlowOptions

    const { rawId } = this.normalizedRequest.jsonBody || {}

    if (typeof rawId !== 'string' || !rawId) {
      throw new DbAuthError.PasskeyError('Missing Id in request')
    }

    const credential = await this.dbCredentialAccessor.findFirst({
      where: { [credentialFields.id]: rawId },
    })

    if (!credential) {
      throw new DbAuthError.PasskeyNotFoundError()
    }

    const user = await this.dbAccessor.findFirst({
      where: {
        [this.options.authFields.id]: credential[credentialFields.userId],
      },
    })

    if (!user) {
      throw new DbAuthError.PasskeyNotFoundError()
    }

    return { credential, user }
  }

  // Verifies the assertion in the request, and throws if it isn't valid
  async _verifyAssertion({
    credential,
    expectedChallenge,
  }: {
    credential: Record<string, any>
    expectedChallenge: string
  }): Promise<AuthenticationInfo> {
    const { verifyAuthenticationResponse } =
      await import('@simplewebauthn/server')

    // The callers have already checked that passkeys are enabled
    const passkeyOptions = this.options.passkeys as PasskeyFlowOptions

    let verification: VerifiedAuthenticationResponse
    try {
      const opts: VerifyAuthenticationResponseOpts = {
        response: this.normalizedRequest?.jsonBody, // by this point jsonBody has been validated
        expectedChallenge,
        expectedOrigin: passkeyOptions.origin,
        expectedRPID: passkeyOptions.domain,
        credential: {
          id: credential[passkeyOptions.credentialFields.id],
          publicKey: credential[passkeyOptions.credentialFields.publicKey],
          counter: credential[passkeyOptions.credentialFields.counter],
          transports: credential[passkeyOptions.credentialFields.transports]
            ? JSON.parse(credential[passkeyOptions.credentialFields.transports])
            : DbAuthHandler.AVAILABLE_WEBAUTHN_TRANSPORTS,
        },
        requireUserVerification: true,
      }

      verification = await verifyAuthenticationResponse(opts)
    } catch (e) {
      throw new DbAuthError.PasskeyError(
        e instanceof Error ? e.message : String(e),
      )
    }

    const { verified, authenticationInfo } = verification

    // `verifyAuthenticationResponse()` throws for most failure modes, but a
    // response whose signature simply does not match the stored public key
    // comes back as `verified: false` with no error. Bail out before issuing
    // any cookies — otherwise an unverified assertion is answered with a
    // valid session for the credential's owner.
    if (!verified) {
      throw new DbAuthError.PasskeyError('Authentication failed')
    }

    return authenticationInfo
  }

  // The user handle is what the server gave the authenticator when the passkey
  // was created.
  // The server doesn't know who the user is when the login starts, and then
  // WebAuthn requires the authenticator to return it.
  // https://www.w3.org/TR/webauthn-3/#sctn-verifying-assertion
  _verifyUserHandle(user: Record<string, any>) {
    const userHandle: unknown =
      this.normalizedRequest.jsonBody?.response?.userHandle

    if (!userHandle) {
      throw new DbAuthError.PasskeyError(
        'The response from the passkey has no user handle',
      )
    }

    if (
      typeof userHandle !== 'string' ||
      !Buffer.from(userHandle, 'base64url').equals(this._userHandle(user))
    ) {
      throw new DbAuthError.PasskeyError(
        "The user handle doesn't match the owner of the passkey",
      )
    }
  }

  // Authenticators store these bytes with the passkey. If they change, users
  // can't log in with the passkeys they have already registered
  _userHandle(user: Record<string, any>) {
    const { userHandle } = this.options.authFields
    const savedUserHandle = userHandle && user[userHandle]

    if (savedUserHandle) {
      return new Uint8Array(Buffer.from(savedUserHandle, 'base64url'))
    }

    return new TextEncoder().encode(String(user[this.options.authFields.id]))
  }

  // Saves the signature counter after `_verifyAssertion` has verified the
  // assertion, so that it can't be used again
  async _updateCounter(
    credential: Record<string, any>,
    authenticationInfo: AuthenticationInfo,
  ) {
    // The callers have already checked that passkeys are enabled
    const { credentialFields } = this.options.passkeys as PasskeyFlowOptions

    await this.dbCredentialAccessor.update({
      where: {
        [credentialFields.id]: credential[credentialFields.id],
      },
      data: {
        [credentialFields.counter]: authenticationInfo.newCounter,
      },
    })
  }

  // Logs the user in after `_verifyAssertion` has verified the assertion
  async _assertionLoginResponse(
    credential: Record<string, any>,
    user: Record<string, any>,
    authenticationInfo: AuthenticationInfo,
  ): Promise<[boolean, Headers]> {
    // The passkey has made a valid signature, so the counter is updated even if
    // `login.handler()` then keeps the user out. That way the same assertion
    // can't be used again if they're let in later
    await this._updateCounter(credential, authenticationInfo)

    const handlerUser = await this._approveLogin(user, 'passkey')

    // get the regular `login` cookies
    const [, headers] = await this._loginResponse(handlerUser)

    return [true, headers]
  }

  // Get options for a passkey login. The user picks any of the passkeys they
  // have for this site. Nothing is looked up in the database, so the response is
  // the same whether or not the visitor has an account.
  //
  // With `autofill=true` in the query string the options are for passkeys in the
  // browser's autofill
  async passkeyAuthOptions(): Promise<AuthMethodOutput> {
    const { generateAuthenticationOptions } =
      await import('@simplewebauthn/server')

    if (!this.options.passkeys?.enabled) {
      throw new DbAuthError.FlowNotEnabledError('Passkeys are not enabled')
    }

    const passkeyOptions = this.options.passkeys
    const promptTimeout = passkeyOptions.timeout || 60000
    const timeout =
      this.normalizedRequest.query?.autofill === 'true'
        ? Math.max(promptTimeout, AUTOFILL_TIMEOUT)
        : promptTimeout

    const authOptions = await generateAuthenticationOptions({
      timeout,
      userVerification: 'required',
      rpID: passkeyOptions.domain,
    })

    return [
      authOptions,
      this._temporaryCookieHeaders(
        LOGIN_CHALLENGE_COOKIE_NAME,
        (expiresAt) => encodeLoginChallenge(authOptions.challenge, expiresAt),
        timeout,
      ),
    ]
  }

  // Get options for a logged in user who confirms who they are, before they do
  // something sensitive. The browser only offers the passkeys that belong to them
  async passkeyConfirmOptions(): Promise<AuthMethodOutput> {
    if (!this.options.passkeys?.enabled) {
      throw new DbAuthError.FlowNotEnabledError('Passkeys are not enabled')
    }

    const { generateAuthenticationOptions } =
      await import('@simplewebauthn/server')

    const { credentialFields, domain, timeout } = this.options.passkeys
    const user = await this._getCurrentUser()
    const credentials = await this._findCredentials(user)

    // The browser would offer all passkeys if the list was empty
    if (credentials.length === 0) {
      throw new DbAuthError.PasskeyNotFoundError("You don't have a passkey")
    }

    const confirmOptions = await generateAuthenticationOptions({
      timeout: timeout || 60000,
      userVerification: 'required',
      rpID: domain,
      allowCredentials: credentials.map((credential) => {
        const transports = credential[credentialFields.transports]

        return {
          id: credential[credentialFields.id],
          transports: transports ? JSON.parse(transports) : undefined,
        }
      }),
    })

    // The time is saved too, so that a passkey response can't be held back and
    // give a new confirmation later
    const expiresAt = Date.now() + (timeout || 60000)
    await this._saveChallenge(
      user[this.options.authFields.id],
      `${expiresAt}:${confirmOptions.challenge}`,
    )

    return [confirmOptions, new Headers([['cache-control', 'no-store']])]
  }

  // Verifies that the logged in user has used one of their own passkeys. The
  // cookie in the response is what lets them do something sensitive
  async passkeyConfirm(): Promise<AuthMethodOutput> {
    if (!this.options.passkeys?.enabled) {
      throw new DbAuthError.FlowNotEnabledError('Passkeys are not enabled')
    }

    const { authFields } = this.options
    const user = await this._getCurrentUser()
    const savedChallenge: string = user[authFields.challenge as string] ?? ''
    // The time isn't a number for the challenge of a registration
    const [expiresAt, expectedChallenge] = savedChallenge.split(':')

    // Whether it works or fails, the challenge can only be used once
    if (
      !expectedChallenge ||
      !(Number(expiresAt) > Date.now()) ||
      !(await this._consumeChallenge(user[authFields.id], savedChallenge))
    ) {
      throw new DbAuthError.PasskeyError(
        'The confirmation has expired, please try again',
      )
    }

    const { credential, user: owner } = await this._findAssertionOwner()

    // The browser is asked to only use the user's own passkeys, but nothing
    // forces it to
    if (owner[authFields.id] !== user[authFields.id]) {
      throw new DbAuthError.PasskeyNotFoundError()
    }

    const authenticationInfo = await this._verifyAssertion({
      credential,
      expectedChallenge,
    })

    // Authenticators don't have to return it when they're told which
    // credentials to use
    if (this.normalizedRequest.jsonBody?.response?.userHandle) {
      this._verifyUserHandle(owner)
    }

    await this._updateCounter(credential, authenticationInfo)

    return this._confirmedResponse()
  }

  // Verifies the password of the logged in user. Does the same as
  // `passkeyConfirm` for users who have a password
  async confirmPassword(): Promise<AuthMethodOutput> {
    const { password } = this.normalizedRequest.jsonBody || {}

    if (typeof password !== 'string' || password.trim() === '') {
      throw new DbAuthError.PasswordRequiredError()
    }

    const user = await this._findFullUser(await this._getCurrentUser())

    if (!user?.[this.options.authFields.hashedPassword]) {
      throw new DbAuthError.PasswordNotSetError()
    }

    if (!(await this._verifyPassword(user, password))) {
      throw new DbAuthError.IncorrectPasswordError(
        user[this.options.authFields.username],
      )
    }

    return this._confirmedResponse()
  }

  // The cookie in the response is the confirmation
  _confirmedResponse(): AuthMethodOutput {
    const cookie = createIdentityConfirmationCookie({
      request: this.event,
      cookie: this.options.cookie,
      identityConfirmation: this.options.identityConfirmation,
    })

    return [
      true,
      new Headers([
        ['cache-control', 'no-store'],
        ['set-cookie', cookie],
      ]),
    ]
  }

  // Throws if the logged in user has to confirm who they are before `operation`.
  // The headers it returns have to be in the response
  _requireConfirmation(
    operation: ConfirmedOperation,
    user: Record<string, any>,
  ) {
    return requireIdentityConfirmation<TUser>({
      operation,
      request: this.event,
      cookie: this.options.cookie,
      identityConfirmation: this.options.identityConfirmation,
      getUser: () => this._findFullUser(user),
    })
  }

  // `_getCurrentUser` only returns some of the fields
  _findFullUser(user: Record<string, any>): Promise<TUser | null> {
    const { id } = this.options.authFields

    return this.dbAccessor.findUnique({ where: { [id]: user[id] } })
  }

  // Get options for creating a passkey for a user that doesn't exist yet. The
  // user is created by `passkeySignup`, when the browser has created the passkey
  async passkeySignupOptions(): Promise<AuthMethodOutput> {
    const passkeyOptions = this._passkeySignupOptions()

    // `passkeySignup` checks this too, but then the browser has already created a
    // passkey, which the visitor would have to delete
    const username = await this._validateNewUsername(
      this.normalizedRequest.jsonBody?.username,
    )

    const userHandle = crypto.randomBytes(32)
    const regOptions = await this._registrationOptions({
      userHandle: new Uint8Array(userHandle),
      username,
    })

    return [
      regOptions,
      this._temporaryCookieHeaders(
        SIGNUP_CHALLENGE_COOKIE_NAME,
        (expiresAt) =>
          encodeSignupChallenge(
            {
              challenge: regOptions.challenge,
              userHandle: userHandle.toString('base64url'),
            },
            expiresAt,
          ),
        passkeyOptions.timeout || 60000,
      ),
    ]
  }

  // Creates a user that has a passkey and no password. The passkey is already
  // created and is verified first, so a signup that the visitor cancels doesn't
  // leave a user behind that nobody can log in as
  async passkeySignup(): Promise<AuthMethodOutput> {
    // Sent whether it works or fails, so that every attempt starts with a new
    // challenge
    const clearChallengeCookie = this._httpOnlyCookie(
      SIGNUP_CHALLENGE_COOKIE_NAME,
      '',
      'now',
    )

    try {
      const { credentialFields } = this._passkeySignupOptions()
      const { authFields } = this.options

      const signupChallenge = decodeSignupChallenge(
        getSession(this.cookie, SIGNUP_CHALLENGE_COOKIE_NAME),
      )

      if (!signupChallenge) {
        throw new DbAuthError.PasskeyError(
          'The passkey signup has expired, please try again',
        )
      }

      const {
        username: requestedUsername,
        passkey,
        ...userAttributes
      } = this.normalizedRequest.jsonBody || {}

      if (!passkey) {
        throw new DbAuthError.PasskeyError('The passkey is missing')
      }

      const credential = await this._verifyRegistration(
        passkey,
        signupChallenge.challenge,
      )

      const existingCredential = await this.dbCredentialAccessor.findFirst({
        where: { [credentialFields.id]: credential.id },
      })

      if (existingCredential) {
        throw new DbAuthError.PasskeyError('The passkey is already in use')
      }

      const username = await this._validateNewUsername(requestedUsername)

      // No password matches the empty hash. The user can still set a password
      // with the forgot password flow, which uses the salt
      const hashedPassword = ''
      const salt = crypto.randomBytes(32).toString('hex')
      const { userHandle } = signupChallenge

      const userOrMessage = await (
        this.options.signup as SignupFlowOptions
      ).handler({
        username,
        hashedPassword,
        salt,
        userAttributes,
        emailConfirmed: false,
        // The handler saves this together with the user, in one write. If dbAuth
        // did it afterwards, and it failed, there would be a user that nobody can
        // log in as
        passkey: {
          userHandle,
          credential: this._credentialData(
            credential,
            passkey.response?.transports,
          ),
        },
      })

      const isLoggedIn = typeof userOrMessage === 'object'

      // `signup.handler()` can return a message instead of the user it has
      // created, for example to ask them to verify their email address. The
      // salt is unique to this signup, so it can't find anyone else's user. It
      // finds nothing if the handler decided not to create a user
      const user = isLoggedIn
        ? userOrMessage
        : await this.dbAccessor.findFirst({
            where: { [authFields.salt]: salt },
          })

      if (isLoggedIn && user?.[authFields.id] == null) {
        throw new DbAuthError.NoUserIdError()
      }

      if (user) {
        await this._checkPasskeyIsSaved({
          userId: user[authFields.id],
          userHandle,
          credentialId: credential.id,
        })
      }

      if (!isLoggedIn) {
        return [
          JSON.stringify({ message: userOrMessage }),
          new Headers([['set-cookie', clearChallengeCookie]]),
          { statusCode: 201 },
        ]
      }

      const [body, headers, options] = await this._loginResponse(user, 201)
      headers.append('set-cookie', clearChallengeCookie)

      return [body, headers, options]
    } catch (e) {
      return [
        {
          error: e instanceof Error ? e.message : String(e),
          errorCode: DbAuthError.getErrorCode(e),
        },
        new Headers([['set-cookie', clearChallengeCookie]]),
        { statusCode: 400 },
      ]
    }
  }

  // Throws if `signup.handler()` created a user without saving their passkey.
  // They wouldn't be able to log in
  async _checkPasskeyIsSaved({
    userId,
    userHandle,
    credentialId,
  }: {
    userId: unknown
    userHandle: string
    credentialId: string
  }) {
    const { authFields } = this.options
    // The caller has already checked that passkeys are enabled
    const { credentialFields } = this.options.passkeys as PasskeyFlowOptions

    const user = await this.dbAccessor.findFirst({
      where: {
        [authFields.id]: userId,
        // `_passkeySignupOptions` has already checked that the field is set
        [authFields.userHandle as string]: userHandle,
      },
    })
    const credential = await this.dbCredentialAccessor.findFirst({
      where: {
        [credentialFields.id]: credentialId,
        [credentialFields.userId]: userId,
      },
    })

    if (!user || !credential) {
      throw new DbAuthError.PasskeyNotSavedError()
    }
  }

  // Returns the passkey options, or throws if users can't sign up with a passkey
  _passkeySignupOptions() {
    this._requireSignupWithoutLink()

    if (!this.options.passkeys?.enabled) {
      throw new DbAuthError.FlowNotEnabledError('Passkeys are not enabled')
    }

    if (!this.options.authFields.userHandle) {
      throw new DbAuthError.PasskeySignupNotConfiguredError()
    }

    return this.options.passkeys
  }

  // get options for passkey registration
  async passkeyRegOptions(): Promise<AuthMethodOutput> {
    if (!this.options?.passkeys?.enabled) {
      throw new DbAuthError.FlowNotEnabledError('Passkeys are not enabled')
    }

    const user = await this._getCurrentUser()
    const headers = await this._requireConfirmation('addPasskey', user)
    const regOptions = await this._registrationOptions({
      userHandle: this._userHandle(user),
      username: user[this.options.authFields.username],
      excludeCredentials: await this._credentialsToExclude(user),
    })

    await this._saveChallenge(
      user[this.options.authFields.id],
      `${REGISTRATION_CHALLENGE_PREFIX}${regOptions.challenge}`,
    )

    headers.set('cache-control', 'no-store')

    return [regOptions, headers]
  }

  // The browser refuses to create a passkey on a device that has one of these. If
  // it did create one, it would replace the passkey on the device, and the
  // credential in the database would be one that nobody can log in with.
  //
  // Credentials that might not work for logins aren't in the list, because then
  // the user has to be able to register the device again
  async _credentialsToExclude(user: Record<string, any>) {
    // The caller has already checked that passkeys are enabled
    const { credentialFields } = this.options.passkeys as PasskeyFlowOptions
    const credentials = await this._findCredentials(user)

    return credentials
      .filter((credential) => this._isLoginCredential(credential))
      .map((credential) => ({
        id: credential[credentialFields.id],
        transports: JSON.parse(credential[credentialFields.transports]),
      }))
  }

  // Tells if the credential is known to work for logins. Credentials registered
  // with Cedar v7 don't have to be discoverable, and `transports` isn't saved for
  // them. It's always saved for the ones that are required to be discoverable
  _isLoginCredential(credential: Record<string, any>) {
    // The callers have already checked that passkeys are enabled
    const { credentialFields } = this.options.passkeys as PasskeyFlowOptions

    return Boolean(credential[credentialFields.transports])
  }

  // Finds all passkeys that belong to the user. They're sorted to always be in
  // the same order, but it's not a meaningful one
  async _findCredentials(
    user: Record<string, any>,
  ): Promise<Record<string, any>[]> {
    // The callers have already checked that passkeys are enabled
    const { credentialFields } = this.options.passkeys as PasskeyFlowOptions

    return this.dbCredentialAccessor.findMany({
      where: { [credentialFields.userId]: user[this.options.authFields.id] },
      orderBy: { [credentialFields.id]: 'asc' },
    })
  }

  // Lists the passkeys of the logged in user
  async passkeyCredentials(): Promise<AuthMethodOutput> {
    if (!this.options.passkeys?.enabled) {
      throw new DbAuthError.FlowNotEnabledError('Passkeys are not enabled')
    }

    const { credentialFields, allowedCredentialFields = [] } =
      this.options.passkeys
    const user = await this._getCurrentUser()
    const credentials = await this._findCredentials(user)

    const passkeys = credentials.map((credential) => {
      const transports = credential[credentialFields.transports]

      return {
        ...Object.fromEntries(
          allowedCredentialFields.map((field) => [field, credential[field]]),
        ),
        id: credential[credentialFields.id],
        transports: transports ? JSON.parse(transports) : [],
        ...(credentialFields.name && {
          name: credential[credentialFields.name],
        }),
      }
    })

    return [passkeys, new Headers([['cache-control', 'no-store']])]
  }

  // Saves the logged in user's own name for one of their passkeys. An empty name
  // removes it. It's only for display, so they don't have to confirm who they are
  async passkeyRenameCredential(): Promise<AuthMethodOutput> {
    if (!this.options.passkeys?.enabled) {
      throw new DbAuthError.FlowNotEnabledError('Passkeys are not enabled')
    }

    const { credentialFields } = this.options.passkeys

    if (!credentialFields.name) {
      throw new DbAuthError.PasskeyError(
        'Add `name` to `passkeys.credentialFields` to let users name passkeys',
      )
    }

    const { id, name } = this.normalizedRequest.jsonBody || {}

    // Prisma uses an object as a filter, and that could match other passkeys
    if (typeof id !== 'string' || !id) {
      throw new DbAuthError.PasskeyError('Missing Id in request')
    }

    if (typeof name !== 'string' || name.length > 100) {
      throw new DbAuthError.PasskeyError(
        'The name has to be text with at most 100 characters',
      )
    }

    const user = await this._getCurrentUser()
    const { count } = await this.dbCredentialAccessor.updateMany({
      where: {
        [credentialFields.id]: id,
        [credentialFields.userId]: user[this.options.authFields.id],
      },
      data: { [credentialFields.name]: name.trim() || null },
    })

    if (!count) {
      throw new DbAuthError.PasskeyNotFoundError()
    }

    return [true]
  }

  // Deletes one of the logged in user's passkeys
  async passkeyDeleteCredential(): Promise<AuthMethodOutput> {
    if (!this.options.passkeys?.enabled) {
      throw new DbAuthError.FlowNotEnabledError('Passkeys are not enabled')
    }

    const { credentialFields } = this.options.passkeys
    const { id } = this.normalizedRequest.jsonBody || {}

    // Prisma uses an object as a filter, and that could match other passkeys
    if (typeof id !== 'string' || !id) {
      throw new DbAuthError.PasskeyError('Missing Id in request')
    }

    const user = await this._getCurrentUser()
    const headers = await this._requireConfirmation('deletePasskey', user)
    const where = {
      [credentialFields.id]: id,
      [credentialFields.userId]: user[this.options.authFields.id],
    }
    const credential = await this.dbCredentialAccessor.findFirst({ where })

    if (!credential) {
      throw new DbAuthError.PasskeyNotFoundError()
    }

    const canDeleteLast = await this._canLogInWithoutPasskey(user)

    const hasOtherPasskey = async () => {
      const credentials = await this._findCredentials(user)

      return credentials.some((other) => {
        return (
          other[credentialFields.id] !== id && this._isLoginCredential(other)
        )
      })
    }

    if (!canDeleteLast && !(await hasOtherPasskey())) {
      throw new DbAuthError.LastPasskeyError()
    }

    await this.dbCredentialAccessor.deleteMany({ where })

    // Two requests that delete one passkey each can both get past the check
    // above. Then they both end up here, and put their passkey back
    if (!canDeleteLast && !(await hasOtherPasskey())) {
      await this.dbCredentialAccessor.create({ data: credential })
      throw new DbAuthError.LastPasskeyError()
    }

    return [true, headers]
  }

  async _canLogInWithoutPasskey(currentUser: Record<string, any>) {
    const { authFields } = this.options
    // The caller has already checked that passkeys are enabled
    const passkeyOptions = this.options.passkeys as PasskeyFlowOptions<TUser>

    const user = await this._findFullUser(currentUser)

    if (this._passwordsEnabled() && user?.[authFields.hashedPassword]) {
      return true
    }

    // A username that isn't an email address can't get a link
    if (
      this._emailLinksEnabled() &&
      isEmailAddress(user?.[authFields.username])
    ) {
      return true
    }

    return Boolean(user && (await passkeyOptions.hasOtherLoginMethod?.(user)))
  }

  // Options for creating a passkey, for a new or an existing user
  async _registrationOptions({
    userHandle,
    username,
    excludeCredentials = [],
  }: {
    userHandle: Uint8Array<ArrayBuffer>
    username: string
    excludeCredentials?: GenerateRegistrationOptionsOpts['excludeCredentials']
  }) {
    const { generateRegistrationOptions } =
      await import('@simplewebauthn/server')

    // The callers have already checked that passkeys are enabled
    const passkeyOptions = this.options.passkeys as PasskeyFlowOptions

    const options: GenerateRegistrationOptionsOpts = {
      rpName: passkeyOptions.name,
      rpID: passkeyOptions.domain,
      userID: userHandle,
      userName: username,
      userDisplayName: username,
      timeout: passkeyOptions.timeout || 60000,
      excludeCredentials,
      authenticatorSelection: {
        userVerification: 'required',
        // Logins start without knowing the user, and only a discoverable
        // credential can be used for that
        residentKey: 'required',
      },
      // Support the two most common algorithms: ES256, and RS256
      supportedAlgorithmIDs: [-7, -257],
    }

    // if a type is specified other than `any` assign it (the default behavior
    // of this prop if `undefined` means to allow any authenticator)
    if (passkeyOptions.type && passkeyOptions.type !== 'any') {
      options.authenticatorSelection = Object.assign(
        options.authenticatorSelection || {},
        { authenticatorAttachment: passkeyOptions.type },
      )
    }

    return generateRegistrationOptions(options)
  }

  // browser submits passkey credentials for the first time on a new device
  async passkeyRegister(): Promise<AuthMethodOutput> {
    if (!this.options.passkeys?.enabled) {
      throw new DbAuthError.FlowNotEnabledError('Passkeys are not enabled')
    }

    const { credentialFields } = this.options.passkeys
    const user = await this._getCurrentUser()

    const savedChallenge: string =
      user[this.options.authFields.challenge as string] ?? ''

    // `passkeyRegOptions` only saves this challenge, and sends it to the browser,
    // when the user has confirmed who they are. That's why it isn't checked again
    // here. The user has already created the passkey, so it would be too late
    if (!savedChallenge.startsWith(REGISTRATION_CHALLENGE_PREFIX)) {
      throw new DbAuthError.PasskeyError(
        'The registration has expired, please try again',
      )
    }

    const credential = await this._verifyRegistration(
      this.normalizedRequest.jsonBody,
      savedChallenge.slice(REGISTRATION_CHALLENGE_PREFIX.length),
    )

    const existingDevice = await this.dbCredentialAccessor.findFirst({
      where: {
        [credentialFields.id]: credential.id,
        [credentialFields.userId]: user[this.options.authFields.id],
      },
    })

    if (!existingDevice) {
      const { response } = this.normalizedRequest.jsonBody || {}
      await this._saveCredential({
        user,
        credential,
        transports: response?.transports,
      })
    }

    // clear challenge
    await this._saveChallenge(user[this.options.authFields.id], null)

    return [true]
  }

  // Verifies a passkey that the browser has created, and throws if it isn't valid
  async _verifyRegistration(
    response: RegistrationResponseJSON,
    expectedChallenge: string,
  ): Promise<RegisteredCredential> {
    const { verifyRegistrationResponse } =
      await import('@simplewebauthn/server')

    // The callers have already checked that passkeys are enabled
    const passkeyOptions = this.options.passkeys as PasskeyFlowOptions

    let verification: VerifiedRegistrationResponse
    try {
      const options: VerifyRegistrationResponseOpts = {
        response,
        expectedChallenge,
        expectedOrigin: passkeyOptions.origin,
        expectedRPID: passkeyOptions.domain,
        requireUserVerification: true,
      }
      verification = await verifyRegistrationResponse(options)
    } catch (e) {
      throw new DbAuthError.PasskeyError(
        e instanceof Error ? e.message : String(e),
      )
    }

    const { verified, registrationInfo } = verification

    if (!verified || !registrationInfo) {
      throw new DbAuthError.PasskeyError('Registration failed')
    }

    return {
      ...registrationInfo.credential,
      aaguid: registrationInfo.aaguid,
    }
  }

  // Saves a credential that `_verifyRegistration` has verified, for a logged in
  // user
  async _saveCredential({
    user,
    credential,
    transports,
  }: {
    user: Record<string, any>
    credential: RegisteredCredential
    transports?: unknown
  }) {
    // The caller has already checked that passkeys are enabled
    const { credentialFields } = this.options.passkeys as PasskeyFlowOptions
    const data = this._credentialData(credential, transports)

    await this.dbCredentialAccessor.create({
      data: {
        [credentialFields.id]: data.id,
        [credentialFields.userId]: user[this.options.authFields.id],
        [credentialFields.publicKey]: data.publicKey,
        [credentialFields.transports]: data.transports,
        [credentialFields.counter]: data.counter,
        ...(credentialFields.aaguid && {
          [credentialFields.aaguid]: data.aaguid,
        }),
      },
    })
  }

  // The parts of a passkey that are saved in the database. Not all browsers and
  // password managers tell what the transports are, and then it's an empty list.
  // The AAGUID is left out for apps that don't have a field for it, because
  // Prisma rejects fields that aren't in the model
  _credentialData(
    credential: RegisteredCredential,
    transports: unknown,
  ): SignupPasskey['credential'] {
    // The callers have already checked that passkeys are enabled
    const { credentialFields } = this.options.passkeys as PasskeyFlowOptions

    return {
      id: credential.id,
      publicKey: credential.publicKey,
      transports: JSON.stringify(transports ?? []),
      counter: credential.counter,
      ...(credentialFields.aaguid && { aaguid: credential.aaguid }),
    }
  }

  // validates that we have all the ENV and options we need to login/signup
  _validateOptions() {
    // must have a SESSION_SECRET so we can encrypt/decrypt the cookie
    if (!process.env.SESSION_SECRET) {
      throw new DbAuthError.NoSessionSecretError()
    }

    // The types don't allow `enabled`, but ignoring it would let users log in with
    // a password in an app that is meant to refuse it
    if (
      this.options?.login &&
      'enabled' in this.options.login &&
      this.options.login.enabled === false
    ) {
      throw new DbAuthError.LoginEnabledOptionError()
    }

    // must have an expiration time set for the session cookie
    if (!this.options?.login?.expires) {
      throw new DbAuthError.NoSessionExpirationError()
    }

    // must have a login handler to actually log a user in
    if (!this.options.login.handler) {
      throw new DbAuthError.NoLoginHandlerError()
    }

    // must have a signup handler to define how to create a new user
    if (
      this.options?.signup?.enabled !== false &&
      !this.options?.signup?.handler
    ) {
      throw new DbAuthError.NoSignupHandlerError()
    }

    // must have a forgot password handler to define how to notify user of reset token
    if (
      this._passwordsEnabled() &&
      this.options?.forgotPassword?.enabled !== false &&
      !this.options?.forgotPassword?.handler
    ) {
      throw new DbAuthError.NoForgotPasswordHandlerError()
    }

    // must have a reset password handler to define what to do with user once password changed
    if (
      this._passwordsEnabled() &&
      this.options?.resetPassword?.enabled !== false &&
      !this.options?.resetPassword?.handler
    ) {
      throw new DbAuthError.NoResetPasswordHandlerError()
    }

    // must have a change password handler to define what to do with user once
    // password changed
    if (
      this._passwordsEnabled() &&
      this.options?.changePassword &&
      this.options.changePassword.enabled !== false &&
      !this.options.changePassword.handler
    ) {
      throw new DbAuthError.NoChangePasswordHandlerError()
    }

    // must have passkeys config if credentialModelAccessor present and vice versa
    if (
      (this.options?.credentialModelAccessor && !this.options?.passkeys) ||
      (this.options?.passkeys && !this.options?.credentialModelAccessor)
    ) {
      throw new DbAuthError.NoPasskeysConfigError()
    }

    if (
      this.options?.passkeys?.enabled &&
      (!this.options?.passkeys?.name ||
        !this.options?.passkeys?.domain ||
        !this.options?.passkeys?.origin ||
        !this.options?.passkeys?.credentialFields)
    ) {
      throw new DbAuthError.MissingPasskeysConfigError()
    }

    if (this._emailLinksEnabled()) {
      const { emailLinkModelAccessor } = this.options
      const { handler, expires } = this.options
        .emailLink as EmailLinkFlowOptions

      if (
        !handler ||
        !expires ||
        !emailLinkModelAccessor ||
        !this.options.db?.[emailLinkModelAccessor]
      ) {
        throw new DbAuthError.MissingEmailLinkConfigError()
      }
    }
  }

  _passwordsEnabled() {
    return this.options.passwords?.enabled !== false
  }

  // Save challenge string for passkeys
  async _saveChallenge(userId: string | number, value: string | null) {
    await this.dbAccessor.update({
      where: {
        [this.options.authFields.id]: userId,
      },
      data: {
        [this.options.authFields.challenge as string]: value,
      },
    })
  }

  // Removes the challenge from the user, and tells if it was still there. This
  // needs `updateMany()`, which checks the challenge and writes the data in a
  // single query. If two requests use the same challenge at the same time, only
  // one of them gets `true`
  async _consumeChallenge(userId: string | number, challenge: string) {
    const { authFields } = this.options

    const { count } = await this.dbAccessor.updateMany({
      where: {
        [authFields.id]: userId,
        [authFields.challenge as string]: challenge,
      },
      data: { [authFields.challenge as string]: null },
    })

    return count === 1
  }

  // Returns the string for the set-cookie header of a cookie that only the server
  // uses. It has the attributes the app has configured, both to set and to clear
  // the cookie, but the cookie can never be read by scripts
  _httpOnlyCookie(name: string, value: string, expires: string) {
    return [
      `${name}=${value}`,
      ...this._cookieAttributes({ expires, options: { HttpOnly: true } }),
    ].join(';')
  }

  // Returns the headers for a response with a cookie that's valid for `timeout`
  // milliseconds
  _temporaryCookieHeaders(
    cookieName: string,
    encode: (expiresAt: Date) => string,
    timeout: number,
  ) {
    const maxAge = Math.ceil(timeout / 1000)
    const expiresAt = new Date(Date.now() + maxAge * 1000)
    const cookie = [
      this._httpOnlyCookie(
        cookieName,
        encode(expiresAt),
        expiresAt.toUTCString(),
      ),
      // `Expires` is compared to the visitor's clock, which can be wrong by
      // more than the short time this cookie lives. `Max-Age` isn't, and it
      // takes precedence
      `Max-Age=${maxAge}`,
    ].join(';')

    return new Headers([
      ['cache-control', 'no-store'],
      ['set-cookie', cookie],
    ])
  }

  // removes any fields not explicitly allowed to be sent to the client before
  // sending a response over the wire
  _sanitizeUser(user: Record<string, unknown>) {
    return sanitizeUser(user, this.allowedUserFields)
  }

  // Converts LambdaEvent or FetchRequest to
  _decodeEvent() {}

  // returns all the cookie attributes in an array with the proper expiration date
  //
  // pass the argument `expires` set to "now" to get the attributes needed to expire
  // the session, or "future" (or left out completely) to set to `futureExpiresDate`
  _cookieAttributes({
    expires = 'now',
    options = {},
  }: {
    expires?: 'now' | string
    options?: DbAuthHandlerOptions['cookie']
  }) {
    return buildCookieAttributes({
      cookieConfig: this.options.cookie,
      expires,
      overrideAttributes: options,
    })
  }

  _createAuthProviderCookieString(): string {
    return createAuthProviderCookieString({
      cookieConfig: this.options.cookie,
      expiresAt: this.sessionExpiresDate,
    })
  }

  // returns the set-cookie header to be returned in the request (effectively
  // creates the session)
  _createSessionCookieString<TIdType = any>(
    data: DbAuthSession<TIdType>,
    csrfToken: string,
  ): string {
    return createSessionCookieString({
      data,
      csrfToken,
      cookieConfig: this.options.cookie,
      expiresAt: this.sessionExpiresDate,
    })
  }

  async _findUserByToken(token: string) {
    const tokenHash = hashToken(token)

    const user = await this.dbAccessor.findFirst({
      where: {
        [this.options.authFields.resetToken]: tokenHash,
      },
    })

    // user not found with the given token
    if (!user) {
      throw new DbAuthError.ResetTokenInvalidError(
        (this.options.resetPassword as ResetPasswordFlowOptions)?.errors
          ?.resetTokenInvalid,
      )
    }

    // token has expired
    if (user[this.options.authFields.resetTokenExpiresAt] < new Date()) {
      await this._clearResetToken(user)
      throw new DbAuthError.ResetTokenExpiredError(
        (this.options.resetPassword as ResetPasswordFlowOptions)?.errors
          ?.resetTokenExpired,
      )
    }

    return user
  }

  // removes the resetToken from the database
  async _clearResetToken(user: Record<string, unknown>) {
    await this._updateUserWithResetToken(user, {
      [this.options.authFields.resetToken]: null,
      [this.options.authFields.resetTokenExpiresAt]: null,
    })
  }

  // Updates the user only if their reset token in the database is still the one
  // in `user`. Returns whether it was.
  //
  // This needs `updateMany()`, which checks the token and writes the data in a
  // single statement and returns how many users it updated. On MySQL and SQL
  // Server, Prisma's `update()` looks the user up first, and doesn't throw if the
  // token changes between that and the write
  async _updateUserWithResetToken(
    user: Record<string, unknown>,
    data: Record<string, unknown>,
  ): Promise<boolean> {
    try {
      const { count } = await this.dbAccessor.updateMany({
        where: {
          [this.options.authFields.id]: user[this.options.authFields.id],
          [this.options.authFields.resetToken]:
            user[this.options.authFields.resetToken],
        },
        data,
      })

      return count > 0
    } catch {
      throw new DbAuthError.GenericError()
    }
  }

  // verifies that a username and password are correct, and returns the user if so
  async _verifyUser(username: unknown, password: unknown) {
    // do we have all the query params we need to check the user?
    if (
      typeof username !== 'string' ||
      username.trim() === '' ||
      typeof password !== 'string' ||
      password.trim() === ''
    ) {
      throw new DbAuthError.UsernameAndPasswordRequiredError(
        this.options.login.errors?.usernameOrPasswordMissing,
      )
    }

    await this._callLoginBeforeLookup(username)

    const usernameMatchFlowOption = this.options.login.usernameMatch
    const findUniqueUserMatchCriteriaOptions =
      this._getUserMatchCriteriaOptions(username, usernameMatchFlowOption)
    let user

    try {
      // does user exist?
      user = await this.dbAccessor.findFirst({
        where: findUniqueUserMatchCriteriaOptions,
      })
    } catch {
      throw new DbAuthError.GenericError()
    }

    // Also checks the password when there is no user, so that it takes as long
    const isCorrect = await this._verifyPassword(user ?? {}, password)

    if (!user || !isCorrect) {
      throw new DbAuthError.InvalidCredentialsError(
        this.options.login.errors?.invalidCredentials,
      )
    }

    return user
  }

  // extracts scrypt strength options from hashed password (if present) and
  // compares the hashed plain text password just submitted using those options
  // with the one in the database. Falls back to the legacy CryptoJS algorihtm
  // if no options are present. No password is correct for a user without a stored
  // hash, like one created through OAuth. When the password is correct, a hash
  // that is weaker than the default is replaced. Returns if it's correct.
  async _verifyPassword(user: Record<string, unknown>, password: string) {
    // The auth fields are strings in the database, and can be nullable
    const storedHash = user[this.options.authFields.hashedPassword] as
      string | null | undefined
    const options = extractHashingOptions(storedHash || '')

    if (!storedHash) {
      // Takes as long as checking a wrong password against a hash with the
      // default options does, so that the response time doesn't give away that
      // the user has no password
      await hashPassword(password)
    } else if (Object.keys(options).length) {
      // hashed using the node:crypto algorithm
      const [hashedPassword] = await hashPassword(password, {
        salt: user[this.options.authFields.salt] as string,
        options,
      })

      if (hashedPassword === storedHash) {
        if (isWeakerThanDefault(options)) {
          await this._upgradePasswordHash(user, password)
        }

        return true
      }
    } else {
      // fallback to old CryptoJS hashing
      const [legacyHashedPassword] = legacyHashPassword(
        password,
        user[this.options.authFields.salt] as string,
      )

      if (legacyHashedPassword === storedHash) {
        await this._upgradePasswordHash(user, password)

        return true
      }
    }

    return false
  }

  // Reads the user again, to see if `password` still is the user's password
  async _isCurrentPassword(user: Record<string, unknown>, password: string) {
    const { id, hashedPassword } = this.options.authFields
    const current = await this.dbAccessor.findFirst({
      where: { [id]: user[id] },
    })

    if (!current) {
      return false
    }

    // The hash is also replaced when a login saves a stronger hash of the same
    // password
    return (
      current[hashedPassword] === user[hashedPassword] ||
      this._passwordMatches(current, password)
    )
  }

  // Hashes a password that is known to be correct with the default options, and
  // saves it. Only replaces the hash the password was checked against, so that
  // it can't undo a password change that happens at the same time. The old hash
  // still works, so the user can log in even if the new one can't be saved. `user`
  // gets the new hash too, so that it's what the database has
  async _upgradePasswordHash(user: Record<string, unknown>, password: string) {
    const { id, hashedPassword, salt } = this.options.authFields

    const [newHashedPassword] = await hashPassword(password, {
      salt: user[salt] as string,
    })

    try {
      const { count } = await this.dbAccessor.updateMany({
        where: { [id]: user[id], [hashedPassword]: user[hashedPassword] },
        data: { [hashedPassword]: newHashedPassword },
      })

      if (count > 0) {
        user[hashedPassword] = newHashedPassword
      }
    } catch (e) {
      console.error('dbAuth could not save a stronger password hash', e)
    }
  }

  // compares a plain text password with the user's stored hash, using the
  // same algorithm and options the stored hash was created with. Unlike
  // `_verifyPassword` this has no side effects. No password matches a user without
  // a stored hash, like one created through OAuth
  async _passwordMatches(user: Record<string, unknown>, password: string) {
    // The auth fields are strings in the database, and can be nullable
    const storedHash = user[this.options.authFields.hashedPassword] as
      string | null | undefined
    const salt = user[this.options.authFields.salt] as string

    if (!storedHash) {
      return false
    }

    const options = extractHashingOptions(storedHash)

    const [hashedPassword] = Object.keys(options).length
      ? await hashPassword(password, { salt, options })
      : legacyHashPassword(password, salt)

    return hashedPassword === storedHash
  }

  // gets the user from the database and returns only its ID
  async _getCurrentUser() {
    if (!this.session?.[this.options.authFields.id]) {
      throw new DbAuthError.NotLoggedInError()
    }

    const select = {
      [this.options.authFields.id]: true,
      [this.options.authFields.username]: true,
    }

    if (this.options.passkeys?.enabled && this.options.authFields.challenge) {
      select[this.options.authFields.challenge] = true
    }

    if (this.options.passkeys?.enabled && this.options.authFields.userHandle) {
      select[this.options.authFields.userHandle] = true
    }

    let user

    try {
      user = await this.dbAccessor.findUnique({
        where: {
          [this.options.authFields.id]:
            this.session?.[this.options.authFields.id],
        },
        select,
      })
    } catch (e) {
      throw new DbAuthError.GenericError(
        e instanceof Error ? e.message : String(e),
      )
    }

    if (!user) {
      throw new DbAuthError.UserNotFoundError()
    }

    return user
  }

  // creates and returns a user, first checking that the username/password
  // values pass validation
  async _createUser() {
    const { username, password, ...userAttributes } =
      this.normalizedRequest.jsonBody || {}
    if (
      this._validateField('username', username) &&
      this._validateField('password', password)
    ) {
      await this._validateNewUsername(username)

      // if we get here everything is good, call the app's signup handler
      const [hashedPassword, salt] = await hashPassword(password)
      const newUser = await (this.options.signup as SignupFlowOptions).handler({
        username,
        hashedPassword,
        salt,
        userAttributes,
        emailConfirmed: false,
      })

      return newUser
    }
  }

  // Returns the username. Throws if it's missing, or if there already is a user
  // with it
  async _validateNewUsername(username: string | undefined) {
    // This throws if there is no username. The fallback is only for the type
    const newUsername = this._validateField('username', username)
      ? username
      : ''

    await (this.options.signup as SignupFlowOptions).beforeLookup?.({
      username: newUsername,
    })

    const user = await this.dbAccessor.findFirst({
      where: this._getUserMatchCriteriaOptions(
        newUsername,
        (this.options.signup as SignupFlowOptions).usernameMatch,
      ),
    })

    if (user) {
      throw new DbAuthError.DuplicateUsernameError(
        newUsername,
        (this.options.signup as SignupFlowOptions)?.errors?.usernameTaken,
      )
    }

    return newUsername
  }

  // Figures out which auth method the request is trying to call. The HTTP verb
  // alone decides where the method is read from: the query string for GET,
  // /<apiUrl>/auth?method=[methodName], and the JSON body for POST,
  // { method: [methodName] }. Code that wraps the handler, to rate limit logins
  // for example, relies on there being only one place to look
  async _getAuthMethod(): Promise<AuthMethodNames | undefined> {
    // unknown because the client decides what the query string and body contain
    let methodName: unknown

    if (this.httpMethod === 'GET') {
      methodName = this._getQueryStringMethod()
    } else if (this.httpMethod === 'POST') {
      // The body can be any JSON value, including null
      methodName = this.normalizedRequest.jsonBody?.method
    }

    return DbAuthHandler.METHODS.find((name) => name === methodName)
  }

  _getQueryStringMethod(): unknown {
    if (!isFetchApiRequest(this.event)) {
      return this.normalizedRequest.query?.method
    }

    // With a repeated parameter, `searchParams.get()` returns the first value
    // and `normalizedRequest.query` has the last one, so only a single value is
    // unambiguous
    const methods = new URL(this.event.url).searchParams.getAll('method')

    return methods.length === 1 ? methods[0] : undefined
  }

  // checks that a single field meets validation requirements
  // currently checks that it's a string, and that it isn't blank
  _validateField(name: string, value: unknown): value is string {
    if (typeof value !== 'string' || value.trim() === '') {
      throw new DbAuthError.FieldRequiredError(
        name,
        (this.options.signup as SignupFlowOptions)?.errors?.fieldMissing,
      )
    } else {
      return true
    }
  }

  _loginResponse(
    user: Record<string, any>,
    statusCode = 200,
    sessions = this.options.sessions,
  ): Promise<[Record<string, any>, Headers, { statusCode: number }]> {
    return createLoginResponse(user, {
      cookie: this.options.cookie,
      allowedUserFields: this.allowedUserFields,
      expiresAt: this.sessionExpiresDate,
      statusCode,
      sessions,
      request: this.event,
      userIdField: this.options.authFields.id,
    })
  }

  // Logs in a user whose password was checked, or who just chose a new one.
  // `passwordUser` is the user as it was then.
  //
  // The password can have been changed since. That ends all of the user's sessions,
  // but this one can have been saved right after
  _passwordLoginResponse(
    user: Record<string, any>,
    passwordUser: Record<string, any>,
    password: string,
  ) {
    return this._loginResponseIf(
      user,
      () => this._isCurrentPassword(passwordUser, password),
      new DbAuthError.InvalidCredentialsError(
        this.options.login.errors?.invalidCredentials,
      ),
    )
  }

  // Ends the session again and throws `error` if `isValid()` returns `false` when
  // the session has been saved
  _loginResponseIf(
    user: Record<string, any>,
    isValid: () => Promise<boolean>,
    error: Error,
  ) {
    const { sessions } = this.options

    if (!sessions) {
      return this._loginResponse(user)
    }

    return this._loginResponse(user, 200, {
      ...sessions,
      create: async (session) => {
        const id = await sessions.create(session)

        if (await isValid()) {
          return id
        }

        await sessions.end({ id, userId: session.userId })

        throw error
      },
    })
  }

  // Ends the session in the request, and returns the headers that make the browser
  // delete the cookie
  async _endSession(): Promise<Headers> {
    try {
      await this.options.sessions?.endCurrent(this.event)
    } catch (e) {
      // The browser can still be logged out
      console.error('dbAuth could not end the session', e)
    }

    return this._deleteSessionHeader
  }

  _logoutResponse(response?: Record<string, unknown>): AuthMethodOutput {
    return [response ? JSON.stringify(response) : '', this._deleteSessionHeader]
  }

  _ok(
    body: string | boolean | undefined | Record<string, unknown>,
    headers = new Headers(),
    options = { statusCode: 200 },
  ) {
    headers.append('content-type', 'application/json')

    return {
      statusCode: options.statusCode,
      body: typeof body === 'string' ? body : JSON.stringify(body),
      headers,
    }
  }

  _notFound() {
    return {
      statusCode: 404,
    }
  }

  _badRequest(message: string, errorCode: DbAuthErrorCode) {
    return {
      statusCode: 400,
      body: JSON.stringify({ error: message, errorCode }),
      headers: new Headers({ 'content-type': 'application/json' }),
    }
  }

  _forbidden(message: string, errorCode: DbAuthErrorCode) {
    return {
      statusCode: 403,
      body: JSON.stringify({ error: message, errorCode }),
      headers: new Headers({ 'content-type': 'application/json' }),
    }
  }

  _getUserMatchCriteriaOptions(
    username: string,
    usernameMatchFlowOption: string | undefined,
  ) {
    // Each db provider has it owns rules for case insensitive comparison.
    // We are checking if you have defined one for your db choice here
    // https://www.prisma.io/docs/concepts/components/prisma-client/case-sensitivity
    const findUniqueUserMatchCriteriaOptions = !usernameMatchFlowOption
      ? { [this.options.authFields.username]: username }
      : {
          [this.options.authFields.username]: {
            equals: username,
            mode: usernameMatchFlowOption,
          },
        }

    return findUniqueUserMatchCriteriaOptions
  }
}

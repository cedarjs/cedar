/**
 * Tells the web side why a request failed. It's sent as `errorCode`, next to the
 * message in `error`, which apps can change.
 *
 * `failed` is for everything that doesn't have a code of its own. That includes
 * errors that would reveal if a username exists.
 */
export type DbAuthErrorCode =
  | 'invalid_credentials'
  | 'login_rejected'
  | 'second_factor_required'
  | 'second_factor_invalid'
  | 'second_factor_expired'
  | 'field_required'
  | 'password_rejected'
  | 'password_reused'
  | 'password_not_set'
  | 'reset_token_invalid'
  | 'reset_token_expired'
  | 'email_link_invalid'
  | 'email_link_expired'
  | 'too_many_email_links'
  | 'passkey_not_found'
  | 'cannot_delete_last_passkey'
  | 'confirmation_required'
  | 'not_authenticated'
  | 'flow_not_enabled'
  | 'untrusted_origin'
  | 'failed'

/** Base class for the errors that have a code */
export class DbAuthError extends Error {
  code: DbAuthErrorCode

  constructor(code: DbAuthErrorCode, message: string) {
    super(message)
    this.name = 'DbAuthError'
    this.code = code
  }
}

/**
 * Apps can throw any error from their handlers, and those can have a `code` that
 * means something else, like the ones from Prisma. Only dbAuth's own are used
 */
export function getErrorCode(error: unknown): DbAuthErrorCode {
  return error instanceof DbAuthError ? error.code : 'failed'
}

export class NoSessionSecretError extends Error {
  constructor() {
    super(
      'dbAuth requires a SESSION_SECRET environment variable that is used to encrypt session cookies. Use `yarn cedar g secret` to create one, then add to your `.env` file. DO NOT check this variable in your version control system!!',
    )
    this.name = 'NoSessionSecretError'
  }
}

export class NoSessionExpirationError extends Error {
  constructor() {
    super('dbAuth requires login expiration time, in seconds')
    this.name = 'NoSessionExpirationError'
  }
}

export class NoLoginHandlerError extends Error {
  constructor() {
    super('dbAuth requires a login handler in order to log in a user')
    this.name = 'NoLoginHandlerError'
  }
}

export class LoginEnabledOptionError extends Error {
  constructor() {
    super(
      'dbAuth has no `login.enabled` option. To turn off everything that uses a ' +
        'password, set `passwords: { enabled: false }`. `login.handler()` and ' +
        '`login.expires` are still required, for passkeys and OAuth. See ' +
        'https://cedarjs.com/docs/auth/dbauth#passwordsenabled',
    )
    this.name = 'LoginEnabledOptionError'
  }
}

export class NoSignupHandlerError extends Error {
  constructor() {
    super('dbAuth requires a signup handler in order to create new users')
    this.name = 'NoSignupHandlerError'
  }
}

export class NoForgotPasswordHandlerError extends Error {
  constructor() {
    super('dbAuth requires a forgot password handler in order to notify user')
    this.name = 'NoForgotPasswordHandlerError'
  }
}

export class NoResetPasswordHandlerError extends Error {
  constructor() {
    super('dbAuth requires a reset password handler in order to notify user')
    this.name = 'NoResetPasswordHandlerError'
  }
}

export class NoChangePasswordHandlerError extends Error {
  constructor() {
    super('dbAuth requires a change password handler in order to notify user')
    this.name = 'NoChangePasswordHandlerError'
  }
}

export class NoPasskeysConfigError extends Error {
  constructor() {
    super(
      'To use passkeys you need both the `passkeys` and `credentialModelAccessor` config options. If your app has a `webAuthn` option, rename it to `passkeys`. See https://cedarjs.com/docs/auth/dbauth#passkeys',
    )
    this.name = 'NoPasskeysConfigError'
  }
}

export class MissingPasskeysConfigError extends Error {
  constructor() {
    super(
      'You are missing one or more `passkeys` config options, see https://cedarjs.com/docs/auth/dbauth#passkeys',
    )
    this.name = 'MissingPasskeysConfigError'
  }
}

export class UnknownAuthMethodError extends Error {
  constructor(name: string) {
    super(`Unknown auth method '${name}'`)
    this.name = 'UnknownAuthMethodError'
  }
}

export class WrongVerbError extends Error {
  constructor(properVerb: string) {
    super(`Only accessible via ${properVerb}`)
    this.name = 'WrongVerbError'
  }
}

export class NotLoggedInError extends DbAuthError {
  constructor() {
    super(
      'not_authenticated',
      `Cannot retrieve user details without being logged in`,
    )
    this.name = 'NotLoggedInError'
  }
}

/** The user that the session belongs to doesn't exist */
export class UserNotFoundError extends DbAuthError {
  constructor() {
    super('not_authenticated', `User not found`)
    this.name = 'UserNotFoundError'
  }
}

/** Doesn't tell if it's the username or the password that is wrong */
export class InvalidCredentialsError extends DbAuthError {
  constructor(message = 'Incorrect username or password') {
    super('invalid_credentials', message)
    this.name = 'InvalidCredentialsError'
  }
}

export class UsernameAndPasswordRequiredError extends DbAuthError {
  constructor(
    message: string | undefined = 'Both username and password are required',
  ) {
    super('field_required', message)
    this.name = 'UsernameAndPasswordRequiredError'
  }
}

/** `login.handler()` threw an error, to keep the user out */
export class LoginRejectedError extends DbAuthError {
  constructor(message: string) {
    // The handler can throw an error without a message. The web side would take an
    // empty one for a login that worked
    super('login_rejected', message || 'You are not allowed to log in')
    this.name = 'LoginRejectedError'
  }
}

/** The user has to enter a code to finish logging in */
export class SecondFactorRequiredError extends DbAuthError {
  /** The `Set-Cookie` header that has to be in the response */
  cookie: string

  constructor(cookie: string) {
    super('second_factor_required', 'Enter your code to finish logging in')
    this.name = 'SecondFactorRequiredError'
    this.cookie = cookie
  }
}

export class SecondFactorInvalidError extends DbAuthError {
  constructor() {
    super('second_factor_invalid', 'The code is not correct')
    this.name = 'SecondFactorInvalidError'
  }
}

export class SecondFactorExpiredError extends DbAuthError {
  constructor() {
    super(
      'second_factor_expired',
      'It took too long to enter the code. Please log in again',
    )
    this.name = 'SecondFactorExpiredError'
  }
}

export class NoUserIdError extends Error {
  constructor() {
    super(
      'loginHandler() must return an object with an `id` field as set in `authFields.id`',
    )
    this.name = 'NoUserIdError'
  }
}

export class FieldRequiredError extends DbAuthError {
  constructor(
    name: string,
    message: string | undefined = '${field} is required',
  ) {
    super('field_required', message.replace(/\$\{field\}/g, name))
    this.name = 'FieldRequiredError'
  }
}

// Doesn't have a code, because it would reveal that the username exists
export class DuplicateUsernameError extends Error {
  constructor(
    username: string,
    message: string | undefined = 'Username `${username}` already in use',
  ) {
    super(message.replace(/\$\{username\}/g, username))
    this.name = 'DuplicateUsernameError'
  }
}

/** A logged in user has entered the wrong password */
export class IncorrectPasswordError extends DbAuthError {
  constructor(
    username: string,
    message: string | undefined = 'Incorrect password for ${username}',
  ) {
    super('invalid_credentials', message.replace(/\$\{username\}/g, username))
    this.name = 'IncorrectPasswordError'
  }
}

export class UntrustedOriginError extends DbAuthError {
  constructor(message = 'Request origin is not trusted') {
    super('untrusted_origin', message)
    this.name = 'UntrustedOriginError'
  }
}

export class SessionDecryptionError extends Error {
  constructor() {
    super('Session has potentially been tampered with')
    this.name = 'SessionDecryptionError'
  }
}

export class FlowNotEnabledError extends DbAuthError {
  constructor(message = 'Flow is not enabled') {
    super('flow_not_enabled', message)
    this.name = 'FlowNotEnabledError'
  }
}

export class UsernameRequiredError extends DbAuthError {
  constructor(message = 'Username is required') {
    super('field_required', message)
    this.name = 'UsernameRequiredError'
  }
}

export class PasswordRequiredError extends DbAuthError {
  constructor(message = 'Password is required') {
    super('field_required', message)
    this.name = 'PasswordRequiredError'
  }
}

export class ResetTokenExpiredError extends DbAuthError {
  constructor(message = 'resetToken is expired') {
    super('reset_token_expired', message)
    this.name = 'ResetTokenExpiredError'
  }
}

export class ResetTokenInvalidError extends DbAuthError {
  constructor(message = 'resetToken is invalid') {
    super('reset_token_invalid', message)
    this.name = 'ResetTokenInvalidError'
  }
}

export class ResetTokenRequiredError extends DbAuthError {
  constructor(message = 'resetToken is required') {
    super('reset_token_invalid', message)
    this.name = 'ResetTokenRequiredError'
  }
}

export class ReusedPasswordError extends DbAuthError {
  constructor(message = 'Must choose a new password') {
    super('password_reused', message)
    this.name = 'ReusedPasswordError'
  }
}

export class PasswordNotSetError extends DbAuthError {
  constructor(
    message = 'This account does not have a password. Use "Forgot password" to set one',
  ) {
    super('password_not_set', message)
    this.name = 'PasswordNotSetError'
  }
}

export class PasswordValidationError extends DbAuthError {
  constructor(message = 'Password is invalid') {
    super('password_rejected', message)
    this.name = 'PasswordValidationError'
  }
}

export class GenericError extends Error {
  constructor(message = 'unknown error occurred') {
    super(message)
    this.name = 'GenericError'
  }
}

export class PasskeyError extends DbAuthError {
  constructor(message = 'Passkey Error', code: DbAuthErrorCode = 'failed') {
    super(code, message)
    this.name = 'PasskeyError'
  }
}

export class PasskeyNotFoundError extends PasskeyError {
  constructor(message = 'Credentials not found') {
    super(message, 'passkey_not_found')
    this.name = 'PasskeyNotFoundError'
  }
}

export class PasskeySignupNotConfiguredError extends PasskeyError {
  constructor(
    message = 'To let users sign up with a passkey, add a user handle field to your user model and to `authFields.userHandle`, see https://cedarjs.com/docs/auth/dbAuth#signing-up-with-a-passkey',
  ) {
    super(message)
    this.name = 'PasskeySignupNotConfiguredError'
  }
}

export class PasskeyNotSavedError extends PasskeyError {
  constructor(
    message = '`signup.handler()` did not save the passkey. Add `passkeyUserHandle: passkey?.userHandle` and `credentials: { create: passkey?.credential }` to the user it creates, see https://cedarjs.com/docs/auth/dbAuth#signing-up-with-a-passkey',
  ) {
    super(message)
    this.name = 'PasskeyNotSavedError'
  }
}

export class LastPasskeyError extends PasskeyError {
  constructor(
    message = 'This passkey is the only way to log in to your account. Add another passkey or set a password before you delete it',
  ) {
    super(message, 'cannot_delete_last_passkey')
    this.name = 'LastPasskeyError'
  }
}

export class MissingEmailLinkConfigError extends Error {
  constructor() {
    super(
      'To use email links in dbAuth, `emailLink` needs a `handler` and `expires`, ' +
        'and `emailLinkModelAccessor` has to be the name of a model in your ' +
        'database. If you just added the model to `schema.prisma`, run `yarn ' +
        'cedar prisma migrate dev`. See ' +
        'https://cedarjs.com/docs/auth/dbauth#email-links',
    )
    this.name = 'MissingEmailLinkConfigError'
  }
}

export class InvalidEmailAddressError extends DbAuthError {
  constructor(message = 'Enter a valid email address') {
    super('failed', message)
    this.name = 'InvalidEmailAddressError'
  }
}

export class EmailLinkInvalidError extends DbAuthError {
  constructor(message = 'The link is wrong, or has already been used') {
    super('email_link_invalid', message)
    this.name = 'EmailLinkInvalidError'
  }
}

export class EmailLinkExpiredError extends DbAuthError {
  constructor(message = 'The link is too old') {
    super('email_link_expired', message)
    this.name = 'EmailLinkExpiredError'
  }
}

export class TooManyEmailLinksError extends DbAuthError {
  constructor(
    message = 'Use one of the links you have already received, or try again later',
  ) {
    super('too_many_email_links', message)
    this.name = 'TooManyEmailLinksError'
  }
}

/** Thrown when someone signs up without a link in an app that uses email links */
export class UnconfirmedEmailError extends DbAuthError {
  constructor() {
    super(
      'flow_not_enabled',
      'Signing up requires an email link. Use `sendEmailLink()`, or set ' +
        '`signup.allowUnconfirmedEmail` to `true` to allow both',
    )
    this.name = 'UnconfirmedEmailError'
  }
}

export class IdentityNotConfirmedError extends DbAuthError {
  constructor(message = 'Confirm who you are and try again') {
    super('confirmation_required', message)
    this.name = 'IdentityNotConfirmedError'
  }
}

/** Thrown when a session has to be looked up in the database, but can't be */
export class UncheckedSessionError extends Error {
  constructor() {
    super(
      'This session is saved in the database, and has to be looked up there to ' +
        "know that it hasn't ended. Pass `sessions` from `api/src/lib/auth` to " +
        'what is reading the session: `createAuthDecoder(cookieName, { sessions })`, ' +
        '`OAuthHandler` or `initDbAuthMiddleware()`. In your own code, replace ' +
        '`dbAuthSession()` with `await sessions.read(request)`. See ' +
        'https://cedarjs.com/docs/auth/dbauth#ending-sessions',
    )
    this.name = 'UncheckedSessionError'
  }
}

export class SessionModelNotFoundError extends Error {
  constructor(modelAccessor: string) {
    super(
      `dbAuth can't find \`db.${modelAccessor}\`, which is where sessions are ` +
        'saved. Add the model to `schema.prisma` and run `yarn cedar prisma ' +
        'migrate dev`. If the model has another name, change `modelAccessor` in ' +
        '`createSessions()`. See ' +
        'https://cedarjs.com/docs/auth/dbauth#ending-sessions',
    )
    this.name = 'SessionModelNotFoundError'
  }
}

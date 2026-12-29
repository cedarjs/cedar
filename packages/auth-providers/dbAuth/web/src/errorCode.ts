const ERROR_CODES = [
  'canceled',
  'invalid_credentials',
  'login_rejected',
  'second_factor_required',
  'second_factor_invalid',
  'second_factor_expired',
  'field_required',
  'password_rejected',
  'password_reused',
  'password_not_set',
  'reset_token_invalid',
  'reset_token_expired',
  'email_link_invalid',
  'email_link_expired',
  'too_many_email_links',
  'passkey_not_found',
  'cannot_delete_last_passkey',
  'confirmation_required',
  'not_authenticated',
  'flow_not_enabled',
  'untrusted_origin',
  'failed',
] as const

/**
 * Why a dbAuth call failed. The server sends all of them except `canceled`:
 * - `canceled`: the user closed the passkey prompt, or it timed out. Browsers
 *   don't tell which, and they can also give this error when the device doesn't
 *   have a passkey to use
 * - `invalid_credentials`: the username or the password is wrong. It doesn't tell
 *   which, because that would reveal if the username exists
 * - `login_rejected`: `login.beforeLookup()` or `login.handler()` threw an error
 * - `second_factor_required`: the user has to enter a code. Finish the login with
 *   `logIn({ secondFactorCode })`
 * - `second_factor_invalid`: the code is wrong. The user can try again
 * - `second_factor_expired`: it took too long to enter the code, or the username or
 *   the password was changed. The user has to start over
 * - `field_required`: a username or a password is missing
 * - `password_rejected`: `signup.passwordValidation()` didn't accept the password
 * - `password_reused`: the new password is the same as the old one
 * - `password_not_set`: the logged in user doesn't have a password
 * - `reset_token_invalid`: the reset token is missing or wrong, or has been used
 * - `reset_token_expired`: the reset token is too old
 * - `email_link_invalid`: the email link is wrong, or has been used
 * - `email_link_expired`: the email link is too old
 * - `too_many_email_links`: the address already has three links that haven't been
 *   used, and has to use one of them or wait until they expire
 * - `passkey_not_found`: the server doesn't have the passkey, or the user doesn't
 *   have any
 * - `cannot_delete_last_passkey`: the user couldn't log in without the passkey
 * - `confirmation_required`: the user has to confirm who they are first, for
 *   example with `confirmIdentity()`
 * - `not_authenticated`: the user isn't logged in
 * - `flow_not_enabled`: the app has turned this off
 * - `untrusted_origin`: the request came from a site that the server doesn't trust
 * - `failed`: anything else, for example that the username is taken
 */
export type DbAuthErrorCode = (typeof ERROR_CODES)[number]

export function toErrorCode(value: unknown): DbAuthErrorCode {
  return ERROR_CODES.find((code) => code === value) ?? 'failed'
}

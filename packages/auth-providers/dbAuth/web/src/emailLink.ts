import { toErrorCode } from './errorCode.js'
import type { DbAuthErrorCode } from './errorCode.js'

export interface EmailLinkOptions {
  /**
   * The same URL that you pass to `createDbAuthClient()`, if you do. Defaults to
   * the `auth` function on the api side
   */
  dbAuthUrl?: string
}

export interface SendEmailLinkResponse {
  /** A message that can be shown to the user. Set when the call failed */
  error?: string
  /** Tells the reasons for a failed call apart. Set when `error` is */
  errorCode?: DbAuthErrorCode
}

export interface ValidateEmailLinkResponse extends SendEmailLinkResponse {
  /** The address that the link was sent to. Set when `error` isn't */
  email?: string
  /**
   * `true` if the address doesn't have an account. Using the link creates one. Set
   * when `error` isn't
   */
  isNewUser?: boolean
}

const DEFAULT_ERROR = 'Something went wrong, please try again'

async function post(
  body: Record<string, unknown>,
  options: EmailLinkOptions | undefined,
) {
  try {
    const response = await fetch(options?.dbAuthUrl || `${RWJS_API_URL}/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    // Throws if the response doesn't come from dbAuth, like an error page from a
    // proxy
    const json = await response.json()

    return response.ok
      ? json
      : {
          // Something else than dbAuth, like a gateway, can also answer with JSON
          error: json.error || DEFAULT_ERROR,
          errorCode: toErrorCode(json.errorCode),
        }
  } catch {
    return { error: DEFAULT_ERROR, errorCode: 'failed' }
  }
}

/**
 * Sends an email with a link that logs the user in, or signs them up if they don't
 * have an account. The result is the same in both cases, so it doesn't tell if
 * there is an account.
 */
export function sendEmailLink(
  email: string,
  options?: EmailLinkOptions,
): Promise<SendEmailLinkResponse> {
  return post({ method: 'sendEmailLink', email }, options)
}

/**
 * Returns who the link is for. Call this when the page that the link goes to is
 * opened, and show the address next to a button that calls
 * `logIn({ emailLinkToken })`.
 *
 * This doesn't use up the link. Don't log the user in when the page opens, because
 * email scanners open links too.
 */
export function validateEmailLink(
  emailLinkToken: string,
  options?: EmailLinkOptions,
): Promise<ValidateEmailLinkResponse> {
  return post({ method: 'validateEmailLink', emailLinkToken }, options)
}

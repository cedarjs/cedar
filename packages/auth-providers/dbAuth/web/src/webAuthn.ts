import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/browser'

/**
 * Why a passkey couldn't be added, listed or deleted:
 * - `confirmation_required`: the user has to confirm who they are first, for
 *   example with `confirmIdentity()`
 * - `failed`: anything else
 */
export type WebAuthnPasskeyErrorCode = 'confirmation_required' | 'failed'

function getPasskeyErrorCode(errorCode: unknown): WebAuthnPasskeyErrorCode {
  return errorCode === 'confirmation_required' ? errorCode : 'failed'
}

class WebAuthnRegistrationError extends Error {
  code: WebAuthnPasskeyErrorCode

  constructor(message: string, code: WebAuthnPasskeyErrorCode = 'failed') {
    super(message)
    this.name = 'WebAuthnRegistrationError'
    this.code = code
  }
}

/**
 * Why a passkey login failed:
 * - `canceled`: the user closed the prompt, or it timed out. Browsers don't
 *   tell which, and they also give this error when there is no passkey to use
 * - `passkey_not_found`: the user picked a passkey that the server doesn't have
 * - `failed`: anything else
 */
export type WebAuthnLoginErrorCode = 'canceled' | 'passkey_not_found' | 'failed'

/**
 * Why a signup with a passkey failed:
 * - `canceled`: the user closed the prompt, or it timed out. Browsers don't
 *   tell which
 * - `failed`: anything else, for example that the username is taken
 */
export type WebAuthnSignupErrorCode = 'canceled' | 'failed'

class WebAuthnSignupError extends Error {
  code: WebAuthnSignupErrorCode = 'failed'

  constructor(message: string) {
    super(message)
    this.name = 'WebAuthnSignupError'
  }
}

class WebAuthnSignupCanceledError extends WebAuthnSignupError {
  constructor() {
    super('The passkey signup was canceled or timed out')
    this.name = 'WebAuthnSignupCanceledError'
    this.code = 'canceled'
  }
}

/**
 * Why a user couldn't confirm who they are:
 * - `canceled`: the user closed the prompt, or it timed out. Browsers don't
 *   tell which, and they also give this error when the device doesn't have any of
 *   the user's passkeys
 * - `failed`: anything else, for example that the user doesn't have a passkey, or
 *   that the password is wrong
 */
export type WebAuthnConfirmErrorCode = 'canceled' | 'failed'

class WebAuthnConfirmError extends Error {
  code: WebAuthnConfirmErrorCode

  constructor(message: string, code: WebAuthnConfirmErrorCode = 'failed') {
    super(message)
    this.name = 'WebAuthnConfirmError'
    this.code = code
  }
}

class WebAuthnPasskeyError extends Error {
  code: WebAuthnPasskeyErrorCode

  constructor(message: string, code: WebAuthnPasskeyErrorCode = 'failed') {
    super(message)
    this.name = 'WebAuthnPasskeyError'
    this.code = code
  }
}

/** One of the logged in user's passkeys */
export interface Passkey {
  id: string
  /** How the browser can reach it, for example `internal`, `hybrid` or `usb` */
  transports: string[]
  /** The fields in `webAuthn.allowedCredentialFields` on the api side */
  [field: string]: unknown
}

class WebAuthnAuthenticationError extends Error {
  code: WebAuthnLoginErrorCode = 'failed'

  constructor(message: string) {
    super(message)
    this.name = 'WebAuthnAuthenticationError'
  }
}

class WebAuthnAlreadyRegisteredError extends WebAuthnRegistrationError {
  constructor() {
    super('This device is already registered')
    this.name = 'WebAuthnAlreadyRegisteredError'
  }
}

class WebAuthnDeviceNotFoundError extends WebAuthnAuthenticationError {
  constructor() {
    super('WebAuthn device not found')
    this.name = 'WebAuthnDeviceNotFoundError'
    this.code = 'passkey_not_found'
  }
}

class WebAuthnCanceledError extends WebAuthnAuthenticationError {
  constructor() {
    super('The passkey login was canceled or timed out')
    this.name = 'WebAuthnCanceledError'
    this.code = 'canceled'
  }
}

class WebAuthnNoAuthenticatorError extends WebAuthnAuthenticationError {
  constructor() {
    super(
      "This device was not recognized. Use username/password login, or if you're using iOS you can try reloading this page",
    )
    this.name = 'WebAuthnNoAuthenticatorError'
  }
}

/**
 * The browser can't offer passkeys in its autofill, or it stopped before the
 * user had picked one. Nobody has tried to log in, so there's nothing to tell
 * the user. `cause` is the reason.
 */
class WebAuthnAutofillError extends Error {
  constructor(cause: unknown) {
    const message = cause instanceof Error ? cause.message : String(cause)
    super(`Passkey autofill ended: ${message}`, { cause })
    this.name = 'WebAuthnAutofillError'
  }
}

export default class WebAuthnClient {
  authApiUrl = ''
  private onAuthenticated: (() => void) | undefined
  private stopAutofill: (() => void) | undefined

  private getAuthApiUrl() {
    return this.authApiUrl || `${RWJS_API_URL}/auth`
  }

  setAuthApiUrl(authApiUrl?: string) {
    if (authApiUrl) {
      this.authApiUrl = authApiUrl
    }
  }

  /** Sets a function to call when a passkey has logged the user in */
  setOnAuthenticated(onAuthenticated: () => void) {
    this.onAuthenticated = onAuthenticated
  }

  async isSupported() {
    const { browserSupportsWebAuthn } = await import('@simplewebauthn/browser')
    return browserSupportsWebAuthn()
  }

  private async authenticationOptions() {
    let options

    try {
      const xhr = new XMLHttpRequest()
      xhr.withCredentials = true
      xhr.open(
        'GET',
        `${this.getAuthApiUrl()}?method=webAuthnAuthOptions`,
        false,
      )
      xhr.setRequestHeader('content-type', 'application/json')
      xhr.send(null)

      options = JSON.parse(xhr.responseText)

      if (xhr.status !== 200) {
        throw new WebAuthnAuthenticationError(
          `Could not start authentication: ${options.error}`,
        )
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      console.error(message)
      throw new WebAuthnAuthenticationError(
        `Could not start authentication: ${message}`,
      )
    }

    return options
  }

  /**
   * Logs in with any of the passkeys the user has for this site. The server
   * doesn't have to know who the user is beforehand, so it works in browsers
   * where they have never logged in, for example with a synced passkey.
   */
  async authenticate() {
    this.stopAutofill?.()

    const authOptions = await this.authenticationOptions()
    const { startAuthentication } = await import('@simplewebauthn/browser')

    return this.completeAuthentication(() =>
      startAuthentication({ optionsJSON: authOptions }),
    )
  }

  /**
   * Lets the browser offer the user's passkeys in the autofill of an `<input>`
   * that has `webauthn` last in its `autocomplete` attribute, and logs in with
   * the one they pick. The input has to be on the page when this is called.
   *
   * The promise is pending until the user picks a passkey. It rejects with a
   * `WebAuthnAutofillError` if that can't happen: when the browser doesn't
   * support it, when `signal` is aborted, or when `authenticate()`,
   * `register()`, `signUp()` or this method is called.
   */
  async authenticateWithAutofill({ signal }: { signal?: AbortSignal } = {}) {
    this.stopAutofill?.()

    const controller = new AbortController()
    const stop = () => controller.abort()
    this.stopAutofill = stop
    signal?.addEventListener('abort', stop)

    if (signal?.aborted) {
      stop()
    }

    let browserResponse: AuthenticationResponseJSON

    try {
      browserResponse = await this.waitForAutofill(controller.signal)
    } catch (e) {
      throw new WebAuthnAutofillError(e)
    } finally {
      signal?.removeEventListener('abort', stop)

      if (this.stopAutofill === stop) {
        this.stopAutofill = undefined
      }
    }

    return this.completeAuthentication(async () => browserResponse)
  }

  // Resolves when the user has picked a passkey. The server only accepts the
  // options for a limited time, so they are replaced with new ones for as long as
  // the page is open
  private async waitForAutofill(signal: AbortSignal) {
    const {
      browserSupportsWebAuthnAutofill,
      startAuthentication,
      WebAuthnAbortService,
    } = await import('@simplewebauthn/browser')

    if (!(await browserSupportsWebAuthnAutofill())) {
      throw new Error("The browser doesn't support it")
    }

    while (!signal.aborted) {
      const optionsJSON = await this.autofillOptions(signal)

      let isDue = false
      const cancel = () => WebAuthnAbortService.cancelCeremony()
      // A page in the background waits until the user comes back to it
      const refreshIfDue = () => {
        if (isDue && !document.hidden) {
          cancel()
        }
      }
      // Leaves some time for a user who picks a passkey just before this
      const timer = setTimeout(
        () => {
          isDue = true
          refreshIfDue()
        },
        (optionsJSON.timeout ?? 60_000) * 0.8,
      )
      document.addEventListener('visibilitychange', refreshIfDue)
      signal.addEventListener('abort', cancel)

      try {
        return await startAuthentication({
          optionsJSON,
          useBrowserAutofill: true,
        })
      } catch (e) {
        if (!isDue) {
          throw e
        }
      } finally {
        clearTimeout(timer)
        document.removeEventListener('visibilitychange', refreshIfDue)
        signal.removeEventListener('abort', cancel)
      }
    }

    throw signal.reason
  }

  private async autofillOptions(
    signal: AbortSignal,
  ): Promise<PublicKeyCredentialRequestOptionsJSON> {
    // This runs when the page loads, so it can't block the page like the
    // synchronous requests do
    const response = await fetch(
      `${this.getAuthApiUrl()}?method=webAuthnAuthOptions&autofill=true`,
      { credentials: 'include', signal },
    )
    const options = await response.json()

    if (!response.ok) {
      const message = `Could not start passkey autofill: ${options.error}`
      console.error(message)
      throw new Error(message)
    }

    return options
  }

  private async completeAuthentication(
    getBrowserResponse: () => Promise<AuthenticationResponseJSON>,
  ) {
    try {
      const browserResponse = await getBrowserResponse()

      const xhr = new XMLHttpRequest()
      xhr.withCredentials = true
      xhr.open('POST', this.getAuthApiUrl(), false)
      xhr.setRequestHeader('content-type', 'application/json')
      xhr.send(
        JSON.stringify({
          method: 'webAuthnAuthenticate',
          ...browserResponse,
        }),
      )

      const options = JSON.parse(xhr.responseText)

      if (xhr.status !== 200) {
        throw new WebAuthnAuthenticationError(
          `Could not complete authentication: ${options.error}`,
        )
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      if (
        message.match(
          /No available authenticator recognized any of the allowed credentials/,
        )
      ) {
        throw new WebAuthnNoAuthenticatorError()
      } else if (message.match(/Credentials not found/)) {
        // The user picked a passkey that the server doesn't have
        throw new WebAuthnDeviceNotFoundError()
      } else if (e instanceof Error && e.name === 'NotAllowedError') {
        // Browsers don't tell why, to protect the user's privacy
        throw new WebAuthnCanceledError()
      } else {
        throw new WebAuthnAuthenticationError(
          `Error while authenticating: ${message}`,
        )
      }
    }

    this.onAuthenticated?.()

    return true
  }

  private registrationOptions() {
    let options

    try {
      const xhr = new XMLHttpRequest()
      xhr.withCredentials = true
      xhr.open(
        'GET',
        `${this.getAuthApiUrl()}?method=webAuthnRegOptions`,
        false,
      )
      xhr.setRequestHeader('content-type', 'application/json')
      xhr.send(null)

      options = JSON.parse(xhr.responseText)

      if (xhr.status !== 200) {
        throw new WebAuthnRegistrationError(
          `Could not start registration: ${options.error}`,
          getPasskeyErrorCode(options.errorCode),
        )
      }
    } catch (e) {
      // The app can ask the user to confirm who they are, and then try again
      if (
        e instanceof WebAuthnRegistrationError &&
        e.code === 'confirmation_required'
      ) {
        throw e
      }

      console.error(e)
      throw new WebAuthnRegistrationError(
        `Could not start registration: ${e instanceof Error ? e.message : String(e)}`,
      )
    }

    return options
  }

  /**
   * Creates a passkey for the logged in user. They have to confirm who they are
   * first, for example with `confirmIdentity()`.
   */
  async register() {
    this.stopAutofill?.()

    const options = await this.registrationOptions()
    let regResponse

    const { startRegistration } = await import('@simplewebauthn/browser')

    try {
      regResponse = await startRegistration({ optionsJSON: options })
    } catch (e) {
      if (e instanceof Error && e.name === 'InvalidStateError') {
        throw new WebAuthnAlreadyRegisteredError()
      } else {
        throw new WebAuthnRegistrationError(
          `Error while registering: ${e instanceof Error ? e.message : String(e)}`,
        )
      }
    }

    try {
      const xhr = new XMLHttpRequest()
      xhr.withCredentials = true
      xhr.open('POST', this.getAuthApiUrl(), false)
      xhr.setRequestHeader('content-type', 'application/json')
      xhr.send(JSON.stringify({ method: 'webAuthnRegister', ...regResponse }))

      const options = JSON.parse(xhr.responseText)

      if (xhr.status !== 200) {
        throw new WebAuthnRegistrationError(
          `Could not complete registration: ${options.error}`,
        )
      }
    } catch (e) {
      throw new WebAuthnRegistrationError(
        `Error while registering: ${e instanceof Error ? e.message : String(e)}`,
      )
    }

    return true
  }

  /**
   * Creates a passkey, and then a user that logs in with it. No user is created
   * if the visitor cancels.
   *
   * Resolves with what the server returns: the user when they have been logged
   * in, or an object with a `message` when they haven't.
   */
  async signUp(attributes: Record<string, unknown> & { username: string }) {
    this.stopAutofill?.()

    const optionsJSON = await this.postSignup({
      username: attributes.username,
      method: 'webAuthnSignupOptions',
    })
    const { startRegistration } = await import('@simplewebauthn/browser')

    let passkey: RegistrationResponseJSON

    try {
      passkey = await startRegistration({ optionsJSON })
    } catch (e) {
      // Browsers don't tell why, to protect the user's privacy
      if (e instanceof Error && e.name === 'NotAllowedError') {
        throw new WebAuthnSignupCanceledError()
      }

      throw new WebAuthnSignupError(
        `Could not create a passkey: ${e instanceof Error ? e.message : String(e)}`,
      )
    }

    const response = await this.postSignup({
      ...attributes,
      passkey,
      method: 'webAuthnSignup',
    })

    this.onAuthenticated?.()

    return response
  }

  /**
   * Lets the logged in user confirm who they are with one of their passkeys, or
   * with their password if you pass one.
   *
   * They have to do this before `register()` and `deletePasskey()`. It also makes
   * `isIdentityConfirmed()` return `true` on the api side for a short time. That's
   * what your own code has to check there before it does something sensitive,
   * because the browser can't be trusted to have called this.
   */
  async confirmIdentity({ password }: { password?: string } = {}) {
    this.stopAutofill?.()

    try {
      if (password !== undefined) {
        const response = await this.post({
          password,
          method: 'confirmPassword',
        })

        const text = await response.text()

        // The body is empty when the session is invalid. Then the server logs the
        // user out, without checking the password
        if (!text) {
          throw new WebAuthnConfirmError('You are not logged in')
        }

        const json = JSON.parse(text)

        if (!response.ok) {
          throw new WebAuthnConfirmError(json.error)
        }

        return true
      }

      const optionsResponse = await fetch(
        `${this.getAuthApiUrl()}?method=webAuthnConfirmOptions`,
        { credentials: 'include' },
      )
      const optionsJSON = await optionsResponse.json()

      if (!optionsResponse.ok) {
        throw new WebAuthnConfirmError(optionsJSON.error)
      }

      const { startAuthentication } = await import('@simplewebauthn/browser')
      const assertion = await startAuthentication({ optionsJSON })

      const response = await this.post({
        ...assertion,
        method: 'webAuthnConfirm',
      })
      const json = await response.json()

      if (!response.ok) {
        throw new WebAuthnConfirmError(json.error)
      }

      return true
    } catch (e) {
      if (e instanceof WebAuthnConfirmError) {
        throw e
      }

      // Browsers don't tell why, to protect the user's privacy
      if (e instanceof Error && e.name === 'NotAllowedError') {
        throw new WebAuthnConfirmError(
          'The confirmation was canceled or timed out',
          'canceled',
        )
      }

      throw new WebAuthnConfirmError(
        `Could not confirm who you are: ${e instanceof Error ? e.message : String(e)}`,
      )
    }
  }

  /** Gets the logged in user's passkeys */
  async getPasskeys(): Promise<Passkey[]> {
    const response = await fetch(
      `${this.getAuthApiUrl()}?method=webAuthnCredentials`,
      { credentials: 'include' },
    )
    const json = await response.json()

    if (!response.ok) {
      throw new WebAuthnPasskeyError(json.error)
    }

    return json
  }

  /**
   * Deletes one of the logged in user's passkeys, so that nobody can log in with
   * it. They have to confirm who they are first, for example with
   * `confirmIdentity()`. Throws if it's the only way the user can log in.
   */
  async deletePasskey(id: string) {
    const response = await this.post({ id, method: 'webAuthnDeleteCredential' })
    const json = await response.json()

    if (!response.ok) {
      throw new WebAuthnPasskeyError(
        json.error,
        getPasskeyErrorCode(json.errorCode),
      )
    }

    return true
  }

  private post(body: Record<string, unknown>) {
    return fetch(this.getAuthApiUrl(), {
      credentials: 'include',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  }

  private async postSignup(body: Record<string, unknown>) {
    const response = await this.post(body)
    const json = await response.json()

    if (!response.ok) {
      // The app can configure this message, so it's not changed here
      throw new WebAuthnSignupError(json.error)
    }

    return json
  }
}

export type WebAuthnClientType = typeof WebAuthnClient

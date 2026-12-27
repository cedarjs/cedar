import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/browser'

import { toErrorCode } from './errorCode.js'
import type { DbAuthErrorCode } from './errorCode.js'

class WebAuthnRegistrationError extends Error {
  code: DbAuthErrorCode

  constructor(message: string, code: DbAuthErrorCode = 'failed') {
    super(message)
    this.name = 'WebAuthnRegistrationError'
    this.code = code
  }
}

class WebAuthnSignupError extends Error {
  code: DbAuthErrorCode

  constructor(message: string, code: DbAuthErrorCode = 'failed') {
    super(message)
    this.name = 'WebAuthnSignupError'
    this.code = code
  }
}

class WebAuthnSignupCanceledError extends WebAuthnSignupError {
  constructor() {
    super('The passkey signup was canceled or timed out', 'canceled')
    this.name = 'WebAuthnSignupCanceledError'
  }
}

class WebAuthnConfirmError extends Error {
  code: DbAuthErrorCode

  constructor(message: string, code: DbAuthErrorCode = 'failed') {
    super(message)
    this.name = 'WebAuthnConfirmError'
    this.code = code
  }
}

class WebAuthnPasskeyError extends Error {
  code: DbAuthErrorCode

  constructor(message: string, code: DbAuthErrorCode = 'failed') {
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
  /**
   * The user's own name for it, or `null`. Only there if
   * `webAuthn.credentialFields.name` is set on the api side
   */
  name?: string | null
  /** The fields in `webAuthn.allowedCredentialFields` on the api side */
  [field: string]: unknown
}

class WebAuthnAuthenticationError extends Error {
  code: DbAuthErrorCode

  constructor(message: string, code: DbAuthErrorCode = 'failed') {
    super(message)
    this.name = 'WebAuthnAuthenticationError'
    this.code = code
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
    super('WebAuthn device not found', 'passkey_not_found')
    this.name = 'WebAuthnDeviceNotFoundError'
  }
}

class WebAuthnCanceledError extends WebAuthnAuthenticationError {
  constructor() {
    super('The passkey login was canceled or timed out', 'canceled')
    this.name = 'WebAuthnCanceledError'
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
          toErrorCode(options.errorCode),
        )
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      console.error(message)

      if (e instanceof WebAuthnAuthenticationError) {
        throw e
      }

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
        const errorCode = toErrorCode(options.errorCode)

        // The user picked a passkey that the server doesn't have
        if (errorCode === 'passkey_not_found') {
          throw new WebAuthnDeviceNotFoundError()
        }

        // The message can come from the app, so it's not changed here
        throw new WebAuthnAuthenticationError(options.error, errorCode)
      }
    } catch (e) {
      if (e instanceof WebAuthnAuthenticationError) {
        throw e
      }

      const message = e instanceof Error ? e.message : String(e)
      if (
        message.match(
          /No available authenticator recognized any of the allowed credentials/,
        )
      ) {
        throw new WebAuthnNoAuthenticatorError()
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
          toErrorCode(options.errorCode),
        )
      }
    } catch (e) {
      if (e instanceof WebAuthnRegistrationError) {
        // The app can ask the user to confirm who they are, and then try again
        if (e.code !== 'confirmation_required') {
          console.error(e)
        }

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
   *
   * `webAuthn.type` on the api side decides what kind of device the browser asks
   * for. With `device: 'other'` it always asks for another device than this one,
   * usually a phone that the user scans a QR code with.
   */
  async register({ device }: { device?: 'other' } = {}) {
    this.stopAutofill?.()

    const options = await this.registrationOptions()

    if (device === 'other') {
      options.authenticatorSelection = {
        ...options.authenticatorSelection,
        authenticatorAttachment: 'cross-platform',
      }
      // Browsers that support hints show the QR code first
      options.hints = ['hybrid']
    }

    let regResponse

    const { startRegistration } = await import('@simplewebauthn/browser')

    try {
      regResponse = await startRegistration({ optionsJSON: options })
    } catch (e) {
      if (e instanceof Error && e.name === 'InvalidStateError') {
        throw new WebAuthnAlreadyRegisteredError()
      } else if (e instanceof Error && e.name === 'NotAllowedError') {
        // Browsers don't tell why, to protect the user's privacy
        throw new WebAuthnRegistrationError(
          'Adding the passkey was canceled or timed out',
          'canceled',
        )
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
          toErrorCode(options.errorCode),
        )
      }
    } catch (e) {
      if (e instanceof WebAuthnRegistrationError) {
        throw e
      }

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
          throw new WebAuthnConfirmError(
            'You are not logged in',
            'not_authenticated',
          )
        }

        const json = JSON.parse(text)

        if (!response.ok) {
          throw new WebAuthnConfirmError(
            json.error,
            toErrorCode(json.errorCode),
          )
        }

        return true
      }

      const optionsResponse = await fetch(
        `${this.getAuthApiUrl()}?method=webAuthnConfirmOptions`,
        { credentials: 'include' },
      )
      const optionsJSON = await optionsResponse.json()

      if (!optionsResponse.ok) {
        throw new WebAuthnConfirmError(
          optionsJSON.error,
          toErrorCode(optionsJSON.errorCode),
        )
      }

      const { startAuthentication } = await import('@simplewebauthn/browser')
      const assertion = await startAuthentication({ optionsJSON })

      const response = await this.post({
        ...assertion,
        method: 'webAuthnConfirm',
      })
      const json = await response.json()

      if (!response.ok) {
        throw new WebAuthnConfirmError(json.error, toErrorCode(json.errorCode))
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
      throw new WebAuthnPasskeyError(json.error, toErrorCode(json.errorCode))
    }

    return json
  }

  /**
   * Saves the logged in user's own name for one of their passkeys. An empty name
   * removes it. Needs `webAuthn.credentialFields.name` on the api side.
   */
  async renamePasskey(id: string, name: string) {
    const response = await this.post({
      id,
      name,
      method: 'webAuthnRenameCredential',
    })
    const json = await response.json()

    if (!response.ok) {
      throw new WebAuthnPasskeyError(json.error, toErrorCode(json.errorCode))
    }

    return true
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
      throw new WebAuthnPasskeyError(json.error, toErrorCode(json.errorCode))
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
      throw new WebAuthnSignupError(json.error, toErrorCode(json.errorCode))
    }

    return json
  }
}

export type WebAuthnClientType = typeof WebAuthnClient

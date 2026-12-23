class WebAuthnRegistrationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WebAuthnRegistrationError'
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

export default class WebAuthnClient {
  authApiUrl = ''
  private onAuthenticated: (() => void) | undefined

  private getAuthApiUrl() {
    return this.authApiUrl || `${RWJS_API_URL}/auth`
  }

  setAuthApiUrl(authApiUrl?: string) {
    if (authApiUrl) {
      this.authApiUrl = authApiUrl
    }
  }

  /** Sets a function to call when `authenticate()` has logged the user in */
  setOnAuthenticated(onAuthenticated: () => void) {
    this.onAuthenticated = onAuthenticated
  }

  async isSupported() {
    const { browserSupportsWebAuthn } = await import('@simplewebauthn/browser')
    return browserSupportsWebAuthn()
  }

  isEnabled() {
    if (typeof window === 'undefined') {
      return false
    }

    return !!/\bwebAuthn\b/.test(document.cookie)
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
    const authOptions = await this.authenticationOptions()
    const { startAuthentication } = await import('@simplewebauthn/browser')

    try {
      const browserResponse = await startAuthentication({
        optionsJSON: authOptions,
      })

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
        )
      }
    } catch (e) {
      console.error(e)
      throw new WebAuthnRegistrationError(
        `Could not start registration: ${e instanceof Error ? e.message : String(e)}`,
      )
    }

    return options
  }

  async register() {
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
}

export type WebAuthnClientType = typeof WebAuthnClient

class WebAuthnRegistrationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WebAuthnRegistrationError'
  }
}

class WebAuthnAuthenticationError extends Error {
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

export interface AuthenticateOptions {
  /**
   * Let the user pick any of the passkeys they have for this site, without
   * the server knowing who they are beforehand. It works in browsers where
   * the user has never logged in, for example with a synced passkey.
   *
   * By default, the user is identified by the `webAuthn` cookie, or by their
   * session, and can only use credentials that belong to them.
   */
  discoverable?: boolean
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

  private async authenticationOptions(discoverable: boolean) {
    const query = discoverable
      ? 'method=webAuthnAuthOptions&discoverable=true'
      : 'method=webAuthnAuthOptions'
    let options

    try {
      const xhr = new XMLHttpRequest()
      xhr.withCredentials = true
      xhr.open('GET', `${this.getAuthApiUrl()}?${query}`, false)
      xhr.setRequestHeader('content-type', 'application/json')
      xhr.send(null)

      options = JSON.parse(xhr.responseText)

      if (xhr.status !== 200) {
        if (options.error?.match(/username and password/)) {
          throw new WebAuthnDeviceNotFoundError()
        } else {
          throw new WebAuthnAuthenticationError(
            `Could not start authentication: ${options.error}`,
          )
        }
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

  async authenticate({ discoverable = false }: AuthenticateOptions = {}) {
    const authOptions = await this.authenticationOptions(discoverable)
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
          ...(discoverable && { discoverable }),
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

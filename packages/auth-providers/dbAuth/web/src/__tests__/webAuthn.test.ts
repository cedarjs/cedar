import { startAuthentication, startRegistration } from '@simplewebauthn/browser'
import { vi, beforeEach, describe, it, expect } from 'vitest'

import { createDbAuthClient } from '../dbAuth.js'
import WebAuthnClient from '../webAuthn.js'

globalThis.RWJS_API_URL = '/.redwood/functions'

vi.mock('@simplewebauthn/browser', () => {
  return {
    platformAuthenticatorIsAvailable: () => {},
    startRegistration: vi.fn(),
    startAuthentication: vi.fn(),
  }
})

vi.mock('@whatwg-node/fetch', () => {
  return ''
})

const mockOpen = vi.fn()
const mockSend = vi.fn()

const xhrMock: Partial<XMLHttpRequest> = {
  open: mockOpen,
  send: mockSend,
  setRequestHeader: vi.fn(),
  readyState: 4,
  status: 200,
  responseText: '{}',
}

vi.spyOn(global, 'XMLHttpRequest').mockImplementation(
  // Vitest 4 calls mock implementations with `new` when the source code does
  // `new XMLHttpRequest()`, so the implementation must be constructible.
  // A regular function (not an arrow function) that returns the partial mock
  // satisfies that: `new fn()` yields the returned object.
  function () {
    // The partial mock covers everything WebAuthnClient uses
    return xhrMock as XMLHttpRequest
  },
)

function clearCookies() {
  document.cookie.split(';').forEach(function (c) {
    document.cookie = c
      .replace(/^ +/, '')
      .replace(/=.*/, '=;expires=' + new Date().toUTCString() + ';path=/')
  })
}

beforeEach(() => {
  mockOpen.mockClear()
  mockSend.mockClear()
  clearCookies()
})

describe('webAuthn', () => {
  it('can be constructed', () => {
    const webAuthnClient = new WebAuthnClient()

    expect(webAuthnClient).not.toBeNull()
    expect(webAuthnClient).not.toBe(undefined)
  })

  it('uses default rwjs api url when calling authenticate()', async () => {
    const webAuthnClient = new WebAuthnClient()
    await webAuthnClient.authenticate()

    expect(mockOpen).toBeCalledWith(
      'GET',
      `${globalThis.RWJS_API_URL}/auth?method=webAuthnAuthOptions`,
      false,
    )
    expect(mockOpen).toBeCalledWith(
      'POST',
      `${globalThis.RWJS_API_URL}/auth`,
      false,
    )
    expect(mockSend).toBeCalledWith(
      expect.stringMatching(/"method":"webAuthnAuthenticate"/),
    )
    expect(mockOpen).toHaveBeenCalledTimes(2)
  })

  it('can be configured with a custom api auth url for authenticate()', async () => {
    const webAuthnClient = new WebAuthnClient()
    webAuthnClient.setAuthApiUrl('/.redwood/functions/webauthn')
    await webAuthnClient.authenticate()

    expect(mockOpen).toBeCalledWith(
      'GET',
      '/.redwood/functions/webauthn?method=webAuthnAuthOptions',
      false,
    )
    expect(mockOpen).toBeCalledWith(
      'POST',
      '/.redwood/functions/webauthn',
      false,
    )
    expect(mockSend).toBeCalledWith(
      expect.stringMatching(/"method":"webAuthnAuthenticate"/),
    )
    expect(mockOpen).toHaveBeenCalledTimes(2)
  })

  it.each([
    {
      response: { error: 'Not here', errorCode: 'passkey_not_found' },
      name: 'WebAuthnDeviceNotFoundError',
      message: 'WebAuthn device not found',
      code: 'passkey_not_found',
    },
    {
      response: { error: 'You are banned', errorCode: 'login_rejected' },
      name: 'WebAuthnAuthenticationError',
      message: 'You are banned',
      code: 'login_rejected',
    },
    {
      response: { error: 'Something new', errorCode: 'unknown_code' },
      name: 'WebAuthnAuthenticationError',
      message: 'Something new',
      code: 'failed',
    },
  ])('tells why the server said no: $code', async ({ response, ...error }) => {
    mockSend.mockImplementation((body) => {
      if (body) {
        xhrMock.status = 400
        xhrMock.responseText = JSON.stringify(response)
      }
    })

    try {
      await expect(new WebAuthnClient().authenticate()).rejects.toMatchObject(
        error,
      )
    } finally {
      mockSend.mockReset()
      xhrMock.status = 200
      xhrMock.responseText = '{}'
    }
  })

  it('makes the dbAuth client fetch a new token after a login', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => new Response(''))
    const webAuthnClient = new WebAuthnClient()
    const dbAuthClient = createDbAuthClient({
      webAuthn: webAuthnClient,
      middleware: false,
    })

    expect(await dbAuthClient.getToken()).toBeNull()

    fetchMock.mockImplementation(async () => new Response('token'))
    await webAuthnClient.authenticate()

    expect(await dbAuthClient.getToken()).toBe('token')
    fetchMock.mockRestore()
  })

  describe('a token request that was sent before the login', () => {
    const startOldRequest = () => {
      const oldRequest = Promise.withResolvers<Response>()
      const fetchMock = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementationOnce(() => oldRequest.promise)
        .mockImplementation(async () => new Response('token'))
      const webAuthnClient = new WebAuthnClient()
      const dbAuthClient = createDbAuthClient({
        webAuthn: webAuthnClient,
        middleware: false,
      })
      const oldToken = dbAuthClient.getToken()

      return { oldRequest, oldToken, fetchMock, webAuthnClient, dbAuthClient }
    }

    it('is not reused after the login', async () => {
      const { oldRequest, oldToken, fetchMock, webAuthnClient, dbAuthClient } =
        startOldRequest()

      await webAuthnClient.authenticate()
      expect(await dbAuthClient.getToken()).toBe('token')

      // The late response says that nobody is logged in. Whoever asked for it
      // gets the new token, and so does everyone after them
      oldRequest.resolve(new Response(''))
      expect(await oldToken).toBe('token')
      expect(await dbAuthClient.getToken()).toBe('token')
      expect(fetchMock).toHaveBeenCalledTimes(2)
      fetchMock.mockRestore()
    })

    it('gives the new token if it fails after the login', async () => {
      const { oldRequest, oldToken, fetchMock, webAuthnClient } =
        startOldRequest()

      await webAuthnClient.authenticate()
      oldRequest.reject(new Error('Network error'))

      expect(await oldToken).toBe('token')
      fetchMock.mockRestore()
    })
  })

  it('does not cache a token that was fetched during a login', async () => {
    const loginRequest = Promise.withResolvers<Response>()
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(() => loginRequest.promise)
      .mockImplementationOnce(async () => new Response(''))
      .mockImplementation(async () => new Response('token'))
    const dbAuthClient = createDbAuthClient({ middleware: false })

    const login = dbAuthClient.login({ username: 'user', password: 'pass' })
    expect(await dbAuthClient.getToken()).toBeNull()

    loginRequest.resolve(new Response('{}'))
    await login
    expect(await dbAuthClient.getToken()).toBe('token')
    fetchMock.mockRestore()
  })

  it('is used by login({ webAuthn: true })', async () => {
    const dbAuthClient = createDbAuthClient({
      webAuthn: new WebAuthnClient(),
      middleware: false,
    })

    expect(await dbAuthClient.login({ webAuthn: true })).toEqual({})
    expect(mockSend).toHaveBeenLastCalledWith(
      JSON.stringify({ method: 'webAuthnAuthenticate' }),
    )
  })

  it('makes login({ webAuthn: true }) return errors', async () => {
    const webAuthnClient = new WebAuthnClient()
    const dbAuthClient = createDbAuthClient({
      webAuthn: webAuthnClient,
      middleware: false,
    })
    const canceled = new Error('See: https://www.w3.org/TR/webauthn-2/')
    canceled.name = 'NotAllowedError'
    vi.mocked(startAuthentication).mockRejectedValueOnce(canceled)

    expect(await dbAuthClient.login({ webAuthn: true })).toEqual({
      error: 'The passkey login was canceled or timed out',
      errorCode: 'canceled',
    })

    vi.mocked(startAuthentication).mockRejectedValueOnce(new Error('Other'))
    expect(await dbAuthClient.login({ webAuthn: true })).toEqual({
      error: 'Error while authenticating: Other',
      errorCode: 'failed',
    })
  })

  it('has to be set up for login({ webAuthn: true })', async () => {
    await expect(
      createDbAuthClient({ middleware: false }).login({ webAuthn: true }),
    ).rejects.toThrow('createDbAuthClient()')
  })

  it('tells when the user has to confirm who they are before register()', async () => {
    xhrMock.status = 403
    xhrMock.responseText =
      '{"error":"Confirm who you are","errorCode":"confirmation_required"}'

    try {
      await expect(new WebAuthnClient().register()).rejects.toMatchObject({
        name: 'WebAuthnRegistrationError',
        code: 'confirmation_required',
      })
      expect(mockSend).toHaveBeenCalledOnce()
    } finally {
      xhrMock.status = 200
      xhrMock.responseText = '{}'
    }
  })

  it('tells when the user cancels register()', async () => {
    const canceled = new Error('See: https://www.w3.org/TR/webauthn-2/')
    canceled.name = 'NotAllowedError'
    vi.mocked(startRegistration).mockRejectedValueOnce(canceled)

    await expect(new WebAuthnClient().register()).rejects.toMatchObject({
      name: 'WebAuthnRegistrationError',
      message: 'Adding the passkey was canceled or timed out',
      code: 'canceled',
    })
  })

  it('asks for another device in register() only when told to', async () => {
    const options = {
      challenge: 'the-challenge',
      authenticatorSelection: { residentKey: 'required' },
      hints: [],
    }
    xhrMock.responseText = JSON.stringify(options)

    try {
      await new WebAuthnClient().register()
      await new WebAuthnClient().register({ device: 'other' })
    } finally {
      xhrMock.responseText = '{}'
    }

    expect(vi.mocked(startRegistration).mock.calls.slice(-2)).toEqual([
      [{ optionsJSON: options }],
      [
        {
          optionsJSON: {
            challenge: 'the-challenge',
            authenticatorSelection: {
              residentKey: 'required',
              authenticatorAttachment: 'cross-platform',
            },
            hints: ['hybrid'],
          },
        },
      ],
    ])
  })

  it('uses default rwjs api url when calling register()', async () => {
    const webAuthnClient = new WebAuthnClient()
    await webAuthnClient.register()

    expect(mockOpen).toBeCalledWith(
      'GET',
      `${globalThis.RWJS_API_URL}/auth?method=webAuthnRegOptions`,
      false,
    )
    expect(mockOpen).toBeCalledWith(
      'POST',
      `${globalThis.RWJS_API_URL}/auth`,
      false,
    )
    expect(mockSend).toBeCalledWith(
      expect.stringMatching(/"method":"webAuthnRegister"/),
    )
    expect(mockOpen).toHaveBeenCalledTimes(2)
  })

  it('can be configured with a custom api auth url for register()', async () => {
    const webAuthnClient = new WebAuthnClient()
    webAuthnClient.setAuthApiUrl('/.redwood/functions/webauthn')
    await webAuthnClient.register()

    expect(mockOpen).toBeCalledWith(
      'GET',
      '/.redwood/functions/webauthn?method=webAuthnRegOptions',
      false,
    )
    expect(mockOpen).toBeCalledWith(
      'POST',
      '/.redwood/functions/webauthn',
      false,
    )
    expect(mockSend).toBeCalledWith(
      expect.stringMatching(/"method":"webAuthnRegister"/),
    )
    expect(mockOpen).toHaveBeenCalledTimes(2)
  })
})

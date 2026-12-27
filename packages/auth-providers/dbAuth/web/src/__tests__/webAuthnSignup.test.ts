import { startRegistration } from '@simplewebauthn/browser'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createDbAuthClient } from '../dbAuth.js'
import WebAuthnClient from '../webAuthn.js'

vi.mock('@simplewebauthn/browser', () => ({ startRegistration: vi.fn() }))

const AUTH_URL = '/.api/functions/auth'
const OPTIONS = { challenge: 'the-challenge' }
const PASSKEY = { id: 'the-passkey' }

const mockFetch = vi.fn<typeof fetch>()

const respondWith = (...responses: [status: number, body: unknown][]) => {
  for (const [status, body] of responses) {
    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify(body), { status }),
    )
  }
}

const getRequests = () => {
  return mockFetch.mock.calls.map(([url, init]) => ({
    url,
    method: init?.method,
    body: init?.body && JSON.parse(String(init.body)),
  }))
}

const signUpError = (name: string, message: string) => {
  return Object.assign(new Error(message), { name })
}

beforeEach(() => {
  vi.stubGlobal('fetch', mockFetch)
  mockFetch.mockReset()
  // The client passes on whatever the browser returns
  vi.mocked(startRegistration)
    .mockReset()
    .mockResolvedValue(PASSKEY as Awaited<ReturnType<typeof startRegistration>>)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const createClient = () => {
  return createDbAuthClient({
    webAuthn: new WebAuthnClient(),
    dbAuthUrl: AUTH_URL,
    middleware: false,
  })
}

describe('signUp({ webAuthn: true })', () => {
  it('creates a passkey and then the user', async () => {
    respondWith([200, OPTIONS], [201, { id: 7 }])

    const response = await createClient().signup({
      username: 'ada',
      name: 'Ada',
      webAuthn: true,
    })

    expect(response).toEqual({ id: 7 })
    expect(startRegistration).toHaveBeenCalledExactlyOnceWith({
      optionsJSON: OPTIONS,
    })
    expect(getRequests()).toEqual([
      {
        url: AUTH_URL,
        method: 'POST',
        body: { method: 'webAuthnSignupOptions', username: 'ada' },
      },
      {
        url: AUTH_URL,
        method: 'POST',
        body: {
          method: 'webAuthnSignup',
          username: 'ada',
          name: 'Ada',
          passkey: PASSKEY,
        },
      },
    ])
  })

  it('returns the message from the signup handler', async () => {
    respondWith([200, OPTIONS], [201, { message: 'Verify your email' }])

    expect(
      await createClient().signup({ username: 'ada', webAuthn: true }),
    ).toEqual({ message: 'Verify your email' })
  })

  it('does not open a prompt when the server rejects the username', async () => {
    respondWith([400, { error: 'Taken' }])

    expect(
      await createClient().signup({ username: 'ada', webAuthn: true }),
    ).toEqual({ error: 'Taken', errorCode: 'failed' })
    expect(startRegistration).not.toHaveBeenCalled()
  })

  it.each([
    {
      browserError: signUpError('NotAllowedError', 'Not allowed'),
      error: 'The passkey signup was canceled or timed out',
      errorCode: 'canceled',
    },
    {
      browserError: signUpError('SecurityError', 'Wrong domain'),
      error: 'Could not create a passkey: Wrong domain',
      errorCode: 'failed',
    },
  ])(
    'does not create a user after a $browserError.name',
    async ({ browserError, error, errorCode }) => {
      respondWith([200, OPTIONS])
      vi.mocked(startRegistration).mockRejectedValue(browserError)

      expect(
        await createClient().signup({ username: 'ada', webAuthn: true }),
      ).toEqual({ error, errorCode })
      expect(mockFetch).toHaveBeenCalledTimes(1)
    },
  )

  it('returns the error when the user could not be created', async () => {
    respondWith([200, OPTIONS], [400, { error: 'No more users' }])

    expect(
      await createClient().signup({ username: 'ada', webAuthn: true }),
    ).toEqual({ error: 'No more users', errorCode: 'failed' })
  })

  it('gets a new token when the user has been created', async () => {
    const client = createClient()
    mockFetch.mockResolvedValueOnce(new Response(''))
    expect(await client.getToken()).toBeNull()

    respondWith([200, OPTIONS], [201, { id: 7 }])
    await client.signup({ username: 'ada', webAuthn: true })

    mockFetch.mockResolvedValueOnce(new Response('7'))
    expect(await client.getToken()).toBe('7')
  })

  it('throws when there is no WebAuthn client', async () => {
    const client = createDbAuthClient({ middleware: false })

    await expect(
      client.signup({ username: 'ada', webAuthn: true }),
    ).rejects.toThrow('To sign up with a passkey you have to pass')
  })

  it('leaves signups with a password as they are', async () => {
    respondWith([201, { id: 7 }])

    await createClient().signup({ username: 'ada', password: 'secret' })

    expect(getRequests()).toEqual([
      {
        url: AUTH_URL,
        method: 'POST',
        body: { method: 'signup', username: 'ada', password: 'secret' },
      },
    ])
  })
})

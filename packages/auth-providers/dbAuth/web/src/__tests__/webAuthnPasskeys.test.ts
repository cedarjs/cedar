import { startAuthentication } from '@simplewebauthn/browser'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import WebAuthnClient from '../webAuthn.js'

vi.mock('@simplewebauthn/browser', () => ({ startAuthentication: vi.fn() }))

const AUTH_URL = '/.api/functions/auth'

const mockFetch = vi.fn<typeof fetch>()

const respondWith = (status: number, body: unknown) => {
  mockFetch.mockResolvedValueOnce(
    new Response(JSON.stringify(body), { status }),
  )
}

const createClient = () => {
  const client = new WebAuthnClient()
  client.setAuthApiUrl(AUTH_URL)
  return client
}

beforeEach(() => {
  vi.stubGlobal('fetch', mockFetch)
  mockFetch.mockReset()
  vi.mocked(startAuthentication).mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('getPasskeys()', () => {
  it("returns the user's passkeys", async () => {
    const passkeys = [{ id: 'the-passkey', transports: ['internal'] }]
    respondWith(200, passkeys)

    expect(await createClient().getPasskeys()).toEqual(passkeys)
    expect(mockFetch).toHaveBeenCalledExactlyOnceWith(
      `${AUTH_URL}?method=webAuthnCredentials`,
      { credentials: 'include' },
    )
  })

  it('throws with the message from the server', async () => {
    respondWith(400, { error: 'Not logged in' })

    await expect(createClient().getPasskeys()).rejects.toThrow('Not logged in')
  })
})

describe('renamePasskey()', () => {
  it('sends the name to the server', async () => {
    respondWith(200, true)

    expect(await createClient().renamePasskey('the-passkey', 'Pixel')).toBe(
      true,
    )
    expect(mockFetch).toHaveBeenCalledExactlyOnceWith(
      AUTH_URL,
      expect.objectContaining({
        method: 'POST',
        body: '{"id":"the-passkey","name":"Pixel","method":"webAuthnRenameCredential"}',
      }),
    )
  })

  it('throws with the message from the server', async () => {
    respondWith(400, { error: 'The name is too long' })

    await expect(createClient().renamePasskey('id', 'Pixel')).rejects.toThrow(
      'The name is too long',
    )
  })
})

describe('deletePasskey()', () => {
  it('deletes the passkey', async () => {
    respondWith(200, true)

    expect(await createClient().deletePasskey('the-passkey')).toBe(true)
    expect(mockFetch).toHaveBeenCalledExactlyOnceWith(AUTH_URL, {
      credentials: 'include',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"id":"the-passkey","method":"webAuthnDeleteCredential"}',
    })
  })

  it('throws with the message from the server', async () => {
    respondWith(400, { error: 'This passkey is the only way to log in' })

    await expect(createClient().deletePasskey('the-passkey')).rejects.toThrow(
      'This passkey is the only way to log in',
    )
  })

  it('tells when the user has to confirm who they are', async () => {
    respondWith(403, { error: 'Confirm', errorCode: 'confirmation_required' })
    await expect(createClient().deletePasskey('id')).rejects.toMatchObject({
      message: 'Confirm',
      code: 'confirmation_required',
    })

    respondWith(400, { error: 'Other' })
    await expect(createClient().deletePasskey('id')).rejects.toMatchObject({
      code: 'failed',
    })
  })
})

describe('confirmIdentity()', () => {
  const OPTIONS = { challenge: 'the-challenge' }

  it('sends the response from the passkey to the server', async () => {
    respondWith(200, OPTIONS)
    respondWith(200, true)
    // The client passes on whatever the browser returns
    vi.mocked(startAuthentication).mockResolvedValue({
      id: 'the-passkey',
    } as Awaited<ReturnType<typeof startAuthentication>>)

    expect(await createClient().confirmIdentity()).toBe(true)
    expect(startAuthentication).toHaveBeenCalledExactlyOnceWith({
      optionsJSON: OPTIONS,
    })
    expect(mockFetch.mock.calls).toEqual([
      [`${AUTH_URL}?method=webAuthnConfirmOptions`, { credentials: 'include' }],
      [
        AUTH_URL,
        expect.objectContaining({
          method: 'POST',
          body: '{"id":"the-passkey","method":"webAuthnConfirm"}',
        }),
      ],
    ])
  })

  it('sends the password to the server when it gets one', async () => {
    respondWith(200, true)
    expect(await createClient().confirmIdentity({ password: 'pw' })).toBe(true)

    respondWith(400, {
      error: 'Incorrect password',
      errorCode: 'invalid_credentials',
    })
    await expect(
      createClient().confirmIdentity({ password: '' }),
    ).rejects.toMatchObject({
      message: 'Incorrect password',
      code: 'invalid_credentials',
    })

    expect(mockFetch.mock.calls.map(([, init]) => init?.body)).toEqual([
      '{"password":"pw","method":"confirmPassword"}',
      '{"password":"","method":"confirmPassword"}',
    ])
    expect(startAuthentication).not.toHaveBeenCalled()
  })

  it('throws when the server logs the user out', async () => {
    mockFetch.mockResolvedValueOnce(new Response(''))

    await expect(
      createClient().confirmIdentity({ password: 'pw' }),
    ).rejects.toMatchObject({
      name: 'WebAuthnConfirmError',
      message: 'You are not logged in',
      code: 'not_authenticated',
    })
  })

  it('does not open the prompt when the server says no', async () => {
    respondWith(400, {
      error: "You don't have a passkey",
      errorCode: 'passkey_not_found',
    })

    await expect(createClient().confirmIdentity()).rejects.toMatchObject({
      message: "You don't have a passkey",
      code: 'passkey_not_found',
    })
    expect(startAuthentication).not.toHaveBeenCalled()
  })

  it.each([
    ['NotAllowedError', 'canceled'],
    ['SecurityError', 'failed'],
  ])('throws when the browser throws a %s', async (name, code) => {
    respondWith(200, OPTIONS)
    vi.mocked(startAuthentication).mockRejectedValue(
      Object.assign(new Error('from the browser'), { name }),
    )

    await expect(createClient().confirmIdentity()).rejects.toMatchObject({
      code,
    })
    expect(mockFetch).toHaveBeenCalledOnce()
  })

  it('throws an error with a code when it does not get an answer', async () => {
    const passkey = { id: 'the-passkey' } as Awaited<
      ReturnType<typeof startAuthentication>
    >
    vi.mocked(startAuthentication).mockResolvedValue(passkey)
    const offline = () => mockFetch.mockRejectedValueOnce(new Error('offline'))
    const htmlPage = () => mockFetch.mockResolvedValueOnce(new Response('<p>'))

    for (const failure of [offline, htmlPage]) {
      failure()
      await expect(createClient().confirmIdentity()).rejects.toMatchObject({
        name: 'WebAuthnConfirmError',
        code: 'failed',
      })

      respondWith(200, OPTIONS)
      failure()
      await expect(createClient().confirmIdentity()).rejects.toMatchObject({
        name: 'WebAuthnConfirmError',
        code: 'failed',
      })
    }
  })

  it('throws when the server rejects the passkey', async () => {
    respondWith(200, OPTIONS)
    respondWith(400, {
      error: 'Credentials not found',
      errorCode: 'passkey_not_found',
    })

    await expect(createClient().confirmIdentity()).rejects.toMatchObject({
      message: 'Credentials not found',
      code: 'passkey_not_found',
    })
  })
})

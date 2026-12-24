import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import WebAuthnClient from '../webAuthn.js'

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
})

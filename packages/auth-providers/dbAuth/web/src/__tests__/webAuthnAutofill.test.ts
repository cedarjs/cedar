import {
  browserSupportsWebAuthnAutofill,
  WebAuthnAbortService,
} from '@simplewebauthn/browser'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createDbAuthClient } from '../dbAuth.js'
import WebAuthnClient from '../webAuthn.js'

globalThis.RWJS_API_URL = '/.redwood/functions'

const TIMEOUT = 600_000
const REFRESH_AFTER = TIMEOUT * 0.8

/** The calls to `startAuthentication()`, in order */
const prompts: {
  options: unknown
  pick: () => void
  fail: (e: Error) => void
}[] = []

// Works like the real one: only one prompt can be open, so a new one aborts the
// one before it
vi.mock('@simplewebauthn/browser', () => {
  let abort: (() => void) | undefined

  const WebAuthnAbortService = {
    cancelCeremony: vi.fn(() => {
      abort?.()
      abort = undefined
    }),
  }

  return {
    WebAuthnAbortService,
    browserSupportsWebAuthnAutofill: vi.fn(async () => true),
    startRegistration: vi.fn(async () => ({})),
    startAuthentication: vi.fn((options: unknown) => {
      abort?.()

      return new Promise((resolve, reject) => {
        abort = () => reject(new Error('aborted'))
        prompts.push({
          options,
          pick: () => resolve({ id: 'passkey-id' }),
          fail: reject,
        })
      })
    }),
  }
})

const xhr = {
  open: vi.fn(),
  send: vi.fn(),
  setRequestHeader: vi.fn(),
  status: 200,
  responseText: '{}',
}

const fetchMock = vi.fn<typeof fetch>()

const setHidden = (hidden: boolean) => {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(hidden)
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  vi.useFakeTimers()
  prompts.length = 0
  xhr.status = 200
  xhr.responseText = '{}'
  fetchMock.mockImplementation(async () =>
    Response.json({ challenge: 'challenge', timeout: TIMEOUT }),
  )
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal(
    'XMLHttpRequest',
    vi.fn(function () {
      return xhr
    }),
  )
})

afterEach(() => {
  WebAuthnAbortService.cancelCeremony()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

const createClients = () => {
  const webAuthn = new WebAuthnClient()

  return {
    webAuthn,
    dbAuth: createDbAuthClient({ webAuthn, middleware: false }),
  }
}

/** Starts an autofill login, and waits until the browser offers passkeys */
const startAutofill = async (webAuthn: WebAuthnClient) => {
  const controller = new AbortController()
  const login = webAuthn.authenticateWithAutofill({ signal: controller.signal })
  // Tests that expect a rejection await `login` later than it rejects
  login.catch(() => {})
  await vi.waitFor(() => expect(prompts).toHaveLength(1))

  return { login, controller }
}

const autofillError = { name: 'WebAuthnAutofillError' }

describe('authenticateWithAutofill()', () => {
  it('logs in with the passkey that the user picks', async () => {
    const { webAuthn } = createClients()
    const { login } = await startAutofill(webAuthn)

    expect(fetchMock).toHaveBeenCalledWith(
      '/.redwood/functions/auth?method=webAuthnAuthOptions&autofill=true',
      expect.objectContaining({ credentials: 'include' }),
    )
    expect(prompts[0].options).toEqual({
      optionsJSON: { challenge: 'challenge', timeout: TIMEOUT },
      useBrowserAutofill: true,
    })
    expect(xhr.send).not.toHaveBeenCalled()

    prompts[0].pick()

    expect(await login).toBe(true)
    expect(xhr.send).toHaveBeenCalledWith(
      JSON.stringify({ method: 'webAuthnAuthenticate', id: 'passkey-id' }),
    )
  })

  it('does not send any requests when the browser does not support it', async () => {
    vi.mocked(browserSupportsWebAuthnAutofill).mockResolvedValueOnce(false)

    await expect(
      createClients().webAuthn.authenticateWithAutofill(),
    ).rejects.toMatchObject(autofillError)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects when the server does not send any options', async () => {
    const consoleError = vi.spyOn(console, 'error').mockReturnValue()
    fetchMock.mockImplementation(async () =>
      Response.json({ error: 'WebAuthn is not enabled' }, { status: 400 }),
    )

    await expect(
      createClients().webAuthn.authenticateWithAutofill(),
    ).rejects.toThrow('WebAuthn is not enabled')
    expect(consoleError).toHaveBeenCalledOnce()
    expect(prompts).toHaveLength(0)
  })

  it('stops when the signal is aborted', async () => {
    const { login, controller } = await startAutofill(createClients().webAuthn)

    controller.abort()

    await expect(login).rejects.toMatchObject(autofillError)
    await vi.advanceTimersByTimeAsync(TIMEOUT)
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('does not start when the signal is already aborted', async () => {
    await expect(
      createClients().webAuthn.authenticateWithAutofill({
        signal: AbortSignal.abort(),
      }),
    ).rejects.toMatchObject(autofillError)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(['authenticate', 'register', 'authenticateWithAutofill'] as const)(
    'stops when %s() is called',
    async (method) => {
      const { webAuthn } = createClients()
      const { login, controller } = await startAutofill(webAuthn)

      webAuthn[method]().catch(() => {})
      await expect(login).rejects.toMatchObject(autofillError)

      // It's not in charge of the new prompt
      vi.mocked(WebAuthnAbortService.cancelCeremony).mockClear()
      controller.abort()
      expect(WebAuthnAbortService.cancelCeremony).not.toHaveBeenCalled()
    },
  )

  it('gets new options before the server stops accepting the old ones', async () => {
    const { login } = await startAutofill(createClients().webAuthn)

    await vi.advanceTimersByTimeAsync(REFRESH_AFTER - 1000)
    expect(prompts).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(prompts).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(REFRESH_AFTER)
    expect(prompts).toHaveLength(3)

    prompts[2].pick()
    expect(await login).toBe(true)
  })

  it('waits with new options while the page is in the background', async () => {
    const { login } = await startAutofill(createClients().webAuthn)

    setHidden(true)
    await vi.advanceTimersByTimeAsync(TIMEOUT * 5)
    expect(fetchMock).toHaveBeenCalledOnce()

    setHidden(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(prompts).toHaveLength(2)

    // The new options have time left, so switching tabs doesn't matter
    setHidden(true)
    setHidden(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(prompts).toHaveLength(2)

    prompts[1].pick()
    expect(await login).toBe(true)
  })
})

describe("login({ webAuthn: 'autofill' })", () => {
  it('returns the result when the user has picked a passkey', async () => {
    const { dbAuth } = createClients()

    const login = dbAuth.login({ webAuthn: 'autofill' })
    await vi.waitFor(() => expect(prompts).toHaveLength(1))
    prompts[0].pick()

    expect(await login).toEqual({})
  })

  it('returns an error when the server rejects the passkey', async () => {
    const { dbAuth } = createClients()
    xhr.status = 400
    xhr.responseText =
      '{"error":"Credentials not found","errorCode":"passkey_not_found"}'

    const login = dbAuth.login({ webAuthn: 'autofill' })
    await vi.waitFor(() => expect(prompts).toHaveLength(1))
    prompts[0].pick()

    expect(await login).toEqual({
      error: 'WebAuthn device not found',
      errorCode: 'passkey_not_found',
    })
  })

  it('rejects when the user has not picked a passkey', async () => {
    const { dbAuth } = createClients()
    const controller = new AbortController()

    const login = dbAuth.login({
      webAuthn: 'autofill',
      signal: controller.signal,
    })
    login.catch(() => {})
    await vi.waitFor(() => expect(prompts).toHaveLength(1))
    controller.abort()

    await expect(login).rejects.toMatchObject(autofillError)
  })
})

import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createDbAuthClient } from '../dbAuth.js'
import { sendEmailLink, validateEmailLink } from '../emailLink.js'

globalThis.RWJS_API_URL = '/.redwood/functions'

const fetchMock = vi.fn<typeof fetch>()

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

const respondWith = (body: unknown, status = 200) => {
  fetchMock.mockImplementation(async () => {
    return new Response(JSON.stringify(body), { status })
  })
}

const getRequests = () => {
  return fetchMock.mock.calls.map(([url, init]) => ({
    url,
    method: init?.method,
    body: JSON.parse(String(init?.body)),
  }))
}

describe('sendEmailLink', () => {
  it('sends the address', async () => {
    respondWith({})

    expect(await sendEmailLink('ada@example.com')).toEqual({})
    expect(getRequests()).toEqual([
      {
        url: '/.redwood/functions/auth',
        method: 'POST',
        body: { method: 'sendEmailLink', email: 'ada@example.com' },
      },
    ])
  })

  it('returns errors', async () => {
    const error = { error: 'Too many', errorCode: 'too_many_email_links' }
    respondWith(error, 400)

    expect(await sendEmailLink('ada@example.com')).toEqual(error)
  })

  it('returns an error when there is no answer from dbAuth', async () => {
    const error = { error: expect.any(String), errorCode: 'failed' }

    fetchMock.mockResolvedValue(new Response('Bad gateway', { status: 502 }))
    expect(await sendEmailLink('ada@example.com')).toEqual(error)

    respondWith({ message: 'Rate limited' }, 429)
    expect(await sendEmailLink('ada@example.com')).toEqual(error)

    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    expect(await sendEmailLink('ada@example.com')).toEqual(error)
  })
})

describe('validateEmailLink', () => {
  it('returns who the link is for', async () => {
    respondWith({ email: 'ada@example.com', isNewUser: true })

    const link = await validateEmailLink('token', { dbAuthUrl: '/my-auth' })

    expect(link).toEqual({ email: 'ada@example.com', isNewUser: true })
    expect(getRequests()).toEqual([
      {
        url: '/my-auth',
        method: 'POST',
        body: { method: 'validateEmailLink', emailLinkToken: 'token' },
      },
    ])
  })

  it('returns errors', async () => {
    const error = { error: 'Too old', errorCode: 'email_link_expired' }
    respondWith(error, 400)

    expect(await validateEmailLink('token')).toEqual(error)
  })
})

describe('login with an email link', () => {
  it('sends the token and the fields for a new user', async () => {
    respondWith({ id: 1 })
    const { login } = createDbAuthClient({ middleware: false })

    await login({ emailLinkToken: 'token' })
    await login({ emailLinkToken: 'token', password: 'secret', name: 'Ada' })

    expect(getRequests().map(({ body }) => body)).toEqual([
      { method: 'emailLinkLogin', emailLinkToken: 'token' },
      {
        method: 'emailLinkLogin',
        emailLinkToken: 'token',
        password: 'secret',
        name: 'Ada',
      },
    ])
  })

  it('can be finished with a code', async () => {
    const error = { error: 'Enter it', errorCode: 'second_factor_required' }
    respondWith(error, 400)
    const { login } = createDbAuthClient({ middleware: false })

    expect(await login({ emailLinkToken: 'token' })).toEqual(error)
    await login({ secondFactorCode: '123456' })

    expect(getRequests()[1].body).toEqual({
      method: 'secondFactorLogin',
      secondFactorCode: '123456',
    })
  })

  it('fetches a new token afterwards', async () => {
    const { getToken, login } = createDbAuthClient({ middleware: false })

    fetchMock.mockResolvedValueOnce(new Response(''))
    expect(await getToken()).toBeNull()

    fetchMock.mockResolvedValueOnce(new Response('{"id":1}'))
    await login({ emailLinkToken: 'token' })

    fetchMock.mockResolvedValueOnce(new Response('1'))
    expect(await getToken()).toBe('1')
  })
})

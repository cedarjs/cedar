import type { Context } from 'aws-lambda'
import { describe, it, expect, beforeEach } from 'vitest'

import { DbAuthHandler } from '@cedarjs/auth-dbauth-api'

import {
  clearTransactionCookieString,
  createTransactionCookieString,
  decodeTransactionCookie,
  encodeTransactionCookie,
  getTransactionCookieValue,
  isTransactionExpired,
  TRANSACTION_COOKIE_NAME,
} from '../transactionCookie'
import type { OAuthTransactionData } from '../transactionCookie'

const SESSION_SECRET = '540d03ebb00b441f8f7442cbc39958ad'

beforeEach(() => {
  process.env.SESSION_SECRET = SESSION_SECRET
})

const sampleData: OAuthTransactionData = {
  provider: 'google',
  flow: 'login',
  state: 'the-state',
  codeVerifier: 'the-code-verifier',
  nonce: 'the-nonce',
  createdAt: Date.now(),
}

describe('encodeTransactionCookie() / decodeTransactionCookie()', () => {
  it.each([42, '42', 'clx-user-a'])(
    'preserves the value and type of sessionUserId (%j)',
    (sessionUserId) => {
      const data: OAuthTransactionData = {
        ...sampleData,
        flow: 'link',
        sessionUserId,
      }

      const decoded = decodeTransactionCookie(encodeTransactionCookie(data))

      expect(decoded?.sessionUserId).toBe(sessionUserId)
    },
  )

  it('round-trips transaction data', () => {
    const encoded = encodeTransactionCookie(sampleData)
    const decoded = decodeTransactionCookie(encoded)

    expect(decoded).toEqual(sampleData)
  })

  it('round-trips values containing semicolons without truncation', () => {
    const data: OAuthTransactionData = {
      ...sampleData,
      state: 'weird;state;with;semicolons',
    }

    const decoded = decodeTransactionCookie(encodeTransactionCookie(data))

    expect(decoded).toEqual(data)
  })

  it('returns null for a missing cookie value', () => {
    expect(decodeTransactionCookie(null)).toBeNull()
    expect(decodeTransactionCookie(undefined)).toBeNull()
    expect(decodeTransactionCookie('')).toBeNull()
  })

  it('returns null for a tampered cookie value', () => {
    const encoded = encodeTransactionCookie(sampleData)
    const tampered = encoded.slice(0, -4) + 'abcd'

    expect(decodeTransactionCookie(tampered)).toBeNull()
  })

  it('returns null when the encryption key changes', () => {
    const encoded = encodeTransactionCookie(sampleData)
    process.env.SESSION_SECRET = 'a-completely-different-secret-value'

    expect(decodeTransactionCookie(encoded)).toBeNull()
  })
})

// Both cookies are encrypted with the same key
describe('the transaction cookie and the passkey login challenge cookie', () => {
  const invokeDbAuth = (request: Request) => {
    return new DbAuthHandler(
      request,
      // The handler doesn't use the context
      {} as Context,
      {
        db: { user: {}, userCredential: {} },
        authModelAccessor: 'user',
        credentialModelAccessor: 'userCredential',
        authFields: {
          id: 'id',
          username: 'email',
          hashedPassword: 'hashedPassword',
          salt: 'salt',
          resetToken: 'resetToken',
          resetTokenExpiresAt: 'resetTokenExpiresAt',
          challenge: 'webAuthnChallenge',
        },
        login: { handler: (user) => user, expires: 60 },
        signup: { enabled: false },
        forgotPassword: { enabled: false },
        resetPassword: { enabled: false },
        changePassword: { enabled: false },
        webAuthn: {
          enabled: true,
          expires: 60,
          name: 'Test',
          domain: 'localhost',
          origin: 'http://localhost:8910',
          type: 'any',
          credentialFields: {
            id: 'id',
            userId: 'userId',
            publicKey: 'publicKey',
            transports: 'transports',
            counter: 'counter',
          },
        },
      },
    ).invoke()
  }

  it('does not accept a login challenge as a transaction', async () => {
    const { headers } = await invokeDbAuth(
      new Request('http://localhost:8910/auth?method=webAuthnAuthOptions'),
    )
    const [cookie] = headers['set-cookie']
    const value = cookie.split(';')[0].split('=').slice(1).join('=')

    expect(cookie).toMatch(/^passkey-login-challenge=.+/)
    expect(decodeTransactionCookie(value)).toBeNull()
  })

  it('does not accept a transaction as a login challenge', async () => {
    const response = await invokeDbAuth(
      new Request('http://localhost:8910/auth', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:8910',
          cookie: `passkey-login-challenge=${encodeTransactionCookie(sampleData)}`,
        },
        body: JSON.stringify({
          method: 'webAuthnAuthenticate',
          rawId: 'credential-id',
        }),
      }),
    )

    expect(response.statusCode).toBe(400)
    expect(response.body).toMatch('The passkey login has expired')
  })
})

describe('isTransactionExpired()', () => {
  it('is false for a fresh transaction', () => {
    expect(
      isTransactionExpired({ ...sampleData, createdAt: Date.now() }, 600),
    ).toBe(false)
  })

  it('is true once the configured window has elapsed', () => {
    const createdAt = Date.now() - 601_000
    expect(isTransactionExpired({ ...sampleData, createdAt }, 600)).toBe(true)
  })
})

describe('createTransactionCookieString() / getTransactionCookieValue()', () => {
  it('builds a Set-Cookie string whose value round-trips through decodeTransactionCookie', () => {
    const setCookie = createTransactionCookieString({
      data: sampleData,
      expiresSeconds: 600,
    })

    expect(setCookie).toContain(`${TRANSACTION_COOKIE_NAME}=`)

    const value = getTransactionCookieValue(setCookie)
    expect(decodeTransactionCookie(value)).toEqual(sampleData)
  })

  it('applies cookie attributes from cookieConfig', () => {
    const setCookie = createTransactionCookieString({
      data: sampleData,
      expiresSeconds: 600,
      cookieConfig: {
        attributes: { HttpOnly: true, Path: '/', SameSite: 'Lax' },
      },
    })

    expect(setCookie).toContain('HttpOnly')
    expect(setCookie).toContain('Path=/')
    expect(setCookie).toContain('SameSite=Lax')
  })

  it('applies secure defaults (HttpOnly, SameSite=Lax, Path=/) when no cookieConfig is supplied at all', () => {
    const setCookie = createTransactionCookieString({
      data: sampleData,
      expiresSeconds: 600,
    })

    expect(setCookie).toContain('HttpOnly')
    expect(setCookie).toContain('SameSite=Lax')
    expect(setCookie).toContain('Path=/')
  })

  it('applies the secure defaults when cookieConfig is set but has no attributes', () => {
    const setCookie = createTransactionCookieString({
      data: sampleData,
      expiresSeconds: 600,
      cookieConfig: { name: 'my-cookie' },
    })

    expect(setCookie).toContain('HttpOnly')
    expect(setCookie).toContain('SameSite=Lax')
    expect(setCookie).toContain('Path=/')
  })

  it('lets explicit attributes fully override the secure defaults (e.g. SameSite=None for a cross-site form_post provider)', () => {
    const setCookie = createTransactionCookieString({
      data: sampleData,
      expiresSeconds: 600,
      cookieConfig: {
        attributes: { SameSite: 'None', Secure: true },
      },
    })

    expect(setCookie).toContain('SameSite=None')
    expect(setCookie).not.toContain('SameSite=Lax')
    // Explicit attributes replace the whole default set rather than merging
    // with it, so `HttpOnly` and `Path=/` aren't present unless the caller
    // asked for them too.
    expect(setCookie).not.toContain('HttpOnly')
    expect(setCookie).not.toContain('Path=/')
  })
})

describe('clearTransactionCookieString()', () => {
  it('expires the cookie in the past with an empty value', () => {
    const setCookie = clearTransactionCookieString()

    expect(setCookie).toContain(`${TRANSACTION_COOKIE_NAME}=;`)
    expect(setCookie).toContain('Expires=Thu, 01 Jan 1970 00:00:00 GMT')
  })
})

describe('getTransactionCookieValue()', () => {
  it('finds the transaction cookie among other cookies', () => {
    const header = `foo=bar; ${TRANSACTION_COOKIE_NAME}=abc123; session=xyz`
    expect(getTransactionCookieValue(header)).toBe('abc123')
  })

  it('returns null when the cookie is absent', () => {
    expect(getTransactionCookieValue('foo=bar')).toBeNull()
    expect(getTransactionCookieValue(null)).toBeNull()
  })
})

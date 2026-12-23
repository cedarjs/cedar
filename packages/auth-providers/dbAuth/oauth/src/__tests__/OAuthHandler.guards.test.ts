import type { APIGatewayProxyEvent } from 'aws-lambda'
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import type { MockInstance } from 'vitest'

import {
  createExpiresAtDate,
  createLoginResponse,
  decryptSession,
  getSession,
} from '@cedarjs/auth-dbauth-api'

import { OAuthHandler } from '../OAuthHandler'
import type {
  OAuthFlow,
  OAuthHandlerOptions,
  OAuthStrategy,
  OAuthUserInfo,
} from '../types'

import { DbMock } from './mockDb'
import {
  errorCodeOf,
  lambdaContext,
  locationOf,
  setCookiesOf,
  transactionCookieHeader,
} from './testUtils'
import type { OAuthResponse } from './testUtils'

const SESSION_SECRET = '540d03ebb00b441f8f7442cbc39958ad'

beforeEach(() => {
  process.env.SESSION_SECRET = SESSION_SECRET
})

function mockStrategy(
  overrides: Partial<OAuthStrategy> & { profile?: OAuthUserInfo } = {},
): OAuthStrategy {
  const { profile, ...rest } = overrides
  return {
    name: 'Mock',
    redirectUri: 'https://example.com/auth/oauth/mock/callback',
    usesOidc: false,
    getAuthorizationUrl: () =>
      new URL('https://provider.example.com/authorize'),
    handleCallback: async () => profile ?? { providerUserId: 'default-id' },
    ...rest,
  }
}

function sessionCookieHeaderFor(user: Record<string, unknown>): string {
  const [, headers] = createLoginResponse(user, {
    expiresAt: createExpiresAtDate(3600),
  })
  const setCookie = headers.getSetCookie().find((c) => c.startsWith('session='))
  if (!setCookie) {
    throw new Error('expected a session cookie to be set')
  }
  return setCookie.split(';')[0]
}

function cookieHeader(...parts: (string | undefined)[]): string {
  return parts.filter(Boolean).join('; ')
}

function callbackEvent({
  provider,
  query = {},
  cookie,
  method = 'GET',
}: {
  provider: string
  query?: Record<string, string>
  cookie?: string
  method?: string
}): APIGatewayProxyEvent {
  return {
    httpMethod: method,
    path: `/auth/oauth/${provider}/callback`,
    headers: cookie ? { cookie } : {},
    queryStringParameters: query,
    body: null,
    isBase64Encoded: false,
  } as unknown as APIGatewayProxyEvent
}

function authorizeEvent({
  provider,
  flow,
  cookie,
}: {
  provider: string
  flow?: OAuthFlow
  cookie?: string
}): APIGatewayProxyEvent {
  return {
    httpMethod: 'GET',
    path: `/auth/oauth/${provider}/authorize`,
    headers: cookie ? { cookie } : {},
    queryStringParameters: flow ? { flow } : {},
    body: null,
    isBase64Encoded: false,
  } as unknown as APIGatewayProxyEvent
}

function unlinkEvent({
  provider,
  cookie,
  origin,
  host = 'example.com',
}: {
  provider: string
  cookie?: string
  /** `Origin` header to send. Omit to simulate a non-browser caller. */
  origin?: string
  /** `Host` header to send. Defaults to `'example.com'`. */
  host?: string
}): APIGatewayProxyEvent {
  return {
    httpMethod: 'POST',
    path: `/auth/oauth/${provider}/unlink`,
    headers: {
      ...(cookie ? { cookie, 'content-type': 'application/json' } : {}),
      ...(origin ? { origin } : {}),
      host,
    },
    queryStringParameters: {},
    body: '{}',
    isBase64Encoded: false,
  } as unknown as APIGatewayProxyEvent
}

function decryptedSessionFrom(
  response: OAuthResponse,
): Record<string, unknown> | null {
  const sessionCookie = setCookiesOf(response).find((c) =>
    c.startsWith('session='),
  )
  if (!sessionCookie) {
    return null
  }
  const value = getSession(sessionCookie, undefined)
  const [session] = decryptSession(value)
  return session
}

describe('OAuthHandler guards', () => {
  let db: DbMock
  let baseOptions: OAuthHandlerOptions<any>

  beforeEach(() => {
    db = new DbMock(['user', 'oAuth'])

    baseOptions = {
      db,
      authModelAccessor: 'user',
      oauthModelAccessor: 'oAuth',
      authFields: {
        id: 'id',
        username: 'email',
        hashedPassword: 'hashedPassword',
      },
      providers: {},
      redirects: {
        afterLogin: '/dashboard',
        afterSignup: '/welcome',
        afterLink: '/account',
        error: '/auth/error',
      },
      signup: {
        handler: ({ profile }) =>
          db.user.create({
            data: { email: profile.email, name: profile.username },
          }),
      },
      login: { handler: (user) => user },
      sessionExpires: 60 * 60,
    }
  })

  describe('authorize', () => {
    it('redirects with unknown_provider for an unconfigured provider', async () => {
      const handler = new OAuthHandler(
        authorizeEvent({ provider: 'nope' }),
        lambdaContext,
        baseOptions,
      )

      const response = await handler.invoke()

      expect(response.statusCode).toBe(302)
      expect(errorCodeOf(response)).toBe('unknown_provider')
    })

    it('redirects with not_authenticated for a link flow with no session', async () => {
      const handler = new OAuthHandler(
        authorizeEvent({ provider: 'mock', flow: 'link' }),
        lambdaContext,
        { ...baseOptions, providers: { mock: mockStrategy() } },
      )

      const response = await handler.invoke()

      expect(errorCodeOf(response)).toBe('not_authenticated')
    })

    it('redirects with flow_not_enabled when signup is disabled', async () => {
      const handler = new OAuthHandler(
        authorizeEvent({ provider: 'mock', flow: 'signup' }),
        lambdaContext,
        {
          ...baseOptions,
          providers: { mock: mockStrategy() },
          signup: { enabled: false },
        },
      )

      const response = await handler.invoke()

      expect(errorCodeOf(response)).toBe('flow_not_enabled')
    })

    it('302s to the authorization URL and sets a transaction cookie', async () => {
      const handler = new OAuthHandler(
        authorizeEvent({ provider: 'mock' }),
        lambdaContext,
        { ...baseOptions, providers: { mock: mockStrategy() } },
      )

      const response = await handler.invoke()

      expect(response.statusCode).toBe(302)
      expect(locationOf(response)).toBe(
        'https://provider.example.com/authorize',
      )
      const cookies = setCookiesOf(response)
      expect(cookies.some((c) => c.startsWith('oauth-transaction='))).toBe(true)
    })
  })

  describe('callback: invalid_state', () => {
    it('redirects with invalid_state when there is no transaction cookie', async () => {
      const handler = new OAuthHandler(
        callbackEvent({
          provider: 'mock',
          query: { code: 'abc', state: 'xyz' },
        }),
        lambdaContext,
        { ...baseOptions, providers: { mock: mockStrategy() } },
      )

      const response = await handler.invoke()

      expect(errorCodeOf(response)).toBe('invalid_state')
    })

    it('redirects with invalid_state when state does not match the transaction cookie', async () => {
      const cookie = transactionCookieHeader({
        provider: 'mock',
        flow: 'login',
      })
      const handler = new OAuthHandler(
        callbackEvent({
          provider: 'mock',
          query: { code: 'abc', state: 'wrong-state' },
          cookie,
        }),
        lambdaContext,
        { ...baseOptions, providers: { mock: mockStrategy() } },
      )

      const response = await handler.invoke()

      expect(errorCodeOf(response)).toBe('invalid_state')
    })

    it('redirects with provider_error when the provider reports an error', async () => {
      const cookie = transactionCookieHeader({
        provider: 'mock',
        flow: 'login',
      })
      const handler = new OAuthHandler(
        callbackEvent({
          provider: 'mock',
          query: { error: 'access_denied', state: 'test-state' },
          cookie,
        }),
        lambdaContext,
        { ...baseOptions, providers: { mock: mockStrategy() } },
      )

      const response = await handler.invoke()

      expect(errorCodeOf(response)).toBe('provider_error')
    })
  })

  describe('callback: login', () => {
    it('redirects with unknown_identity when no identity matches', async () => {
      const cookie = transactionCookieHeader({
        provider: 'mock',
        flow: 'login',
      })
      const handler = new OAuthHandler(
        callbackEvent({
          provider: 'mock',
          query: { code: 'abc', state: 'test-state' },
          cookie,
        }),
        lambdaContext,
        {
          ...baseOptions,
          providers: {
            mock: mockStrategy({ profile: { providerUserId: 'no-such-id' } }),
          },
        },
      )

      const response = await handler.invoke()

      expect(errorCodeOf(response)).toBe('unknown_identity')
    })

    it('logs the user in when the identity exists', async () => {
      const user = db.user.create({ data: { email: 'rob@cedarjs.com' } })
      db.oAuth.create({
        data: { provider: 'mock', providerUserId: 'known-id', userId: user.id },
      })

      const cookie = transactionCookieHeader({
        provider: 'mock',
        flow: 'login',
      })
      const handler = new OAuthHandler(
        callbackEvent({
          provider: 'mock',
          query: { code: 'abc', state: 'test-state' },
          cookie,
        }),
        lambdaContext,
        {
          ...baseOptions,
          providers: {
            mock: mockStrategy({ profile: { providerUserId: 'known-id' } }),
          },
        },
      )

      const response = await handler.invoke()

      expect(locationOf(response)).toBe('/dashboard')
      const session = decryptedSessionFrom(response)
      expect(session?.id).toBe(user.id)
      // The transaction cookie must be cleared on a successful callback.
      expect(
        setCookiesOf(response).some((c) => c.startsWith('oauth-transaction=;')),
      ).toBe(true)
    })
  })

  describe('callback: signup', () => {
    it('redirects with email_in_use when the email matches an existing account', async () => {
      db.user.create({ data: { email: 'taken@example.com' } })

      const cookie = transactionCookieHeader({
        provider: 'mock',
        flow: 'signup',
      })
      const handler = new OAuthHandler(
        callbackEvent({
          provider: 'mock',
          query: { code: 'abc', state: 'test-state' },
          cookie,
        }),
        lambdaContext,
        {
          ...baseOptions,
          providers: {
            mock: mockStrategy({
              profile: { providerUserId: 'new-id', email: 'taken@example.com' },
            }),
          },
        },
      )

      const response = await handler.invoke()

      expect(errorCodeOf(response)).toBe('email_in_use')
    })

    it('creates the user and identity, then logs in', async () => {
      const cookie = transactionCookieHeader({
        provider: 'mock',
        flow: 'signup',
      })
      const handler = new OAuthHandler(
        callbackEvent({
          provider: 'mock',
          query: { code: 'abc', state: 'test-state' },
          cookie,
        }),
        lambdaContext,
        {
          ...baseOptions,
          providers: {
            mock: mockStrategy({
              profile: {
                providerUserId: 'brand-new-id',
                email: 'new@example.com',
                username: 'New User',
              },
            }),
          },
        },
      )

      const response = await handler.invoke()

      expect(locationOf(response)).toBe('/welcome')
      expect(db.user.records).toHaveLength(1)
      expect(db.user.records[0].email).toBe('new@example.com')
      expect(db.oAuth.records).toHaveLength(1)
      expect(db.oAuth.records[0].providerUserId).toBe('brand-new-id')
    })
  })

  describe('login.handler()', () => {
    const profile = {
      providerUserId: 'known-id',
      email: 'rob@cedarjs.com',
    }
    let consoleError: MockInstance<typeof console.error>

    beforeEach(() => {
      consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    })

    afterEach(() => {
      consoleError.mockRestore()
    })

    function createLinkedUser() {
      const user = db.user.create({
        data: { email: 'rob@cedarjs.com', hashedPassword: 'hash' },
      })
      db.oAuth.create({
        data: { provider: 'mock', providerUserId: 'known-id', userId: user.id },
      })
      return user
    }

    function callback(
      flow: OAuthFlow,
      login: OAuthHandlerOptions['login'],
      { cookie, linkUserId }: { cookie?: string; linkUserId?: number } = {},
    ) {
      return new OAuthHandler(
        callbackEvent({
          provider: 'mock',
          query: { code: 'abc', state: 'test-state' },
          cookie: cookieHeader(
            transactionCookieHeader({ provider: 'mock', flow, linkUserId }),
            cookie,
          ),
        }),
        lambdaContext,
        {
          ...baseOptions,
          login,
          providers: { mock: mockStrategy({ profile }) },
        },
      ).invoke()
    }

    /** The only cookie in the response clears the transaction cookie */
    function expectNotLoggedIn(response: OAuthResponse, code: string) {
      expect(response.statusCode).toBe(302)
      expect(locationOf(response)).toBe(
        `/auth/error?error=${code}&provider=mock`,
      )
      expect(setCookiesOf(response)).toEqual([
        expect.stringMatching(/^oauth-transaction=;/),
      ])
    }

    // Signing up with an identity that is already linked is a login
    describe.each(['login', 'signup'] as const)(
      'when an existing user uses the %s flow',
      (flow) => {
        it('is called with the user from the database', async () => {
          const user = createLinkedUser()
          const handler = vi.fn(async (user) => user)

          const response = await callback(flow, { handler })

          expect(handler.mock.calls).toEqual([[user]])
          expect(locationOf(response)).toBe('/dashboard')
          expect(decryptedSessionFrom(response)?.id).toBe(user.id)
        })

        it('redirects with login_rejected when it throws', async () => {
          createLinkedUser()

          for (const handler of [
            () => {
              throw new Error('You are banned')
            },
            () => Promise.reject(new Error('You are banned')),
          ]) {
            consoleError.mockClear()

            expectNotLoggedIn(
              await callback(flow, { handler }),
              'login_rejected',
            )
            expect(consoleError.mock.calls).toEqual([
              [expect.stringContaining('login.handler()'), 'You are banned'],
            ])
          }
        })

        it('redirects with server_error when it does not return a user', async () => {
          createLinkedUser()

          for (const returnValue of [
            undefined,
            null,
            false,
            {},
            { id: null },
          ]) {
            expectNotLoggedIn(
              await callback(flow, { handler: () => returnValue }),
              'server_error',
            )
          }
          expect(consoleError).toHaveBeenCalledWith(
            expect.any(String),
            expect.stringContaining('login.handler() must return an object'),
          )
        })

        it('logs in the user that it returns', async () => {
          createLinkedUser()
          const otherUser = db.user.create({ data: { email: 'b@example.com' } })

          const response = await callback(flow, { handler: () => otherUser })

          expect(decryptedSessionFrom(response)?.id).toBe(otherUser.id)
        })

        it('is optional when username/password logins are turned off', async () => {
          const user = createLinkedUser()

          const response = await callback(flow, { enabled: false })

          expect(decryptedSessionFrom(response)?.id).toBe(user.id)
        })

        it('is called when username/password logins are turned off', async () => {
          createLinkedUser()

          expectNotLoggedIn(
            await callback(flow, {
              enabled: false,
              handler: () => {
                throw new Error('You are banned')
              },
            }),
            'login_rejected',
          )
        })
      },
    )

    it('is not called when the signup flow creates an account', async () => {
      const handler = vi.fn((user) => user)

      const response = await callback('signup', { handler })

      expect(locationOf(response)).toBe('/welcome')
      expect(decryptedSessionFrom(response)?.id).toBe(db.user.records[0].id)
      expect(handler).not.toHaveBeenCalled()
    })

    it('is not called for the link flow', async () => {
      const user = createLinkedUser()
      const handler = vi.fn((user) => user)

      const response = await callback(
        'link',
        { handler },
        { cookie: sessionCookieHeaderFor(user), linkUserId: user.id },
      )

      expect(locationOf(response)).toBe('/account')
      expect(handler).not.toHaveBeenCalled()
    })

    it('has to be configured', () => {
      // Only JavaScript apps can leave it out, so the types don't allow it
      for (const login of [undefined, {}, { enabled: true }]) {
        const options = { ...baseOptions, login } as OAuthHandlerOptions<any>

        expect(
          () =>
            new OAuthHandler(
              authorizeEvent({ provider: 'mock' }),
              lambdaContext,
              options,
            ),
        ).toThrow('OAuthHandler requires a login handler')
      }
    })
  })

  describe('callback: link', () => {
    it('redirects with not_authenticated when there is no dbAuth session', async () => {
      const cookie = transactionCookieHeader({ provider: 'mock', flow: 'link' })
      const handler = new OAuthHandler(
        callbackEvent({
          provider: 'mock',
          query: { code: 'abc', state: 'test-state' },
          cookie,
        }),
        lambdaContext,
        {
          ...baseOptions,
          providers: {
            mock: mockStrategy({ profile: { providerUserId: 'x' } }),
          },
        },
      )

      const response = await handler.invoke()

      expect(errorCodeOf(response)).toBe('not_authenticated')
    })

    it('redirects with identity_in_use when the identity is linked to a different account', async () => {
      const owner = db.user.create({ data: { email: 'owner@example.com' } })
      const other = db.user.create({ data: { email: 'other@example.com' } })
      db.oAuth.create({
        data: {
          provider: 'mock',
          providerUserId: 'taken-id',
          userId: owner.id,
        },
      })

      const txnCookie = transactionCookieHeader({
        provider: 'mock',
        flow: 'link',
        linkUserId: other.id,
      })
      const sessionCookie = sessionCookieHeaderFor(other)
      const handler = new OAuthHandler(
        callbackEvent({
          provider: 'mock',
          query: { code: 'abc', state: 'test-state' },
          cookie: cookieHeader(txnCookie, sessionCookie),
        }),
        lambdaContext,
        {
          ...baseOptions,
          providers: {
            mock: mockStrategy({ profile: { providerUserId: 'taken-id' } }),
          },
        },
      )

      const response = await handler.invoke()

      expect(errorCodeOf(response)).toBe('identity_in_use')
    })

    it('links the identity to the current session user', async () => {
      const user = db.user.create({ data: { email: 'me@example.com' } })

      const txnCookie = transactionCookieHeader({
        provider: 'mock',
        flow: 'link',
        linkUserId: user.id,
      })
      const sessionCookie = sessionCookieHeaderFor(user)
      const handler = new OAuthHandler(
        callbackEvent({
          provider: 'mock',
          query: { code: 'abc', state: 'test-state' },
          cookie: cookieHeader(txnCookie, sessionCookie),
        }),
        lambdaContext,
        {
          ...baseOptions,
          providers: {
            mock: mockStrategy({ profile: { providerUserId: 'new-link-id' } }),
          },
        },
      )

      const response = await handler.invoke()

      expect(locationOf(response)).toBe('/account')
      expect(db.oAuth.records).toHaveLength(1)
      expect(db.oAuth.records[0].userId).toBe(user.id)
    })
  })

  describe('link: account that started the flow', () => {
    /**
     * Runs the link flow's authorize step with `user` logged in, and returns
     * what the browser carries over to the provider's callback.
     */
    async function startLink(
      user: Record<string, unknown>,
      options: OAuthHandlerOptions<any>,
    ) {
      const response = await new OAuthHandler(
        authorizeEvent({
          provider: 'mock',
          flow: 'link',
          cookie: sessionCookieHeaderFor(user),
        }),
        lambdaContext,
        options,
      ).invoke()

      const txnCookie = setCookiesOf(response)
        .find((c) => c.startsWith('oauth-transaction='))
        ?.split(';')[0]
      const state = new URL(locationOf(response)).searchParams.get('state')

      if (!txnCookie || !state) {
        throw new Error('expected authorize to start a transaction')
      }

      return { txnCookie, state }
    }

    function linkOptions(): OAuthHandlerOptions<any> {
      return {
        ...baseOptions,
        providers: {
          mock: mockStrategy({
            getAuthorizationUrl: ({ state }) =>
              new URL(`https://provider.example.com/authorize?state=${state}`),
            profile: { providerUserId: 'new-link-id' },
          }),
        },
      }
    }

    describe.each([
      { idType: 'integer', idA: 101, idB: 102 },
      { idType: 'string', idA: 'clx-user-a', idB: 'clx-user-b' },
    ])('with $idType ids', ({ idA, idB }) => {
      it('links the identity when the same account is still logged in', async () => {
        const userA = db.user.create({ data: { id: idA } })
        const options = linkOptions()
        const { txnCookie, state } = await startLink(userA, options)

        const response = await new OAuthHandler(
          callbackEvent({
            provider: 'mock',
            query: { code: 'abc', state },
            cookie: cookieHeader(txnCookie, sessionCookieHeaderFor(userA)),
          }),
          lambdaContext,
          options,
        ).invoke()

        expect(locationOf(response)).toBe('/account')
        expect(db.oAuth.records).toHaveLength(1)
        expect(db.oAuth.records[0].userId).toBe(idA)
      })

      it('redirects with account_changed when another account has logged in', async () => {
        const userA = db.user.create({ data: { id: idA } })
        const userB = db.user.create({ data: { id: idB } })
        const options = linkOptions()
        const { txnCookie, state } = await startLink(userA, options)

        const response = await new OAuthHandler(
          callbackEvent({
            provider: 'mock',
            query: { code: 'abc', state },
            cookie: cookieHeader(txnCookie, sessionCookieHeaderFor(userB)),
          }),
          lambdaContext,
          options,
        ).invoke()

        expect(errorCodeOf(response)).toBe('account_changed')
        expect(db.oAuth.records).toHaveLength(0)
        expect(
          setCookiesOf(response).some((c) =>
            c.startsWith('oauth-transaction=;'),
          ),
        ).toBe(true)
      })
    })

    it.each([
      { session: 'has an id', user: { id: 101 } },
      { session: 'has no id either', user: { email: 'me@example.com' } },
    ])(
      'redirects with account_changed when the transaction has no user id and the session $session',
      async ({ user }) => {
        const response = await new OAuthHandler(
          callbackEvent({
            provider: 'mock',
            query: { code: 'abc', state: 'test-state' },
            cookie: cookieHeader(
              transactionCookieHeader({ provider: 'mock', flow: 'link' }),
              sessionCookieHeaderFor(user),
            ),
          }),
          lambdaContext,
          linkOptions(),
        ).invoke()

        expect(errorCodeOf(response)).toBe('account_changed')
        expect(db.oAuth.records).toHaveLength(0)
      },
    )
  })

  describe('unlink', () => {
    it('succeeds when the Origin header matches the request host', async () => {
      const user = db.user.create({
        data: { email: 'me@example.com', hashedPassword: 'hashed' },
      })
      db.oAuth.create({
        data: { provider: 'mock', providerUserId: 'only-id', userId: user.id },
      })

      const handler = new OAuthHandler(
        unlinkEvent({
          provider: 'mock',
          cookie: sessionCookieHeaderFor(user),
          origin: 'https://example.com',
          host: 'example.com',
        }),
        lambdaContext,
        { ...baseOptions, providers: { mock: mockStrategy() } },
      )

      const response = await handler.invoke()

      expect(response.statusCode).toBe(200)
      expect(JSON.parse(response.body).ok).toBe(true)
      expect(db.oAuth.records).toHaveLength(0)
    })

    it('returns 403 untrusted_origin when the Origin header is a foreign origin', async () => {
      const user = db.user.create({ data: { email: 'me@example.com' } })
      db.oAuth.create({
        data: { provider: 'mock', providerUserId: 'only-id', userId: user.id },
      })

      const handler = new OAuthHandler(
        unlinkEvent({
          provider: 'mock',
          cookie: sessionCookieHeaderFor(user),
          origin: 'https://evil.example',
          host: 'example.com',
        }),
        lambdaContext,
        { ...baseOptions, providers: { mock: mockStrategy() } },
      )

      const response = await handler.invoke()

      expect(response.statusCode).toBe(403)
      expect(JSON.parse(response.body).error).toBe('untrusted_origin')
      expect(db.oAuth.records).toHaveLength(1)
    })

    it('succeeds when the foreign Origin is listed in trustedOrigins', async () => {
      const user = db.user.create({
        data: { email: 'me@example.com', hashedPassword: 'hashed' },
      })
      db.oAuth.create({
        data: { provider: 'mock', providerUserId: 'only-id', userId: user.id },
      })

      const handler = new OAuthHandler(
        unlinkEvent({
          provider: 'mock',
          cookie: sessionCookieHeaderFor(user),
          origin: 'https://admin.example.com',
          host: 'example.com',
        }),
        lambdaContext,
        {
          ...baseOptions,
          providers: { mock: mockStrategy() },
          trustedOrigins: ['https://admin.example.com'],
        },
      )

      const response = await handler.invoke()

      expect(response.statusCode).toBe(200)
      expect(JSON.parse(response.body).ok).toBe(true)
      expect(db.oAuth.records).toHaveLength(0)
    })

    it('succeeds when there is no Origin header (non-browser caller)', async () => {
      const user = db.user.create({
        data: { email: 'me@example.com', hashedPassword: 'hashed' },
      })
      db.oAuth.create({
        data: { provider: 'mock', providerUserId: 'only-id', userId: user.id },
      })

      const handler = new OAuthHandler(
        unlinkEvent({ provider: 'mock', cookie: sessionCookieHeaderFor(user) }),
        lambdaContext,
        { ...baseOptions, providers: { mock: mockStrategy() } },
      )

      const response = await handler.invoke()

      expect(response.statusCode).toBe(200)
      expect(JSON.parse(response.body).ok).toBe(true)
      expect(db.oAuth.records).toHaveLength(0)
    })

    it('returns 401 when there is no dbAuth session', async () => {
      const handler = new OAuthHandler(
        unlinkEvent({ provider: 'mock' }),
        lambdaContext,
        { ...baseOptions, providers: { mock: mockStrategy() } },
      )

      const response = await handler.invoke()

      expect(response.statusCode).toBe(401)
      expect(JSON.parse(response.body).error).toBe('not_authenticated')
    })

    it('refuses to unlink the last identity from a passwordless account', async () => {
      const user = db.user.create({ data: { email: 'me@example.com' } })
      db.oAuth.create({
        data: { provider: 'mock', providerUserId: 'only-id', userId: user.id },
      })

      const handler = new OAuthHandler(
        unlinkEvent({ provider: 'mock', cookie: sessionCookieHeaderFor(user) }),
        lambdaContext,
        { ...baseOptions, providers: { mock: mockStrategy() } },
      )

      const response = await handler.invoke()

      expect(response.statusCode).toBe(400)
      expect(JSON.parse(response.body).error).toBe(
        'cannot_unlink_last_identity',
      )
      expect(db.oAuth.records).toHaveLength(1)
    })

    it('unlinks when the account has a password set', async () => {
      const user = db.user.create({
        data: { email: 'me@example.com', hashedPassword: 'hashed' },
      })
      db.oAuth.create({
        data: { provider: 'mock', providerUserId: 'only-id', userId: user.id },
      })

      const handler = new OAuthHandler(
        unlinkEvent({ provider: 'mock', cookie: sessionCookieHeaderFor(user) }),
        lambdaContext,
        { ...baseOptions, providers: { mock: mockStrategy() } },
      )

      const response = await handler.invoke()

      expect(response.statusCode).toBe(200)
      expect(JSON.parse(response.body).ok).toBe(true)
      expect(db.oAuth.records).toHaveLength(0)
    })

    it('unlinks a non-last identity even without a password', async () => {
      const user = db.user.create({ data: { email: 'me@example.com' } })
      db.oAuth.create({
        data: { provider: 'mock', providerUserId: 'id-1', userId: user.id },
      })
      db.oAuth.create({
        data: { provider: 'other', providerUserId: 'id-2', userId: user.id },
      })

      const handler = new OAuthHandler(
        unlinkEvent({ provider: 'mock', cookie: sessionCookieHeaderFor(user) }),
        lambdaContext,
        {
          ...baseOptions,
          providers: { mock: mockStrategy(), other: mockStrategy() },
        },
      )

      const response = await handler.invoke()

      expect(response.statusCode).toBe(200)
      expect(db.oAuth.records).toHaveLength(1)
      expect(db.oAuth.records[0].provider).toBe('other')
    })

    it('returns 404 when no identity exists for the provider', async () => {
      const user = db.user.create({ data: { email: 'me@example.com' } })

      const handler = new OAuthHandler(
        unlinkEvent({ provider: 'mock', cookie: sessionCookieHeaderFor(user) }),
        lambdaContext,
        { ...baseOptions, providers: { mock: mockStrategy() } },
      )

      const response = await handler.invoke()

      expect(response.statusCode).toBe(404)
      expect(JSON.parse(response.body).error).toBe('unknown_identity')
    })

    it('restores the identity when a concurrent unlink already removed the account to zero identities (TOCTOU race)', async () => {
      const user = db.user.create({ data: { email: 'me@example.com' } })
      const identity = db.oAuth.create({
        data: { provider: 'mock', providerUserId: 'only-id', userId: user.id },
      })

      const handler = new OAuthHandler(
        unlinkEvent({ provider: 'mock', cookie: sessionCookieHeaderFor(user) }),
        lambdaContext,
        { ...baseOptions, providers: { mock: mockStrategy() } },
      )

      // Simulates the race: the pre-delete guard's count check observes two
      // identities (as if a second identity still existed), so it passes,
      // but the store has really only ever had one — the same as if a
      // concurrent unlink request had already removed the other one by the
      // time this request's delete runs.
      const findManySpy = vi
        .spyOn(db.oAuth, 'findMany')
        .mockReturnValueOnce([
          identity,
          { ...identity, id: identity.id + 1, provider: 'other' },
        ])

      const response = await handler.invoke()

      findManySpy.mockRestore()

      expect(response.statusCode).toBe(400)
      expect(JSON.parse(response.body).error).toBe(
        'cannot_unlink_last_identity',
      )
      expect(db.oAuth.records).toHaveLength(1)
      expect(db.oAuth.records[0].provider).toBe('mock')
      expect(db.oAuth.records[0].providerUserId).toBe('only-id')
    })
  })

  describe('unrecognized routes', () => {
    it('returns 404 for a path outside the OAuth base path', async () => {
      const handler = new OAuthHandler(
        {
          httpMethod: 'GET',
          path: '/auth/login',
          headers: {},
          queryStringParameters: {},
          body: null,
          isBase64Encoded: false,
        },
        lambdaContext,
        { ...baseOptions, providers: { mock: mockStrategy() } },
      )

      const response = await handler.invoke()

      expect(response.statusCode).toBe(404)
    })

    it('returns 404 for the wrong HTTP verb on authorize', async () => {
      const handler = new OAuthHandler(
        {
          httpMethod: 'POST',
          path: '/auth/oauth/mock/authorize',
          headers: {},
          queryStringParameters: {},
          body: null,
          isBase64Encoded: false,
        },
        lambdaContext,
        { ...baseOptions, providers: { mock: mockStrategy() } },
      )

      const response = await handler.invoke()

      expect(response.statusCode).toBe(404)
    })
  })
})

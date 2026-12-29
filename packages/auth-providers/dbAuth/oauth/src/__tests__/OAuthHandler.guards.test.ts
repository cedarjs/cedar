import type { APIGatewayProxyEvent } from 'aws-lambda'
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import type { MockInstance } from 'vitest'

import {
  createExpiresAtDate,
  createIdentityConfirmationCookie,
  createLoginResponse,
  decryptSession,
  getSession,
} from '@cedarjs/auth-dbauth-api'

import { OAuthHandler } from '../OAuthHandler'
import { MAX_RETURN_TO_LENGTH } from '../request'
import {
  decodeTransactionCookie,
  getTransactionCookieValue,
} from '../transactionCookie'
import type {
  OAuthFlow,
  OAuthHandlerOptions,
  OAuthStrategy,
  OAuthUserInfo,
  UserType,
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

async function sessionCookieHeaderFor(
  user: Record<string, unknown>,
): Promise<string> {
  const [, headers] = await createLoginResponse(user, {
    expiresAt: createExpiresAtDate(3600),
  })
  const setCookie = headers.getSetCookie().find((c) => c.startsWith('session='))
  if (!setCookie) {
    throw new Error('expected a session cookie to be set')
  }
  return setCookie.split(';')[0]
}

/**
 * Like `sessionCookieHeaderFor`, for a user who has also confirmed who they are.
 */
async function confirmedCookieHeaderFor(
  user: Record<string, unknown>,
): Promise<string> {
  const session = await sessionCookieHeaderFor(user)
  const setCookie = createIdentityConfirmationCookie({
    request: new Request('https://example.com', {
      headers: { cookie: session },
    }),
    cookie: undefined,
    identityConfirmation: undefined,
  })
  return cookieHeader(session, setCookie.split(';')[0])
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
      {
        cookie,
        sessionUserId,
      }: { cookie?: string; sessionUserId?: number } = {},
    ) {
      return new OAuthHandler(
        callbackEvent({
          provider: 'mock',
          query: { code: 'abc', state: 'test-state' },
          cookie: cookieHeader(
            transactionCookieHeader({ provider: 'mock', flow, sessionUserId }),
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

          expect(handler.mock.calls).toEqual([
            [user, { emailConfirmed: false }],
          ])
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

        it('is not called before the user has entered a code', async () => {
          createLinkedUser()
          const handler = vi.fn((user) => user)
          const secondFactor = { isRequired: () => true, verify: () => true }

          const response = await callback(flow, { handler, secondFactor })

          expect(locationOf(response)).toBe(
            '/auth/error?error=second_factor_required&provider=mock',
          )
          expect(setCookiesOf(response)).toEqual([
            expect.stringMatching(/^pending-login=[^;].*;Path=\/;/),
            expect.stringMatching(/^oauth-transaction=;/),
          ])
          expect(handler).not.toHaveBeenCalled()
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
        { cookie: await sessionCookieHeaderFor(user), sessionUserId: user.id },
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

    it('throws an error if login.enabled is set to false', () => {
      const login = { enabled: false, handler: (user: UserType) => user }

      expect(
        () =>
          new OAuthHandler(callbackEvent({ provider: 'mock' }), lambdaContext, {
            ...baseOptions,
            login,
          }),
      ).toThrow('passwords: { enabled: false }')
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
        sessionUserId: other.id,
      })
      const sessionCookie = await sessionCookieHeaderFor(other)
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
        sessionUserId: user.id,
      })
      const sessionCookie = await sessionCookieHeaderFor(user)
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
          cookie: await confirmedCookieHeaderFor(user),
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
            cookie: cookieHeader(
              txnCookie,
              await sessionCookieHeaderFor(userA),
            ),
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
            cookie: cookieHeader(
              txnCookie,
              await sessionCookieHeaderFor(userB),
            ),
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
              await sessionCookieHeaderFor(user),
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
          cookie: await confirmedCookieHeaderFor(user),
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
          cookie: await confirmedCookieHeaderFor(user),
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
          cookie: await confirmedCookieHeaderFor(user),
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
        unlinkEvent({
          provider: 'mock',
          cookie: await confirmedCookieHeaderFor(user),
        }),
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
        unlinkEvent({
          provider: 'mock',
          cookie: await confirmedCookieHeaderFor(user),
        }),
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
        unlinkEvent({
          provider: 'mock',
          cookie: await confirmedCookieHeaderFor(user),
        }),
        lambdaContext,
        { ...baseOptions, providers: { mock: mockStrategy() } },
      )

      const response = await handler.invoke()

      expect(response.statusCode).toBe(200)
      expect(JSON.parse(response.body).ok).toBe(true)
      expect(db.oAuth.records).toHaveLength(0)
    })

    it('refuses to unlink the last identity when passwords are turned off', async () => {
      const user = db.user.create({
        data: { email: 'me@example.com', hashedPassword: 'hashed' },
      })
      db.oAuth.create({
        data: { provider: 'mock', providerUserId: 'only-id', userId: user.id },
      })

      const handler = new OAuthHandler(
        unlinkEvent({
          provider: 'mock',
          cookie: await confirmedCookieHeaderFor(user),
        }),
        lambdaContext,
        {
          ...baseOptions,
          passwords: { enabled: false },
          providers: { mock: mockStrategy() },
        },
      )

      const response = await handler.invoke()

      expect(response.statusCode).toBe(400)
      expect(JSON.parse(response.body).error).toBe(
        'cannot_unlink_last_identity',
      )
      expect(db.oAuth.records).toHaveLength(1)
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
        unlinkEvent({
          provider: 'mock',
          cookie: await confirmedCookieHeaderFor(user),
        }),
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
        unlinkEvent({
          provider: 'mock',
          cookie: await confirmedCookieHeaderFor(user),
        }),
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
        unlinkEvent({
          provider: 'mock',
          cookie: await confirmedCookieHeaderFor(user),
        }),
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

  describe('identity confirmation', () => {
    const createLinkedUser = (id: number, providerUserId: string) => {
      const user = db.user.create({
        data: { id, email: `${id}@example.com`, hashedPassword: 'hashed' },
      })
      db.oAuth.create({
        data: { provider: 'mock', providerUserId, userId: id },
      })
      return user
    }

    const send = (
      event: APIGatewayProxyEvent,
      options: Partial<OAuthHandlerOptions<any>> = {},
    ) => {
      return new OAuthHandler(event, lambdaContext, {
        ...baseOptions,
        providers: { mock: mockStrategy({ profile: { providerUserId: 'a' } }) },
        ...options,
      }).invoke()
    }

    const cleared = expect.stringMatching(/^identity-confirmation=;/)

    it('is required to link and unlink', async () => {
      const cookie = await sessionCookieHeaderFor(createLinkedUser(1, 'a'))

      const link = await send(
        authorizeEvent({ provider: 'mock', flow: 'link', cookie }),
      )
      expect(errorCodeOf(link)).toBe('confirmation_required')
      expect(setCookiesOf(link)).toEqual([])

      const unlink = await send(unlinkEvent({ provider: 'mock', cookie }))
      expect(unlink.statusCode).toBe(403)
      expect(JSON.parse(unlink.body)).toEqual({
        error: 'confirmation_required',
      })
      expect(db.oAuth.records).toHaveLength(1)
    })

    it('is removed when it has been used', async () => {
      const cookie = await confirmedCookieHeaderFor(createLinkedUser(1, 'a'))

      const link = await send(
        authorizeEvent({ provider: 'mock', flow: 'link', cookie }),
      )
      expect(locationOf(link)).toMatch('https://provider.example.com/')
      expect(setCookiesOf(link)).toContainEqual(cleared)

      const unlink = await send(unlinkEvent({ provider: 'mock', cookie }))
      expect(unlink.statusCode).toBe(200)
      expect(setCookiesOf(unlink)).toEqual([cleared])
    })

    it('can be decided by the app', async () => {
      const user = createLinkedUser(1, 'a')
      const cookie = await sessionCookieHeaderFor(user)
      const isConfirmed = vi.fn(() => true)
      const identityConfirmation = { isConfirmed }

      const link = await send(
        authorizeEvent({ provider: 'mock', flow: 'link', cookie }),
        { identityConfirmation },
      )
      expect(locationOf(link)).toMatch('https://provider.example.com/')
      expect(isConfirmed).toHaveBeenLastCalledWith({
        operation: 'linkOAuthAccount',
        user,
        session: { id: 1, email: '1@example.com' },
        request: expect.anything(),
        confirmedAt: undefined,
      })

      isConfirmed.mockReturnValue(false)
      const unlink = await send(
        unlinkEvent({
          provider: 'mock',
          cookie: await confirmedCookieHeaderFor(user),
        }),
        { identityConfirmation },
      )
      expect(unlink.statusCode).toBe(403)
      expect(isConfirmed).toHaveBeenLastCalledWith(
        expect.objectContaining({
          operation: 'unlinkOAuthAccount',
          confirmedAt: expect.any(Date),
        }),
      )
    })

    describe('with a provider', () => {
      const confirmWith = (
        providerUserId: string,
        cookie: string | undefined,
        sessionUserId?: number,
      ) => {
        return send(
          callbackEvent({
            provider: 'mock',
            query: { code: 'abc', state: 'test-state' },
            cookie: cookieHeader(
              transactionCookieHeader({
                provider: 'mock',
                flow: 'confirm',
                sessionUserId,
              }),
              cookie,
            ),
          }),
          {
            providers: { mock: mockStrategy({ profile: { providerUserId } }) },
          },
        )
      }

      it('requires a logged in user', async () => {
        const start = await send(
          authorizeEvent({ provider: 'mock', flow: 'confirm' }),
        )
        expect(errorCodeOf(start)).toBe('not_authenticated')

        createLinkedUser(1, 'a')
        const finish = await confirmWith('a', undefined, 1)
        expect(errorCodeOf(finish)).toBe('not_authenticated')
      })

      it('confirms the user, who can then unlink', async () => {
        const session = await sessionCookieHeaderFor(createLinkedUser(1, 'a'))
        const start = await send(
          authorizeEvent({
            provider: 'mock',
            flow: 'confirm',
            cookie: session,
          }),
        )
        expect(locationOf(start)).toMatch('https://provider.example.com/')

        const response = await confirmWith('a', session, 1)

        expect(locationOf(response)).toBe('/account')
        const setCookies = setCookiesOf(response)
        expect(setCookies.some((c) => c.startsWith('session='))).toBe(false)
        const confirmation = setCookies
          .find((c) => c.startsWith('identity-confirmation='))
          ?.split(';')[0]

        const unlink = await send(
          unlinkEvent({
            provider: 'mock',
            cookie: cookieHeader(session, confirmation),
          }),
        )
        expect(unlink.statusCode).toBe(200)
      })

      it.each([
        ['is not linked to anyone', 'unknown'],
        ['belongs to someone else', 'b'],
      ])('fails when the identity %s', async (_, providerUserId) => {
        const session = await sessionCookieHeaderFor(createLinkedUser(1, 'a'))
        createLinkedUser(2, 'b')

        const response = await confirmWith(providerUserId, session, 1)

        expect(errorCodeOf(response)).toBe('unknown_identity')
        expect(setCookiesOf(response)).toEqual([
          expect.stringMatching(/^oauth-transaction=;/),
        ])
      })

      it('fails when someone else has logged in', async () => {
        createLinkedUser(1, 'a')
        const session = await sessionCookieHeaderFor(createLinkedUser(2, 'b'))

        expect(errorCodeOf(await confirmWith('a', session, 1))).toBe(
          'account_changed',
        )
      })
    })
  })

  describe('returnTo', () => {
    const redirects = {
      afterLogin: '/dashboard',
      afterLink: '/account',
      error: '/auth/error',
    }

    /**
     * Goes through the whole flow, with the cookies from the first response in the
     * second request
     */
    async function run({
      flow,
      returnTo,
      callbackQuery = { code: 'abc' },
      options = {},
    }: {
      flow: 'login' | 'link' | 'confirm'
      returnTo?: string
      callbackQuery?: Record<string, string>
      options?: Partial<OAuthHandlerOptions<any>>
    }) {
      const user = db.user.create({
        data: { id: 1, email: '1@example.com', hashedPassword: 'hashed' },
      })
      db.oAuth.create({
        data: { provider: 'mock', providerUserId: 'a', userId: 1 },
      })
      const cookie = await confirmedCookieHeaderFor(user)
      const handlerOptions = {
        ...baseOptions,
        redirects,
        providers: { mock: mockStrategy({ profile: { providerUserId: 'a' } }) },
        ...options,
      }

      const start = authorizeEvent({ provider: 'mock', flow, cookie })
      start.queryStringParameters = {
        ...start.queryStringParameters,
        ...(returnTo && { returnTo }),
      }
      const authorize = await new OAuthHandler(
        start,
        lambdaContext,
        handlerOptions,
      ).invoke()
      const transactionCookie = setCookiesOf(authorize)
        .find((c) => c.startsWith('oauth-transaction='))
        ?.split(';')[0]
      const state = decodeTransactionCookie(
        getTransactionCookieValue(transactionCookie),
      )?.state

      const callback = await new OAuthHandler(
        callbackEvent({
          provider: 'mock',
          query: { ...callbackQuery, state: state ?? '' },
          cookie: cookieHeader(cookie, transactionCookie),
        }),
        lambdaContext,
        handlerOptions,
      ).invoke()

      return locationOf(callback)
    }

    const cancel = { error: 'access_denied' }

    describe.each(['link', 'confirm'] as const)('%s', (flow) => {
      it('comes back to the page when it succeeds', async () => {
        expect(await run({ flow, returnTo: '/passkeys?a=b#c' })).toBe(
          '/passkeys?a=b#c',
        )
      })

      it('comes back to the page with the error when the user cancels', async () => {
        const location = await run({
          flow,
          returnTo: '/passkeys?a=b#c',
          callbackQuery: cancel,
        })

        expect(location).toBe(
          '/passkeys?a=b&error=provider_error&provider=mock#c',
        )
      })

      it('uses `redirects` when there is no returnTo', async () => {
        expect(await run({ flow })).toBe('/account')
      })

      it('goes to the error page when there is no returnTo', async () => {
        expect(await run({ flow, callbackQuery: cancel })).toBe(
          '/auth/error?error=provider_error&provider=mock',
        )
      })

      it('uses the domain that is set in `redirects`', async () => {
        const location = await run({
          flow,
          returnTo: '/passkeys',
          options: {
            redirects: {
              ...redirects,
              afterLogin: 'https://app.example.com/dashboard',
            },
          },
        })

        expect(location).toBe('https://app.example.com/passkeys')
      })

      it('goes to the error page when the user is not logged in', async () => {
        const event = authorizeEvent({ provider: 'mock', flow })
        event.queryStringParameters = { flow, returnTo: '/passkeys' }

        const response = await new OAuthHandler(event, lambdaContext, {
          ...baseOptions,
          providers: { mock: mockStrategy() },
        }).invoke()

        expect(locationOf(response)).toBe(
          '/auth/error?error=not_authenticated&provider=mock',
        )
      })

      it('ignores another site', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

        expect(await run({ flow, returnTo: '//example.com' })).toBe('/account')
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining('Ignored `returnTo`'),
        )

        warn.mockRestore()
      })
    })

    it('comes back with the error when linking needs a confirmation', async () => {
      const user = db.user.create({ data: { id: 1, email: '1@example.com' } })
      const event = authorizeEvent({
        provider: 'mock',
        flow: 'link',
        cookie: await sessionCookieHeaderFor(user),
      })
      event.queryStringParameters = { flow: 'link', returnTo: '/account' }

      const response = await new OAuthHandler(event, lambdaContext, {
        ...baseOptions,
        providers: { mock: mockStrategy() },
      }).invoke()

      expect(locationOf(response)).toBe(
        '/account?error=confirmation_required&provider=mock',
      )
    })

    it('goes to the error page when the user has logged out before they cancel', async () => {
      const response = await new OAuthHandler(
        callbackEvent({
          provider: 'mock',
          query: { error: 'access_denied', state: 'test-state' },
          cookie: transactionCookieHeader({
            provider: 'mock',
            flow: 'confirm',
            sessionUserId: 1,
            returnTo: '/passkeys',
          }),
        }),
        lambdaContext,
        { ...baseOptions, providers: { mock: mockStrategy() } },
      ).invoke()

      expect(locationOf(response)).toBe(
        '/auth/error?error=provider_error&provider=mock',
      )
    })

    it('fits in a cookie when it has the maximum length', async () => {
      const user = db.user.create({ data: { id: 1, email: '1@example.com' } })
      const event = authorizeEvent({
        provider: 'mock',
        flow: 'confirm',
        cookie: await sessionCookieHeaderFor(user),
      })
      const returnTo = '/' + 'a'.repeat(MAX_RETURN_TO_LENGTH - 1)
      event.queryStringParameters = { flow: 'confirm', returnTo }

      const response = await new OAuthHandler(event, lambdaContext, {
        ...baseOptions,
        providers: { mock: mockStrategy() },
      }).invoke()
      const [cookie] = setCookiesOf(response)

      expect(cookie).toMatch(/^oauth-transaction=./)
      expect(cookie.length).toBeLessThan(4096)
    })

    it('is not used by the other flows', async () => {
      expect(await run({ flow: 'login', returnTo: '/passkeys' })).toBe(
        '/dashboard',
      )
    })
  })

  describe('sessions', () => {
    const createSessionsMock = (session: Record<string, unknown> | null) => ({
      read: vi.fn(async () => session),
      create: vi.fn(async () => 'session-id'),
      current: vi.fn(),
      list: vi.fn(),
      end: vi.fn(),
      endCurrent: vi.fn(),
      endOthers: vi.fn(),
      endAll: vi.fn(),
    })

    it('saves the session when a user logs in', async () => {
      const user = db.user.create({ data: { email: 'me@example.com' } })
      db.oAuth.create({
        data: { provider: 'mock', providerUserId: 'my-id', userId: user.id },
      })
      const sessions = createSessionsMock(null)
      const event = callbackEvent({
        provider: 'mock',
        query: { code: 'abc', state: 'test-state' },
        cookie: transactionCookieHeader({ provider: 'mock', flow: 'login' }),
      })

      const response = await new OAuthHandler(event, lambdaContext, {
        ...baseOptions,
        sessions,
        providers: {
          mock: mockStrategy({ profile: { providerUserId: 'my-id' } }),
        },
      }).invoke()

      expect(sessions.create).toHaveBeenCalledExactlyOnceWith({
        userId: user.id,
        request: event,
        expiresAt: expect.any(Date),
      })

      const cookie = setCookiesOf(response).find((c) =>
        c.startsWith('session='),
      )
      expect(decryptSession(getSession(cookie, undefined))[2]).toBe(
        'session-id',
      )
    })

    it.each(['link', 'confirm'] as const)(
      'redirects with an error when the session can not be read for a %s flow',
      async (flow) => {
        vi.spyOn(console, 'error').mockImplementation(() => {})
        const response = await new OAuthHandler(
          authorizeEvent({ provider: 'mock', flow }),
          lambdaContext,
          {
            ...baseOptions,
            sessions: {
              ...createSessionsMock(null),
              read: vi.fn().mockRejectedValue(new Error('DB unavailable')),
            },
            providers: { mock: mockStrategy() },
          },
        ).invoke()

        expect(response.statusCode).toBe(302)
        expect(errorCodeOf(response)).toBe('server_error')
      },
    )

    it('does not link an identity when the session has ended', async () => {
      const user = db.user.create({ data: { email: 'me@example.com' } })
      const event = callbackEvent({
        provider: 'mock',
        query: { code: 'abc', state: 'test-state' },
        cookie: cookieHeader(
          transactionCookieHeader({
            provider: 'mock',
            flow: 'link',
            sessionUserId: user.id,
          }),
          await sessionCookieHeaderFor(user),
        ),
      })

      const response = await new OAuthHandler(event, lambdaContext, {
        ...baseOptions,
        sessions: createSessionsMock(null),
        providers: { mock: mockStrategy() },
      }).invoke()

      expect(errorCodeOf(response)).toBe('not_authenticated')
      expect(db.oAuth.records).toHaveLength(0)
    })

    it('does not unlink an identity when the session has ended', async () => {
      const user = db.user.create({
        data: { email: 'me@example.com', hashedPassword: 'hash' },
      })
      db.oAuth.create({
        data: { provider: 'mock', providerUserId: 'my-id', userId: user.id },
      })

      const response = await new OAuthHandler(
        unlinkEvent({
          provider: 'mock',
          cookie: await confirmedCookieHeaderFor(user),
        }),
        lambdaContext,
        {
          ...baseOptions,
          sessions: createSessionsMock(null),
          providers: { mock: mockStrategy() },
        },
      ).invoke()

      expect(response.statusCode).toBe(401)
      expect(db.oAuth.records).toHaveLength(1)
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

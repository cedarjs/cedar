import path from 'node:path'

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest'

import {
  DbAuthHandler,
  decryptSession,
  getSession,
} from '@cedarjs/auth-dbauth-api'
import type { DbAuthSessions } from '@cedarjs/auth-dbauth-api'
import { OAuthHandler } from '@cedarjs/auth-dbauth-oauth'
import type {
  OAuthHandlerOptions,
  OAuthStrategy,
} from '@cedarjs/auth-dbauth-oauth'
import {
  MiddlewareRequest as MWRequest,
  MiddlewareRequest,
  MiddlewareResponse,
} from '@cedarjs/web/ssr-middleware'

import { middlewareDefaultAuthProviderState } from '../../../../../auth/dist/AuthProvider/AuthProviderState.js'
import type { DbAuthMiddlewareOptions } from '../index.js'
import { initDbAuthMiddleware } from '../index.js'

const FIXTURE_PATH = path.resolve(
  __dirname,
  '../../../../../../__fixtures__/example-todo-main',
)

// Mock the session decryption
vi.mock('@cedarjs/auth-dbauth-api', async (importOriginal) => {
  const original = (await importOriginal()) as any
  return {
    ...original,
    dbAuthSession: vi.fn().mockImplementation((req, cookieName) => {
      if (
        req.headers
          .get('Cookie')
          .includes(`${cookieName}=this_is_the_only_correct_session`)
      ) {
        return {
          currentUser: {
            email: 'user-1@example.com',
            id: 'mocked-current-user-1',
          },
          mockedSession: 'this_is_the_only_correct_session',
        }
      }

      return undefined
    }),
  }
})

beforeAll(() => {
  process.env.CEDAR_CWD = FIXTURE_PATH
})

afterAll(() => {
  delete process.env.CEDAR_CWD
})

describe('dbAuthMiddleware', () => {
  it('When no cookie headers, pass through the response', async () => {
    const options: DbAuthMiddlewareOptions = {
      cookieName: '8911',
      getCurrentUser: vi.fn(),
      dbAuthHandler: vi.fn(),
    }

    const [middleware] = initDbAuthMiddleware(options)
    const req = {
      method: 'GET',
      headers: new Headers(),
      url: 'http://localhost:8911',
    } as MiddlewareRequest

    const res = await middleware(req, { passthrough: true } as any)

    expect(res).toEqual({ passthrough: true })
  })

  it('decrypts and sets server auth context when it has a cookie header with session and auth-provider cookies', async () => {
    const cookieHeader =
      'session=this_is_the_only_correct_session;auth-provider=dbAuth'

    const options: DbAuthMiddlewareOptions = {
      getCurrentUser: vi.fn(async () => {
        return { id: 'mocked-current-user-1', email: 'user-1@example.com' }
      }),
      dbAuthHandler: vi.fn(),
      getRoles: vi.fn(() => ['f1driver']),
    }
    const [middleware] = initDbAuthMiddleware(options)

    const mwReq = new MiddlewareRequest(
      new Request('http://localhost:8911', {
        method: 'GET',
        headers: {
          Cookie: cookieHeader,
        },
      }),
    )

    const res = await middleware(mwReq, MiddlewareResponse.next())

    expect(mwReq.serverAuthState.get()).toEqual({
      cookieHeader,
      currentUser: {
        email: 'user-1@example.com',
        id: 'mocked-current-user-1',
      },
      hasError: false,
      isAuthenticated: true,
      loading: false,
      userMetadata: {
        email: 'user-1@example.com',
        id: 'mocked-current-user-1',
      },
      roles: ['f1driver'], // Because we override the getRoles function
    })

    expect(options.getRoles).toHaveBeenCalledWith({
      currentUser: {
        email: 'user-1@example.com',
        id: 'mocked-current-user-1',
      },
      mockedSession: 'this_is_the_only_correct_session',
    })

    // Allow react render, because body is not defined, and status code not redirect
    expect(res).toHaveProperty('body', undefined)
    expect(res).toHaveProperty('status', 200)
  })

  it('Will use the cookie name option correctly', async () => {
    const cookieHeader =
      'bazinga_8911=this_is_the_only_correct_session;auth-provider=dbAuth'

    const options: DbAuthMiddlewareOptions = {
      getCurrentUser: vi.fn(async () => {
        return { id: 'mocked-current-user-1', email: 'user-1@example.com' }
      }),
      dbAuthHandler: vi.fn(),
      cookieName: 'bazinga_%port%',
    }
    const [middleware] = initDbAuthMiddleware(options)

    const mwReq = new MiddlewareRequest(
      new Request('http://bazinga.new/kittens', {
        method: 'GET',
        headers: {
          Cookie: cookieHeader,
        },
      }),
    )

    const res = await middleware(mwReq, MiddlewareResponse.next())

    expect(mwReq.serverAuthState.get()).toEqual({
      cookieHeader,
      currentUser: {
        email: 'user-1@example.com',
        id: 'mocked-current-user-1',
      },
      hasError: false,
      isAuthenticated: true,
      loading: false,
      userMetadata: {
        email: 'user-1@example.com',
        id: 'mocked-current-user-1',
      },
      // No get roles function, so it should be empty
      roles: [],
    })

    // Allow react render, because body is not defined, and status code not redirect
    expect(res).toHaveProperty('body', undefined)
    expect(res).toHaveProperty('status', 200)
  })

  describe('with sessions', () => {
    const run = async (read: DbAuthSessions['read']) => {
      const getCurrentUser = vi.fn(async () => ({ id: 'user-1' }))
      const [middleware] = initDbAuthMiddleware({
        getCurrentUser,
        dbAuthHandler: vi.fn(),
        sessions: {
          read,
          current: vi.fn(),
          list: vi.fn(),
          create: vi.fn(),
          end: vi.fn(),
          endCurrent: vi.fn(),
          endOthers: vi.fn(),
          endAll: vi.fn(),
        },
      })
      const req = new MiddlewareRequest(
        new Request('http://localhost:8911', {
          headers: { Cookie: 'session=encrypted;auth-provider=dbAuth' },
        }),
      )
      const res = await middleware(req, MiddlewareResponse.next())

      return { req, res, getCurrentUser }
    }

    it('logs the user in when the session is in the database', async () => {
      const { req } = await run(async () => ({ id: 'user-1' }))

      expect(req.serverAuthState.get().isAuthenticated).toBe(true)
    })

    it('removes the cookies when the session has ended', async () => {
      const { req, res, getCurrentUser } = await run(async () => null)

      expect(getCurrentUser).not.toHaveBeenCalled()
      expect(req.serverAuthState.get().isAuthenticated).toBe(false)
      expect(res?.toResponse().headers.getSetCookie()).toEqual([
        expect.stringMatching(/^session=;/),
        expect.stringMatching(/^auth-provider=;/),
      ])
    })

    it('does not hide that the database is down', async () => {
      const read = async () => {
        throw new Error("Can't reach the database")
      }

      await expect(run(read)).rejects.toThrow("Can't reach the database")
    })
  })

  it('handles a currentUser request', async () => {
    const cookieHeader = 'session=this_is_the_only_correct_session'
    const request = new Request(
      'http://localhost:8910/middleware/dbauth/currentUser',
      {
        method: 'GET',
        headers: {
          Cookie: cookieHeader,
        },
      },
    )

    const req = new MWRequest(request)
    const cookie = req.headers.get('Cookie')

    expect(cookie).toBe(cookieHeader)

    const currentUser = { user: { id: 100, email: 'currentUser@example.com' } }

    const options: DbAuthMiddlewareOptions = {
      getCurrentUser: async () => {
        return currentUser
      },
      dbAuthHandler: vi.fn(),
    }
    const [middleware] = initDbAuthMiddleware(options)

    const res = await middleware(req, MiddlewareResponse.next())

    expect(res).toBeDefined()
    expect(res?.body).toBe(JSON.stringify({ currentUser }))
  })

  describe('handle all supported dbAuth verbs (aka methods) and their HTTP methods', async () => {
    /**
     * Supported verbs and their corresponding HTTP methods:
     *
     * login: 'POST',
     * logout: 'POST',
     * resetPassword: 'POST',
     * signup: 'POST',
     * forgotPassword: 'POST',
     * getToken: 'GET',
     * validateResetToken: 'POST',
     * webAuthnRegOptions: 'GET',
     * webAuthnRegister: 'POST',
     * webAuthnAuthOptions: 'GET',
     * webAuthnAuthenticate: 'POST',
     */

    it('handles a login request', async () => {
      const user = { id: 2, email: 'user-login@example.com' }
      const request = new Request(
        'http://localhost:8911/middleware/dbauth/auth',
        {
          method: 'POST',
          body: JSON.stringify({
            method: 'login',
            username: user.email,
            password: 'password',
          }),
        },
      )

      const req = new MWRequest(request)

      const options: DbAuthMiddlewareOptions = {
        cookieName: 'session_8911',
        getCurrentUser: async () => {
          return {}
        },
        dbAuthHandler: vi.fn(async () => {
          return {
            body: JSON.stringify(user),
            headers: {
              Cookie:
                'session=cookie-value; Path=/; HttpOnly; SameSite=Lax; Secure',
            },
            statusCode: 200,
          }
        }),
      }
      const [middleware] = initDbAuthMiddleware(options)

      const res = await middleware(req, MiddlewareResponse.next())

      // Forwards the request on
      expect(options.dbAuthHandler).toHaveBeenCalledWith(req)

      expect(res).toBeDefined()
      expect(res).toHaveProperty('body', JSON.stringify(user))
      expect(res).toHaveProperty('status', 200)
    })

    it('does not write the auth request or response to the console', async () => {
      const consoleSpies = [
        vi.spyOn(console, 'log').mockImplementation(() => {}),
        vi.spyOn(console, 'info').mockImplementation(() => {}),
        vi.spyOn(console, 'debug').mockImplementation(() => {}),
      ]

      const req = new MWRequest(
        new Request('http://localhost:8911/middleware/dbauth/auth', {
          method: 'POST',
          body: JSON.stringify({ method: 'login' }),
        }),
      )

      const [middleware] = initDbAuthMiddleware({
        cookieName: 'session_8911',
        getCurrentUser: async () => ({}),
        dbAuthHandler: async () => ({
          body: JSON.stringify({ id: 2 }),
          headers: { 'set-cookie': 'session_8911=some-encrypted-cookie' },
          statusCode: 200,
        }),
      })

      const res = await middleware(req, MiddlewareResponse.next())

      const consoleCalls = consoleSpies.flatMap((spy) => spy.mock.calls)
      consoleSpies.forEach((spy) => spy.mockRestore())

      expect(res).toHaveProperty('status', 200)
      expect(consoleCalls).toEqual([])
    })

    it('handles a logout request', async () => {
      const request = new Request(
        'http://localhost:8911/middleware/dbauth/auth',
        {
          method: 'POST',
          body: JSON.stringify({ method: 'logout' }),
        },
      )

      const req = new MWRequest(request)

      const options: DbAuthMiddlewareOptions = {
        cookieName: 'session_8911',
        getCurrentUser: async () => {
          return {}
        },
        dbAuthHandler: async () => {
          return {
            body: '',
            headers: {
              'set-cookie':
                'session=cookie-value; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/; HttpOnly; SameSite=Lax; Secure',
            },
            statusCode: 200,
          }
        },
      }
      const [middleware] = initDbAuthMiddleware(options)

      const res = await middleware(req, MiddlewareResponse.next())

      expect(res).toBeDefined()
      expect(res).toHaveProperty('body', '')
      expect(res).toHaveProperty('status', 200)
      expect(res?.headers.getSetCookie()).toContain(
        'session=cookie-value; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/; HttpOnly; SameSite=Lax; Secure',
      )
    })

    it('handles a signup request', async () => {
      const user = {
        id: 2,
        email: 'user-signup@example.com',
        name: 'user-signup',
      }
      const request = new Request(
        'http://localhost:8911/middleware/dbauth/auth',
        {
          method: 'POST',
          body: JSON.stringify({
            method: 'signup',
            username: user.email,
            name: user.name,
            password: 'password',
          }),
          headers: {},
        },
      )

      const req = new MWRequest(request)

      const options: DbAuthMiddlewareOptions = {
        cookieName: 'session_8911',
        getCurrentUser: async () => {
          return {}
        },
        dbAuthHandler: async () => {
          return {
            body: JSON.stringify({
              user: {
                id: user.id,
                email: user.email,
                name: user.name,
              },
            }),
            headers: {
              'set-cookie': 'session_8911=some-encrypted-cookie',
            },
            statusCode: 200,
          }
        },
      }
      const [middleware] = initDbAuthMiddleware(options)

      const res = await middleware(req, MiddlewareResponse.next())

      expect(res).toBeDefined()
      expect(res).toHaveProperty(
        'body',
        JSON.stringify({
          user: { id: user.id, email: user.email, name: user.name },
        }),
      )

      expect(res).toHaveProperty('status', 200)
      expect(res?.headers.getSetCookie()).toContain(
        'session_8911=some-encrypted-cookie',
      )
    })

    it('handles a forgotPassword request', async () => {
      const resetToken = JSON.stringify({ resetToken: 'reset-token' })
      const request = new Request(
        'http://localhost:8911/middleware/dbauth/auth',
        {
          method: 'POST',
          body: JSON.stringify({
            method: 'forgotPassword',
            username: 'forgotten@example.com',
          }),
        },
      )

      const req = new MWRequest(request)

      const options: DbAuthMiddlewareOptions = {
        cookieName: 'session_8911',
        getCurrentUser: async () => {
          return {}
        },
        dbAuthHandler: async () => {
          return {
            body: resetToken,
            headers: {},
            statusCode: 200,
          }
        },
      }
      const [middleware] = initDbAuthMiddleware(options)

      const res = await middleware(req, MiddlewareResponse.next())
      expect(res?.body).toEqual(resetToken)
    })

    it('handles a getToken request', async () => {
      const cookieHeader = 'session=session-value'

      const request = new Request(
        'http://localhost:8911/middleware/dbauth/auth?method=getToken',
        {
          method: 'GET',
          headers: {
            Cookie: cookieHeader,
          },
        },
      )

      const req = new MWRequest(request)

      const options: DbAuthMiddlewareOptions = {
        getCurrentUser: async () => {
          return { user: { id: 100, email: 'tolkienUser@example.com' } }
        },
        dbAuthHandler: async () => {
          return {
            body: 'getTokenResponse',
            headers: {},
            statusCode: 200,
          }
        },
      }
      const [middleware] = initDbAuthMiddleware(options)

      const res = await middleware(req, MiddlewareResponse.next())
      expect(res).toBeDefined()
      expect(res?.body).toBe('getTokenResponse')
    })

    it('handles a validateResetToken request', async () => {
      const request = new Request(
        'http://localhost:8911/middleware/dbauth/auth',
        {
          method: 'POST',
          body: JSON.stringify({
            method: 'validateResetToken',
            resetToken: 'some-reset-token',
          }),
        },
      )

      const req = new MWRequest(request)

      const options: DbAuthMiddlewareOptions = {
        cookieName: 'session_8911',
        getCurrentUser: async () => {
          return {}
        },
        dbAuthHandler: async () => {
          return {
            body: JSON.stringify({
              user: { id: 100, email: 'reset@example.com' },
            }),
            headers: {},
            statusCode: 200,
          }
        },
      }
      const [middleware] = initDbAuthMiddleware(options)

      const res = await middleware(req, MiddlewareResponse.next())
      expect(res).toBeDefined()
      expect(res?.body).toBe(
        JSON.stringify({ user: { id: 100, email: 'reset@example.com' } }),
      )

      const serverAuthState = req.serverAuthState.get()
      expect(serverAuthState.isAuthenticated).toBe(false)
    })

    it('handles a webAuthnRegOptions request', async () => {
      const regOptionsBody = JSON.stringify({
        r: { id: 1 },
        user: { user: { id: 100, email: 'user@example.com' } },
        challenge: 'challenge',
        pubKeyCredParam: '',
        timeout: 100,
        excludeCredentials: false,
      })

      const request = new Request(
        'http://localhost:8911/middleware/dbauth/auth?method=webAuthnRegOptions',
        {
          method: 'GET',
        },
      )

      const req = new MWRequest(request)

      const options: DbAuthMiddlewareOptions = {
        cookieName: 'session_8911',
        getCurrentUser: async () => {
          return {}
        },
        dbAuthHandler: async () => {
          return {
            body: regOptionsBody,
            headers: {},
            statusCode: 200,
          }
        },
      }
      const [middleware] = initDbAuthMiddleware(options)

      const res = await middleware(req, MiddlewareResponse.next())
      expect(res?.body).toBe(regOptionsBody)
    })

    it('keeps all cookies from a webAuthnAuthenticate request', async () => {
      const setCookies = [
        'auth-provider=dbAuth;HttpOnly;Path=/',
        'session_8911=abc|def|ghi;HttpOnly;Path=/',
        'passkey-login-challenge=;HttpOnly;Path=/;Expires=Thu, 01 Jan 1970 00:00:00 GMT',
      ]

      const [middleware] = initDbAuthMiddleware({
        cookieName: 'session_8911',
        getCurrentUser: async () => ({}),
        dbAuthHandler: async () => ({
          body: 'true',
          headers: { 'set-cookie': setCookies },
          statusCode: 200,
        }),
      })

      const res = await middleware(
        new MWRequest(
          new Request('http://localhost:8911/middleware/dbauth/auth', {
            method: 'POST',
            body: JSON.stringify({ method: 'webAuthnAuthenticate' }),
          }),
        ),
        MiddlewareResponse.next(),
      )

      expect(res?.toResponse().headers.getSetCookie()).toEqual(setCookies)
    })

    it('lets DbAuthHandler start a passkey login', async () => {
      vi.stubEnv('SESSION_SECRET', '540d03ebb00b441f8f7442cbc39958ad')
      onTestFinished(() => {
        vi.unstubAllEnvs()
      })

      const disabled = { enabled: false } as const
      const [middleware] = initDbAuthMiddleware({
        getCurrentUser: async () => ({}),
        dbAuthHandler: (req) =>
          new DbAuthHandler(req, undefined, {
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
            cookie: { attributes: { HttpOnly: true, Path: '/' } },
            changePassword: disabled,
            forgotPassword: disabled,
            login: disabled,
            resetPassword: disabled,
            signup: disabled,
            webAuthn: {
              enabled: true,
              expires: 60,
              name: 'Test',
              domain: 'localhost',
              origin: 'http://localhost:8911',
              credentialFields: {
                id: 'id',
                userId: 'userId',
                publicKey: 'publicKey',
                transports: 'transports',
                counter: 'counter',
              },
            },
          }).invoke(),
      })

      const res = await middleware(
        new MWRequest(
          new Request(
            'http://localhost:8911/middleware/dbauth?method=webAuthnAuthOptions',
          ),
        ),
        MiddlewareResponse.next(),
      )
      const response = res?.toResponse()

      expect(response?.status).toBe(200)
      expect(await response?.json()).toMatchObject({
        challenge: expect.any(String),
        rpId: 'localhost',
      })
      expect(response?.headers.getSetCookie()).toEqual([
        expect.stringMatching(/^passkey-login-challenge=.+HttpOnly/),
      ])
    })
  })

  describe('exception case handling', async () => {
    const unauthenticatedServerAuthState = {
      ...middlewareDefaultAuthProviderState,
      cookieHeader: null,
      roles: [],
    }

    beforeAll(() => {
      // So that we don't see errors in console when running negative cases
      vi.spyOn(console, 'error').mockImplementation(() => {})
    })

    it('handles a POST that is not one of the supported dbAuth verbs and still build headers when passing along the request', async () => {
      const request = new Request(
        'http://localhost:8911/middleware/dbauth/unsupportedVerb',
        {
          method: 'POST',
          body: JSON.stringify({}),
          headers: {},
        },
      )

      const req = new MWRequest(request)

      const options: DbAuthMiddlewareOptions = {
        cookieName: 'session_8911',
        getCurrentUser: async () => {
          return {}
        },
        dbAuthHandler: async () => {
          return {
            body: JSON.stringify({}),
            headers: {
              one: 'header-one',
              two: 'header-two',
            },
            statusCode: 200,
          }
        },
      }
      const [middleware] = initDbAuthMiddleware(options)

      const res = await middleware(req, MiddlewareResponse.next())

      expect(res).toBeDefined()
      expect(res?.headers.get('one')).toBe('header-one')
      expect(res?.headers.get('two')).toBe('header-two')

      const serverAuthState = req.serverAuthState.get()
      expect(serverAuthState).toHaveProperty('isAuthenticated', false)
    })

    it('handles a GET request with incorrect cookies (bad decrypt)', async () => {
      const request = new Request(
        'http://localhost:8911/functions/bad-cookie',
        {
          method: 'GET',
          headers: {
            Cookie:
              'session_8911=some-bad-encrypted-cookie;auth-provider=dbAuth',
          },
        },
      )

      const mwReq = new MWRequest(request)

      const options: DbAuthMiddlewareOptions = {
        cookieName: 'session_8911',
        getCurrentUser: async () => {
          return {}
        },
        dbAuthHandler: async () => {
          return {
            body: JSON.stringify({}),
            headers: {},
            statusCode: 200,
          }
        },
      }
      const [middleware] = initDbAuthMiddleware(options)

      const res = await middleware(mwReq, MiddlewareResponse.next())
      expect(res).toBeDefined()

      const serverAuthState = mwReq.serverAuthState.get()
      expect(serverAuthState).toEqual({
        ...unauthenticatedServerAuthState,
        cookieHeader:
          'session_8911=some-bad-encrypted-cookie;auth-provider=dbAuth',
      })

      expect(res?.toResponse().headers.getSetCookie()).toEqual([
        // Expired cookies, will be removed by browser
        'session_8911=; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
        'auth-provider=; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
      ])
    })

    it('handles a GET request with some cookies, but no auth related cookies', async () => {
      const request = new Request(
        'http://localhost:8911/functions/bad-cookie',
        {
          method: 'GET',
          headers: {
            Cookie: 'not-auth=some-value;other-cookie=foobar',
          },
        },
      )

      const mwReq = new MWRequest(request)

      const options: DbAuthMiddlewareOptions = {
        cookieName: 'session_8911',
        getCurrentUser: async () => {
          return {}
        },
        dbAuthHandler: async () => {
          return {
            body: JSON.stringify({}),
            headers: {},
            statusCode: 200,
          }
        },
      }
      const [middleware] = initDbAuthMiddleware(options)

      const res = await middleware(mwReq, MiddlewareResponse.next())
      expect(res).toBeDefined()

      const serverAuthState = mwReq.serverAuthState.get()
      expect(serverAuthState).toEqual({
        ...unauthenticatedServerAuthState,
        cookieHeader: 'not-auth=some-value;other-cookie=foobar',
      })

      expect(res?.toResponse().headers.getSetCookie()).toEqual([
        // Not setting any cookies to expire
      ])
    })

    it('handles a GET request with auth-provider cookie, but no session cookie', async () => {
      const request = new Request(
        'http://localhost:8911/functions/bad-cookie',
        {
          method: 'GET',
          headers: {
            Cookie: 'not-auth=some-value;auth-provider=dbAuth',
          },
        },
      )

      const mwReq = new MWRequest(request)

      const options: DbAuthMiddlewareOptions = {
        cookieName: 'session_8911',
        getCurrentUser: async () => {
          return {}
        },
        dbAuthHandler: async () => {
          return {
            body: JSON.stringify({}),
            headers: {},
            statusCode: 200,
          }
        },
      }
      const [middleware] = initDbAuthMiddleware(options)

      const res = await middleware(mwReq, MiddlewareResponse.next())
      expect(res).toBeDefined()

      const serverAuthState = mwReq.serverAuthState.get()
      expect(serverAuthState).toEqual({
        ...unauthenticatedServerAuthState,
        cookieHeader: 'not-auth=some-value;auth-provider=dbAuth',
      })

      expect(res?.toResponse().headers.getSetCookie()).toEqual([
        // Expired cookies, will be removed by browser
        'session_8911=; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
        'auth-provider=; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
      ])
    })

    it('handles a GET request with valid session cookie, but no auth-provider cookie', async () => {
      const request = new Request(
        'http://localhost:8911/functions/bad-cookie',
        {
          method: 'GET',
          headers: {
            Cookie: 'session_8911=this_is_the_only_correct_session',
          },
        },
      )

      const mwReq = new MWRequest(request)

      const options: DbAuthMiddlewareOptions = {
        cookieName: 'session_8911',
        getCurrentUser: async () => {
          return {}
        },
        dbAuthHandler: async () => {
          return {
            body: JSON.stringify({}),
            headers: {},
            statusCode: 200,
          }
        },
      }
      const [middleware] = initDbAuthMiddleware(options)

      const res = await middleware(mwReq, MiddlewareResponse.next())
      expect(res).toBeDefined()

      const serverAuthState = mwReq.serverAuthState.get()
      expect(serverAuthState).toEqual({
        ...unauthenticatedServerAuthState,
        cookieHeader: 'session_8911=this_is_the_only_correct_session',
      })

      // Because we don't have the dbAuth auth-provider cookie set the code
      // should not expire the session cookie, because it could belong to
      // someone else (i.e. not dbAuth)
      expect(res?.toResponse().headers.getSetCookie()).toEqual([
        // Don't set any cookies to expire
      ])
    })

    it('handles a GET request with invalid session cookie and no auth-provider cookie', async () => {
      const request = new Request(
        'http://localhost:8911/functions/bad-cookie',
        {
          method: 'GET',
          headers: {
            Cookie: 'session_8911=invalid',
          },
        },
      )

      const mwReq = new MWRequest(request)

      const options: DbAuthMiddlewareOptions = {
        cookieName: 'session_8911',
        getCurrentUser: async () => {
          return {}
        },
        dbAuthHandler: async () => {
          return {
            body: JSON.stringify({}),
            headers: {},
            statusCode: 200,
          }
        },
      }
      const [middleware] = initDbAuthMiddleware(options)

      const res = await middleware(mwReq, MiddlewareResponse.next())
      expect(res).toBeDefined()

      const serverAuthState = mwReq.serverAuthState.get()
      expect(serverAuthState).toEqual({
        ...unauthenticatedServerAuthState,
        cookieHeader: 'session_8911=invalid',
      })

      // Because we don't have the dbAuth auth-provider cookie set the code
      // should not expire the session cookie, because it could belong to
      // someone else (i.e. not dbAuth)
      expect(res?.toResponse().headers.getSetCookie()).toEqual([
        // Don't set any cookies to expire
      ])
    })

    it('handles a GET request with no cookies', async () => {
      const request = new Request('http://localhost:8911/functions/no-cookie', {
        method: 'GET',
        headers: {},
      })

      const req = new MWRequest(request)

      const options: DbAuthMiddlewareOptions = {
        cookieName: 'session_8911',
        getCurrentUser: async () => {
          return {}
        },
        dbAuthHandler: async () => {
          return {
            body: JSON.stringify({}),
            headers: {},
            statusCode: 200,
          }
        },
      }
      const [middleware] = initDbAuthMiddleware(options)

      const res = await middleware(req, MiddlewareResponse.next())
      expect(res).toBeDefined()

      const serverAuthState = req.serverAuthState.get()
      expect(serverAuthState).toHaveProperty('isAuthenticated', false)
    })
  })

  describe('OAuth routing', () => {
    const SESSION_SECRET = '540d03ebb00b441f8f7442cbc39958ad'

    beforeEach(() => {
      process.env.SESSION_SECRET = SESSION_SECRET
    })

    /**
     * Minimal mock Prisma accessor, just enough for the `login` flow
     * `OAuthHandler` exercises in these tests: creating rows and finding one
     * by an exact-match `where`.
     */
    class TableMock {
      records: Record<string, any>[] = []
      private nextId = 1

      create({ data }: { data: Record<string, any> }) {
        const record = { id: this.nextId++, ...data }
        this.records.push(record)
        return record
      }

      findFirst({ where }: { where?: Record<string, unknown> } = {}) {
        const record = this.records.find((r) =>
          Object.entries(where ?? {}).every(([key, value]) => r[key] === value),
        )
        return record ?? null
      }
    }

    function mockOAuthStrategy(
      overrides: Partial<OAuthStrategy> = {},
    ): OAuthStrategy {
      return {
        name: 'Mock',
        redirectUri: 'https://example.com/auth/oauth/mock/callback',
        usesOidc: false,
        // Echo the handler-generated `state` back in the authorization URL,
        // the same way a real provider does, so the test can read it off
        // the redirect and use it in the callback request.
        getAuthorizationUrl: (ctx) => {
          const url = new URL('https://provider.example.com/authorize')
          url.searchParams.set('state', ctx.state)
          return url
        },
        handleCallback: async () => ({ providerUserId: 'known-id' }),
        ...overrides,
      }
    }

    function buildOAuthOptions(db: {
      user: TableMock
      oAuth: TableMock
    }): OAuthHandlerOptions<any> {
      return {
        db,
        authModelAccessor: 'user',
        oauthModelAccessor: 'oAuth',
        authFields: {
          id: 'id',
          username: 'email',
          hashedPassword: 'hashedPassword',
        },
        providers: { mock: mockOAuthStrategy() },
        redirects: { afterLogin: '/dashboard', error: '/auth/error' },
        signup: { enabled: false },
        login: { handler: (user) => user },
        sessionExpires: 60 * 60,
      }
    }

    it('routes an authorize request to the oauth handler and sets the transaction cookie', async () => {
      const db = { user: new TableMock(), oAuth: new TableMock() }
      const oauthOptions = buildOAuthOptions(db)

      const options: DbAuthMiddlewareOptions = {
        getCurrentUser: vi.fn(),
        dbAuthHandler: vi.fn(),
        oauthHandler: (req) =>
          new OAuthHandler(req, {} as any, oauthOptions).invoke(),
      }
      const [middleware] = initDbAuthMiddleware(options)

      const req = new MWRequest(
        new Request('http://localhost:8911/auth/oauth/mock/authorize', {
          method: 'GET',
        }),
      )

      const res = await middleware(req, MiddlewareResponse.next())

      expect(res).toBeDefined()
      expect(res?.status).toBe(302)
      expect(res?.headers.get('Location')).toContain(
        'https://provider.example.com/authorize',
      )
      expect(
        res?.headers
          .getSetCookie()
          .some((c) => c.startsWith('oauth-transaction=')),
      ).toBe(true)
    })

    it('routes a callback request to the oauth handler and issues a session cookie', async () => {
      const db = { user: new TableMock(), oAuth: new TableMock() }
      const user = db.user.create({
        data: { email: 'oauth-user@example.com' },
      })
      db.oAuth.create({
        data: { provider: 'mock', providerUserId: 'known-id', userId: user.id },
      })
      const oauthOptions = buildOAuthOptions(db)

      const options: DbAuthMiddlewareOptions = {
        getCurrentUser: vi.fn(),
        dbAuthHandler: vi.fn(),
        oauthHandler: (req) =>
          new OAuthHandler(req, {} as any, oauthOptions).invoke(),
      }
      const [middleware] = initDbAuthMiddleware(options)

      // Drive the real authorize step first, to get a genuine transaction
      // cookie + state pair, the same way the browser round-trip would.
      const authorizeReq = new MWRequest(
        new Request('http://localhost:8911/auth/oauth/mock/authorize', {
          method: 'GET',
        }),
      )
      const authorizeRes = await middleware(
        authorizeReq,
        MiddlewareResponse.next(),
      )
      const state = new URL(
        authorizeRes!.headers.get('Location')!,
      ).searchParams.get('state')!
      const transactionCookie = authorizeRes!.headers
        .getSetCookie()
        .find((c) => c.startsWith('oauth-transaction='))!
        .split(';')[0]

      const callbackReq = new MWRequest(
        new Request(
          `http://localhost:8911/auth/oauth/mock/callback?code=test-code&state=${state}`,
          { method: 'GET', headers: { Cookie: transactionCookie } },
        ),
      )
      const callbackRes = await middleware(
        callbackReq,
        MiddlewareResponse.next(),
      )

      expect(callbackRes).toBeDefined()
      expect(callbackRes?.status).toBe(302)
      expect(callbackRes?.headers.get('Location')).toBe('/dashboard')

      const sessionCookie = callbackRes?.headers
        .getSetCookie()
        .find((c) => c.startsWith('session='))
      expect(sessionCookie).toBeDefined()

      const [session] = decryptSession(getSession(sessionCookie, undefined))
      expect(session?.id).toBe(user.id)

      // The transaction cookie must be cleared once the callback consumes it.
      expect(
        callbackRes?.headers
          .getSetCookie()
          .some((c) => c.startsWith('oauth-transaction=;')),
      ).toBe(true)
    })

    it('still routes non-OAuth requests to dbAuthHandler when oauthHandler is configured', async () => {
      const db = { user: new TableMock(), oAuth: new TableMock() }
      const oauthOptions = buildOAuthOptions(db)
      const user = { id: 2, email: 'user-login@example.com' }

      const request = new Request(
        'http://localhost:8911/middleware/dbauth/auth',
        {
          method: 'POST',
          body: JSON.stringify({
            method: 'login',
            username: user.email,
            password: 'password',
          }),
        },
      )
      const req = new MWRequest(request)

      const options: DbAuthMiddlewareOptions = {
        cookieName: 'session_8911',
        getCurrentUser: async () => {
          return {}
        },
        dbAuthHandler: vi.fn(async () => {
          return {
            body: JSON.stringify(user),
            headers: {},
            statusCode: 200,
          }
        }),
        oauthHandler: vi.fn((req) =>
          new OAuthHandler(req, {} as any, oauthOptions).invoke(),
        ),
      }
      const [middleware] = initDbAuthMiddleware(options)

      const res = await middleware(req, MiddlewareResponse.next())

      expect(options.dbAuthHandler).toHaveBeenCalledWith(req)
      expect(options.oauthHandler).not.toHaveBeenCalled()
      expect(res).toHaveProperty('body', JSON.stringify(user))
      expect(res).toHaveProperty('status', 200)
    })

    it('does not route a path that only shares a prefix with oauthUrl (e.g. /auth/oauthx/...) to the oauth handler', async () => {
      const db = { user: new TableMock(), oAuth: new TableMock() }
      const oauthOptions = buildOAuthOptions(db)

      const options: DbAuthMiddlewareOptions = {
        getCurrentUser: vi.fn(),
        dbAuthHandler: vi.fn(async () => ({
          body: '{}',
          headers: {},
          statusCode: 200,
        })),
        oauthHandler: vi.fn((req) =>
          new OAuthHandler(req, {} as any, oauthOptions).invoke(),
        ),
      }
      const [middleware] = initDbAuthMiddleware(options)

      const req = new MWRequest(
        new Request('http://localhost:8911/auth/oauthx/authorize', {
          method: 'GET',
        }),
      )

      await middleware(req, MiddlewareResponse.next())

      expect(options.oauthHandler).not.toHaveBeenCalled()
      expect(options.dbAuthHandler).not.toHaveBeenCalled()
    })

    it('routes OAuth requests when the configured oauthUrl has a trailing slash', async () => {
      const db = { user: new TableMock(), oAuth: new TableMock() }
      const oauthOptions = buildOAuthOptions(db)

      const options: DbAuthMiddlewareOptions = {
        getCurrentUser: vi.fn(),
        dbAuthHandler: vi.fn(async () => ({
          body: '{}',
          headers: {},
          statusCode: 200,
        })),
        oauthUrl: '/auth/oauth/',
        oauthHandler: vi.fn((req) =>
          new OAuthHandler(req, {} as any, oauthOptions).invoke(),
        ),
      }
      const [middleware] = initDbAuthMiddleware(options)

      const req = new MWRequest(
        new Request(
          'http://localhost:8911/auth/oauth/mock/authorize?flow=login',
          { method: 'GET' },
        ),
      )

      await middleware(req, MiddlewareResponse.next())

      expect(options.oauthHandler).toHaveBeenCalledOnce()
      expect(options.dbAuthHandler).not.toHaveBeenCalled()
    })

    it('leaves OAuth-path requests untouched when oauthHandler is not configured', async () => {
      const options: DbAuthMiddlewareOptions = {
        getCurrentUser: vi.fn(),
        dbAuthHandler: vi.fn(),
      }
      const [middleware] = initDbAuthMiddleware(options)

      const req = {
        method: 'GET',
        headers: new Headers(),
        url: 'http://localhost:8911/auth/oauth/mock/authorize',
      } as MiddlewareRequest

      const res = await middleware(req, { passthrough: true } as any)

      expect(options.dbAuthHandler).not.toHaveBeenCalled()
      expect(res).toEqual({ passthrough: true })
    })
  })
})

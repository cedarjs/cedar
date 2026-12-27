import path from 'node:path'

vi.mock('@simplewebauthn/server', async (importOriginal) => {
  const original = await importOriginal()
  // Delegate to the real verifier by default.
  // Individual tests can override the result with `vi.mocked(...).mockImplementation(...)`.
  return {
    ...original,
    verifyAuthenticationResponse: vi.fn((opts) =>
      original.verifyAuthenticationResponse(opts),
    ),
  }
})

import {
  vi,
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
} from 'vitest'

import { DbAuthHandler } from '../DbAuthHandler'
import * as dbAuthError from '../errors'
import { encodeLoginChallenge } from '../loginChallenge'
import { encryptSession, hashPassword, hashToken } from '../shared'

// mock prisma db client
const DbMock = class {
  constructor(accessors) {
    accessors.forEach((accessor) => {
      this[accessor] = new TableMock(accessor)
    })
  }
}

// creates a mock database table accessor (db.user)
const TableMock = class {
  constructor(accessor) {
    this.accessor = accessor
    this.records = []
  }

  count() {
    return this.records.length
  }

  create({ data }) {
    if (data.id === undefined) {
      data.id = Math.round(Math.random() * 10000000)
    }
    this.records.push(data)

    return JSON.parse(JSON.stringify(data))
  }

  update({ where, data }) {
    const [[key, value]] = Object.entries(where)

    // Prisma doesn't accept a missing value for the unique field
    if (value === undefined) {
      throw new Error(`Argument \`where\` needs a value for \`${key}\``)
    }

    let record = this.records.find((r) => r[key] === value)
    const index = this.records.indexOf(record)
    const newRecord = Object.assign(record, data)
    this.records[index] = newRecord

    return JSON.parse(JSON.stringify(newRecord))
  }

  updateMany({ where, data }) {
    const matchingRecords = this.records.filter((record) =>
      Object.entries(where).every(([key, value]) => record[key] === value),
    )
    matchingRecords.forEach((record) => Object.assign(record, data))

    return { count: matchingRecords.length }
  }

  findFirst({ where }) {
    const keys = Object.keys(where)
    let matchingRecords = this.records
    keys.forEach((key) => {
      matchingRecords = matchingRecords.filter(
        (record) => record[key] === where[key],
      )
    })
    // A copy, so that later writes don't change a record that's already been read
    return matchingRecords[0] && { ...matchingRecords[0] }
  }

  findUnique({ where }) {
    return this.records.find((record) => {
      const key = Object.keys(where)[0]
      return record[key] === where[key]
    })
  }

  findMany({ where }) {
    return this.records.filter((record) => {
      const key = Object.keys(where)[0]
      return record[key] === where[key]
    })
  }

  deleteMany() {
    const count = this.records.length
    this.records = []
    return count
  }
}

// create a mock `db` provider that simulates prisma creating/finding/deleting records
const db = new DbMock(['user', 'userCredential'])

const UUID_REGEX =
  /\b[0-9a-f]{8}\b-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-\b[0-9a-f]{12}\b/
const SET_SESSION_REGEX = /^session=[a-zA-Z0-9+=/]|[a-zA-Z0-9+=/]+;/
const UTC_DATE_REGEX = /\w{3}, \d{2} \w{3} \d{4} [\d:]{8} GMT/
const LOGOUT_COOKIE = 'session=;Expires=Thu, 01 Jan 1970 00:00:00 GMT'
const SESSION_SECRET = '540d03ebb00b441f8f7442cbc39958ad'
const FIXTURE_PATH = path.resolve(
  __dirname,
  '../../../../../../__fixtures__/example-todo-main',
)

beforeAll(() => {
  process.env.CEDAR_CWD = FIXTURE_PATH
})

afterAll(() => {
  delete process.env.CEDAR_CWD
})

const createDbUser = async (attributes = {}) => {
  return await db.user.create({
    data: {
      email: 'rob@cedarjs.com',
      // default hashedPassword is from `node:crypto`
      hashedPassword:
        'e007a3b3da67947d87775cfcd35802940b07e23c2af2ddc03763bf252746c3fb|16384|8|5',
      salt: 'ba8b7807c6de6d6a892ef27f4073c603',
      ...attributes,
    },
  })
}

const expectLoggedOutResponse = (response) => {
  const setCookie = response[1].getSetCookie()

  const deleteSession = setCookie.some((cookie) => {
    return cookie === LOGOUT_COOKIE
  })

  const authProviderPresent = setCookie.some((cookie) => {
    return cookie.match('auth-provider=')
  })

  expect(deleteSession).toBe(true)
  expect(authProviderPresent).toBe(true)
}

const expectLoggedInResponse = (response) => {
  const setCookie = response[1].getSetCookie()

  const sessionPresent = setCookie.some((cookie) => {
    return cookie.match(SET_SESSION_REGEX)
  })

  const authProviderPresent = setCookie.some((cookie) => {
    return cookie.match('auth-provider=')
  })

  expect(sessionPresent).toBe(true)
  expect(authProviderPresent).toBe(true)
}

const loginChallengeCookie = (challenge) => {
  const expiresAt = new Date(Date.now() + 60_000)

  return `passkey-login-challenge=${encodeLoginChallenge(challenge, expiresAt)}`
}

const encryptToCookie = (data) => {
  return `session=${encryptSession(data)}`
}

let event, context, options

describe('dbAuth', () => {
  beforeEach(() => {
    // hide deprecation warnings during test
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    // encryption key so results are consistent regardless of settings in .env
    process.env.SESSION_SECRET = SESSION_SECRET
    delete process.env.DBAUTH_COOKIE_DOMAIN

    event = {
      queryStringParameters: {},
      path: '/.redwood/functions/auth',
      headers: {},
    }
    context = {}

    options = {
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
      db: db,
      excludeUserFields: [],
      forgotPassword: {
        handler: (user) => user,
        expires: 10,
      },
      login: {
        handler: (user) => user,
        errors: {
          usernameOrPasswordMissing: 'Both username and password are required',
          usernameNotFound: 'Username ${username} not found',
          incorrectPassword: 'Incorrect password for ${username}',
        },
        expires: 60 * 60,
      },
      resetPassword: {
        handler: (user) => user,
        allowReusedPassword: false,
      },
      signup: {
        handler: ({ username, hashedPassword, salt, userAttributes }) => {
          return db.user.create({
            data: {
              email: username,
              hashedPassword: hashedPassword,
              salt: salt,
              name: userAttributes.name,
            },
          })
        },
        passwordValidation: (_password) => {
          return true
        },
        errors: {
          fieldMissing: '${field} is required',
          usernameTaken: 'Username `${username}` already in use',
        },
      },
      webAuthn: {
        enabled: true,
        name: 'Webauthn Test',
        domain: 'localhost',
        origin: 'http://localhost:8910',
        type: 'platform',
        timeout: 30000,
        credentialFields: {
          id: 'id',
          userId: 'userId',
          publicKey: 'publicKey',
          transports: 'transports',
          counter: 'counter',
        },
      },
      cookie: {
        name: 'session',
      },
    }
  })

  afterEach(async () => {
    vi.spyOn(console, 'warn').mockRestore()
    await db.user.deleteMany({
      where: { email: 'rob@cedarjs.com' },
    })
    await db.userCredential.deleteMany()
  })

  describe('CSRF_TOKEN', () => {
    it('returns a UUID', () => {
      expect(DbAuthHandler.CSRF_TOKEN).toMatch(UUID_REGEX)
    })

    it('returns a unique UUID after each call', () => {
      const first = DbAuthHandler.CSRF_TOKEN
      const second = DbAuthHandler.CSRF_TOKEN

      expect(first).not.toMatch(second)
    })
  })

  describe('PAST_EXPIRES_DATE', () => {
    it('returns the start of epoch as a UTCString', () => {
      expect(DbAuthHandler.PAST_EXPIRES_DATE).toEqual(
        new Date('1970-01-01T00:00:00.000+00:00').toUTCString(),
      )
    })
  })

  describe('dbAccessor', () => {
    it('returns the prisma db accessor for a model', async () => {
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      expect(dbAuth.dbAccessor).toEqual(db.user)
    })
  })

  describe('dbCredentialAccessor', () => {
    it('returns the prisma db accessor for a UserCredential model', async () => {
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      expect(dbAuth.dbCredentialAccessor).toEqual(db.userCredential)
    })
  })

  describe('sessionExpiresDate', () => {
    it('returns a date in the future as a UTCString', async () => {
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const expiresAt = new Date()
      expiresAt.setSeconds(expiresAt.getSeconds() + options.login.expires)

      expect(dbAuth.sessionExpiresDate).toEqual(expiresAt.toUTCString())
    })
  })

  describe('_deleteSessionHeader', () => {
    it('returns Set-Cookie headers to delete the session cookie', async () => {
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const headers = dbAuth._deleteSessionHeader
      const headersObj = Object.fromEntries(
        dbAuth._deleteSessionHeader.entries(),
      )

      expect(Object.keys(headersObj).length).toEqual(1)

      // Get setSetCookie returns an array of set-cookie headers
      expect(headers.getSetCookie()).toContainEqual(LOGOUT_COOKIE)
      expect(headers.getSetCookie()).toContainEqual(
        'auth-provider=;Expires=Thu, 01 Jan 1970 00:00:00 GMT',
      )
    })
  })

  describe('constructor', () => {
    it('initializes some variables with passed values', async () => {
      event = { headers: {} }
      context = { foo: 'bar' }
      options = {
        db: db,
        forgotPassword: {
          handler: () => {},
        },
        login: {
          handler: () => {},
          expires: 1,
        },
        resetPassword: {
          handler: () => {},
        },
        signup: {
          handler: () => {},
        },
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      expect(dbAuth.event).toEqual(event)
      expect(dbAuth.options).toEqual(options)
    })

    it('throws an error if no forgotPassword.handler option', () => {
      expect(
        () =>
          new DbAuthHandler(event, context, {
            login: {
              handler: () => {},
              expires: 1,
            },
            resetPassword: {
              handler: () => {},
            },
            signup: {
              handler: () => {},
            },
          }),
      ).toThrow(dbAuthError.NoForgotPasswordHandler)

      expect(
        () =>
          new DbAuthHandler(event, context, {
            forgotPassword: {},
            login: {
              handler: () => {},
              expires: 1,
            },
            resetPassword: {
              handler: () => {},
            },
            signup: {
              handler: () => {},
            },
          }),
      ).toThrow(dbAuthError.NoForgotPasswordHandler)
    })

    it('does not throw an error if no forgotPassword.handler option but forgotPassword.enabled set to false', () => {
      expect(
        () =>
          new DbAuthHandler(event, context, {
            db: db,
            login: {
              handler: () => {},
              expires: 1,
            },
            resetPassword: {
              handler: () => {},
            },
            signup: {
              handler: () => {},
            },
            forgotPassword: {
              enabled: false,
            },
          }),
      ).not.toThrow(dbAuthError.NoForgotPasswordHandler)
    })

    it('throws an error if login expiration time is not defined', () => {
      // login object doesn't exist at all
      expect(
        () =>
          new DbAuthHandler(event, context, {
            forgotPassword: {
              handler: () => {},
            },
            resetPassword: {
              handler: () => {},
            },
            signup: {
              handler: () => {},
            },
          }),
      ).toThrow(dbAuthError.NoSessionExpirationError)
      // login object exists, but not `expires` key
      expect(
        () =>
          new DbAuthHandler(event, context, {
            forgotPassword: {
              handler: () => {},
            },
            login: {
              handler: () => {},
            },
            resetPassword: {
              handler: () => {},
            },
            signup: {
              handler: () => {},
            },
          }),
      ).toThrow(dbAuthError.NoSessionExpirationError)
    })

    it('throws an error if no login.handler option', () => {
      expect(
        () =>
          new DbAuthHandler(event, context, {
            forgotPassword: {
              handler: () => {},
            },
            login: {
              expires: 1,
            },
            resetPassword: {
              handler: () => {},
            },
            signup: {
              handler: () => {},
            },
          }),
      ).toThrow(dbAuthError.NoLoginHandlerError)
    })

    it('does not throw an error if no login.handler option but login.enabled set to false', () => {
      expect(
        () =>
          new DbAuthHandler(event, context, {
            login: {
              enabled: false,
            },
            resetPassword: {
              handler: () => {},
            },
            signup: {
              handler: () => {},
            },
            forgotPassword: {
              handler: () => {},
            },
          }),
      ).not.toThrow(dbAuthError.NoLoginHandlerError)
    })

    it('throws an error if changePassword is set without a handler', () => {
      expect(
        () =>
          new DbAuthHandler(event, context, {
            ...options,
            changePassword: {},
          }),
      ).toThrow(dbAuthError.NoChangePasswordHandlerError)
    })

    it('does not throw an error if changePassword has no handler but is disabled', () => {
      expect(
        () =>
          new DbAuthHandler(event, context, {
            ...options,
            changePassword: { enabled: false },
          }),
      ).not.toThrow()
    })

    it('does not throw an error if there is no changePassword option', () => {
      expect(() => new DbAuthHandler(event, context, options)).not.toThrow()
    })

    it('throws an error if no signup.handler option', () => {
      expect(
        () =>
          new DbAuthHandler(event, context, {
            forgotPassword: {
              handler: () => {},
            },
            login: {
              handler: () => {},
              expires: 1,
            },
            resetPassword: {
              handler: () => {},
            },
          }),
      ).toThrow(dbAuthError.NoSignupHandler)

      expect(
        () =>
          new DbAuthHandler(event, context, {
            forgotPassword: {
              handler: () => {},
            },
            login: {
              handler: () => {},
              expires: 1,
            },
            resetPassword: {
              handler: () => {},
            },
            signup: {},
          }),
      ).toThrow(dbAuthError.NoSignupHandler)
    })

    it('does not throw an error if no signup.handler option but signup.enabled set to false', () => {
      expect(
        () =>
          new DbAuthHandler(event, context, {
            db: db,
            login: {
              handler: () => {},
              expires: 1,
            },
            resetPassword: {
              handler: () => {},
            },
            signup: {
              enabled: false,
            },
            forgotPassword: {
              handler: () => {},
            },
          }),
      ).not.toThrow(dbAuthError.NoSignupHandler)
    })

    it('parses params from a plain text body', async () => {
      event = { headers: {}, body: `{"foo":"bar", "baz":123}` }
      const dbAuth = new DbAuthHandler(event, context, options)

      // Need to wait for reqq to be parsed
      await dbAuth.init()

      expect(dbAuth.normalizedRequest.jsonBody).toEqual({
        foo: 'bar',
        baz: 123,
      })
    })

    it('parses an empty plain text body and still sets params', async () => {
      event = {
        isBase64Encoded: false,
        headers: {
          bazomga: 'yo',
        },
        body: '',
      }
      context = { foo: 'bar' }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      expect(dbAuth.normalizedRequest.jsonBody).toEqual({})
    })

    it('parses params from an undefined body when isBase64Encoded == false', async () => {
      event = {
        isBase64Encoded: false,
        headers: {},
      }
      context = { foo: 'bar' }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      expect(dbAuth.normalizedRequest.jsonBody).toEqual({})
    })

    it('parses params from a base64 encoded body', async () => {
      event = {
        isBase64Encoded: true,
        headers: {},
        body: Buffer.from(`{"foo":"bar", "baz":123}`, 'utf8'),
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      expect(dbAuth.normalizedRequest.jsonBody).toEqual({
        foo: 'bar',
        baz: 123,
      })
    })

    it('parses params from an undefined body when isBase64Encoded == true', async () => {
      event = {
        isBase64Encoded: true,
        headers: {},
      }
      context = { foo: 'bar' }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      expect(dbAuth.normalizedRequest.jsonBody).toEqual({})
    })

    it('parses params from an empty body when isBase64Encoded == true', async () => {
      event = {
        isBase64Encoded: true,
        headers: {},
        body: '',
      }
      context = { foo: 'bar' }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      expect(dbAuth.normalizedRequest.jsonBody).toEqual({})
    })

    it('sets header-based CSRF token', async () => {
      event = { headers: { 'csrf-token': 'qwerty' } }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      expect(dbAuth.normalizedRequest.headers.get('csrf-token')).toEqual(
        'qwerty',
      )
    })

    it('sets session variables to nothing if session cannot be decrypted', async () => {
      event = { headers: { 'csrf-token': 'qwerty' } }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      expect(dbAuth.session).toBeUndefined()
      expect(dbAuth.sessionCsrfToken).toBeUndefined()
    })

    it('sets session variables to valid session data', async () => {
      event = {
        headers: {
          cookie: encryptToCookie(JSON.stringify({ foo: 'bar' }) + ';abcd'),
        },
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      expect(dbAuth.session).toEqual({ foo: 'bar' })
      expect(dbAuth.sessionCsrfToken).toEqual('abcd')
    })

    it('throws an error if SESSION_SECRET is not defined', () => {
      delete process.env.SESSION_SECRET

      expect(() => new DbAuthHandler(event, context, options)).toThrow(
        dbAuthError.NoSessionSecretError,
      )
    })
  })

  describe('invoke', () => {
    it('returns a logout response if session is not valid', async () => {
      event.body = JSON.stringify({ method: 'logout' })
      event.httpMethod = 'GET'
      event.headers.cookie = 'session=invalid'
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const response = await dbAuth.invoke()

      // @NOTE: this is an array of set-cookie headers
      expect(response.headers['set-cookie']).toContain(LOGOUT_COOKIE)
      expect(response.headers['set-cookie']).toContain(
        'auth-provider=;Expires=Thu, 01 Jan 1970 00:00:00 GMT',
      )
    })

    it('returns a 404 if using the wrong HTTP verb', async () => {
      event.body = JSON.stringify({ method: 'logout' })
      event.httpMethod = 'GET'
      event.headers.cookie = encryptToCookie(
        JSON.stringify({ foo: 'bar' }) + ';abcd',
      )
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const response = await dbAuth.invoke()

      expect(response.statusCode).toEqual(404)
    })

    it('returns a 404 for unsupported method name', async () => {
      event.body = JSON.stringify({ method: 'foobar' })
      event.httpMethod = 'POST'
      event.headers.cookie = encryptToCookie(
        JSON.stringify({ foo: 'bar' }) + ';abcd',
      )
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const response = await dbAuth.invoke()

      expect(response.statusCode).toEqual(404)
    })

    it('returns a 400 for any other errors', async () => {
      event.body = JSON.stringify({ method: 'logout' })
      event.httpMethod = 'POST'
      event.headers.cookie = encryptToCookie(
        JSON.stringify({ foo: 'bar' }) + ';abcd',
      )
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      dbAuth.logout = vi.fn(() => {
        throw Error('Logout error')
      })
      const response = await dbAuth.invoke()

      expect(response.statusCode).toEqual(400)
      expect(response.body).toEqual(
        '{"error":"Logout error","errorCode":"failed"}',
      )
    })

    it('handlers CORS OPTIONS request', async () => {
      event.httpMethod = 'OPTIONS'
      event.body = JSON.stringify({ method: 'auth' })

      const dbAuth = new DbAuthHandler(event, context, {
        ...options,
        cors: {
          origin: 'https://www.myRedwoodWebSide.com',
          credentials: true,
        },
      })
      await dbAuth.init()

      dbAuth.logout = vi.fn(() => {
        throw Error('Logout error')
      })
      const response = await dbAuth.invoke()

      expect(response.statusCode).toEqual(200)
      expect(response.headers['access-control-allow-credentials']).toBe('true')
      expect(response.headers['access-control-allow-origin']).toBe(
        'https://www.myRedwoodWebSide.com',
      )
    })

    it('calls the appropriate auth function', async () => {
      event.body = JSON.stringify({ method: 'logout' })
      event.httpMethod = 'POST'
      event.headers.cookie = encryptToCookie(
        JSON.stringify({ foo: 'bar' }) + ';abcd',
      )
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      dbAuth.logout = vi.fn(() => ['body', new Headers([['foo', 'bar']])])
      const response = await dbAuth.invoke()

      expect(dbAuth.logout).toHaveBeenCalled()
      expect(response.statusCode).toEqual(200)
      expect(response.body).toEqual('body')
      expect(response.headers).toEqual({
        'content-type': 'application/json',
        foo: 'bar',
      })
    })

    describe('origin validation', () => {
      beforeEach(() => {
        event.body = JSON.stringify({ method: 'logout' })
        event.httpMethod = 'POST'
        event.headers.cookie = encryptToCookie(
          JSON.stringify({ foo: 'bar' }) + ';abcd',
        )
      })

      it('allows a POST request with no Origin header', async () => {
        const dbAuth = new DbAuthHandler(event, context, options)
        await dbAuth.init()
        dbAuth.logout = vi.fn(() => ['body', new Headers()])
        const response = await dbAuth.invoke()

        expect(dbAuth.logout).toHaveBeenCalled()
        expect(response.statusCode).toEqual(200)
      })

      it('allows a POST request whose Origin matches the request host', async () => {
        event.headers.origin = 'https://example.com'
        event.headers.host = 'example.com'
        const dbAuth = new DbAuthHandler(event, context, options)
        await dbAuth.init()
        dbAuth.logout = vi.fn(() => ['body', new Headers()])
        const response = await dbAuth.invoke()

        expect(dbAuth.logout).toHaveBeenCalled()
        expect(response.statusCode).toEqual(200)
      })

      it('allows a POST request whose Origin is in a string `trustedOrigins`', async () => {
        event.headers.origin = 'https://trusted.example.com'
        event.headers.host = 'api.example.com'
        const dbAuth = new DbAuthHandler(event, context, {
          ...options,
          trustedOrigins: 'https://trusted.example.com',
        })
        await dbAuth.init()
        dbAuth.logout = vi.fn(() => ['body', new Headers()])
        const response = await dbAuth.invoke()

        expect(dbAuth.logout).toHaveBeenCalled()
        expect(response.statusCode).toEqual(200)
      })

      it('allows a POST request whose Origin is in an array `trustedOrigins`', async () => {
        event.headers.origin = 'https://trusted.example.com'
        event.headers.host = 'api.example.com'
        const dbAuth = new DbAuthHandler(event, context, {
          ...options,
          trustedOrigins: [
            'https://other.example.com',
            'https://trusted.example.com',
          ],
        })
        await dbAuth.init()
        dbAuth.logout = vi.fn(() => ['body', new Headers()])
        const response = await dbAuth.invoke()

        expect(dbAuth.logout).toHaveBeenCalled()
        expect(response.statusCode).toEqual(200)
      })

      it('allows a POST request whose Origin is in `cors.origin` (array)', async () => {
        event.headers.origin = 'https://www.myRedwoodWebSide.com'
        event.headers.host = 'api.example.com'
        const dbAuth = new DbAuthHandler(event, context, {
          ...options,
          cors: {
            origin: ['https://www.myRedwoodWebSide.com'],
            credentials: true,
          },
        })
        await dbAuth.init()
        dbAuth.logout = vi.fn(() => ['body', new Headers()])
        const response = await dbAuth.invoke()

        expect(dbAuth.logout).toHaveBeenCalled()
        expect(response.statusCode).toEqual(200)
      })

      it('does NOT trust a foreign Origin just because `cors.origin` is `true`', async () => {
        event.headers.origin = 'https://evil.example.com'
        event.headers.host = 'api.example.com'
        const dbAuth = new DbAuthHandler(event, context, {
          ...options,
          cors: { origin: true, credentials: true },
        })
        await dbAuth.init()
        dbAuth.logout = vi.fn(() => ['body', new Headers()])
        const response = await dbAuth.invoke()

        expect(dbAuth.logout).not.toHaveBeenCalled()
        expect(response.statusCode).toEqual(403)
        expect(JSON.parse(response.body)).toEqual({
          error: 'Request origin is not trusted',
          errorCode: 'untrusted_origin',
        })
      })

      it('rejects a POST request with a mismatched Origin', async () => {
        event.headers.origin = 'https://evil.example.com'
        event.headers.host = 'api.example.com'
        const dbAuth = new DbAuthHandler(event, context, options)
        await dbAuth.init()
        dbAuth.logout = vi.fn(() => ['body', new Headers()])
        const response = await dbAuth.invoke()

        expect(dbAuth.logout).not.toHaveBeenCalled()
        expect(response.statusCode).toEqual(403)
        expect(JSON.parse(response.body)).toEqual({
          error: 'Request origin is not trusted',
          errorCode: 'untrusted_origin',
        })
      })

      it('does not check Origin for GET methods', async () => {
        event.queryStringParameters = { method: 'getToken' }
        event.httpMethod = 'GET'
        event.headers.origin = 'https://evil.example.com'
        event.headers.host = 'api.example.com'
        const dbAuth = new DbAuthHandler(event, context, options)
        await dbAuth.init()
        dbAuth.getToken = vi.fn(() => ['some-id', new Headers()])
        const response = await dbAuth.invoke()

        expect(dbAuth.getToken).toHaveBeenCalled()
        expect(response.statusCode).toEqual(200)
      })

      describe('direct connection (no forwarding headers)', () => {
        it('allows a same-host plain-http Origin, e.g. classic `cedar serve` in dev', async () => {
          // The exact shape a Fetch->Lambda-event conversion produces for
          // an unproxied dev server: no `X-Forwarded-*` headers at all, so
          // the scheme can't be recovered from the event, but that's a
          // limitation of the event shape, not evidence of a proxy
          event.headers.origin = 'http://127.0.0.1:8911'
          event.headers.host = '127.0.0.1:8911'
          const dbAuth = new DbAuthHandler(event, context, options)
          await dbAuth.init()
          dbAuth.logout = vi.fn(() => ['body', new Headers()])
          const response = await dbAuth.invoke()

          expect(dbAuth.logout).toHaveBeenCalled()
          expect(response.statusCode).toEqual(200)
        })
      })

      describe('behind a proxy (e.g. `cedar serve --ud`)', () => {
        it('allows a POST request whose Origin matches `x-forwarded-host`, even though it differs from the connection host', async () => {
          // Mirrors the shape `cedar serve --ud` forwards: the web side
          // (127.0.0.1:8910) proxies to the api side (127.0.0.1:8911), so
          // the connection-level `Host` header is the internal api-server
          // hop. `cedar serve --ud` always sets `x-forwarded-proto`
          // alongside `x-forwarded-host` (see
          // `packages/cli/src/commands/serve.ts`), so the scheme is known
          // here too
          event.headers.origin = 'http://127.0.0.1:8910'
          event.headers.host = '127.0.0.1:8911'
          event.headers['x-forwarded-host'] = '127.0.0.1:8910'
          event.headers['x-forwarded-proto'] = 'http'
          const dbAuth = new DbAuthHandler(event, context, options)
          await dbAuth.init()
          dbAuth.logout = vi.fn(() => ['body', new Headers()])
          const response = await dbAuth.invoke()

          expect(dbAuth.logout).toHaveBeenCalled()
          expect(response.statusCode).toEqual(200)
        })

        it('rejects the same request when `x-forwarded-host` is missing', async () => {
          event.headers.origin = 'http://127.0.0.1:8910'
          event.headers.host = '127.0.0.1:8911'
          const dbAuth = new DbAuthHandler(event, context, options)
          await dbAuth.init()
          dbAuth.logout = vi.fn(() => ['body', new Headers()])
          const response = await dbAuth.invoke()

          expect(dbAuth.logout).not.toHaveBeenCalled()
          expect(response.statusCode).toEqual(403)
        })

        it('uses the first entry of a comma-separated `x-forwarded-host` list', async () => {
          event.headers.origin = 'http://a.example'
          event.headers['x-forwarded-host'] = 'a.example, b.internal'
          event.headers['x-forwarded-proto'] = 'http'
          const dbAuth = new DbAuthHandler(event, context, options)
          await dbAuth.init()
          dbAuth.logout = vi.fn(() => ['body', new Headers()])
          const response = await dbAuth.invoke()

          expect(dbAuth.logout).toHaveBeenCalled()
          expect(response.statusCode).toEqual(200)
        })

        describe('when `x-forwarded-proto` is not set (scheme unknown)', () => {
          it('allows an https Origin matching `x-forwarded-host`', async () => {
            // An `https:` Origin for this host can't be forged from a
            // network position without the site's TLS certificate, so
            // it's trusted even though the proxy didn't confirm the
            // scheme
            event.headers.origin = 'https://app.example.com'
            event.headers['x-forwarded-host'] = 'app.example.com'
            const dbAuth = new DbAuthHandler(event, context, options)
            await dbAuth.init()
            dbAuth.logout = vi.fn(() => ['body', new Headers()])
            const response = await dbAuth.invoke()

            expect(dbAuth.logout).toHaveBeenCalled()
            expect(response.statusCode).toEqual(200)
          })

          it('rejects an http Origin matching `x-forwarded-host`', async () => {
            // A network attacker serving a plain-HTTP page on the same
            // hostname could produce this Origin, so it isn't trusted as
            // same-host when the scheme can't be confirmed
            event.headers.origin = 'http://app.example.com'
            event.headers['x-forwarded-host'] = 'app.example.com'
            const dbAuth = new DbAuthHandler(event, context, options)
            await dbAuth.init()
            dbAuth.logout = vi.fn(() => ['body', new Headers()])
            const response = await dbAuth.invoke()

            expect(dbAuth.logout).not.toHaveBeenCalled()
            expect(response.statusCode).toEqual(403)
          })

          it('still allows that http Origin when listed in `trustedOrigins`', async () => {
            event.headers.origin = 'http://app.example.com'
            event.headers['x-forwarded-host'] = 'app.example.com'
            const dbAuth = new DbAuthHandler(event, context, {
              ...options,
              trustedOrigins: 'http://app.example.com',
            })
            await dbAuth.init()
            dbAuth.logout = vi.fn(() => ['body', new Headers()])
            const response = await dbAuth.invoke()

            expect(dbAuth.logout).toHaveBeenCalled()
            expect(response.statusCode).toEqual(200)
          })
        })
      })
    })
  })

  describe('auth method source', () => {
    const mockAuthMethods = (dbAuth) => {
      DbAuthHandler.METHODS.forEach((method) => {
        dbAuth[method] = vi.fn(() => [method, new Headers()])
      })

      return dbAuth
    }

    // Creates a handler for a Lambda event, with every auth method mocked
    const createHandler = ({
      httpMethod,
      query = {},
      body = null,
      ...rest
    }) => {
      event = {
        httpMethod,
        path: '/.redwood/functions/auth',
        queryStringParameters: query,
        body,
        headers: {},
        ...rest,
      }

      return mockAuthMethods(new DbAuthHandler(event, context, options))
    }

    const expectCalled = async (dbAuth, method) => {
      const response = await dbAuth.invoke()

      expect(response.statusCode).toEqual(200)
      expect(response.body).toEqual(method)
      DbAuthHandler.METHODS.forEach((name) => {
        expect(dbAuth[name]).toHaveBeenCalledTimes(name === method ? 1 : 0)
      })
    }

    const expectNotFound = async (dbAuth) => {
      const response = await dbAuth.invoke()

      expect(response.statusCode).toEqual(404)
      DbAuthHandler.METHODS.forEach((name) => {
        expect(dbAuth[name]).not.toHaveBeenCalled()
      })
    }

    const verbs = Object.entries(DbAuthHandler.VERBS)
    const getMethods = verbs.filter(([, v]) => v === 'GET').map(([m]) => m)
    const postMethods = verbs.filter(([, v]) => v === 'POST').map(([m]) => m)

    it('does not check a password when login is only in the query string', async () => {
      await createDbUser()
      const credentials = { username: 'rob@cedarjs.com', password: 'password' }
      const login = (query, body) =>
        new DbAuthHandler(
          {
            httpMethod: 'POST',
            path: '/.redwood/functions/auth',
            queryStringParameters: query,
            body: JSON.stringify(body),
            headers: {},
          },
          context,
          options,
        ).invoke()

      const inBody = await login({}, { method: 'login', ...credentials })
      const inQuery = await login({ method: 'login' }, credentials)

      expect(inBody.statusCode).toEqual(200)
      expect(inQuery.statusCode).toEqual(404)
      expect(inQuery.headers['set-cookie']).toBeUndefined()
    })

    it.each(getMethods)('takes %s from the query string', async (method) => {
      await expectCalled(
        createHandler({ httpMethod: 'GET', query: { method } }),
        method,
      )
    })

    it.each(postMethods)('takes %s from the JSON body', async (method) => {
      await expectCalled(
        createHandler({ httpMethod: 'POST', body: JSON.stringify({ method }) }),
        method,
      )
    })

    it.each(postMethods)(
      'returns a 404 for %s in the query string',
      async (method) => {
        const query = { method }

        await expectNotFound(
          createHandler({ httpMethod: 'POST', query, body: '{}' }),
        )
        await expectNotFound(createHandler({ httpMethod: 'POST', query }))
        await expectNotFound(createHandler({ httpMethod: 'GET', query }))
      },
    )

    it.each(getMethods)('returns a 404 for %s in a body', async (method) => {
      const body = JSON.stringify({ method })

      await expectNotFound(createHandler({ httpMethod: 'POST', body }))
      await expectNotFound(createHandler({ httpMethod: 'GET', body }))
    })

    it('ignores the query string of a POST request', async () => {
      const body = JSON.stringify({ method: 'login' })

      for (const method of ['logout', 'getToken', 'foobar']) {
        await expectCalled(
          createHandler({ httpMethod: 'POST', query: { method }, body }),
          'login',
        )
      }

      await expectNotFound(
        createHandler({
          httpMethod: 'POST',
          query: { method: 'login' },
          body: JSON.stringify({ method: 'getToken' }),
        }),
      )
    })

    it('ignores the body of a GET request', async () => {
      await expectCalled(
        createHandler({
          httpMethod: 'GET',
          query: { method: 'getToken' },
          body: JSON.stringify({ method: 'webAuthnAuthOptions' }),
        }),
        'getToken',
      )
      await expectNotFound(
        createHandler({
          httpMethod: 'GET',
          query: { method: 'login' },
          body: JSON.stringify({ method: 'getToken' }),
        }),
      )
    })

    it('returns a 404 for verbs other than GET and POST', async () => {
      // HTTP verbs are case-sensitive, so `post` isn't `POST`
      for (const httpMethod of ['PUT', 'HEAD', 'post', 'get', undefined]) {
        await expectNotFound(
          createHandler({
            httpMethod,
            query: { method: 'getToken' },
            body: JSON.stringify({ method: 'login' }),
          }),
        )
      }
    })

    it.each(['', '{}', 'null', '[]', '["login"]', '"login"', '1', 'true'])(
      'returns a 404 for a POST request with the body %j',
      async (body) => {
        await expectNotFound(
          createHandler({
            httpMethod: 'POST',
            query: { method: 'login' },
            body,
          }),
        )
      },
    )

    it.each([null, 1, true, ['login'], { login: 'login' }])(
      'returns a 404 when the method in the body is %j',
      async (method) => {
        await expectNotFound(
          createHandler({
            httpMethod: 'POST',
            body: JSON.stringify({ method }),
          }),
        )
      },
    )

    it('does not call an auth method when the body is not JSON', async () => {
      const dbAuth = createHandler({
        httpMethod: 'POST',
        query: { method: 'login' },
        body: 'method=login',
      })

      await expect(dbAuth.invoke()).rejects.toThrow(SyntaxError)
      expect(dbAuth.login).not.toHaveBeenCalled()
    })

    it('takes the method from a base64-encoded body', async () => {
      const toBase64 = (body) =>
        Buffer.from(JSON.stringify(body)).toString('base64')

      await expectCalled(
        createHandler({
          httpMethod: 'POST',
          query: { method: 'logout' },
          body: toBase64({ method: 'login' }),
          isBase64Encoded: true,
        }),
        'login',
      )
      await expectNotFound(
        createHandler({
          httpMethod: 'POST',
          query: { method: 'login' },
          body: toBase64({}),
          isBase64Encoded: true,
        }),
      )
    })

    it('returns a 404 for a repeated method in the query string', async () => {
      // The api server parses `?method=getToken&method=getToken` to an array
      await expectNotFound(
        createHandler({
          httpMethod: 'GET',
          query: { method: ['getToken', 'getToken'] },
        }),
      )
      await expectNotFound(
        createHandler({ httpMethod: 'GET', query: { method: ['getToken'] } }),
      )
    })

    it('returns a 404 when there is no query string', async () => {
      await expectNotFound(createHandler({ httpMethod: 'GET', query: null }))
      await expectNotFound(createHandler({ httpMethod: 'GET', query: {} }))
    })
  })

  describe('forgotPassword', () => {
    it('throws default error when not enabled', async () => {
      event.body = JSON.stringify({
        username: 'rob@cedarjs.com',
        password: 'password',
        name: 'Rob',
      })
      options.forgotPassword.enabled = false
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth.forgotPassword()
      } catch (e) {
        expect(e.message).toEqual('Forgot password flow is not enabled')
      }
      expect.assertions(1)
    })

    it('throws custom error when not enabled and message provided', async () => {
      event.body = JSON.stringify({
        username: 'rob@cedarjs.com',
        password: 'password',
        name: 'Rob',
      })
      options.forgotPassword.enabled = false
      options.forgotPassword.errors = {
        ...options.forgotPassword.errors,
        flowNotEnabled: 'Custom flow not enabled error',
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth.forgotPassword()
      } catch (e) {
        expect(e.message).toEqual('Custom flow not enabled error')
      }
      expect.assertions(1)
    })

    it('throws an error if username is blank', async () => {
      // missing completely
      event.body = JSON.stringify({})
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth.forgotPassword()
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.UsernameRequiredError)
      }

      // empty string
      event.body = JSON.stringify({ username: ' ' })
      const dbAuth2 = new DbAuthHandler(event, context, options)
      await dbAuth2.init()
      try {
        await dbAuth2.forgotPassword()
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.UsernameRequiredError)
      }

      expect.assertions(2)
    })

    it('throws an error if username is not found', async () => {
      // missing completely
      event.body = JSON.stringify({
        username: 'notfound',
      })
      let dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth.forgotPassword()
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.UsernameNotFoundError)
      }

      expect.assertions(1)
    })

    it('sets the resetToken and resetTokenExpiresAt on the user', async () => {
      const user = await createDbUser()
      event.body = JSON.stringify({
        username: user.email,
      })
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      expect(user.resetToken).toEqual(undefined)
      expect(user.resetTokenExpiresAt).toEqual(undefined)

      const response = await dbAuth.forgotPassword()
      const responseBody = JSON.parse(response[0])
      const resetUser = await db.user.findUnique({
        where: { id: user.id },
      })

      expect(resetUser.resetToken).not.toEqual(undefined)
      // Should be a 64 character hex string for a 256 bit token hash (sha256)
      expect(resetUser.resetToken).toMatch(/^\w{64}$/)
      expect(resetUser.resetTokenExpiresAt instanceof Date).toEqual(true)

      // response contains data returned from the handler
      expect(responseBody.id).toEqual(resetUser.id)
      expect(responseBody.email).toEqual(resetUser.email)

      // response data should not include sensitive info
      expect(responseBody.resetToken).toBeUndefined()
      expect(responseBody.resetTokenExpiresAt).toBeUndefined()
      expect(responseBody.hashedPassword).toBeUndefined()
      expect(responseBody.salt).toBeUndefined()
    })

    it('returns a logout session cookie', async () => {
      const user = await createDbUser()
      event.body = JSON.stringify({
        username: user.email,
      })
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const response = await dbAuth.forgotPassword()

      expectLoggedOutResponse(response)
    })

    it('invokes forgotPassword.handler() with the user', async () => {
      const user = await createDbUser()
      event.body = JSON.stringify({
        username: user.email,
      })
      options.forgotPassword.handler = (handlerUser, token) => {
        expect(handlerUser.id).toEqual(user.id)
        expect(token).toMatch(/^[A-Za-z0-9/+]{16}$/)
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      await dbAuth.forgotPassword()
      expect.assertions(2)
    })

    it('invokes forgotPassword.handler() with the raw resetToken', async () => {
      const user = await createDbUser()
      event.body = JSON.stringify({
        username: user.email,
      })
      options.forgotPassword.handler = (handlerUser, token) => {
        // Tokens should be the raw resetToken NOT the hash.
        // resetToken consists of 16 base64 characters
        expect(handlerUser.resetToken).toBeUndefined()
        expect(token).toMatch(/^[A-Za-z0-9/+]{16}$/)
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      await dbAuth.forgotPassword()
      expect.assertions(2)
    })

    it('removes the token from the forgotPassword response', async () => {
      const user = await createDbUser()
      event.body = JSON.stringify({
        username: user.email,
      })
      options.forgotPassword.handler = (handlerUser) => {
        return handlerUser
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const response = await dbAuth.forgotPassword()
      const jsonResponse = JSON.parse(response[0])

      expect(jsonResponse.resetToken).toBeUndefined()
      expect(jsonResponse.resetTokenExpiresAt).toBeUndefined()
    })

    it('returns an empty object when the handler returns nothing', async () => {
      const user = await createDbUser()
      event.body = JSON.stringify({
        username: user.email,
      })
      options.forgotPassword.handler = () => {}
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      const response = await dbAuth.forgotPassword()

      expect(JSON.parse(response[0])).toEqual({})
    })

    describe('when the token expires', () => {
      afterEach(() => {
        vi.useRealTimers()
      })

      it('lets the user reset their password until `expires` has passed', async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        const user = await createDbUser()
        let resetToken
        options.forgotPassword.handler = (_user, token) => {
          resetToken = token
        }
        const createDbAuth = async (body) => {
          event.body = JSON.stringify(body)
          const dbAuth = new DbAuthHandler(event, context, options)
          await dbAuth.init()

          return dbAuth
        }
        const forgotPassword = await createDbAuth({ username: user.email })
        await forgotPassword.forgotPassword()

        vi.setSystemTime(
          Date.now() + (options.forgotPassword.expires - 1) * 1000,
        )
        const inTime = await createDbAuth({ resetToken })
        await expect(inTime.validateResetToken()).resolves.toBeDefined()

        vi.setSystemTime(Date.now() + 2000)
        const tooLate = await createDbAuth({ resetToken, password: 'new' })
        await expect(tooLate.resetPassword()).rejects.toThrow(
          dbAuthError.ResetTokenExpiredError,
        )
      })
    })

    it('throws a generic error for an invalid client', async () => {
      const user = await createDbUser()
      event.body = JSON.stringify({
        username: user.email,
      })
      // invalid db client
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      dbAuth.dbAccessor = undefined
      try {
        await dbAuth.forgotPassword()
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.GenericError)
      }
      expect.assertions(1)
    })
  })

  describe('login', () => {
    it('throws default error when not enabled', async () => {
      event.body = JSON.stringify({
        username: 'rob@cedarjs.com',
        password: 'password',
        name: 'Rob',
      })
      options.login.enabled = false
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth.login()
      } catch (e) {
        expect(e.message).toEqual('Login flow is not enabled')
      }
      expect.assertions(1)
    })

    it('throws custom error when not enabled and message provided', async () => {
      event.body = JSON.stringify({
        username: 'rob@cedarjs.com',
        password: 'password',
        name: 'Rob',
      })
      options.login.enabled = false
      options.login.errors = {
        ...options.signup.errors,
        flowNotEnabled: 'Custom flow not enabled error',
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth.login()
      } catch (e) {
        expect(e.message).toEqual('Custom flow not enabled error')
      }
      expect.assertions(1)
    })
    it('throws an error if username is not found', async () => {
      delete options.signup.usernameMatch
      delete options.login.usernameMatch

      await createDbUser()
      event.body = JSON.stringify({
        username: 'missing@cedarjs.com',
        password: 'password',
      })
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth.login()
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.UserNotFoundError)
      }

      expect.assertions(1)
    })

    it('throws an error if password is wrong', async () => {
      await createDbUser()
      event.body = JSON.stringify({
        username: 'rob@cedarjs.com',
        password: 'incorrect',
      })
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth.login()
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.IncorrectPasswordError)
      }

      expect.assertions(1)
    })

    it('throws an error if login.handler throws', async () => {
      const _user = await createDbUser()
      event.body = JSON.stringify({
        username: 'rob@cedarjs.com',
        password: 'password',
      })
      options.login.handler = () => {
        throw new Error('Cannot log in')
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth.login()
      } catch (e) {
        expect(e).toBeInstanceOf(Error)
      }

      expect.assertions(1)
    })

    it('passes the found user to login.handler', async () => {
      const user = await createDbUser()
      event.body = JSON.stringify({
        username: 'rob@cedarjs.com',
        password: 'password',
      })
      options.login.handler = () => {
        expect(user).toEqual(user)
        return user
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      await dbAuth.login()
    })

    it('throws an error if login.handler returns null', async () => {
      const _user = await createDbUser()
      event.body = JSON.stringify({
        username: 'rob@cedarjs.com',
        password: 'password',
      })
      options.login.handler = () => {
        return null
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      try {
        await dbAuth.login()
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.NoUserIdError)
      }

      expect.assertions(1)
    })

    it('throws an error if login.handler returns an object without an id', async () => {
      const _user = await createDbUser()
      event.body = JSON.stringify({
        username: 'rob@cedarjs.com',
        password: 'password',
      })
      options.login.handler = () => {
        return { name: 'Rob' }
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      try {
        await dbAuth.login()
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.NoUserIdError)
      }
      expect.assertions(1)
    })

    it('returns a JSON body of the user that is logged in', async () => {
      const user = await createDbUser()
      event.body = JSON.stringify({
        username: 'rob@cedarjs.com',
        password: 'password',
      })
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      const response = await dbAuth.login()

      expect(response[0].id).toEqual(user.id)
    })

    it('returns a CSRF token in the header', async () => {
      await createDbUser()
      event.body = JSON.stringify({
        username: 'rob@cedarjs.com',
        password: 'password',
      })
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      const [_, headers] = await dbAuth.login()
      const csrfHeader = headers.get('csrf-token')
      expect(csrfHeader).toMatch(UUID_REGEX)
    })

    it('returns a set-cookie header to create session', async () => {
      await createDbUser()
      event.body = JSON.stringify({
        username: 'rob@cedarjs.com',
        password: 'password',
      })
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      const [_, headers] = await dbAuth.login()

      expect(headers.get('csrf-token')).toMatch(UUID_REGEX)
    })

    it('returns a CSRF token in the header', async () => {
      await createDbUser()
      event.body = JSON.stringify({
        username: 'rob@cedarjs.com',
        password: 'password',
      })
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      const response = await dbAuth.login()

      expectLoggedInResponse(response)
    })

    it('login db check is called with insensitive string when user has provided one in LoginFlowOptions', async () => {
      vi.clearAllMocks()
      const spy = vi.spyOn(db.user, 'findFirst')

      options.signup.usernameMatch = 'insensitive'
      options.login.usernameMatch = 'insensitive'

      await createDbUser()
      event.body = JSON.stringify({
        username: 'rob@cedarjs.com',
        password: 'password',
      })

      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth.login()
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.UserNotFoundError)
      }

      return expect(spy).toHaveBeenCalledWith({
        where: {
          email: expect.objectContaining({ mode: 'insensitive' }),
        },
      })
    })

    it('login db check is not called with insensitive string when user has not provided one in LoginFlowOptions', async () => {
      vi.clearAllMocks()
      const spy = vi.spyOn(db.user, 'findFirst')

      delete options.signup.usernameMatch
      delete options.login.usernameMatch

      await createDbUser()
      event.body = JSON.stringify({
        username: 'rob@cedarjs.com',
        password: 'password',
      })

      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      await dbAuth.login()

      return expect(spy).not.toHaveBeenCalledWith({
        where: {
          email: expect.objectContaining({ mode: 'insensitive' }),
        },
      })
    })
  })

  describe('login for a user without a password', () => {
    const login = async (username, password) => {
      event.httpMethod = 'POST'
      event.body = JSON.stringify({ method: 'login', username, password })
      const dbAuth = new DbAuthHandler(event, context, options)

      return dbAuth.invoke()
    }

    it.each([
      ['null', null],
      ['empty', ''],
    ])(
      'responds like it does to a wrong password when hashedPassword and salt are %s',
      async (_description, value) => {
        await createDbUser({ email: 'has-password@cedarjs.com' })
        await createDbUser({
          email: 'no-password@cedarjs.com',
          hashedPassword: value,
          salt: value,
        })
        options.login.handler = vi.fn((user) => user)

        const wrongPassword = await login('has-password@cedarjs.com', 'wrong')
        const noPassword = await login('no-password@cedarjs.com', 'wrong')

        expect(wrongPassword.statusCode).toEqual(400)
        expect(noPassword).toEqual({
          ...wrongPassword,
          body: wrongPassword.body.replace('has-password', 'no-password'),
        })
        expect(options.login.handler).not.toHaveBeenCalled()
      },
    )

    it.each(['null', 'undefined', '|16384|8|1'])(
      'rejects the password "%s"',
      async (password) => {
        const user = await createDbUser({ hashedPassword: null, salt: null })
        event.body = JSON.stringify({ username: user.email, password })
        const dbAuth = new DbAuthHandler(event, context, options)
        await dbAuth.init()

        await expect(dbAuth.login()).rejects.toThrow(
          dbAuthError.IncorrectPasswordError,
        )
      },
    )
  })

  describe('logout', () => {
    it('returns set-cookie header for removing session', async () => {
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const response = await dbAuth.logout()

      expectLoggedOutResponse(response)
    })
  })

  describe('changePassword', () => {
    const LEGACY_HASHED_PASSWORD =
      '0c2b24e20ee76a887eac1415cc2c175ff961e7a0f057cead74789c43399dd5ba'
    const LEGACY_SALT = '2ef27f4073c603ba8b7807c6de6d6a89'

    const loggedInEvent = (userId, body) => {
      return {
        ...event,
        headers: {
          cookie: encryptToCookie(JSON.stringify({ id: userId }) + ';token'),
        },
        body: JSON.stringify(body),
      }
    }

    beforeEach(() => {
      options.changePassword = {
        handler: (user) => user,
      }
    })

    it('throws default error when the option is missing', async () => {
      const user = await createDbUser()
      delete options.changePassword
      const dbAuth = new DbAuthHandler(
        loggedInEvent(user.id, {
          currentPassword: 'password',
          newPassword: 'new-password',
        }),
        context,
        options,
      )
      await dbAuth.init()

      await expect(dbAuth.changePassword()).rejects.toThrow(
        new dbAuthError.FlowNotEnabledError(
          'Change password flow is not enabled',
        ),
      )
    })

    it('throws default error when not enabled', async () => {
      const user = await createDbUser()
      options.changePassword = { enabled: false }
      const dbAuth = new DbAuthHandler(
        loggedInEvent(user.id, {
          currentPassword: 'password',
          newPassword: 'new-password',
        }),
        context,
        options,
      )
      await dbAuth.init()

      await expect(dbAuth.changePassword()).rejects.toThrow(
        'Change password flow is not enabled',
      )
    })

    it('throws custom error when not enabled and message provided', async () => {
      const user = await createDbUser()
      options.changePassword = {
        enabled: false,
        errors: { flowNotEnabled: 'Custom flow not enabled error' },
      }
      const dbAuth = new DbAuthHandler(
        loggedInEvent(user.id, {
          currentPassword: 'password',
          newPassword: 'new-password',
        }),
        context,
        options,
      )
      await dbAuth.init()

      await expect(dbAuth.changePassword()).rejects.toThrow(
        'Custom flow not enabled error',
      )
    })

    it('throws an error if the user is not logged in', async () => {
      await createDbUser()
      event.body = JSON.stringify({
        currentPassword: 'password',
        newPassword: 'new-password',
      })
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      await expect(dbAuth.changePassword()).rejects.toThrow(
        dbAuthError.NotLoggedInError,
      )
    })

    it('throws an error if currentPassword is blank', async () => {
      const user = await createDbUser()

      for (const body of [
        { newPassword: 'new-password' },
        { currentPassword: ' ', newPassword: 'new-password' },
      ]) {
        const dbAuth = new DbAuthHandler(
          loggedInEvent(user.id, body),
          context,
          options,
        )
        await dbAuth.init()

        await expect(dbAuth.changePassword()).rejects.toThrow(
          new dbAuthError.PasswordRequiredError('Current password is required'),
        )
      }
    })

    it('throws an error if newPassword is blank', async () => {
      const user = await createDbUser()

      for (const body of [
        { currentPassword: 'password' },
        { currentPassword: 'password', newPassword: ' ' },
      ]) {
        const dbAuth = new DbAuthHandler(
          loggedInEvent(user.id, body),
          context,
          options,
        )
        await dbAuth.init()

        await expect(dbAuth.changePassword()).rejects.toThrow(
          new dbAuthError.PasswordRequiredError('New password is required'),
        )
      }
    })

    it('throws custom errors for blank passwords when messages provided', async () => {
      const user = await createDbUser()
      options.changePassword.errors = {
        currentPasswordRequired: 'Custom current password required',
        newPasswordRequired: 'Custom new password required',
      }

      let dbAuth = new DbAuthHandler(
        loggedInEvent(user.id, { newPassword: 'new-password' }),
        context,
        options,
      )
      await dbAuth.init()
      await expect(dbAuth.changePassword()).rejects.toThrow(
        'Custom current password required',
      )

      dbAuth = new DbAuthHandler(
        loggedInEvent(user.id, { currentPassword: 'password' }),
        context,
        options,
      )
      await dbAuth.init()
      await expect(dbAuth.changePassword()).rejects.toThrow(
        'Custom new password required',
      )
    })

    it('throws password validation error if the new password is invalid', async () => {
      const user = await createDbUser()
      options.signup.passwordValidation = (password) => {
        if (password.length < 8) {
          throw new dbAuthError.PasswordValidationError('Password too short')
        }
      }
      const dbAuth = new DbAuthHandler(
        loggedInEvent(user.id, {
          currentPassword: 'password',
          newPassword: 'short',
        }),
        context,
        options,
      )
      await dbAuth.init()

      await expect(dbAuth.changePassword()).rejects.toThrow(
        'Password too short',
      )
    })

    it('throws an error if the logged in user no longer exists', async () => {
      const dbAuth = new DbAuthHandler(
        loggedInEvent(9999999999, {
          currentPassword: 'password',
          newPassword: 'new-password',
        }),
        context,
        options,
      )
      await dbAuth.init()

      await expect(dbAuth.changePassword()).rejects.toThrow(
        dbAuthError.UserNotFoundError,
      )
    })

    it('throws an error if the user has no password', async () => {
      for (const hashedPassword of [null, '']) {
        const user = await createDbUser({ hashedPassword, salt: null })
        const dbAuth = new DbAuthHandler(
          loggedInEvent(user.id, {
            currentPassword: 'password',
            newPassword: 'new-password',
          }),
          context,
          options,
        )
        await dbAuth.init()

        await expect(dbAuth.changePassword()).rejects.toThrow(
          dbAuthError.PasswordNotSetError,
        )
      }
    })

    it('throws custom error if the user has no password and message provided', async () => {
      const user = await createDbUser({ hashedPassword: null, salt: null })
      options.changePassword.errors = { passwordNotSet: 'Custom no password' }
      const dbAuth = new DbAuthHandler(
        loggedInEvent(user.id, {
          currentPassword: 'password',
          newPassword: 'new-password',
        }),
        context,
        options,
      )
      await dbAuth.init()

      await expect(dbAuth.changePassword()).rejects.toThrow(
        'Custom no password',
      )
    })

    it('throws an error if the current password is incorrect', async () => {
      const user = await createDbUser()
      const dbAuth = new DbAuthHandler(
        loggedInEvent(user.id, {
          currentPassword: 'wrong-password',
          newPassword: 'new-password',
        }),
        context,
        options,
      )
      await dbAuth.init()

      await expect(dbAuth.changePassword()).rejects.toThrow(
        new dbAuthError.IncorrectPasswordError(
          user.email,
          'Current password is incorrect',
        ),
      )
      // password was not changed
      const dbUser = await db.user.findFirst({ where: { id: user.id } })
      expect(dbUser.hashedPassword).toEqual(user.hashedPassword)
    })

    it('throws custom error if the current password is incorrect and message provided', async () => {
      const user = await createDbUser()
      options.changePassword.errors = {
        incorrectCurrentPassword: 'Wrong password for ${username}',
      }
      const dbAuth = new DbAuthHandler(
        loggedInEvent(user.id, {
          currentPassword: 'wrong-password',
          newPassword: 'new-password',
        }),
        context,
        options,
      )
      await dbAuth.init()

      await expect(dbAuth.changePassword()).rejects.toThrow(
        'Wrong password for rob@cedarjs.com',
      )
    })

    it('throws an error if the new password is the same as the current one', async () => {
      const user = await createDbUser()
      const dbAuth = new DbAuthHandler(
        loggedInEvent(user.id, {
          currentPassword: 'password',
          newPassword: 'password',
        }),
        context,
        options,
      )
      await dbAuth.init()

      await expect(dbAuth.changePassword()).rejects.toThrow(
        dbAuthError.ReusedPasswordError,
      )
    })

    it('throws an error if the new password is the same as a legacy hashed current one', async () => {
      const user = await createDbUser({
        hashedPassword: LEGACY_HASHED_PASSWORD,
        salt: LEGACY_SALT,
      })
      options.changePassword.errors = { reusedPassword: 'Custom reused' }
      const dbAuth = new DbAuthHandler(
        loggedInEvent(user.id, {
          currentPassword: 'password',
          newPassword: 'password',
        }),
        context,
        options,
      )
      await dbAuth.init()

      await expect(dbAuth.changePassword()).rejects.toThrow('Custom reused')
    })

    it('allows reusing the current password if allowReusedPassword is true', async () => {
      const user = await createDbUser()
      options.changePassword.allowReusedPassword = true
      const dbAuth = new DbAuthHandler(
        loggedInEvent(user.id, {
          currentPassword: 'password',
          newPassword: 'password',
        }),
        context,
        options,
      )
      await dbAuth.init()

      const response = await dbAuth.changePassword()

      expectLoggedInResponse(response)
    })

    it('updates the password with a new salt and clears any reset token', async () => {
      const user = await createDbUser({
        resetToken: hashToken('1234'),
        resetTokenExpiresAt: new Date(),
      })
      const dbAuth = new DbAuthHandler(
        loggedInEvent(user.id, {
          currentPassword: 'password',
          newPassword: 'new-password',
        }),
        context,
        options,
      )
      await dbAuth.init()

      await dbAuth.changePassword()

      const dbUser = await db.user.findFirst({ where: { id: user.id } })
      expect(dbUser.hashedPassword).not.toEqual(user.hashedPassword)
      expect(dbUser.salt).not.toEqual(user.salt)
      expect(dbUser.resetToken).toBeNull()
      expect(dbUser.resetTokenExpiresAt).toBeNull()

      // the new password can be used to log in, the old one can't
      await expect(
        dbAuth._verifyUser(user.email, 'new-password'),
      ).resolves.toBeTruthy()
      await expect(dbAuth._verifyUser(user.email, 'password')).rejects.toThrow(
        dbAuthError.IncorrectPasswordError,
      )
    })

    it('updates a password hashed with the legacy algorithm', async () => {
      const user = await createDbUser({
        hashedPassword: LEGACY_HASHED_PASSWORD,
        salt: LEGACY_SALT,
      })
      const dbAuth = new DbAuthHandler(
        loggedInEvent(user.id, {
          currentPassword: 'password',
          newPassword: 'new-password',
        }),
        context,
        options,
      )
      await dbAuth.init()

      await dbAuth.changePassword()

      await expect(
        dbAuth._verifyUser(user.email, 'new-password'),
      ).resolves.toBeTruthy()
    })

    it('invokes the handler with the sanitized user', async () => {
      const user = await createDbUser()
      const handlerUser = []
      options.changePassword.handler = (user) => {
        handlerUser.push(user)
        return true
      }
      const dbAuth = new DbAuthHandler(
        loggedInEvent(user.id, {
          currentPassword: 'password',
          newPassword: 'new-password',
        }),
        context,
        options,
      )
      await dbAuth.init()

      await dbAuth.changePassword()

      expect(handlerUser).toEqual([{ id: user.id, email: user.email }])
    })

    it('keeps the user logged in if the handler returns something truthy', async () => {
      const user = await createDbUser()
      const dbAuth = new DbAuthHandler(
        loggedInEvent(user.id, {
          currentPassword: 'password',
          newPassword: 'new-password',
        }),
        context,
        options,
      )
      await dbAuth.init()

      const response = await dbAuth.changePassword()

      expectLoggedInResponse(response)
      expect(response[0]).toEqual({ id: user.id, email: user.email })
    })

    it('logs the user out if the handler returns something falsy', async () => {
      const user = await createDbUser()
      options.changePassword.handler = () => false
      const dbAuth = new DbAuthHandler(
        loggedInEvent(user.id, {
          currentPassword: 'password',
          newPassword: 'new-password',
        }),
        context,
        options,
      )
      await dbAuth.init()

      const response = await dbAuth.changePassword()

      expectLoggedOutResponse(response)
    })

    it('is reachable through invoke() with a POST request', async () => {
      const user = await createDbUser()
      const dbAuth = new DbAuthHandler(
        {
          ...loggedInEvent(user.id, {
            method: 'changePassword',
            currentPassword: 'password',
            newPassword: 'new-password',
          }),
          httpMethod: 'POST',
        },
        context,
        options,
      )

      const response = await dbAuth.invoke()

      expect(response.statusCode).toEqual(200)
      expect(JSON.parse(response.body)).toEqual({
        id: user.id,
        email: user.email,
      })
    })

    it('returns a 400 through invoke() when the current password is wrong', async () => {
      const user = await createDbUser()
      const dbAuth = new DbAuthHandler(
        {
          ...loggedInEvent(user.id, {
            method: 'changePassword',
            currentPassword: 'wrong-password',
            newPassword: 'new-password',
          }),
          httpMethod: 'POST',
        },
        context,
        options,
      )

      const response = await dbAuth.invoke()

      expect(response.statusCode).toEqual(400)
      expect(JSON.parse(response.body)).toEqual({
        error: 'Current password is incorrect',
        errorCode: 'invalid_credentials',
      })
    })

    it('is not reachable through invoke() with a GET request', async () => {
      const user = await createDbUser()
      const dbAuth = new DbAuthHandler(
        {
          ...loggedInEvent(user.id, {}),
          body: undefined,
          queryStringParameters: { method: 'changePassword' },
          httpMethod: 'GET',
        },
        context,
        options,
      )

      const response = await dbAuth.invoke()

      expect(response.statusCode).toEqual(404)
    })
  })

  describe('resetPassword', () => {
    it('throws default error when not enabled', async () => {
      event.body = JSON.stringify({
        username: 'rob@cedarjs.com',
        password: 'password',
        name: 'Rob',
      })
      options.resetPassword.enabled = false
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth.resetPassword()
      } catch (e) {
        expect(e.message).toEqual('Reset password flow is not enabled')
      }
      expect.assertions(1)
    })

    it('throws custom error when not enabled and message provided', async () => {
      event.body = JSON.stringify({
        username: 'rob@cedarjs.com',
        password: 'password',
        name: 'Rob',
      })
      options.resetPassword.enabled = false
      options.resetPassword.errors = {
        ...options.signup.errors,
        flowNotEnabled: 'Custom flow not enabled error',
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth.resetPassword()
      } catch (e) {
        expect(e.message).toEqual('Custom flow not enabled error')
      }
      expect.assertions(1)
    })
    it('throws an error if resetToken is blank', async () => {
      // missing completely
      event.body = JSON.stringify({})
      let dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      try {
        await dbAuth.resetPassword()
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.ResetTokenRequiredError)
      }

      // empty string
      event.body = JSON.stringify({ resetToken: ' ' })
      dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth.resetPassword()
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.ResetTokenRequiredError)
      }

      expect.assertions(2)
    })

    it('throws an error if password is blank', async () => {
      // missing completely
      event.body = JSON.stringify({ resetToken: '1234' })
      let dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth.resetPassword()
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.PasswordRequiredError)
      }

      // empty string
      event.body = JSON.stringify({ resetToken: '1234', password: ' ' })
      dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth.resetPassword()
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.PasswordRequiredError)
      }

      expect.assertions(2)
    })

    it('throws password validation error if password invalid', async () => {
      event.body = JSON.stringify({ resetToken: '1234', password: 'pass' })

      options.signup.passwordValidation = (password) => {
        if (password.length < 8) {
          throw new dbAuthError.PasswordValidationError('Password too short')
        }
      }

      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth.resetPassword()
      } catch (e) {
        expect(e.message).toEqual('Password too short')
      }
      expect.assertions(1)
    })

    it('throws no error if password valid', async () => {
      const tokenExpires = new Date()
      tokenExpires.setSeconds(
        tokenExpires.getSeconds() + options.forgotPassword.expires,
      )
      await createDbUser({
        resetToken: hashToken('1234'),
        resetTokenExpiresAt: tokenExpires,
      })

      event.body = JSON.stringify({ resetToken: '1234', password: 'password' })

      options.signup.passwordValidation = (password) => {
        if (password.length < 8) {
          throw new dbAuthError.PasswordValidationError('Password too short')
        }
      }

      options.resetPassword.allowReusedPassword = true
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      await expect(dbAuth.resetPassword()).resolves.toBeDefined()
    })

    it('throws no error if passwordValidation function is undefined', async () => {
      const tokenExpires = new Date()
      tokenExpires.setSeconds(
        tokenExpires.getSeconds() + options.forgotPassword.expires,
      )
      await createDbUser({
        resetToken: hashToken('1234'),
        resetTokenExpiresAt: tokenExpires,
      })

      event.body = JSON.stringify({ resetToken: '1234', password: 'password' })

      delete options.signup.passwordValidation
      options.resetPassword.allowReusedPassword = true

      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      await expect(dbAuth.resetPassword()).resolves.toBeDefined()
    })

    it('throws an error if no user found with resetToken', async () => {
      event.body = JSON.stringify({ resetToken: '1234', password: 'password' })
      let dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth.resetPassword()
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.ResetTokenInvalidError)
      }
      expect.assertions(1)
    })

    it('throws an error if resetToken is expired', async () => {
      const tokenExpires = new Date()
      tokenExpires.setSeconds(tokenExpires.getSeconds() - 1)
      await createDbUser({
        resetToken: hashToken('1234'),
        resetTokenExpiresAt: tokenExpires,
      })

      event.body = JSON.stringify({ resetToken: '1234', password: 'password1' })
      let dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth.resetPassword()
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.ResetTokenExpiredError)
      }
      expect.assertions(1)
    })

    it('clears out resetToken and resetTokenExpiresAt if expired', async () => {
      const tokenExpires = new Date()
      tokenExpires.setSeconds(tokenExpires.getSeconds() - 1)
      const user = await createDbUser({
        resetToken: hashToken('1234'),
        resetTokenExpiresAt: tokenExpires,
      })

      event.body = JSON.stringify({
        resetToken: '1234',
        password: 'password1',
      })
      let dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth.resetPassword()
      } catch (e) {
        const expiredUser = await db.user.findUnique({
          where: { id: user.id },
        })
        expect(expiredUser.resetToken).toEqual(null)
        expect(expiredUser.resetTokenExpiresAt).toEqual(null)
      }
      expect.assertions(2)
    })

    it('throws allowReusedPassword is false and new password is same as old', async () => {
      const tokenExpires = new Date()
      tokenExpires.setSeconds(
        tokenExpires.getSeconds() + options.forgotPassword.expires,
      )
      await createDbUser({
        resetToken: hashToken('1234'),
        resetTokenExpiresAt: tokenExpires,
      })

      event.body = JSON.stringify({
        resetToken: '1234',
        password: 'password',
      })
      options.resetPassword.allowReusedPassword = false
      let dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      await expect(dbAuth.resetPassword()).rejects.toThrow(
        dbAuthError.ReusedPasswordError,
      )
    })

    it('throws for a reused password when the old hash has other scrypt settings', async () => {
      const [hashedPassword, salt] = await hashPassword('password', {
        options: { cost: 2 ** 14, blockSize: 8, parallelization: 1 },
      })
      const tokenExpires = new Date()
      tokenExpires.setHours(tokenExpires.getHours() + 1)
      await createDbUser({
        resetToken: hashToken('1234'),
        resetTokenExpiresAt: tokenExpires,
        hashedPassword,
        salt,
      })
      event.body = JSON.stringify({ password: 'password', resetToken: '1234' })
      options.resetPassword.allowReusedPassword = false
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      await expect(dbAuth.resetPassword()).rejects.toThrow(
        dbAuthError.ReusedPasswordError,
      )
    })

    it('does not throw if allowReusedPassword is true and new password is same as old', async () => {
      const tokenExpires = new Date()
      tokenExpires.setSeconds(
        tokenExpires.getSeconds() + options.forgotPassword.expires,
      )
      await createDbUser({
        resetToken: hashToken('1234'),
        resetTokenExpiresAt: tokenExpires,
      })

      event.body = JSON.stringify({
        resetToken: '1234',
        password: 'password',
      })
      options.resetPassword.allowReusedPassword = true
      let dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      await expect(dbAuth.resetPassword()).resolves.not.toThrow()
    })

    it('updates the users password', async () => {
      const tokenExpires = new Date()
      tokenExpires.setSeconds(
        tokenExpires.getSeconds() + options.forgotPassword.expires,
      )
      const user = await createDbUser({
        resetToken: hashToken('1234'),
        resetTokenExpiresAt: tokenExpires,
      })
      event.body = JSON.stringify({
        resetToken: '1234',
        password: 'new-password',
      })
      let dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      await expect(dbAuth.resetPassword()).resolves.not.toThrow()

      const updatedUser = await db.user.findUnique({
        where: { id: user.id },
      })

      expect(updatedUser.hashedPassword).not.toEqual(user.hashedPassword)
      // should not change salt
      expect(updatedUser.salt).toEqual(user.salt)
    })

    describe('stored passwords', () => {
      const LEGACY_PASSWORD = {
        hashedPassword:
          '0c2b24e20ee76a887eac1415cc2c175ff961e7a0f057cead74789c43399dd5ba',
        salt: '2ef27f4073c603ba8b7807c6de6d6a89',
      }

      const createUserWithResetToken = (attributes) => {
        return createDbUser({
          resetToken: hashToken('1234'),
          resetTokenExpiresAt: new Date(Date.now() + 60_000),
          ...attributes,
        })
      }

      const createDbAuth = async (password) => {
        event.body = JSON.stringify({ resetToken: '1234', password })
        const dbAuth = new DbAuthHandler(event, context, options)
        await dbAuth.init()

        return dbAuth
      }

      it('sets a password and a salt for a user that has neither', async () => {
        const user = await createUserWithResetToken({
          hashedPassword: null,
          salt: null,
        })
        const dbAuth = await createDbAuth('new-password')

        expectLoggedInResponse(await dbAuth.resetPassword())

        const dbUser = await db.user.findUnique({ where: { id: user.id } })
        expect(dbUser.hashedPassword).toMatch(/^[0-9a-f]{64}\|16384\|8\|5$/)
        expect(dbUser.salt).toMatch(/^[0-9a-f]{64}$/)
        expect(dbUser.resetToken).toBeNull()

        await expect(
          dbAuth._verifyUser(user.email, 'new-password'),
        ).resolves.toMatchObject({ id: user.id })
        await expect(dbAuth._verifyUser(user.email, 'wrong')).rejects.toThrow(
          dbAuthError.IncorrectPasswordError,
        )
      })

      it('uses the field names in authFields', async () => {
        options.authFields.hashedPassword = 'passwordHash'
        options.authFields.salt = 'passwordSalt'
        const { hashedPassword, salt, ...user } =
          await createUserWithResetToken()
        await db.user.deleteMany()
        await db.user.create({
          data: { ...user, passwordHash: hashedPassword, passwordSalt: salt },
        })

        const reusedDbAuth = await createDbAuth('password')
        await expect(reusedDbAuth.resetPassword()).rejects.toThrow(
          dbAuthError.ReusedPasswordError,
        )

        const dbAuth = await createDbAuth('new-password')
        await dbAuth.resetPassword()

        const dbUser = await db.user.findUnique({ where: { id: user.id } })
        expect(dbUser.passwordHash).not.toEqual(hashedPassword)
        expect(dbUser.passwordSalt).toEqual(salt)
        expect(dbUser).not.toHaveProperty('hashedPassword')
        expect(dbUser).not.toHaveProperty('salt')
        await expect(
          dbAuth._verifyUser(user.email, 'new-password'),
        ).resolves.toMatchObject({ id: user.id })
      })

      it('replaces a password hashed with the legacy algorithm', async () => {
        const user = await createUserWithResetToken(LEGACY_PASSWORD)
        const dbAuth = await createDbAuth('new-password')

        await dbAuth.resetPassword()

        const dbUser = await db.user.findUnique({ where: { id: user.id } })
        expect(dbUser.salt).toEqual(LEGACY_PASSWORD.salt)
        await expect(
          dbAuth._verifyUser(user.email, 'new-password'),
        ).resolves.toMatchObject({ id: user.id })
      })

      it('allows reusing a legacy hashed password if allowReusedPassword is true', async () => {
        const user = await createUserWithResetToken(LEGACY_PASSWORD)
        options.resetPassword.allowReusedPassword = true
        const dbAuth = await createDbAuth('password')

        expectLoggedInResponse(await dbAuth.resetPassword())

        // the password is now hashed by node:crypto
        const dbUser = await db.user.findUnique({ where: { id: user.id } })
        expect(dbUser.hashedPassword).toMatch(/^[0-9a-f]{64}\|16384\|8\|5$/)
        await expect(
          dbAuth._verifyUser(user.email, 'password'),
        ).resolves.toMatchObject({ id: user.id })
      })

      it('throws if the new password is the same as a legacy hashed one', async () => {
        await createUserWithResetToken(LEGACY_PASSWORD)
        const dbAuth = await createDbAuth('password')

        await expect(dbAuth.resetPassword()).rejects.toThrow(
          dbAuthError.ReusedPasswordError,
        )
      })
    })

    it('clears resetToken and resetTokenExpiresAt', async () => {
      const tokenExpires = new Date()
      tokenExpires.setSeconds(
        tokenExpires.getSeconds() + options.forgotPassword.expires,
      )
      const user = await createDbUser({
        resetToken: hashToken('1234'),
        resetTokenExpiresAt: tokenExpires,
      })
      event.body = JSON.stringify({
        resetToken: '1234',
        password: 'new-password',
      })
      let dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      await expect(dbAuth.resetPassword()).resolves.not.toThrow()

      const updatedUser = await db.user.findUnique({
        where: { id: user.id },
      })

      expect(updatedUser.resetToken).toEqual(null)
      expect(updatedUser.resetTokenExpiresAt).toEqual(null)
    })

    describe('overlapping requests', () => {
      const NEW_TOKEN = {
        resetToken: hashToken('5678'),
        resetTokenExpiresAt: new Date('2100-01-01'),
      }

      const createDbAuth = async (password) => {
        const dbAuth = new DbAuthHandler(
          { ...event, body: JSON.stringify({ resetToken: '1234', password }) },
          context,
          options,
        )
        await dbAuth.init()

        return dbAuth
      }

      // Does what a request for a new reset link does to the user, right after
      // the first call to any of the given db methods
      const requestNewTokenAfter = (user, methods) => {
        let requested = false

        methods.forEach((method) => {
          const original = db.user[method].bind(db.user)

          vi.spyOn(db.user, method).mockImplementation((args) => {
            const result = original(args)

            if (!requested) {
              requested = true
              db.user.records.forEach((record) => {
                if (record.id === user.id) {
                  Object.assign(record, NEW_TOKEN)
                }
              })
            }

            return result
          })
        })
      }

      afterEach(() => {
        vi.restoreAllMocks()
      })

      it('only lets one request use the token', async () => {
        const user = await createDbUser({
          resetToken: hashToken('1234'),
          resetTokenExpiresAt: new Date(Date.now() + 60_000),
        })
        options.resetPassword.handler = vi.fn(() => true)
        const passwords = ['new-password-1', 'new-password-2']
        const dbAuths = await Promise.all(passwords.map(createDbAuth))

        const results = await Promise.allSettled(
          dbAuths.map((dbAuth) => dbAuth.resetPassword()),
        )

        const winner = results.findIndex(({ status }) => status === 'fulfilled')
        const loser = 1 - winner
        expect(results[winner].status).toEqual('fulfilled')
        expect(results[loser].status).toEqual('rejected')
        expect(results[loser].reason).toBeInstanceOf(
          dbAuthError.ResetTokenInvalidError,
        )
        expect(options.resetPassword.handler).toHaveBeenCalledTimes(1)
        await expect(
          dbAuths[winner]._verifyUser(user.email, passwords[winner]),
        ).resolves.toMatchObject({ id: user.id })
      })

      it('uses the custom error message when the token was just used', async () => {
        const user = await createDbUser({
          resetToken: hashToken('1234'),
          resetTokenExpiresAt: new Date(Date.now() + 60_000),
        })
        options.resetPassword.errors = {
          ...options.resetPassword.errors,
          resetTokenInvalid: 'Custom invalid token error',
        }
        const dbAuth = await createDbAuth('new-password')
        requestNewTokenAfter(user, ['findFirst'])

        await expect(dbAuth.resetPassword()).rejects.toThrow(
          'Custom invalid token error',
        )
      })

      it('rejects a token that is replaced before the password is saved', async () => {
        const user = await createDbUser({
          resetToken: hashToken('1234'),
          resetTokenExpiresAt: new Date(Date.now() + 60_000),
        })
        const dbAuth = await createDbAuth('new-password')
        requestNewTokenAfter(user, ['findFirst'])

        await expect(dbAuth.resetPassword()).rejects.toThrow(
          dbAuthError.ResetTokenInvalidError,
        )

        const dbUser = await db.user.findUnique({ where: { id: user.id } })
        expect(dbUser).toMatchObject(NEW_TOKEN)
        expect(dbUser.hashedPassword).toEqual(user.hashedPassword)
      })

      it('keeps a token that is requested after the password is saved', async () => {
        const user = await createDbUser({
          resetToken: hashToken('1234'),
          resetTokenExpiresAt: new Date(Date.now() + 60_000),
        })
        const dbAuth = await createDbAuth('new-password')
        requestNewTokenAfter(user, ['update', 'updateMany'])

        await dbAuth.resetPassword()

        const dbUser = await db.user.findUnique({ where: { id: user.id } })
        expect(dbUser).toMatchObject(NEW_TOKEN)
        expect(dbUser.hashedPassword).not.toEqual(user.hashedPassword)
      })

      it('keeps a token that is requested while an expired one is cleared', async () => {
        const user = await createDbUser({
          resetToken: hashToken('1234'),
          resetTokenExpiresAt: new Date('2000-01-01'),
        })
        const dbAuth = await createDbAuth('new-password')
        requestNewTokenAfter(user, ['findFirst'])

        await expect(dbAuth.resetPassword()).rejects.toThrow(
          dbAuthError.ResetTokenExpiredError,
        )

        const dbUser = await db.user.findUnique({ where: { id: user.id } })
        expect(dbUser).toMatchObject(NEW_TOKEN)
      })
    })

    it('invokes resetPassword.handler() with the user', async () => {
      const tokenExpires = new Date()
      tokenExpires.setSeconds(
        tokenExpires.getSeconds() + options.forgotPassword.expires,
      )
      const user = await createDbUser({
        resetToken: hashToken('1234'),
        resetTokenExpiresAt: tokenExpires,
      })
      event.body = JSON.stringify({
        resetToken: '1234',
        password: 'new-password',
      })
      options.resetPassword.handler = (handlerUser) => {
        expect(handlerUser.id).toEqual(user.id)
      }
      let dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      await dbAuth.resetPassword()
      expect.assertions(1)
    })

    it('returns a logout response if handler returns falsy', async () => {
      const tokenExpires = new Date()
      tokenExpires.setSeconds(
        tokenExpires.getSeconds() + options.forgotPassword.expires,
      )
      await createDbUser({
        resetToken: hashToken('1234'),
        resetTokenExpiresAt: tokenExpires,
      })
      event.body = JSON.stringify({
        resetToken: '1234',
        password: 'new-password',
      })
      options.resetPassword.handler = () => false
      let dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      const response = await dbAuth.resetPassword()

      expectLoggedOutResponse(response)
    })

    it('returns a login response if handler returns falsy', async () => {
      const tokenExpires = new Date()
      tokenExpires.setSeconds(
        tokenExpires.getSeconds() + options.forgotPassword.expires,
      )
      await createDbUser({
        resetToken: hashToken('1234'),
        resetTokenExpiresAt: tokenExpires,
      })
      event.body = JSON.stringify({
        resetToken: '1234',
        password: 'new-password',
      })
      options.resetPassword.handler = () => true
      let dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const response = await dbAuth.resetPassword()

      expectLoggedInResponse(response)
    })
  })

  describe('signup', () => {
    it('bubbles up any error that is raised', async () => {
      event.body = JSON.stringify({
        username: 'rob@cedarjs.com',
        password: 'password',
        name: 'Rob',
      })
      options.signup.handler = () => {
        throw Error('Cannot signup')
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      expect.assertions(1)
      await expect(dbAuth.signup()).rejects.toThrow('Cannot signup')
    })

    it('throws default error when not enabled', async () => {
      event.body = JSON.stringify({
        username: 'rob@cedarjs.com',
        password: 'password',
        name: 'Rob',
      })
      options.signup.enabled = false
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth.signup()
      } catch (e) {
        expect(e.message).toEqual('Signup flow is not enabled')
      }
      expect.assertions(1)
    })

    it('throws custom error when not enabled and message provided', async () => {
      event.body = JSON.stringify({
        username: 'rob@cedarjs.com',
        password: 'password',
        name: 'Rob',
      })
      options.signup.enabled = false
      options.signup.errors = {
        ...options.signup.errors,
        flowNotEnabled: 'Custom flow not enabled error',
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth.signup()
      } catch (e) {
        expect(e.message).toEqual('Custom flow not enabled error')
      }
      expect.assertions(1)
    })

    it('throws password validation error if password invalid', async () => {
      event.body = JSON.stringify({
        username: 'rob@cedarjs.com',
        password: 'pass',
        name: 'Rob',
      })
      options.signup.passwordValidation = (password) => {
        if (password.length < 8) {
          throw new dbAuthError.PasswordValidationError('Password too short')
        }
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth.signup()
      } catch (e) {
        expect(e.message).toEqual('Password too short')
      }
      expect.assertions(1)
    })

    it('throws no error if password valid', async () => {
      event.body = JSON.stringify({
        username: 'rob@cedarjs.com',
        password: 'password',
        name: 'Rob',
      })
      options.signup.passwordValidation = (password) => {
        if (password.length < 8) {
          throw new dbAuthError.PasswordValidationError('Password too short')
        }
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      await expect(dbAuth.signup()).resolves.toBeDefined()
    })

    it('throws no error if passwordValidation function is undefined', async () => {
      event.body = JSON.stringify({
        username: 'rob@cedarjs.com',
        password: 'password',
        name: 'Rob',
      })
      delete options.signup.passwordValidation
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      await expect(dbAuth.signup()).resolves.toBeDefined()
    })

    it('creates a new user and logs them in', async () => {
      event.body = JSON.stringify({
        username: 'rob@cedarjs.com',
        password: 'password',
        name: 'Rob',
      })
      const oldUserCount = await db.user.count()
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const response = await dbAuth.signup()
      const newUserCount = await db.user.count()

      expect(newUserCount).toEqual(oldUserCount + 1)
      // returns the user's ID
      expect(response[0].id).not.toBeNull()
      // logs them in
      expectLoggedInResponse(response)
      // 201 Created
      expect(response[2].statusCode).toEqual(201)
    })

    it('returns a message if a string is returned and does not log in', async () => {
      event.body = JSON.stringify({
        username: 'rob@cedarjs.com',
        password: 'password',
        name: 'Rob',
      })
      options.signup.handler = () => {
        return 'Hello, world'
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      const [body, headers, other] = await dbAuth.signup()

      // returns message
      expect(body).toEqual('{"message":"Hello, world"}')

      const headersValues = Object.fromEntries(headers.values())
      // no login headers
      expect(headersValues).toEqual({})
      // 201 Created
      expect(other.statusCode).toEqual(201)
    })
  })

  describe('getToken', () => {
    it('returns the token from the cookie', async () => {
      const user = await createDbUser()
      const cookie = encryptToCookie(
        JSON.stringify({ id: user.id }) + ';' + 'token',
      )

      event = {
        headers: {
          cookie,
        },
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const response = await dbAuth.getToken()

      expect(response[0]).toEqual(user.id)
    })

    it('returns nothing if user is not logged in', async () => {
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const response = await dbAuth.getToken()

      expect(response[0]).toEqual('')
    })

    it('returns any other error', async () => {
      event = {
        headers: {
          cookie: encryptToCookie(
            JSON.stringify({ id: 9999999999 }) + ';' + 'token',
          ),
        },
      }

      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const response = await dbAuth.getToken()

      expect(response[0]).toEqual('{"error":"User not found"}')
    })

    it('logs the user out if the session is not authenticated', async () => {
      await createDbUser({ id: 7 })
      process.env.SESSION_SECRET =
        'QKxN2vFSHAf94XYynK8LUALfDuDSdFowG6evfkFX8uszh4YZqhTiqEdshrhWbwbw'

      event = {
        httpMethod: 'GET',
        queryStringParameters: { method: 'getToken' },
        headers: {
          // CryptoJS encrypted session with { id: 7 }
          cookie: 'session=U2FsdGVkX1+s7seQJnVgGgInxuXm13l8VvzA3Mg2fYg=',
        },
      }

      const dbAuth = new DbAuthHandler(event, context, options)
      const response = await dbAuth.invoke()

      expect(response.body).toEqual('')
      expect(response.headers['set-cookie']).toContain(LOGOUT_COOKIE)

      // set session back to default
      process.env.SESSION_SECRET = SESSION_SECRET
    })
  })

  describe('When a developer has set GraphiQL headers to mock a session cookie', () => {
    describe('when in development environment', () => {
      const curNodeEnv = process.env.NODE_ENV

      beforeAll(() => {
        // Session cookie from graphiQLHeaders only extracted in dev
        process.env.NODE_ENV = 'development'
      })

      afterAll(() => {
        process.env.NODE_ENV = curNodeEnv
        expect(process.env.NODE_ENV).toBe('test')
      })

      it('authenticates the user based on GraphiQL headers when no event.headers present', async () => {
        // setup graphiQL header cookie in extensions
        const dbUser = await createDbUser()
        event.body = JSON.stringify({
          extensions: {
            headers: {
              'auth-provider': 'dbAuth',
              cookie: encryptToCookie(JSON.stringify({ id: dbUser.id })),
              authorization: 'Bearer ' + dbUser.id,
            },
          },
        })

        const dbAuth = new DbAuthHandler(event, context, options)
        await dbAuth.init()
        const user = await dbAuth._getCurrentUser()
        expect(user.id).toEqual(dbUser.id)
      })

      it('Cookie from GraphiQLHeaders takes precedence over event headers when authenticating user', async () => {
        // setup session cookie in GraphiQL header
        const dbUser = await createDbUser()
        const dbUserId = dbUser.id

        event.body = JSON.stringify({
          extensions: {
            headers: {
              'auth-provider': 'dbAuth',
              cookie: encryptToCookie(JSON.stringify({ id: dbUserId })),
              authorization: 'Bearer ' + dbUserId,
            },
          },
        })

        // create session cookie in event header
        event.headers.cookie = encryptToCookie(
          JSON.stringify({ id: 9999999999 }),
        )

        // should read session from graphiQL header, not from cookie
        const dbAuth = new DbAuthHandler(event, context, options)
        await dbAuth.init()
        const user = await dbAuth._getCurrentUser()
        expect(user.id).toEqual(dbUserId)
      })
    })

    describe('when in test/production environment and  graphiqlHeader sets a session cookie', () => {
      it("isn't used to authenticate a user", async () => {
        const dbUser = await createDbUser()
        const dbUserId = dbUser.id

        event.body = JSON.stringify({
          extensions: {
            headers: {
              'auth-provider': 'dbAuth',
              cookie: encryptToCookie(JSON.stringify({ id: dbUserId })),
              authorization: 'Bearer ' + dbUserId,
            },
          },
        })

        try {
          const dbAuth = new DbAuthHandler(event, context, options)
          await dbAuth.init()
          await dbAuth._getCurrentUser()
        } catch (e) {
          expect(e.message).toEqual(
            'Cannot retrieve user details without being logged in',
          )
        }
      })
    })
  })

  describe('webAuthnAuthenticate', () => {
    it('throws an error if WebAuthn options are not defined', async () => {
      event = {
        headers: {},
      }
      options.webAuthn = undefined

      try {
        const _dbAuth = new DbAuthHandler(event, context, options)
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.NoWebAuthnConfigError)
      }
      expect.assertions(1)
    })

    it('throws an error if WebAuthn is disabled', async () => {
      event = {
        headers: {},
      }
      options.webAuthn.enabled = false
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      expect.assertions(1)
      await expect(dbAuth.webAuthnAuthenticate()).rejects.toThrow(
        dbAuthError.FlowNotEnabledError,
      )
    })

    it('sets the session cookie when the assertion verifies', async () => {
      const user = await createDbUser({
        id: 2,
      })
      await db.userCredential.create({
        data: {
          id: 'D0Bdvcfs58GAnq7ykMNqEfp4ZsRHORlLdG4x6tJweHs',
          userId: user.id,
          publicKey: new Uint8Array([
            165, 1, 2, 3, 38, 32, 1, 33, 88, 32, 36, 194, 38, 163, 36, 230, 245,
            23, 62, 11, 186, 51, 138, 163, 150, 60, 127, 67, 62, 70, 143, 211,
            77, 80, 149, 107, 158, 74, 204, 68, 97, 209, 34, 88, 32, 195, 103,
            151, 227, 138, 55, 1, 52, 25, 80, 175, 125, 67, 61, 69, 162, 98,
            140, 45, 177, 123, 94, 161, 89, 96, 187, 68, 20, 198, 127, 55, 241,
          ]),
          transports: null,
          counter: 0,
        },
      })

      event = {
        headers: {
          'Content-Type': 'application/json',
          cookie: loginChallengeCookie(
            '4EJvXudCemVXkW31AWUGUaKLPgdHEu0EpJjantR2FrY',
          ),
        },
        body: '{"method":"webAuthnAuthenticate","id":"D0Bdvcfs58GAnq7ykMNqEfp4ZsRHORlLdG4x6tJweHs","rawId":"D0Bdvcfs58GAnq7ykMNqEfp4ZsRHORlLdG4x6tJweHs","response":{"authenticatorData":"SZYN5YgOjGh0NBcPZHZgW4_krrmihjLHmVzzuoMdl2MFAAAAAA","clientDataJSON":"eyJ0eXBlIjoid2ViYXV0aG4uZ2V0IiwiY2hhbGxlbmdlIjoiNEVKdlh1ZENlbVZYa1czMUFXVUdVYUtMUGdkSEV1MEVwSmphbnRSMkZyWSIsIm9yaWdpbiI6Imh0dHA6Ly9sb2NhbGhvc3Q6ODkxMCIsImNyb3NzT3JpZ2luIjpmYWxzZX0","signature":"MEYCIQCYlIvIr0BiYoF5GK5CX4XlpnwC5O0krNuusoeqguQFTwIhANiK9u-YKZ65eaiF_21bJWAyuDW0Zll3R0ob4oQ-KcNH","userHandle":"Mg"},"type":"public-key","clientExtensionResults":{}}',
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      const [body, headers] = await dbAuth.webAuthnAuthenticate()
      const cookies = headers.getSetCookie().join(';')

      expect(body).toEqual(true)
      expect(cookies).toMatch('session=')
    })
  })

  describe('webAuthnAuthOptions', () => {
    it('throws an error if WebAuthn is disabled', async () => {
      event = {
        headers: {},
      }
      options.webAuthn.enabled = false
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth.webAuthnAuthOptions()
      } catch (e) {
        expect(e instanceof dbAuthError.FlowNotEnabledError).toEqual(true)
      }
      expect.assertions(1)
    })
  })

  describe('webAuthnRegOptions', () => {
    beforeEach(() => {
      options.identityConfirmation = { isConfirmed: () => true }
    })

    it('throws an error if user is not logged in', async () => {
      event = {
        headers: {},
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth.webAuthnRegOptions()
      } catch (e) {
        expect(e instanceof dbAuthError.NotLoggedInError).toEqual(true)
      }
      expect.assertions(1)
    })

    it('throws an error if WebAuthn is disabled', async () => {
      event = {
        headers: {},
      }
      options.webAuthn.enabled = false
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth.webAuthnRegOptions()
      } catch (e) {
        expect(e instanceof dbAuthError.FlowNotEnabledError).toEqual(true)
      }
      expect.assertions(1)
    })

    it('returns options needed for webAuthn registration', async () => {
      const user = await createDbUser()
      event = {
        headers: {
          cookie: encryptToCookie(
            JSON.stringify({ id: user.id }) + ';' + 'token',
          ),
        },
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const response = await dbAuth.webAuthnRegOptions()
      const regOptions = response[0]

      expect(regOptions.attestation).toEqual('none')
      expect(regOptions.authenticatorSelection.authenticatorAttachment).toEqual(
        options.webAuthn.type,
      )
      expect(regOptions.authenticatorSelection.residentKey).toEqual('required')
      expect(regOptions.authenticatorSelection.userVerification).toEqual(
        'required',
      )
      expect(regOptions.excludeCredentials).toEqual([])
      expect(regOptions.rp.name).toEqual(options.webAuthn.name)
      expect(regOptions.rp.id).toEqual(options.webAuthn.domain)
      expect(regOptions.timeout).toEqual(options.webAuthn.timeout)
      expect(regOptions.user.id).toEqual(
        Buffer.from(String(user.id)).toString('base64url'),
      )
      expect(regOptions.user.displayName).toEqual(user.email)
      expect(regOptions.user.name).toEqual(user.email)
    })

    it('defaults timeout if not set', async () => {
      const user = await createDbUser()
      event = {
        headers: {
          cookie: encryptToCookie(
            JSON.stringify({ id: user.id }) + ';' + 'token',
          ),
        },
      }
      options.webAuthn.timeout = null
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const response = await dbAuth.webAuthnRegOptions()

      expect(response[0].timeout).toEqual(60000)
    })

    it('saves the generated challenge to the user record', async () => {
      let user = await createDbUser()
      event = {
        headers: {
          cookie: encryptToCookie(
            JSON.stringify({ id: user.id }) + ';' + 'token',
          ),
        },
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const response = await dbAuth.webAuthnRegOptions()
      user = await db.user.findFirst({ where: { id: user.id } })

      expect(user.webAuthnChallenge).toEqual(
        `register:${response[0].challenge}`,
      )
    })
  })

  describe('webAuthnRegister', () => {
    it('saves a credential record to the database', async () => {
      const user = await createDbUser({
        webAuthnChallenge:
          'register:HuGPrQqK7f53NLwMZMst_DL9Dig2BBivDYWWpawIPVM',
      })
      event = {
        headers: {
          'Content-Type': 'application/json',
          cookie: encryptToCookie(
            JSON.stringify({ id: user.id }) + ';' + 'token',
          ),
        },
        body: '{"method":"webAuthnRegister","id":"GqjZOuYYppObBDeVknbrcBLkaa9imS5EJJwtCV740asUz24sdAmGFg","rawId":"GqjZOuYYppObBDeVknbrcBLkaa9imS5EJJwtCV740asUz24sdAmGFg","response":{"attestationObject":"o2NmbXRkbm9uZWdhdHRTdG10oGhhdXRoRGF0YVisSZYN5YgOjGh0NBcPZHZgW4_krrmihjLHmVzzuoMdl2NFAAAAAK3OAAI1vMYKZIsLJfHwVQMAKBqo2TrmGKaTmwQ3lZJ263AS5GmvYpkuRCScLQle-NGrFM9uLHQJhhalAQIDJiABIVggGIipTQt-gcoDPOpW6Zje_Av9C0-jWb2R2PBmXJJL-c8iWCC76wxo3uzG8cPqb0A8Vij-dqMbrEytEHjuFOtiQ2dt8A","clientDataJSON":"eyJ0eXBlIjoid2ViYXV0aG4uY3JlYXRlIiwiY2hhbGxlbmdlIjoiSHVHUHJRcUs3ZjUzTkx3TVpNc3RfREw5RGlnMkJCaXZEWVdXcGF3SVBWTSIsIm9yaWdpbiI6Imh0dHA6Ly9sb2NhbGhvc3Q6ODkxMCIsImNyb3NzT3JpZ2luIjpmYWxzZSwib3RoZXJfa2V5c19jYW5fYmVfYWRkZWRfaGVyZSI6ImRvIG5vdCBjb21wYXJlIGNsaWVudERhdGFKU09OIGFnYWluc3QgYSB0ZW1wbGF0ZS4gU2VlIGh0dHBzOi8vZ29vLmdsL3lhYlBleCJ9","transports":["internal"]},"type":"public-key","clientExtensionResults":{}}',
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      await dbAuth.webAuthnRegister()

      const credential = db.userCredential.findFirst({
        where: { userId: user.id },
      })

      expect(credential.id).toEqual(
        'GqjZOuYYppObBDeVknbrcBLkaa9imS5EJJwtCV740asUz24sdAmGFg',
      )
      expect(credential.transports).toEqual('["internal"]')
      expect(credential.counter).toEqual(0)
    })

    it('works if event body is base64 encoded', async () => {
      const user = await createDbUser({
        webAuthnChallenge:
          'register:HuGPrQqK7f53NLwMZMst_DL9Dig2BBivDYWWpawIPVM',
      })
      event = {
        headers: {
          'Content-Type': 'application/json',
          cookie: encryptToCookie(
            JSON.stringify({ id: user.id }) + ';' + 'token',
          ),
        },
        body: Buffer.from(
          `{"method":"webAuthnRegister","id":"GqjZOuYYppObBDeVknbrcBLkaa9imS5EJJwtCV740asUz24sdAmGFg","rawId":"GqjZOuYYppObBDeVknbrcBLkaa9imS5EJJwtCV740asUz24sdAmGFg","response":{"attestationObject":"o2NmbXRkbm9uZWdhdHRTdG10oGhhdXRoRGF0YVisSZYN5YgOjGh0NBcPZHZgW4_krrmihjLHmVzzuoMdl2NFAAAAAK3OAAI1vMYKZIsLJfHwVQMAKBqo2TrmGKaTmwQ3lZJ263AS5GmvYpkuRCScLQle-NGrFM9uLHQJhhalAQIDJiABIVggGIipTQt-gcoDPOpW6Zje_Av9C0-jWb2R2PBmXJJL-c8iWCC76wxo3uzG8cPqb0A8Vij-dqMbrEytEHjuFOtiQ2dt8A","clientDataJSON":"eyJ0eXBlIjoid2ViYXV0aG4uY3JlYXRlIiwiY2hhbGxlbmdlIjoiSHVHUHJRcUs3ZjUzTkx3TVpNc3RfREw5RGlnMkJCaXZEWVdXcGF3SVBWTSIsIm9yaWdpbiI6Imh0dHA6Ly9sb2NhbGhvc3Q6ODkxMCIsImNyb3NzT3JpZ2luIjpmYWxzZSwib3RoZXJfa2V5c19jYW5fYmVfYWRkZWRfaGVyZSI6ImRvIG5vdCBjb21wYXJlIGNsaWVudERhdGFKU09OIGFnYWluc3QgYSB0ZW1wbGF0ZS4gU2VlIGh0dHBzOi8vZ29vLmdsL3lhYlBleCJ9","transports":["internal"]},"type":"public-key","clientExtensionResults":{}}`,
          'utf8',
        ),
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      await dbAuth.webAuthnRegister()

      const credential = db.userCredential.findFirst({
        where: { userId: user.id },
      })

      expect(credential.id).toEqual(
        'GqjZOuYYppObBDeVknbrcBLkaa9imS5EJJwtCV740asUz24sdAmGFg',
      )
    })
  })

  describe('_validateOptions', () => {
    it('throws an error if credentialModelAccessor is defined but not webAuthn options', () => {
      delete options.webAuthn
      try {
        const _instance = new DbAuthHandler({ headers: {} }, context, options)
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.NoWebAuthnConfigError)
      }
      expect.assertions(1)
    })

    it('throws an error if credentialModelAccessor is undefined but webAuthn options exist', () => {
      delete options.credentialModelAccessor
      try {
        const _instance = new DbAuthHandler({ headers: {} }, context, options)
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.NoWebAuthnConfigError)
      }
      expect.assertions(1)
    })
  })

  describe('_cookieAttributes', () => {
    it('returns an array of attributes for the session cookie', () => {
      const dbAuth = new DbAuthHandler(
        { headers: { referer: 'http://test.host' } },
        context,
        {
          ...options,
          cookie: {
            attributes: {
              Path: '/',
              HttpOnly: true,
              SameSite: 'Lax',
              Secure: true,
              Domain: 'example.com',
            },
          },
        },
      )

      const attributes = dbAuth._cookieAttributes({})

      expect(attributes.length).toEqual(6)
      expect(attributes[0]).toEqual('Path=/')
      expect(attributes[1]).toEqual('HttpOnly')
      expect(attributes[2]).toEqual('SameSite=Lax')
      expect(attributes[3]).toEqual('Secure')
      expect(attributes[4]).toEqual('Domain=example.com')
      expect(attributes[5]).toMatch(`Expires=`)
      expect(attributes[5]).toMatch(UTC_DATE_REGEX)
    })

    it('includes just a key if option set to `true`', () => {
      const dbAuth = new DbAuthHandler(event, context, {
        ...options,
        cookie: { Secure: true },
      })
      const attributes = dbAuth._cookieAttributes({})

      expect(attributes[0]).toEqual('Secure')
    })

    it('does not include a key if option set to `false`', () => {
      const dbAuth = new DbAuthHandler(event, context, {
        ...options,
        cookie: { Secure: false },
      })
      const attributes = dbAuth._cookieAttributes({})

      expect(attributes[0]).not.toEqual('Secure')
    })

    it('includes key=value if property value is set', () => {
      const dbAuth = new DbAuthHandler(event, context, {
        ...options,
        cookie: { Domain: 'example.com' },
      })
      const attributes = dbAuth._cookieAttributes({})

      expect(attributes[0]).toEqual('Domain=example.com')
    })

    it('includes no cookie attributes if cookie options are empty', () => {
      const dbAuth = new DbAuthHandler(event, context, {
        ...options,
        cookie: {},
      })
      const attributes = dbAuth._cookieAttributes({})

      expect(attributes.length).toEqual(1)
      expect(attributes[0]).toMatch(/Expires=/)
    })

    it('includes no cookie attributes if cookie options not set', () => {
      const dbAuth = new DbAuthHandler(event, context, options)
      const attributes = dbAuth._cookieAttributes({})

      expect(attributes.length).toEqual(1)
      expect(attributes[0]).toMatch(/Expires=/)
    })
  })

  describe('_createSessionCookieString()', () => {
    it('returns a Set-Cookie header', async () => {
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      const cookieString = dbAuth._createSessionCookieString(
        { foo: 'bar' },
        'abcd',
      )

      expect(cookieString).toMatch(`Expires=${dbAuth.sessionExpiresDate}`)
      // can't really match on the session value since it will change on every render,
      // due to CSRF token generation but we can check that it contains only the
      // characters that would be returned by the encrypt function
      expect(cookieString).toMatch(SET_SESSION_REGEX)
      // and we can check that it's a certain number of characters
      expect(cookieString.split(';')[0].length).toEqual(74)
    })
  })

  describe('_verifyUser()', () => {
    it('throws an error if username is missing', async () => {
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth._verifyUser(null, 'password')
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.UsernameAndPasswordRequiredError)
      }
      try {
        await dbAuth._verifyUser('', 'password')
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.UsernameAndPasswordRequiredError)
      }
      try {
        await dbAuth._verifyUser(' ', 'password')
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.UsernameAndPasswordRequiredError)
      }
      expect.assertions(3)
    })

    it('throws an error if password is missing', async () => {
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth._verifyUser('username')
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.UsernameAndPasswordRequiredError)
      }
      try {
        await dbAuth._verifyUser('username', null)
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.UsernameAndPasswordRequiredError)
      }
      try {
        await dbAuth._verifyUser('username', '')
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.UsernameAndPasswordRequiredError)
      }
      try {
        await dbAuth._verifyUser('username', ' ')
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.UsernameAndPasswordRequiredError)
      }

      expect.assertions(4)
    })

    it('can throw a custom error message', async () => {
      // default error message
      const defaultMessage = options.login.errors.usernameOrPasswordMissing
      delete options.login.errors.usernameOrPasswordMissing
      const dbAuth1 = new DbAuthHandler(event, context, options)
      await dbAuth1.init()
      try {
        await dbAuth1._verifyUser(null, 'password')
      } catch (e) {
        expect(e.message).toEqual(defaultMessage)
      }

      // custom error message
      options.login.errors.usernameOrPasswordMissing = 'Missing!'
      const customMessage = new DbAuthHandler(event, context, options)
      try {
        await customMessage._verifyUser(null, 'password')
      } catch (e) {
        expect(e.message).toEqual('Missing!')
      }

      expect.assertions(2)
    })

    it('throws a default error message if user is not found', async () => {
      delete options.login.errors.usernameNotFound
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      try {
        await dbAuth._verifyUser('username', 'password')
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.UserNotFoundError)
        expect(e.message).toEqual('Username username not found')
      }

      expect.assertions(2)
    })

    it('throws a custom error message if user is not found', async () => {
      options.login.errors.usernameNotFound = 'Cannot find ${username}'
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth._verifyUser('Alice', 'password')
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.UserNotFoundError)
        expect(e.message).toEqual('Cannot find Alice')
      }

      expect.assertions(2)
    })

    it('throws a default error if password is incorrect', async () => {
      delete options.login.errors.incorrectPassword
      const dbUser = await createDbUser()
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth._verifyUser(dbUser.email, 'incorrect')
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.IncorrectPasswordError)
        expect(e.message).toEqual(`Incorrect password for ${dbUser.email}`)
      }

      expect.assertions(2)
    })

    it('throws a custom error if password is incorrect', async () => {
      options.login.errors.incorrectPassword = 'Wrong password for ${username}'
      const dbUser = await createDbUser()
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth._verifyUser(dbUser.email, 'incorrect')
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.IncorrectPasswordError)
        expect(e.message).toEqual(`Wrong password for ${dbUser.email}`)
      }

      expect.assertions(2)
    })

    it('throws a generic error for an invalid client', async () => {
      const dbUser = await createDbUser()
      // invalid db client
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      dbAuth.dbAccessor = undefined
      try {
        await dbAuth._verifyUser(dbUser.email, 'password')
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.GenericError)
      }
      expect.assertions(1)
    })

    it('returns the user with matching username and password', async () => {
      const dbUser = await createDbUser()
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const user = await dbAuth._verifyUser(dbUser.email, 'password')

      expect(user.id).toEqual(dbUser.id)
    })

    it('returns the user if password is hashed with legacy algorithm', async () => {
      const dbUser = await createDbUser({
        // CryptoJS hashed password
        hashedPassword:
          '0c2b24e20ee76a887eac1415cc2c175ff961e7a0f057cead74789c43399dd5ba',
        salt: '2ef27f4073c603ba8b7807c6de6d6a89',
      })
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const user = await dbAuth._verifyUser(dbUser.email, 'password')

      expect(user.id).toEqual(dbUser.id)
    })

    it('updates a legacy hash when the id field is renamed', async () => {
      options.authFields.id = 'userId'
      const dbUser = await createDbUser({
        userId: 7,
        // CryptoJS hashed password
        hashedPassword:
          '0c2b24e20ee76a887eac1415cc2c175ff961e7a0f057cead74789c43399dd5ba',
        salt: '2ef27f4073c603ba8b7807c6de6d6a89',
      })
      // The mock db always adds an `id`
      delete db.user.records[0].id
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      const user = await dbAuth._verifyUser(dbUser.email, 'password')

      expect(user.userId).toEqual(7)
      expect(db.user.records[0].hashedPassword).toEqual(
        'f4ea554174a50e357743a8a8d09dc82cc7bfd7bf047d0b9195965fcfadcf3999|16384|8|5',
      )
    })

    it('updates the user hashPassword to the new algorithm', async () => {
      const dbUser = await createDbUser({
        // CryptoJS hashed password
        hashedPassword:
          '0c2b24e20ee76a887eac1415cc2c175ff961e7a0f057cead74789c43399dd5ba',
        salt: '2ef27f4073c603ba8b7807c6de6d6a89',
      })
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      await dbAuth._verifyUser(dbUser.email, 'password')
      const user = await db.user.findFirst({ where: { id: dbUser.id } })

      // password now hashed by node:crypto
      expect(user.hashedPassword).toEqual(
        'f4ea554174a50e357743a8a8d09dc82cc7bfd7bf047d0b9195965fcfadcf3999|16384|8|5',
      )
      // salt should remain the same
      expect(user.salt).toEqual('2ef27f4073c603ba8b7807c6de6d6a89')
    })

    it('finds the user to update by the configured id field', async () => {
      options.authFields.id = 'userId'
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const updateMany = vi
        .spyOn(dbAuth.dbAccessor, 'updateMany')
        .mockResolvedValueOnce({ count: 1 })

      await dbAuth._verifyPassword(
        {
          userId: 7,
          // CryptoJS hashed password
          hashedPassword:
            '0c2b24e20ee76a887eac1415cc2c175ff961e7a0f057cead74789c43399dd5ba',
          salt: '2ef27f4073c603ba8b7807c6de6d6a89',
        },
        'password',
      )

      expect(updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ userId: 7 }),
        }),
      )
    })

    describe('hashes made with other scrypt settings', () => {
      const salt = 'ba8b7807c6de6d6a892ef27f4073c603'
      const weakHash =
        '230847bea5154b6c7d281d09593ad1be26fa03a93c04a73bcc2b608c073a8213|16384|8|1'

      it('hashes the password again when the settings are weaker', async () => {
        const dbUser = await createDbUser({ hashedPassword: weakHash, salt })
        const dbAuth = new DbAuthHandler(event, context, options)
        await dbAuth.init()

        await dbAuth._verifyUser(dbUser.email, 'password')

        const user = await db.user.findFirst({ where: { id: dbUser.id } })
        expect(user.hashedPassword).toEqual(
          'e007a3b3da67947d87775cfcd35802940b07e23c2af2ddc03763bf252746c3fb|16384|8|5',
        )
        expect(user.salt).toEqual(salt)
        // The new hash works too
        await expect(
          dbAuth._verifyUser(dbUser.email, 'password'),
        ).resolves.toMatchObject({ id: dbUser.id })
      })

      it('keeps the hash when the password is wrong', async () => {
        const dbUser = await createDbUser({ hashedPassword: weakHash, salt })
        const dbAuth = new DbAuthHandler(event, context, options)
        await dbAuth.init()

        await expect(
          dbAuth._verifyUser(dbUser.email, 'incorrect'),
        ).rejects.toThrow(dbAuthError.IncorrectPasswordError)

        const user = await db.user.findFirst({ where: { id: dbUser.id } })
        expect(user.hashedPassword).toEqual(weakHash)
      })

      it.each([
        ['the default', undefined],
        ['stronger', { cost: 2 ** 14, blockSize: 8, parallelization: 6 }],
      ])(
        'keeps the hash when the settings are %s',
        async (_, scryptOptions) => {
          const [hashedPassword] = await hashPassword('password', {
            salt,
            options: scryptOptions,
          })
          const dbUser = await createDbUser({ hashedPassword, salt })
          const dbAuth = new DbAuthHandler(event, context, options)
          await dbAuth.init()
          const updateMany = vi.spyOn(dbAuth.dbAccessor, 'updateMany')

          await dbAuth._verifyUser(dbUser.email, 'password')

          expect(updateMany).not.toHaveBeenCalled()
        },
      )

      it('logs the user in when the new hash can not be saved', async () => {
        const dbUser = await createDbUser({ hashedPassword: weakHash, salt })
        const dbAuth = new DbAuthHandler(event, context, options)
        await dbAuth.init()
        const error = new Error('Read-only database')
        vi.spyOn(dbAuth.dbAccessor, 'updateMany').mockRejectedValueOnce(error)
        const consoleError = vi
          .spyOn(console, 'error')
          .mockImplementation(() => {})

        const user = await dbAuth._verifyUser(dbUser.email, 'password')

        expect(user.id).toEqual(dbUser.id)
        expect(consoleError).toHaveBeenCalledWith(expect.any(String), error)
        consoleError.mockRestore()
      })

      it('does not undo a password change that happens at the same time', async () => {
        const dbUser = await createDbUser({ hashedPassword: weakHash, salt })
        const dbAuth = new DbAuthHandler(event, context, options)
        await dbAuth.init()
        const staleUser = { ...dbUser }
        await db.user.update({
          where: { id: dbUser.id },
          data: { hashedPassword: 'changed' },
        })

        await dbAuth._verifyPassword(staleUser, 'password')

        const user = await db.user.findFirst({ where: { id: dbUser.id } })
        expect(user.hashedPassword).toEqual('changed')
      })
    })
  })

  describe('_getCurrentUser()', () => {
    it('throw an error if user is not logged in', async () => {
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth._getCurrentUser()
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.NotLoggedInError)
      }
      expect.assertions(1)
    })

    it('throw an error if user is not found', async () => {
      const data = { id: 999999999999 }
      event = {
        headers: {
          cookie: encryptToCookie(JSON.stringify(data) + ';' + 'token'),
        },
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth._getCurrentUser()
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.UserNotFoundError)
      }
      expect.assertions(1)
    })

    it('throws a generic error for an invalid client', async () => {
      const dbUser = await createDbUser()
      event = {
        headers: {
          cookie: encryptToCookie(
            JSON.stringify({ id: dbUser.id }) + ';' + 'token',
          ),
        },
      }
      // invalid db client
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      dbAuth.dbAccessor = undefined
      try {
        await dbAuth._getCurrentUser()
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.GenericError)
      }
      expect.assertions(1)
    })

    it('returns the user whos id is in session', async () => {
      const dbUser = await createDbUser()
      event = {
        headers: {
          cookie: encryptToCookie(
            JSON.stringify({ id: dbUser.id }) + ';' + 'token',
          ),
        },
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const user = await dbAuth._getCurrentUser()

      expect(user.id).toEqual(dbUser.id)
    })

    it('returns the user when id field is other than `id`', async () => {
      const randomId = Math.floor(Math.random() * 1000000)
      const dbUser = await createDbUser({ userId: randomId })

      const event = {
        headers: {
          cookie: encryptToCookie(
            JSON.stringify({ userId: dbUser.userId }) + ';' + 'token',
          ),
        },
      }
      const context = { foo: 'bar' }
      const options = {
        authFields: {
          id: 'userId',
        },
        authModelAccessor: 'user',
        db: db,
        forgotPassword: {
          handler: () => {},
        },
        login: {
          handler: () => {},
          expires: 1,
        },
        resetPassword: {
          handler: () => {},
        },
        signup: {
          handler: () => {},
        },
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      const user = await dbAuth._getCurrentUser()

      expect(user.userId).toEqual(dbUser.userId)
    })
  })

  describe('_createUser()', () => {
    it('throws a default error message if username is already taken', async () => {
      const defaultMessage = options.signup.errors.usernameTaken
      delete options.signup.errors.usernameTaken
      const dbUser = await createDbUser()
      event.body = JSON.stringify({
        username: dbUser.email,
        password: 'password',
      })
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth._createUser()
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.DuplicateUsernameError)
        expect(e.message).toEqual(
          defaultMessage.replace(/\$\{username\}/, dbUser.email),
        )
      }

      expect.assertions(2)
    })

    it('throws a custom error message if username is already taken', async () => {
      options.signup.errors.usernameTaken = '${username} taken'
      const dbUser = await createDbUser()
      event.body = JSON.stringify({
        username: dbUser.email,
        password: 'password',
      })
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth._createUser()
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.DuplicateUsernameError)
        expect(e.message).toEqual(`${dbUser.email} taken`)
      }

      expect.assertions(2)
    })

    it('createUser db check is called with insensitive string when user has provided one in SignupFlowOptions', async () => {
      const spy = vi.spyOn(db.user, 'findFirst')
      options.signup.usernameMatch = 'insensitive'

      const dbUser = await createDbUser()
      event.body = JSON.stringify({
        username: dbUser.email,
        password: 'password',
      })
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      await dbAuth._createUser()
      expect(spy).toHaveBeenCalled()
      return expect(spy).toHaveBeenCalledWith({
        where: {
          email: expect.objectContaining({ mode: 'insensitive' }),
        },
      })
    })

    it('createUser db check is not called with insensitive string when user has not provided one in SignupFlowOptions', async () => {
      vi.resetAllMocks()
      vi.clearAllMocks()

      const defaultMessage = options.signup.errors.usernameTaken
      const spy = vi.spyOn(db.user, 'findFirst')
      delete options.signup.usernameMatch

      const dbUser = await createDbUser()
      event.body = JSON.stringify({
        username: dbUser.email,
        password: 'password',
      })
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth._createUser()
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.DuplicateUsernameError)
        expect(e.message).toEqual(
          defaultMessage.replace(/\$\{username\}/, dbUser.email),
        )
      }

      expect(spy).toHaveBeenCalled()
      return expect(spy).not.toHaveBeenCalledWith({
        where: {
          email: expect.objectContaining({ mode: 'insensitive' }),
        },
      })
    })

    it('throws a default error message if username is missing', async () => {
      const defaultMessage = options.signup.errors.fieldMissing
      delete options.signup.errors.fieldMissing
      event.body = JSON.stringify({
        password: 'password',
      })
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth._createUser()
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.FieldRequiredError)
        expect(e.message).toEqual(
          defaultMessage.replace(/\$\{field\}/, 'username'),
        )
      }

      expect.assertions(2)
    })

    it('throws a custom error message if username is missing', async () => {
      options.signup.errors.fieldMissing = '${field} blank'
      event.body = JSON.stringify({
        password: 'password',
      })
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth._createUser()
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.FieldRequiredError)
        expect(e.message).toEqual('username blank')
      }

      expect.assertions(2)
    })

    it('throws a default error message if password is missing', async () => {
      const defaultMessage = options.signup.errors.fieldMissing
      delete options.signup.errors.fieldMissing
      event.body = JSON.stringify({
        username: 'user@redwdoodjs.com',
      })
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      try {
        await dbAuth._createUser()
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.FieldRequiredError)
        expect(e.message).toEqual(
          defaultMessage.replace(/\$\{field\}/, 'password'),
        )
      }

      expect.assertions(2)
    })

    it('throws a custom error message if password is missing', async () => {
      options.signup.errors.fieldMissing = '${field} blank'
      event.body = JSON.stringify({
        username: 'user@redwdoodjs.com',
      })
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        await dbAuth._createUser()
      } catch (e) {
        expect(e).toBeInstanceOf(dbAuthError.FieldRequiredError)
        expect(e.message).toEqual('password blank')
      }

      expect.assertions(2)
    })

    it('creates a new user', async () => {
      event.headers = { 'Content-Type': 'application/json' }
      event.body = JSON.stringify({
        username: 'rob@cedarjs.com',
        password: 'password',
        name: 'Rob',
      })
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      try {
        const user = await dbAuth._createUser()
        expect(user.email).toEqual('rob@cedarjs.com')
        expect(user.hashedPassword).not.toBeNull()
        expect(user.salt).not.toBeNull()
        expect(user.name).toEqual('Rob')
      } catch (e) {
        console.info(e)
      }
    })
  })

  describe('getAuthMethod', () => {
    it('gets methodName out of the query string', async () => {
      event = {
        httpMethod: 'GET',
        path: '/.redwood/functions/auth',
        queryStringParameters: { method: 'getToken' },
        body: '',
        headers: {},
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const method = await dbAuth._getAuthMethod()
      expect(method).toEqual('getToken')
    })

    it('gets methodName out of a JSON body', async () => {
      event = {
        httpMethod: 'POST',
        path: '/.redwood/functions/auth',
        queryStringParameters: {},
        body: '{"method":"signup"}',
        headers: {},
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const method = await dbAuth._getAuthMethod()

      expect(method).toEqual('signup')
    })

    it('otherwise returns undefined', async () => {
      event = {
        httpMethod: 'POST',
        path: '/.redwood/functions/auth',
        queryStringParameters: {},
        body: '',
        headers: {},
      }
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      const method = await dbAuth._getAuthMethod()
      expect(method).toBeUndefined()
    })
  })

  describe('validateField', () => {
    it('checks for the presence of a field', async () => {
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      expect(() => {
        dbAuth._validateField('username', null)
      }).toThrow(dbAuth.FieldRequiredError)
      expect(() => {
        dbAuth._validateField('username', '')
      }).toThrow(dbAuth.FieldRequiredError)
      expect(() => {
        dbAuth._validateField('username', ' ')
      }).toThrow(dbAuth.FieldRequiredError)
    })

    it('passes validation if everything is present', async () => {
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()

      expect(dbAuth._validateField('username', 'cannikin')).toEqual(true)
    })
  })

  describe('logoutResponse', () => {
    it('returns the response array necessary to log user out', async () => {
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const response = dbAuth._logoutResponse()

      expect(response[0]).toEqual('')
      expectLoggedOutResponse(response)
    })

    it('can accept an object to return in the body', async () => {
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const [body, _headers] = dbAuth._logoutResponse({
        error: 'error message',
      })

      expect(body).toEqual('{"error":"error message"}')
    })
  })

  describe('ok', () => {
    it('returns a 200 response by default', async () => {
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const response = dbAuth._ok('', new Headers())

      expect(response.statusCode).toEqual(200)
    })

    it('can return other status codes', async () => {
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const response = dbAuth._ok('', new Headers(), { statusCode: 201 })

      expect(response.statusCode).toEqual(201)
    })

    it('stringifies a JSON body', async () => {
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const response = dbAuth._ok({ foo: 'bar' }, new Headers(), {
        statusCode: 201,
      })

      expect(response.body).toEqual('{"foo":"bar"}')
    })

    it('does not stringify a body that is a string already', async () => {
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const response = dbAuth._ok('{"foo":"bar"}', new Headers(), {
        statusCode: 201,
      })

      expect(response.body).toEqual('{"foo":"bar"}')
    })
  })

  describe('_notFound', () => {
    it('returns a 404 response', async () => {
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const response = dbAuth._notFound()

      expect(response.statusCode).toEqual(404)
      expect(response.body).toEqual(undefined)
    })
  })

  describe('_badRequest', () => {
    it('returns a 400 response', async () => {
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const response = dbAuth._badRequest('bad')

      expect(response.statusCode).toEqual(400)
      expect(response.body).toEqual('{"error":"bad"}')
    })
  })

  describe('_sanitizeUser', () => {
    it('removes all but the default fields [id, email] on user', async () => {
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const user = {
        id: 1,
        email: 'rob@cedarjs.com',
        password: 'secret',
      }

      expect(dbAuth._sanitizeUser(user).id).toEqual(user.id)
      expect(dbAuth._sanitizeUser(user).email).toEqual(user.email)
      expect(dbAuth._sanitizeUser(user).secret).toBeUndefined()
    })

    it('removes any fields not explictly allowed in allowedUserFields', async () => {
      options.allowedUserFields = ['foo']
      const dbAuth = new DbAuthHandler(event, context, options)
      await dbAuth.init()
      const user = {
        id: 1,
        email: 'rob@cedarjs.com',
        foo: 'bar',
      }

      expect(dbAuth._sanitizeUser(user).id).toBeUndefined()
      expect(dbAuth._sanitizeUser(user).email).toBeUndefined()
      expect(dbAuth._sanitizeUser(user).foo).toEqual('bar')
    })
  })
})

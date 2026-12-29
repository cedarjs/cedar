import path from 'node:path'

import type { APIGatewayProxyEvent, Context } from 'aws-lambda'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { DbAuthHandler } from '../DbAuthHandler.js'
import type { DbAuthHandlerOptions, SignupPasskey } from '../DbAuthHandler.js'
import {
  createIdentityConfirmationCookie,
  isIdentityConfirmed,
} from '../identityConfirmation.js'
import {
  dbAuthSession,
  decryptSession,
  encryptSession,
  getSession,
  hashPassword,
} from '../shared.js'

import { SoftwarePasskey } from './softwareAuthenticator.js'

const FIXTURE_PATH = path.resolve(
  __dirname,
  '../../../../../../__fixtures__/example-todo-main',
)

const CHALLENGE_COOKIE = 'passkey-login-challenge'
const SIGNUP_CHALLENGE_COOKIE = 'passkey-signup-challenge'
const AAGUID = 'bada5566-a7aa-401f-bd96-45619a55120d'

type PasskeyOptions = Extract<
  DbAuthHandlerOptions['passkeys'],
  { credentialFields: object }
>

type DbRecord = Record<string, unknown>
type Where = { where: DbRecord }

class Table {
  records: DbRecord[] = []

  #find({ where }: Where) {
    return this.records.filter((record) =>
      Object.entries(where).every(([key, value]) => record[key] === value),
    )
  }

  create = vi.fn(async ({ data }: { data: DbRecord }) => {
    this.records.push(data)
    return data
  })
  update = vi.fn(async ({ where, data }: Where & { data: DbRecord }) => {
    return Object.assign(this.#find({ where })[0], data)
  })
  updateMany = vi.fn(async ({ where, data }: Where & { data: DbRecord }) => {
    const records = this.#find({ where })
    records.forEach((record) => Object.assign(record, data))
    return { count: records.length }
  })
  findFirst = vi.fn(async (args: Where) => this.#find(args)[0] ?? null)
  findUnique = vi.fn(async (args: Where) => this.#find(args)[0] ?? null)
  findMany = vi.fn(async (args: Where) => this.#find(args))
  deleteMany = vi.fn(async ({ where }: Where) => {
    const records = this.#find({ where })
    this.records = this.records.filter((record) => !records.includes(record))
    return { count: records.length }
  })
}

let db: { user: Table; userCredential: Table }
let options: DbAuthHandlerOptions

interface TestResponse {
  statusCode: number
  body: any
  headers: Record<string, string | string[]>
  setCookies: string[]
}

interface TestRequest {
  method: 'GET' | 'POST'
  query?: Record<string, string>
  body?: unknown
  cookies: string
}

const baseHeaders = {
  host: 'localhost:8910',
  origin: 'http://localhost:8910',
  'content-type': 'application/json',
}

const createLambdaEvent = ({ method, query, body, cookies }: TestRequest) => {
  // The handler only uses these parts of the event
  return {
    httpMethod: method,
    path: '/auth',
    headers: { ...baseHeaders, cookie: cookies },
    queryStringParameters: query ?? null,
    body: body ? JSON.stringify(body) : null,
    isBase64Encoded: false,
  } as unknown as APIGatewayProxyEvent
}

const eventTypes = {
  'Lambda event': createLambdaEvent,
  'Lambda event with multiValueHeaders': (request: TestRequest) => ({
    ...createLambdaEvent(request),
    multiValueHeaders: {},
  }),
  'fetch Request': ({ method, query, body, cookies }: TestRequest) => {
    return new Request(
      `http://localhost:8910/auth?${new URLSearchParams(query)}`,
      {
        method,
        headers: { ...baseHeaders, cookie: cookies },
        body: body ? JSON.stringify(body) : undefined,
      },
    )
  },
}

const createHandler = (event: APIGatewayProxyEvent | Request) => {
  // The handler doesn't use the context
  return new DbAuthHandler(event, {} as Context, options)
}

beforeAll(() => {
  vi.stubEnv('CEDAR_CWD', FIXTURE_PATH)
  vi.stubEnv('SESSION_SECRET', '540d03ebb00b441f8f7442cbc39958ad')
})

afterAll(() => {
  vi.unstubAllEnvs()
})

beforeEach(() => {
  db = { user: new Table(), userCredential: new Table() }

  options = {
    db,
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
    cookie: {
      name: 'session',
      attributes: { HttpOnly: true, Path: '/', SameSite: 'Strict' },
    },
    login: { handler: (user) => user, expires: 60 * 60 },
    signup: { enabled: false },
    forgotPassword: { enabled: false },
    resetPassword: { enabled: false },
    changePassword: { enabled: false },
    passkeys: {
      enabled: true,
      name: 'Test',
      domain: 'localhost',
      origin: 'http://localhost:8910',
      type: 'any',
      timeout: 30_000,
      credentialFields: {
        id: 'credentialId',
        userId: 'ownerId',
        publicKey: 'publicKey',
        transports: 'transports',
        counter: 'counter',
      },
    },
  }
})

afterEach(() => {
  vi.useRealTimers()
})

describe.each(Object.entries(eventTypes))('with a %s', (_name, createEvent) => {
  /** Sends requests to the handler, and keeps cookies like a browser does */
  class Browser {
    cookies = new Map<string, string>()

    get cookieHeader() {
      return [...this.cookies]
        .map(([name, value]) => `${name}=${value}`)
        .join('; ')
    }

    async send(request: Omit<TestRequest, 'cookies'>): Promise<TestResponse> {
      const response: {
        statusCode: number
        body?: string
        headers: Record<string, string | string[]>
        multiValueHeaders?: Record<string, string[]>
      } = await createHandler(
        createEvent({ ...request, cookies: this.cookieHeader }),
      ).invoke()

      const setCookies = [
        response.multiValueHeaders?.['Set-Cookie'] ??
          response.headers['set-cookie'] ??
          [],
      ].flat()

      for (const setCookie of setCookies) {
        const [nameAndValue] = setCookie.split(';')
        const separator = nameAndValue.indexOf('=')
        const name = nameAndValue.slice(0, separator)

        if (setCookie.includes('Expires=Thu, 01 Jan 1970')) {
          this.cookies.delete(name)
        } else {
          this.cookies.set(name, nameAndValue.slice(separator + 1))
        }
      }

      return {
        statusCode: response.statusCode,
        headers: response.headers,
        body: response.body ? JSON.parse(response.body) : undefined,
        setCookies,
      }
    }

    /** Does what a successful `client.confirmIdentity()` does */
    confirmIdentity() {
      const setCookie = createIdentityConfirmationCookie({
        request: createEvent({ method: 'POST', cookies: this.cookieHeader }),
        cookie: options.cookie,
        identityConfirmation: options.identityConfirmation,
      })
      const [nameAndValue] = setCookie.split(';')
      const separator = nameAndValue.indexOf('=')
      this.cookies.set(
        nameAndValue.slice(0, separator),
        nameAndValue.slice(separator + 1),
      )
    }

    getOptions(query: Record<string, string> = {}) {
      return this.send({
        method: 'GET',
        query: { method: 'passkeyAuthOptions', ...query },
      })
    }

    logIn(assertion: object) {
      return this.send({
        method: 'POST',
        body: { method: 'passkeyAuthenticate', ...assertion },
      })
    }
  }

  const logInAs = (userId: number) => {
    const browser = new Browser()
    browser.cookies.set(
      'session',
      encryptSession(JSON.stringify({ id: userId }) + ';token'),
    )
    return browser
  }

  const createUser = async (id: number | string) => {
    return db.user.create({
      data: { id, email: `${id}@example.com`, webAuthnChallenge: null },
    })
  }

  /** Creates a user and registers a passkey for them */
  const registerPasskey = async (
    userId: number | string = 1,
    passkey = new SoftwarePasskey(),
  ) => {
    await createUser(userId)

    const browser = new Browser()
    browser.cookies.set(
      'session',
      encryptSession(JSON.stringify({ id: userId }) + ';token'),
    )
    browser.confirmIdentity()

    const regOptions = await browser.send({
      method: 'GET',
      query: { method: 'passkeyRegOptions' },
    })
    expect(regOptions.body.authenticatorSelection).toMatchObject({
      residentKey: 'required',
      requireResidentKey: true,
      userVerification: 'required',
    })

    const registration = await browser.send({
      method: 'POST',
      body: {
        method: 'passkeyRegister',
        ...passkey.register(regOptions.body),
      },
    })
    expect(registration.statusCode).toBe(200)

    return passkey
  }

  const expectLoggedIn = (response: TestResponse, userId: number | string) => {
    expect(response.body).toBe(true)
    expect(response.statusCode).toBe(200)

    const session = response.setCookies.find((c) => c.startsWith('session='))
    expect(decryptSession(getSession(session, 'session'))[0]).toEqual({
      id: userId,
      email: `${userId}@example.com`,
    })
  }

  /** The login failed, and the only cookie in the response clears the challenge */
  const expectRejected = (
    response: TestResponse,
    error: string | RegExp,
    errorCode = 'failed',
  ) => {
    expect(response.body.error).toMatch(error)
    expect(response.body.errorCode).toBe(errorCode)
    expect(response.statusCode).toBe(400)
    expect(response.setCookies).toEqual([
      expect.stringMatching(
        /^passkey-login-challenge=;.*Expires=Thu, 01 Jan 1970/,
      ),
    ])
  }

  const EXPIRED = 'The passkey login has expired, please try again'

  describe('a passkey login', () => {
    it.each([1, 1234567, 'clx3v9k2j0000', '4f2d-ü'])(
      'logs in the user with id %j',
      async (userId) => {
        const passkey = await registerPasskey(userId)
        const browser = new Browser()

        const authOptions = await browser.getOptions()
        const response = await browser.logIn(
          passkey.authenticate(authOptions.body),
        )

        expectLoggedIn(response, userId)
        expect(response.setCookies.map((c) => c.split('=')[0])).toEqual([
          'auth-provider',
          'session',
          CHALLENGE_COOKIE,
        ])
        expect(browser.cookies.has(CHALLENGE_COOKIE)).toBe(false)
      },
    )

    it('sends options that do not depend on who is asking', async () => {
      await registerPasskey()
      const browser = new Browser()
      browser.cookies.set('session', encryptSession('{"id":1};token'))
      vi.clearAllMocks()

      const response = await browser.getOptions()

      expect(response.statusCode).toBe(200)
      expect(response.headers['cache-control']).toBe('no-store')
      expect(response.body).toEqual({
        challenge: expect.any(String),
        rpId: 'localhost',
        timeout: 30_000,
        userVerification: 'required',
      })
      for (const table of [db.user, db.userCredential]) {
        expect(table.findFirst).not.toHaveBeenCalled()
        expect(table.findUnique).not.toHaveBeenCalled()
        expect(table.findMany).not.toHaveBeenCalled()
        expect(table.update).not.toHaveBeenCalled()
      }
    })

    it('uses the cookie attributes of the app, but is always HttpOnly', async () => {
      options.cookie = {
        name: 'session',
        attributes: {
          HttpOnly: false,
          Path: '/',
          SameSite: 'None',
          Secure: true,
          Domain: 'example.com',
        },
      }
      const browser = new Browser()
      const [cookie] = (await browser.getOptions()).setCookies
      const [clearedCookie] = (await browser.logIn({})).setCookies

      const attributes =
        'HttpOnly;Path=/;SameSite=None;Secure;Domain=example.com'
      expect(cookie).toMatch(
        new RegExp(
          `^${CHALLENGE_COOKIE}=[^;]+;${attributes};Expires=[^;]+;Max-Age=30$`,
        ),
      )
      expect(clearedCookie).toBe(
        `${CHALLENGE_COOKIE}=;${attributes};Expires=Thu, 01 Jan 1970 00:00:00 GMT`,
      )
    })

    it('rejects a login without a challenge cookie', async () => {
      const passkey = await registerPasskey()
      const authOptions = await new Browser().getOptions()

      expectRejected(
        await new Browser().logIn(passkey.authenticate(authOptions.body)),
        EXPIRED,
      )
    })

    it('does not accept the challenge that is saved on the user', async () => {
      const passkey = await registerPasskey()
      const browser = new Browser()
      const authOptions = await browser.getOptions()
      db.user.records[0].webAuthnChallenge = 'registration-challenge'

      // Without a challenge cookie
      const assertion = passkey.authenticate({
        ...authOptions.body,
        challenge: 'registration-challenge',
      })
      expectRejected(await new Browser().logIn(assertion), EXPIRED)

      // With a valid cookie that has another challenge
      expectRejected(
        await browser.logIn(assertion),
        'Unexpected authentication response challenge',
      )
    })

    it('rejects an expired challenge, even if the cookie is still sent', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      const passkey = await registerPasskey()
      const browser = new Browser()
      const authOptions = await browser.getOptions()

      vi.advanceTimersByTime(30_000)

      expectRejected(
        await browser.logIn(passkey.authenticate(authOptions.body)),
        EXPIRED,
      )
    })

    it('gives the user more time to pick a passkey in the autofill', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      const tenMinutes = 10 * 60 * 1000
      const passkey = await registerPasskey()
      const browser = new Browser()

      const { body, setCookies } = await browser.getOptions({
        autofill: 'true',
      })
      expect(body.timeout).toBe(tenMinutes)
      expect(setCookies[0]).toMatch(/;Max-Age=600$/)

      vi.setSystemTime(Date.now() + tenMinutes - 1000)
      const attacker = new Browser()
      browser.cookies.forEach((value, name) =>
        attacker.cookies.set(name, value),
      )
      const assertion = passkey.authenticate(body)
      expectLoggedIn(await browser.logIn(assertion), 1)

      vi.setSystemTime(Date.now() + 1000)
      expectRejected(await attacker.logIn(assertion), EXPIRED)
    })

    it('uses the configured timeout for autofill if it is longer', async () => {
      options.passkeys = { ...options.passkeys!, timeout: 20 * 60 * 1000 }

      const { body } = await new Browser().getOptions({ autofill: 'true' })

      expect(body.timeout).toBe(20 * 60 * 1000)
    })

    it('rejects a modified challenge cookie', async () => {
      const passkey = await registerPasskey()
      const browser = new Browser()
      const authOptions = await browser.getOptions()
      const cookie = browser.cookies.get(CHALLENGE_COOKIE) ?? ''
      browser.cookies.set(
        CHALLENGE_COOKIE,
        (cookie.startsWith('A') ? 'B' : 'A') + cookie.slice(1),
      )

      expectRejected(
        await browser.logIn(passkey.authenticate(authOptions.body)),
        EXPIRED,
      )
    })

    it('rejects values that were encrypted for another purpose', async () => {
      const passkey = await registerPasskey()
      const browser = new Browser()
      const { body } = await browser.getOptions()
      const data = {
        purpose: 'passkey-login-challenge',
        challenge: body.challenge,
        expiresAt: Date.now() + 30_000,
      }

      // This is what a valid value looks like
      browser.cookies.set(
        CHALLENGE_COOKIE,
        encryptSession(`null;${JSON.stringify(data)}`),
      )
      expectLoggedIn(await browser.logIn(passkey.authenticate(body)), 1)

      for (const value of [
        // A session, also when the user controls a field with the same name
        JSON.stringify({ id: 1, ...data }) + ';token',
        JSON.stringify({ id: 1 }) + ';' + JSON.stringify(data),
        // The OAuth transaction cookie has a single part
        JSON.stringify({ p: 'abc' }),
        JSON.stringify(data),
        `null;${JSON.stringify({ ...data, purpose: 'other' })}`,
        `null;${JSON.stringify({ ...data, purpose: undefined })}`,
        `null;${JSON.stringify({ ...data, expiresAt: undefined })}`,
        'null;null',
        'null',
      ]) {
        browser.cookies.set(CHALLENGE_COOKIE, encryptSession(value))
        expectRejected(await browser.logIn(passkey.authenticate(body)), EXPIRED)
      }
    })

    it('does not accept the challenge cookie as a session', async () => {
      await createUser(1)
      const browser = new Browser()
      const authOptions = await browser.getOptions()
      const cookie = browser.cookies.get(CHALLENGE_COOKIE) ?? ''
      browser.cookies.set('session', cookie)

      const event = createEvent({
        method: 'GET',
        cookies: browser.cookieHeader,
      })
      expect(authOptions.statusCode).toBe(200)
      expect(dbAuthSession(event, 'session')).toBeNull()
      expect(createHandler(event).session).toBeNull()

      const regOptions = await browser.send({
        method: 'GET',
        query: { method: 'passkeyRegOptions' },
      })
      expect(regOptions.statusCode).toBe(400)
    })

    it('requires a user handle', async () => {
      const passkey = await registerPasskey()

      for (const userHandle of [undefined, null, '']) {
        const browser = new Browser()
        const authOptions = await browser.getOptions()
        const assertion = passkey.authenticate(authOptions.body)

        expectRejected(
          await browser.logIn({
            ...assertion,
            response: { ...assertion.response, userHandle },
          }),
          'The response from the passkey has no user handle',
        )
      }
    })

    it('rejects a user handle that is not the id of the owner', async () => {
      const passkey = await registerPasskey(1)
      await registerPasskey(2)

      for (const userHandle of [
        Buffer.from('2').toString('base64url'),
        Buffer.from('11').toString('base64url'),
        // Not encoded
        '1',
        1,
        { toString: 'MQ' },
      ]) {
        const browser = new Browser()
        const authOptions = await browser.getOptions()
        const assertion = passkey.authenticate(authOptions.body)

        expectRejected(
          await browser.logIn({
            ...assertion,
            response: { ...assertion.response, userHandle },
          }),
          /user ?handle/i,
        )
      }
    })

    it('rejects an unknown credential', async () => {
      await registerPasskey()
      const browser = new Browser()
      const authOptions = await browser.getOptions()

      expectRejected(
        await browser.logIn(
          new SoftwarePasskey().authenticate(authOptions.body),
        ),
        'Credentials not found',
        'passkey_not_found',
      )
    })

    it('rejects a credential id that is not a string', async () => {
      await registerPasskey()
      const browser = new Browser()
      await browser.getOptions()

      expectRejected(
        await browser.logIn({ rawId: { not: '' } }),
        'Missing Id in request',
      )
    })

    it('rejects a signature from another key', async () => {
      const passkey = await registerPasskey(1)
      const attacker = await registerPasskey(2)
      const browser = new Browser()
      const authOptions = await browser.getOptions()
      const assertion = passkey.authenticate(authOptions.body)
      const { signature } = attacker.authenticate(authOptions.body).response

      expectRejected(
        await browser.logIn({
          ...assertion,
          response: { ...assertion.response, signature },
        }),
        'Authentication failed',
      )
    })

    it('rejects the wrong origin, the wrong RP ID and no user verification', async () => {
      const passkey = await registerPasskey()

      for (const [ceremony, error] of [
        [{ origin: 'https://evil.example' }, 'response origin'],
        [{ rpId: 'evil.example' }, 'RP ID'],
        [{ userVerified: false }, 'User verification required'],
      ] as const) {
        const browser = new Browser()
        const authOptions = await browser.getOptions()

        expectRejected(
          await browser.logIn(passkey.authenticate(authOptions.body, ceremony)),
          error,
        )
      }
    })

    it('rejects a replay when the passkey counts signatures', async () => {
      const passkey = await registerPasskey(
        1,
        new SoftwarePasskey({ countsSignatures: true }),
      )
      const browser = new Browser()
      const authOptions = await browser.getOptions()
      const capturedCookies = new Map(browser.cookies)
      const assertion = passkey.authenticate(authOptions.body)
      expectLoggedIn(await browser.logIn(assertion), 1)

      const attacker = new Browser()
      attacker.cookies = capturedCookies
      expectRejected(await attacker.logIn(assertion), 'Response counter value')
    })

    // The challenge is only stored in the cookie, so this is the limit of what
    // the server can detect. See the comment in `passkeyAuthenticate`
    it('accepts a replay from a synced passkey, but only until the challenge expires', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      const passkey = await registerPasskey()
      const browser = new Browser()
      const authOptions = await browser.getOptions()
      const capturedCookie = browser.cookies.get(CHALLENGE_COOKIE) ?? ''
      const assertion = passkey.authenticate(authOptions.body)
      expectLoggedIn(await browser.logIn(assertion), 1)

      const attacker = new Browser()
      attacker.cookies.set(CHALLENGE_COOKIE, capturedCookie)
      vi.advanceTimersByTime(29_999)
      expectLoggedIn(await attacker.logIn(assertion), 1)

      attacker.cookies.set(CHALLENGE_COOKIE, capturedCookie)
      vi.advanceTimersByTime(1)
      expectRejected(await attacker.logIn(assertion), EXPIRED)
    })
  })

  describe('login.handler() for a passkey login', () => {
    const setLogin = (login: DbAuthHandlerOptions['login']) => {
      options.login = login
    }

    const logInWith = async (passkey: SoftwarePasskey) => {
      const browser = new Browser()
      const authOptions = await browser.getOptions()
      return browser.logIn(passkey.authenticate(authOptions.body))
    }

    it('is called with the user from the database', async () => {
      const passkey = await registerPasskey()
      const handler = vi.fn(async (user) => user)
      setLogin({ handler, expires: 60 })

      expectLoggedIn(await logInWith(passkey), 1)
      expect(handler.mock.calls).toEqual([
        [db.user.records[0], { emailConfirmed: false }],
      ])
    })

    it('keeps the user out, with the message, when it throws', async () => {
      const passkey = await registerPasskey()

      for (const handler of [
        () => {
          throw new Error('You are banned')
        },
        () => Promise.reject(new Error('You are banned')),
      ]) {
        setLogin({ handler, expires: 60 })
        expectRejected(
          await logInWith(passkey),
          'You are banned',
          'login_rejected',
        )
      }
    })

    it('is called after login.beforeLookup(), which has no username', async () => {
      const passkey = await registerPasskey()
      const handler = vi.fn(async (user) => user)
      const beforeLookup = vi.fn()
      setLogin({ beforeLookup, handler, expires: 60 })

      expectLoggedIn(await logInWith(passkey), 1)
      expect(beforeLookup.mock.calls).toEqual([[{ username: undefined }]])

      handler.mockClear()
      db.userCredential.findFirst.mockClear()
      beforeLookup.mockRejectedValue(new Error('Too many attempts'))

      expectRejected(
        await logInWith(passkey),
        'Too many attempts',
        'login_rejected',
      )
      expect(db.userCredential.findFirst).not.toHaveBeenCalled()
      expect(handler).not.toHaveBeenCalled()
    })

    it('is not called before the user has entered a code', async () => {
      const passkey = await registerPasskey()
      const handler = vi.fn((user) => user)
      const isRequired = vi.fn(() => true)
      const secondFactor = { isRequired, verify: () => true }
      setLogin({ handler, expires: 60, secondFactor })

      const response = await logInWith(passkey)

      expect(response.body.errorCode).toBe('second_factor_required')
      expect(response.setCookies).toEqual([
        expect.stringMatching(/^passkey-login-challenge=;/),
        expect.stringMatching(/^pending-login=[^;]/),
      ])
      expect(isRequired).toHaveBeenCalledWith(
        expect.objectContaining({ loginMethod: 'passkey' }),
      )
      expect(handler).not.toHaveBeenCalled()
    })

    it('has a message when it throws an error without one', async () => {
      const passkey = await registerPasskey()
      setLogin({
        handler: () => {
          throw new Error()
        },
        expires: 60,
      })

      expectRejected(
        await logInWith(passkey),
        'You are not allowed to log in',
        'login_rejected',
      )
    })

    it('keeps the user out when it does not return a user', async () => {
      const passkey = await registerPasskey()

      for (const returnValue of [undefined, null, false, {}, { id: null }]) {
        setLogin({ handler: () => returnValue, expires: 60 })
        expectRejected(
          await logInWith(passkey),
          'loginHandler() must return an object with an `id` field',
        )
      }
    })

    it('logs in the user that it returns', async () => {
      const passkey = await registerPasskey(1)
      const otherUser = await createUser(2)
      setLogin({ handler: () => otherUser, expires: 60 })

      expectLoggedIn(await logInWith(passkey), 2)
    })

    it('is not called when the assertion is not valid', async () => {
      const passkey = await registerPasskey()
      const handler = vi.fn((user) => user)
      setLogin({ handler, expires: 60 })
      const browser = new Browser()
      const authOptions = await browser.getOptions()

      expectRejected(
        await browser.logIn(
          passkey.authenticate(authOptions.body, { userVerified: false }),
        ),
        'User verification required',
      )
      expect(handler).not.toHaveBeenCalled()
    })

    it('uses up the assertion when the user is kept out', async () => {
      const passkey = await registerPasskey(
        1,
        new SoftwarePasskey({ countsSignatures: true }),
      )
      const counterBefore = Number(db.userCredential.records[0].counter)
      setLogin({
        handler: () => {
          throw new Error('You are banned')
        },
        expires: 60,
      })
      const browser = new Browser()
      const authOptions = await browser.getOptions()
      const capturedCookies = new Map(browser.cookies)
      const assertion = passkey.authenticate(authOptions.body)

      expectRejected(
        await browser.logIn(assertion),
        'You are banned',
        'login_rejected',
      )
      expect(Number(db.userCredential.records[0].counter)).toBeGreaterThan(
        counterBefore,
      )

      // The user is let in again. The old assertion doesn't work, but the
      // passkey does
      setLogin({ handler: (user) => user, expires: 60 })
      const replay = new Browser()
      replay.cookies = capturedCookies
      expectRejected(await replay.logIn(assertion), 'Response counter value')
      expectLoggedIn(await logInWith(passkey), 1)
    })

    it('is called when passwords are turned off', async () => {
      const passkey = await registerPasskey()
      options.passwords = { enabled: false }
      expectLoggedIn(await logInWith(passkey), 1)

      setLogin({
        handler: () => {
          throw new Error('You are banned')
        },
        expires: 60,
      })

      expectRejected(
        await logInWith(passkey),
        'You are banned',
        'login_rejected',
      )
    })
  })

  describe('managing passkeys', () => {
    const LAST_PASSKEY = 'This passkey is the only way to log in'

    const getOptions = (browser: Browser) => {
      browser.confirmIdentity()
      return browser.send({
        method: 'GET',
        query: { method: 'passkeyRegOptions' },
      })
    }

    const addPasskey = async (browser: Browser) => {
      const passkey = new SoftwarePasskey()
      const regOptions = await getOptions(browser)
      const response = await browser.send({
        method: 'POST',
        body: {
          method: 'passkeyRegister',
          ...passkey.register(regOptions.body),
        },
      })
      expect(response.statusCode).toBe(200)
      return passkey
    }

    const list = (browser: Browser) => {
      return browser.send({
        method: 'GET',
        query: { method: 'passkeyCredentials' },
      })
    }

    const remove = (browser: Browser, id: unknown) => {
      if (browser.cookies.has('session')) {
        browser.confirmIdentity()
      }

      return browser.send({
        method: 'POST',
        body: { method: 'passkeyDeleteCredential', id },
      })
    }

    const savedIds = () => {
      return db.userCredential.records.map((record) => record.credentialId)
    }

    it("lists the user's own passkeys, without the public keys", async () => {
      const first = await registerPasskey(1)
      await registerPasskey(2)
      const browser = logInAs(1)
      const second = await addPasskey(browser)

      const response = await list(browser)

      expect(response.statusCode).toBe(200)
      expect(response.headers['cache-control']).toBe('no-store')
      expect(response.body).toEqual([
        { id: first.id, transports: ['internal', 'hybrid'] },
        { id: second.id, transports: ['internal', 'hybrid'] },
      ])
      expect(db.userCredential.findMany).toHaveBeenLastCalledWith({
        where: { ownerId: 1 },
        orderBy: { credentialId: 'asc' },
      })
    })

    it('includes the fields that the app allows', async () => {
      const passkey = await registerPasskey()
      Object.assign(db.userCredential.records[0], {
        createdAt: new Date('2026-12-24T12:00:00Z'),
        transports: null,
      })
      Object.assign(options.passkeys as object, {
        allowedCredentialFields: ['createdAt'],
      })

      expect((await list(logInAs(1))).body).toEqual([
        {
          id: passkey.id,
          transports: [],
          createdAt: '2026-12-24T12:00:00.000Z',
        },
      ])
    })

    it("saves the passkey's AAGUID in the field that the app has for it", async () => {
      const passkeys = options.passkeys as PasskeyOptions
      passkeys.credentialFields.aaguid = 'providerId'
      passkeys.allowedCredentialFields = ['providerId']
      const passkey = new SoftwarePasskey({ aaguid: AAGUID })

      await registerPasskey(1, passkey)

      expect(db.userCredential.records[0].providerId).toBe(AAGUID)
      expect((await list(logInAs(1))).body).toEqual([
        {
          id: passkey.id,
          transports: ['internal', 'hybrid'],
          providerId: AAGUID,
        },
      ])
    })

    it("does not save the AAGUID when the app doesn't have a field for it", async () => {
      await registerPasskey(1, new SoftwarePasskey({ aaguid: AAGUID }))

      expect(Object.keys(db.userCredential.records[0]).sort()).toEqual([
        'counter',
        'credentialId',
        'ownerId',
        'publicKey',
        'transports',
      ])
    })

    describe('naming a passkey', () => {
      const rename = (browser: Browser, id: unknown, name: unknown) => {
        return browser.send({
          method: 'POST',
          body: { method: 'passkeyRenameCredential', id, name },
        })
      }

      beforeEach(() => {
        const passkeys = options.passkeys as PasskeyOptions
        passkeys.credentialFields.name = 'label'
      })

      it('saves the name, and removes it when it is empty', async () => {
        const passkey = await registerPasskey()
        const browser = logInAs(1)

        const response = await rename(browser, passkey.id, ' Pixel ')

        expect(response.body).toBe(true)
        expect(response.statusCode).toBe(200)
        expect(db.userCredential.records[0].label).toBe('Pixel')
        expect((await list(browser)).body).toMatchObject([
          { id: passkey.id, name: 'Pixel' },
        ])

        await rename(browser, passkey.id, ' ')

        expect(db.userCredential.records[0].label).toBeNull()
      })

      it("does not rename another user's passkey", async () => {
        const passkey = await registerPasskey(2)
        await registerPasskey(1)

        const response = await rename(logInAs(1), passkey.id, 'Pixel')

        expect(response.statusCode).toBe(400)
        expect(response.body.errorCode).toBe('passkey_not_found')
        expect(db.userCredential.records[0].label).toBeUndefined()
      })

      it.each([
        [{ not: '' }, 'Pixel', 'Missing Id in request'],
        ['id', undefined, 'at most 100 characters'],
        ['id', { set: 'Pixel' }, 'at most 100 characters'],
        ['id', 'x'.repeat(101), 'at most 100 characters'],
      ])('rejects the id %j with the name %j', async (id, name, error) => {
        await registerPasskey()

        const response = await rename(logInAs(1), id, name)

        expect(response.statusCode).toBe(400)
        expect(response.body.error).toMatch(error)
        expect(db.userCredential.records[0].label).toBeUndefined()
      })

      it('requires a logged in user', async () => {
        const passkey = await registerPasskey()

        const response = await rename(new Browser(), passkey.id, 'Pixel')

        expect(response.statusCode).toBe(400)
        expect(response.body.error).toMatch('without being logged in')
      })

      it('says what to do when the app has no field for the name', async () => {
        const passkeys = options.passkeys as PasskeyOptions
        delete passkeys.credentialFields.name
        const passkey = await registerPasskey()

        const response = await rename(logInAs(1), passkey.id, 'Pixel')

        expect(response.statusCode).toBe(400)
        expect(response.body.error).toMatch('passkeys.credentialFields')
      })
    })

    it('requires a logged in user', async () => {
      const passkey = await registerPasskey()

      for (const response of [
        await list(new Browser()),
        await remove(new Browser(), passkey.id),
      ]) {
        expect(response.statusCode).toBe(400)
        expect(response.body.error).toMatch('without being logged in')
      }
      expect(savedIds()).toEqual([passkey.id])
    })

    it('requires passkeys to be enabled', async () => {
      const passkey = await registerPasskey()
      Object.assign(options.passkeys as object, { enabled: false })

      for (const response of [
        await list(logInAs(1)),
        await remove(logInAs(1), passkey.id),
      ]) {
        expect(response.statusCode).toBe(400)
        expect(response.body.error).toBe('Passkeys are not enabled')
      }
      expect(savedIds()).toEqual([passkey.id])
    })

    it('deletes a passkey, and then it can not be used to log in', async () => {
      const first = await registerPasskey()
      const browser = logInAs(1)
      const second = await addPasskey(browser)

      const response = await remove(browser, first.id)

      expect(response.body).toBe(true)
      expect(response.statusCode).toBe(200)
      expect(savedIds()).toEqual([second.id])

      const visitor = new Browser()
      const authOptions = await visitor.getOptions()
      expectRejected(
        await visitor.logIn(first.authenticate(authOptions.body)),
        'Credentials not found',
        'passkey_not_found',
      )
    })

    it("does not delete another user's passkey", async () => {
      await registerPasskey(1)
      const passkey = await registerPasskey(2)
      const browser = logInAs(1)
      await addPasskey(browser)

      const response = await remove(browser, passkey.id)

      expect(response.statusCode).toBe(400)
      expect(response.body.error).toBe('Credentials not found')
      expect(response.body.errorCode).toBe('passkey_not_found')
      expect(savedIds()).toHaveLength(3)
    })

    it.each([undefined, '', { not: '' }, ['id']])(
      'does not delete anything when the id is %j',
      async (id) => {
        await registerPasskey()
        db.user.records[0].hashedPassword = 'hash'

        const response = await remove(logInAs(1), id)

        expect(response.statusCode).toBe(400)
        expect(response.body.error).toBe('Missing Id in request')
        expect(savedIds()).toHaveLength(1)
      },
    )

    describe('the last passkey', () => {
      it('is kept when the user has no password', async () => {
        const passkey = await registerPasskey()
        db.user.records[0].hashedPassword = ''

        const response = await remove(logInAs(1), passkey.id)

        expect(response.statusCode).toBe(400)
        expect(response.body.error).toMatch(LAST_PASSKEY)
        expect(savedIds()).toEqual([passkey.id])
      })

      it('is deleted when the user has a password', async () => {
        const passkey = await registerPasskey()
        db.user.records[0].hashedPassword = 'hash'

        expect((await remove(logInAs(1), passkey.id)).statusCode).toBe(200)
        expect(savedIds()).toEqual([])
      })

      it('is kept when the password can not be used to log in', async () => {
        options.passwords = { enabled: false }
        const passkey = await registerPasskey()
        db.user.records[0].hashedPassword = 'hash'

        const response = await remove(logInAs(1), passkey.id)

        expect(response.body.error).toMatch(LAST_PASSKEY)
        expect(savedIds()).toEqual([passkey.id])
      })

      it.each([true, false])(
        'depends on hasOtherLoginMethod() when it returns %j',
        async (hasOtherLoginMethod) => {
          const handler = vi.fn(async () => hasOtherLoginMethod)
          Object.assign(options.passkeys as object, {
            hasOtherLoginMethod: handler,
          })
          const passkey = await registerPasskey()

          const response = await remove(logInAs(1), passkey.id)

          expect(handler).toHaveBeenCalledWith(db.user.records[0])
          expect(response.statusCode).toBe(hasOtherLoginMethod ? 200 : 400)
          expect(savedIds()).toHaveLength(hasOtherLoginMethod ? 0 : 1)
        },
      )

      it('is the last one that is known to work for logins', async () => {
        const old = await registerPasskey()
        // Like it is for credentials registered with Cedar v7
        db.userCredential.records[0].transports = null
        const passkey = await addPasskey(logInAs(1))

        const response = await remove(logInAs(1), passkey.id)
        expect(response.body.error).toMatch(LAST_PASSKEY)
        expect(savedIds()).toEqual([old.id, passkey.id])

        expect((await remove(logInAs(1), old.id)).statusCode).toBe(200)
        expect(savedIds()).toEqual([passkey.id])
      })

      it('is kept when two requests delete one passkey each', async () => {
        const first = await registerPasskey()
        const second = await addPasskey(logInAs(1))

        await Promise.all([
          remove(logInAs(1), first.id),
          remove(logInAs(1), second.id),
        ])

        expect(savedIds().length).toBeGreaterThan(0)
      })
    })

    it('tells the browser which passkeys are already registered', async () => {
      const passkey = await registerPasskey()
      await registerPasskey(2)

      expect((await getOptions(logInAs(1))).body.excludeCredentials).toEqual([
        {
          id: passkey.id,
          transports: ['internal', 'hybrid'],
          type: 'public-key',
        },
      ])
    })

    it('saves an empty list when the browser does not tell the transports', async () => {
      const passkey = new SoftwarePasskey()
      const register = passkey.register.bind(passkey)
      vi.spyOn(passkey, 'register').mockImplementation((regOptions) => {
        const registration = register(regOptions)
        const { transports: _transports, ...response } = registration.response
        // Some browsers and password managers leave it out
        return { ...registration, response } as typeof registration
      })
      await registerPasskey(1, passkey)

      expect(db.userCredential.records[0].transports).toBe('[]')
      expect((await getOptions(logInAs(1))).body.excludeCredentials).toEqual([
        { id: passkey.id, transports: [], type: 'public-key' },
      ])
    })

    it('lets a device that was registered without transports register again', async () => {
      await registerPasskey()
      db.userCredential.records[0].transports = null

      expect((await getOptions(logInAs(1))).body.excludeCredentials).toEqual([])
    })
  })

  describe('confirming who a logged in user is', () => {
    const CONFIRMATION_COOKIE = 'identity-confirmation'

    const getConfirmOptions = (browser: Browser) => {
      return browser.send({
        method: 'GET',
        query: { method: 'passkeyConfirmOptions' },
      })
    }

    const confirm = (browser: Browser, assertion: object) => {
      return browser.send({
        method: 'POST',
        body: { method: 'passkeyConfirm', ...assertion },
      })
    }

    /** What the api side sees in a later request from the browser */
    const isConfirmed = ({ cookieHeader }: Browser) => {
      const event = createEvent({ method: 'POST', cookies: cookieHeader })
      return isIdentityConfirmed(event, 'session')
    }

    const confirmWith = async (browser: Browser, passkey: SoftwarePasskey) => {
      const confirmOptions = await getConfirmOptions(browser)
      return confirm(browser, passkey.authenticate(confirmOptions.body))
    }

    it("only offers the user's own passkeys", async () => {
      const passkey = await registerPasskey(1)
      await registerPasskey(2)

      const response = await getConfirmOptions(logInAs(1))

      expect(response.statusCode).toBe(200)
      expect(response.headers['cache-control']).toBe('no-store')
      expect(response.body).toEqual({
        challenge: expect.any(String),
        rpId: 'localhost',
        timeout: 30_000,
        userVerification: 'required',
        allowCredentials: [
          {
            id: passkey.id,
            transports: ['internal', 'hybrid'],
            type: 'public-key',
          },
        ],
      })
    })

    it('confirms the user, without a new session', async () => {
      const passkey = await registerPasskey()
      const login = vi.fn((user) => user)
      options.login = { handler: login, expires: 60 }
      const browser = logInAs(1)
      expect(isConfirmed(browser)).toBe(false)

      const response = await confirmWith(browser, passkey)

      expect(response.body).toBe(true)
      expect(response.statusCode).toBe(200)
      expect(response.setCookies).toEqual([
        expect.stringMatching(
          /^identity-confirmation=[^;]+;HttpOnly;Path=\/;SameSite=Strict;Expires=[^;]+;Max-Age=60$/,
        ),
      ])
      expect(isConfirmed(browser)).toBe(true)
      expect(login).not.toHaveBeenCalled()
    })

    it.each([
      [undefined, 60],
      [5 * 60, 5 * 60],
    ])(
      'expires, with identityConfirmation.expires %j',
      async (expires, seconds) => {
        vi.useFakeTimers({ toFake: ['Date'] })
        options.identityConfirmation = { expires }
        const passkey = await registerPasskey()
        const browser = logInAs(1)
        await confirmWith(browser, passkey)

        vi.advanceTimersByTime(seconds * 1000 - 1)
        expect(isConfirmed(browser)).toBe(true)
        vi.advanceTimersByTime(1)
        expect(isConfirmed(browser)).toBe(false)
      },
    )

    it('is only valid for the session it was made in', async () => {
      const passkey = await registerPasskey()
      const browser = logInAs(1)
      await confirmWith(browser, passkey)
      const confirmation = browser.cookies.get(CONFIRMATION_COOKIE) as string

      for (const other of [logInAs(1), logInAs(2), new Browser()]) {
        other.cookies.set(CONFIRMATION_COOKIE, confirmation)
        expect(isConfirmed(other)).toBe(false)
      }
    })

    it('does not accept other values in the confirmation cookie', async () => {
      const browser = logInAs(1)
      const session = browser.cookies.get('session') as string
      await browser.getOptions()

      for (const value of [
        '',
        'true',
        session,
        browser.cookies.get(CHALLENGE_COOKIE) as string,
      ]) {
        browser.cookies.set(CONFIRMATION_COOKIE, value)
        expect(isConfirmed(browser)).toBe(false)
      }
    })

    it.each([undefined, null, 'request', {}, { headers: {} }])(
      'is false for %j, which is not a request with cookies',
      (request) => {
        expect(isIdentityConfirmed(request, 'session')).toBe(false)
      },
    )

    it('does not log in anyone', async () => {
      const passkey = await registerPasskey()
      const browser = logInAs(1)
      await confirmWith(browser, passkey)
      const confirmation = browser.cookies.get(CONFIRMATION_COOKIE) as string

      const visitor = new Browser()
      visitor.cookies.set('session', confirmation)
      const event = createEvent({
        method: 'POST',
        cookies: visitor.cookieHeader,
      })

      expect(dbAuthSession(event, 'session')).toBeNull()
    })

    it('requires a logged in user', async () => {
      const passkey = await registerPasskey()
      const confirmOptions = await getConfirmOptions(logInAs(1))

      for (const response of [
        await getConfirmOptions(new Browser()),
        await confirm(new Browser(), passkey.authenticate(confirmOptions.body)),
      ]) {
        expect(response.statusCode).toBe(400)
        expect(response.body.error).toMatch('without being logged in')
        expect(response.setCookies).toEqual([])
      }
    })

    it('requires passkeys to be enabled', async () => {
      await registerPasskey()
      Object.assign(options.passkeys as object, { enabled: false })

      for (const response of [
        await getConfirmOptions(logInAs(1)),
        await confirm(logInAs(1), {}),
      ]) {
        expect(response.statusCode).toBe(400)
        expect(response.body.error).toBe('Passkeys are not enabled')
      }
    })

    it('fails for a user without a passkey', async () => {
      await createUser(1)

      const response = await getConfirmOptions(logInAs(1))

      expect(response.statusCode).toBe(400)
      expect(response.body.error).toBe("You don't have a passkey")
      expect(response.body.errorCode).toBe('passkey_not_found')
    })

    it("rejects another user's passkey", async () => {
      await registerPasskey(1)
      const passkey = await registerPasskey(2)
      const browser = logInAs(1)

      const response = await confirmWith(browser, passkey)

      expect(response.statusCode).toBe(400)
      expect(response.body.error).toBe('Credentials not found')
      expect(response.body.errorCode).toBe('passkey_not_found')
      expect(isConfirmed(browser)).toBe(false)
    })

    it('rejects an assertion that was made for a login', async () => {
      const passkey = await registerPasskey()
      const browser = logInAs(1)
      const loginOptions = await browser.getOptions()
      await getConfirmOptions(browser)

      const response = await confirm(
        browser,
        passkey.authenticate(loginOptions.body),
      )

      expect(response.statusCode).toBe(400)
      expect(response.body.error).toMatch('Unexpected authentication response')
      expect(isConfirmed(browser)).toBe(false)
    })

    it('only accepts a challenge once, also when it fails', async () => {
      const passkey = await registerPasskey()
      const browser = logInAs(1)
      const confirmOptions = await getConfirmOptions(browser)
      const assertion = passkey.authenticate(confirmOptions.body)

      const failed = await confirm(browser, {
        ...assertion,
        rawId: 'unknown',
      })
      expect(failed.body.error).toBe('Credentials not found')

      const response = await confirm(browser, assertion)
      expect(response.statusCode).toBe(400)
      expect(response.body.error).toMatch('has expired')
      expect(isConfirmed(browser)).toBe(false)
    })

    it('only accepts a response before the challenge has expired', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      const passkey = await registerPasskey()

      // `passkeys.timeout` is 30 seconds
      for (const [milliseconds, isAccepted] of [
        [29_999, true],
        [30_000, false],
      ] as const) {
        const browser = logInAs(1)
        const confirmOptions = await getConfirmOptions(browser)
        const assertion = passkey.authenticate(confirmOptions.body)

        vi.advanceTimersByTime(milliseconds)
        const response = await confirm(browser, assertion)

        expect(isConfirmed(browser)).toBe(isAccepted)
        expect(response.statusCode).toBe(isAccepted ? 200 : 400)
      }
    })

    it('only accepts one of two requests with the same response', async () => {
      const passkey = await registerPasskey()
      const browser = logInAs(1)
      const other = logInAs(1)
      const confirmOptions = await getConfirmOptions(browser)
      const assertion = passkey.authenticate(confirmOptions.body)

      const responses = await Promise.all([
        confirm(browser, assertion),
        confirm(other, assertion),
      ])

      expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 400])
      expect([isConfirmed(browser), isConfirmed(other)].sort()).toEqual([
        false,
        true,
      ])
    })

    it('does not accept the challenge of a registration', async () => {
      const passkey = await registerPasskey()
      const browser = logInAs(1)
      browser.confirmIdentity()
      const regOptions = await browser.send({
        method: 'GET',
        query: { method: 'passkeyRegOptions' },
      })
      expect(regOptions.statusCode).toBe(200)

      const response = await confirm(
        browser,
        passkey.authenticate({
          ...regOptions.body,
          rpId: 'localhost',
        }),
      )

      expect(response.body.error).toMatch('has expired')
      expect(isConfirmed(browser)).toBe(false)
    })

    it('accepts a passkey that does not return a user handle, but not a wrong one', async () => {
      const passkey = await registerPasskey()

      for (const [userHandle, isAccepted] of [
        [undefined, true],
        [Buffer.from('2').toString('base64url'), false],
      ]) {
        const browser = logInAs(1)
        const confirmOptions = await getConfirmOptions(browser)
        const assertion = passkey.authenticate(confirmOptions.body)

        await confirm(browser, {
          ...assertion,
          response: { ...assertion.response, userHandle },
        })

        expect(isConfirmed(browser)).toBe(isAccepted)
      }
    })

    it('counts signatures', async () => {
      const passkey = await registerPasskey(
        1,
        new SoftwarePasskey({ countsSignatures: true }),
      )

      await confirmWith(logInAs(1), passkey)

      expect(db.userCredential.records[0].counter).toBe(1)
    })
  })

  describe('what a user has to confirm who they are for', () => {
    const PASSWORD = 'correct horse'

    const startAdding = (browser: Browser) => {
      return browser.send({
        method: 'GET',
        query: { method: 'passkeyRegOptions' },
      })
    }

    const finishAdding = (browser: Browser, registration: object) => {
      return browser.send({
        method: 'POST',
        body: { method: 'passkeyRegister', ...registration },
      })
    }

    const remove = (browser: Browser, id: string) => {
      return browser.send({
        method: 'POST',
        body: { method: 'passkeyDeleteCredential', id },
      })
    }

    const confirmPassword = (browser: Browser, password: unknown) => {
      return browser.send({
        method: 'POST',
        body: { method: 'confirmPassword', password },
      })
    }

    const createUserWithPassword = async (id = 1) => {
      const [hashedPassword, salt] = await hashPassword(PASSWORD)
      return Object.assign(await createUser(id), { hashedPassword, salt })
    }

    const expectNotConfirmed = (response: TestResponse) => {
      expect(response.statusCode).toBe(403)
      expect(response.body).toEqual({
        error: 'Confirm who you are and try again',
        errorCode: 'confirmation_required',
      })
      expect(response.setCookies).toEqual([])
    }

    it('is adding and deleting passkeys, also right after a login', async () => {
      await createUserWithPassword()
      const passkey = await registerPasskey(2)
      db.userCredential.records[0].ownerId = 1
      const browser = new Browser()
      const login = await browser.send({
        method: 'POST',
        body: {
          method: 'login',
          username: '1@example.com',
          password: PASSWORD,
        },
      })
      expect(login.statusCode).toBe(200)

      expectNotConfirmed(await startAdding(browser))
      expectNotConfirmed(await remove(browser, passkey.id))
      expect(db.user.records[0].webAuthnChallenge).toBeNull()
      expect(db.userCredential.records).toHaveLength(1)
    })

    it('needs a new confirmation every time', async () => {
      await createUserWithPassword()
      const browser = logInAs(1)
      expect((await confirmPassword(browser, PASSWORD)).body).toBe(true)

      const regOptions = await startAdding(browser)
      expect(regOptions.statusCode).toBe(200)
      expect(regOptions.headers['cache-control']).toBe('no-store')
      expectNotConfirmed(await startAdding(browser))

      // The user has already confirmed that they want to add this one
      const passkey = new SoftwarePasskey()
      const registration = passkey.register(regOptions.body)
      expect((await finishAdding(browser, registration)).statusCode).toBe(200)

      expectNotConfirmed(await remove(browser, passkey.id))
      await confirmPassword(browser, PASSWORD)
      expect((await remove(browser, passkey.id)).body).toBe(true)
      expect(browser.cookies.has('identity-confirmation')).toBe(false)
    })

    it('can not be skipped with the challenge of a confirmation', async () => {
      await registerPasskey()
      const browser = logInAs(1)
      const { body } = await browser.send({
        method: 'GET',
        query: { method: 'passkeyConfirmOptions' },
      })
      const saved = db.user.records[0].webAuthnChallenge

      for (const challenge of [body.challenge, saved]) {
        const response = await finishAdding(
          browser,
          new SoftwarePasskey().register({
            ...body,
            challenge,
            rp: { id: 'localhost' },
            user: { id: 'MQ' },
          }),
        )
        expect(response.body.error).toMatch('registration has expired')
      }
      expect(db.userCredential.records).toHaveLength(1)
    })

    it('can only be confirmed with the right password', async () => {
      await createUserWithPassword()
      const browser = logInAs(1)

      for (const password of ['wrong', '', undefined, { not: '' }]) {
        const response = await confirmPassword(browser, password)
        expect(response.statusCode).toBe(400)
        expect(response.setCookies).toEqual([])
      }
      expectNotConfirmed(await startAdding(browser))

      const visitor = await confirmPassword(new Browser(), PASSWORD)
      expect(visitor.body.error).toMatch('without being logged in')
    })

    it('can not be confirmed with a password that can not be used to log in', async () => {
      await createUserWithPassword(1)
      await createUser(2)

      const noPassword = await confirmPassword(logInAs(2), PASSWORD)
      expect(noPassword.body.error).toMatch('does not have a password')
      expect(noPassword.body.errorCode).toBe('password_not_set')

      options.passwords = { enabled: false }
      const noPasswords = await confirmPassword(logInAs(1), PASSWORD)
      expect(noPasswords.body.error).toBe('Passwords are not enabled')
      expect(noPasswords.setCookies).toEqual([])
    })

    describe('with isConfirmed()', () => {
      it('gets what it needs to decide', async () => {
        const isConfirmed = vi.fn(() => true)
        options.identityConfirmation = { isConfirmed }
        const user = await createUserWithPassword()
        const browser = logInAs(1)

        await startAdding(browser)
        expect(isConfirmed).toHaveBeenLastCalledWith({
          operation: 'addPasskey',
          user,
          session: { id: 1 },
          request: expect.objectContaining({ headers: expect.anything() }),
          confirmedAt: undefined,
        })

        await confirmPassword(browser, PASSWORD)
        await remove(browser, 'the-id')
        expect(isConfirmed).toHaveBeenLastCalledWith(
          expect.objectContaining({
            operation: 'deletePasskey',
            confirmedAt: expect.any(Date),
          }),
        )
      })

      it.each([
        ['returns false', () => false],
        ['resolves to false', async () => false],
        // Only JavaScript apps can do this
        ['returns nothing', (() => {}) as unknown as () => boolean],
      ])('stops the user when it %s, also if confirmed', async (_, check) => {
        await createUser(1)
        options.identityConfirmation = { isConfirmed: check }
        const browser = logInAs(1)
        browser.confirmIdentity()

        expectNotConfirmed(await startAdding(browser))
      })

      // The example in the docs
      it('can give users five minutes after a login or confirmation', async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        const FIVE_MINUTES = 5 * 60 * 1000
        options.allowedUserFields = ['id', 'email', 'loggedInAt']
        options.login = {
          handler: (user) => ({ ...user, loggedInAt: Date.now() }),
          expires: 60 * 60,
        }
        options.identityConfirmation = {
          expires: FIVE_MINUTES / 1000,
          isConfirmed: ({ session, confirmedAt }) => {
            const loggedInAt = Number(session.loggedInAt ?? 0)
            const lastSeen = Math.max(loggedInAt, confirmedAt?.getTime() ?? 0)

            return Date.now() - lastSeen < FIVE_MINUTES
          },
        }
        await createUserWithPassword()
        const logIn = async () => {
          const browser = new Browser()
          await browser.send({
            method: 'POST',
            body: {
              method: 'login',
              username: '1@example.com',
              password: PASSWORD,
            },
          })
          return browser
        }

        const browser = await logIn()
        vi.advanceTimersByTime(FIVE_MINUTES - 1)
        expect((await startAdding(browser)).statusCode).toBe(200)
        expect((await startAdding(browser)).statusCode).toBe(200)

        vi.advanceTimersByTime(1)
        expectNotConfirmed(await startAdding(browser))

        // A login somewhere else doesn't help someone with an old session
        const other = await logIn()
        expect((await startAdding(other)).statusCode).toBe(200)
        expectNotConfirmed(await startAdding(browser))

        await confirmPassword(browser, PASSWORD)
        vi.advanceTimersByTime(FIVE_MINUTES - 1)
        expect((await startAdding(browser)).statusCode).toBe(200)
        expect((await startAdding(browser)).statusCode).toBe(200)
        vi.advanceTimersByTime(1)
        expectNotConfirmed(await startAdding(browser))
      })
    })
  })

  describe('a passkey signup', () => {
    const signupHandler = vi.fn()

    const setSignup = (
      signup: Partial<Exclude<DbAuthHandlerOptions['signup'], undefined>>,
    ) => {
      options.signup = { handler: signupHandler, ...signup }
    }

    beforeEach(() => {
      options.authFields.userHandle = 'webAuthnUserHandle'
      signupHandler.mockReset()
      signupHandler.mockImplementation(
        async ({ username, hashedPassword, salt, userAttributes, passkey }) => {
          await saveCredential(7, passkey)

          return db.user.create({
            data: {
              id: 7,
              email: username,
              hashedPassword,
              salt,
              name: userAttributes.name,
              webAuthnUserHandle: passkey.userHandle,
            },
          })
        },
      )
      setSignup({})
    })

    const saveCredential = async (ownerId: number, passkey: SignupPasskey) => {
      const { id, ...credential } = passkey.credential
      await db.userCredential.create({
        data: { credentialId: id, ownerId, ...credential },
      })
    }

    const getSignupOptions = (browser: Browser, username?: string) =>
      browser.send({
        method: 'POST',
        body: { method: 'passkeySignupOptions', username },
      })

    const signUp = (browser: Browser, body: object) =>
      browser.send({
        method: 'POST',
        body: { method: 'passkeySignup', ...body },
      })

    const signUpWith = async (
      passkey: SoftwarePasskey,
      browser = new Browser(),
      username = '7@example.com',
    ) => {
      const signupOptions = await getSignupOptions(browser, username)
      expect(signupOptions.statusCode).toBe(200)

      return signUp(browser, {
        username,
        name: 'Seven',
        passkey: passkey.register(signupOptions.body),
      })
    }

    const logInWith = async (passkey: SoftwarePasskey) => {
      const browser = new Browser()
      const authOptions = await browser.getOptions()

      return browser.logIn(passkey.authenticate(authOptions.body))
    }

    const expectNoUser = () => {
      expect(signupHandler).not.toHaveBeenCalled()
      expect(db.user.records).toEqual([])
      expect(db.userCredential.records).toEqual([])
    }

    /** The signup failed, and the only cookie clears the challenge */
    const expectSignupRejected = (
      response: TestResponse,
      error: string | RegExp,
      errorCode = 'failed',
    ) => {
      expect(response.body.error).toMatch(error)
      expect(response.body.errorCode).toBe(errorCode)
      expect(response.statusCode).toBe(400)
      expect(response.setCookies).toEqual([
        expect.stringMatching(
          /^passkey-signup-challenge=;.*Expires=Thu, 01 Jan 1970/,
        ),
      ])
    }

    it('works when passwords are turned off', async () => {
      options.passwords = { enabled: false }
      const passkey = new SoftwarePasskey()

      expect((await signUpWith(passkey)).statusCode).toBe(201)
      expect((await logInWith(passkey)).statusCode).toBe(200)
    })

    it('calls signup.beforeLookup() each time the username is checked', async () => {
      const beforeLookup = vi.fn()
      setSignup({ beforeLookup })

      const response = await signUpWith(new SoftwarePasskey())
      expect(response.statusCode).toBe(201)
      expect(beforeLookup.mock.calls).toEqual([
        [{ username: '7@example.com' }],
        [{ username: '7@example.com' }],
      ])
    })

    it('stops when signup.beforeLookup() throws', async () => {
      const beforeLookup = vi.fn()
      setSignup({ beforeLookup })
      const browser = new Browser()
      const signupOptions = await getSignupOptions(browser, '7@example.com')

      db.user.findFirst.mockClear()
      beforeLookup.mockRejectedValue(new Error('Too many attempts'))

      expect(
        await getSignupOptions(new Browser(), 'a@example.com'),
      ).toMatchObject({
        statusCode: 400,
        body: { error: 'Too many attempts', errorCode: 'failed' },
      })
      expectSignupRejected(
        await signUp(browser, {
          username: '7@example.com',
          passkey: new SoftwarePasskey().register(signupOptions.body),
        }),
        'Too many attempts',
      )
      expect(db.user.findFirst).not.toHaveBeenCalled()
      expectNoUser()
    })

    it('creates the user, saves the passkey and logs the user in', async () => {
      const passkey = new SoftwarePasskey()
      const browser = new Browser()

      const response = await signUpWith(passkey, browser)

      expect(response.statusCode).toBe(201)
      expect(response.body).toEqual({ id: 7, email: '7@example.com' })
      expect(response.setCookies.map((c) => c.split('=')[0])).toEqual([
        'auth-provider',
        'session',
        SIGNUP_CHALLENGE_COOKIE,
      ])
      expect(
        decryptSession(browser.cookies.get('session') ?? null)[0],
      ).toMatchObject({ id: 7 })
      expect(browser.cookies.has(SIGNUP_CHALLENGE_COOKIE)).toBe(false)
      expect(signupHandler).toHaveBeenCalledExactlyOnceWith({
        username: '7@example.com',
        hashedPassword: '',
        salt: expect.stringMatching(/^[0-9a-f]{64}$/),
        userAttributes: expect.objectContaining({ name: 'Seven' }),
        emailConfirmed: false,
        passkey: {
          userHandle: expect.stringMatching(/^[\w-]{43}$/),
          credential: {
            id: passkey.id,
            publicKey: expect.any(Uint8Array),
            transports: '["internal","hybrid"]',
            counter: expect.any(Number),
          },
        },
      })
      expect(signupHandler.mock.calls[0][0].userAttributes).not.toHaveProperty(
        'passkey',
      )
      expect(db.userCredential.records).toEqual([
        expect.objectContaining({ credentialId: passkey.id, ownerId: 7 }),
      ])

      expectLoggedIn(await logInWith(passkey), 7)
    })

    it('gives the handler the AAGUID when the app has a field for it', async () => {
      const passkeys = options.passkeys as PasskeyOptions
      passkeys.credentialFields.aaguid = 'providerId'

      await signUpWith(new SoftwarePasskey({ aaguid: AAGUID }))

      const { passkey } = signupHandler.mock.calls[0][0]
      expect(passkey.credential.aaguid).toBe(AAGUID)
    })

    it("leaves the AAGUID out when the app doesn't have a field for it", async () => {
      await signUpWith(new SoftwarePasskey({ aaguid: AAGUID }))

      const { passkey } = signupHandler.mock.calls[0][0]
      expect(passkey.credential).not.toHaveProperty('aaguid')
    })

    it('does not create anything until the browser has created a passkey', async () => {
      const browser = new Browser()
      const response = await getSignupOptions(browser, '7@example.com')

      expect(response.headers['cache-control']).toBe('no-store')
      expect(response.body.user.name).toBe('7@example.com')
      expect(response.body.authenticatorSelection).toMatchObject({
        residentKey: 'required',
        userVerification: 'required',
      })
      expect(response.setCookies).toEqual([
        expect.stringMatching(
          /^passkey-signup-challenge=.*;HttpOnly.*;Max-Age=30$/,
        ),
      ])
      expectNoUser()
    })

    it('gives a passkey that is registered later the same user handle', async () => {
      const passkey = new SoftwarePasskey()
      const browser = new Browser()
      const signupOptions = await getSignupOptions(browser, '7@example.com')
      await signUp(browser, {
        username: '7@example.com',
        passkey: passkey.register(signupOptions.body),
      })
      browser.confirmIdentity()

      const regOptions = await browser.send({
        method: 'GET',
        query: { method: 'passkeyRegOptions' },
      })
      expect(regOptions.body.user.id).toBe(signupOptions.body.user.id)

      const secondPasskey = new SoftwarePasskey()
      await browser.send({
        method: 'POST',
        body: {
          method: 'passkeyRegister',
          ...secondPasskey.register(regOptions.body),
        },
      })
      expectLoggedIn(await logInWith(passkey), 7)
      expectLoggedIn(await logInWith(secondPasskey), 7)
    })

    it('does not log the user in when the handler returns a message', async () => {
      const passkey = new SoftwarePasskey()
      const browser = new Browser()
      signupHandler.mockImplementation(async ({ username, salt, passkey }) => {
        // The username doesn't have to be saved as it was typed
        const email = username.toLowerCase()
        const webAuthnUserHandle = passkey.userHandle
        await db.user.create({
          data: { id: 7, email, salt, webAuthnUserHandle },
        })
        await saveCredential(7, passkey)
        return 'Please verify your email'
      })

      const response = await signUpWith(passkey, browser, '7@Example.com')

      expect(response.statusCode).toBe(201)
      expect(response.body).toEqual({ message: 'Please verify your email' })
      expect([...browser.cookies.keys()]).toEqual([])
      expectLoggedIn(await logInWith(passkey), 7)
    })

    describe.each([
      ['the user', (user: DbRecord) => user],
      ['a message', () => 'Please verify your email'],
    ])('when the handler returns %s', (_what, getResult) => {
      it.each([
        ['the passkey', {}],
        ['the user handle', { credential: true }],
        ['the credential', { userHandle: true }],
        [
          'the credential with the right user',
          { userHandle: true, credential: true, ownerId: 8 },
        ],
      ])('gives an error if it did not save %s', async (_part, saved) => {
        const {
          userHandle,
          credential,
          ownerId = 7,
        } = saved as {
          userHandle?: boolean
          credential?: boolean
          ownerId?: number
        }
        signupHandler.mockImplementation(
          async ({ username, salt, passkey }) => {
            const user = await db.user.create({
              data: {
                id: 7,
                email: username,
                salt,
                ...(userHandle && { webAuthnUserHandle: passkey.userHandle }),
              },
            })

            if (credential) {
              await saveCredential(ownerId, passkey)
            }

            return getResult(user)
          },
        )

        expectSignupRejected(
          await signUpWith(new SoftwarePasskey()),
          '`signup.handler()` did not save the passkey',
        )
      })
    })

    it('does not write to the database itself', async () => {
      await signUpWith(new SoftwarePasskey())

      expect(db.user.create).toHaveBeenCalledOnce()
      expect(db.userCredential.create).toHaveBeenCalledOnce()
      expect(db.user.update).not.toHaveBeenCalled()
      expect(db.user.updateMany).not.toHaveBeenCalled()
      expect(db.userCredential.update).not.toHaveBeenCalled()
    })

    it('does not give the handler a passkey when signing up with a password', async () => {
      signupHandler.mockResolvedValue({ id: 7 })

      const response = await new Browser().send({
        method: 'POST',
        body: {
          method: 'signup',
          username: '7@example.com',
          password: 'secret',
          passkey: { userHandle: 'from the visitor' },
        },
      })

      expect(response.statusCode).toBe(201)
      expect(signupHandler.mock.calls[0][0].passkey).toBeUndefined()
    })

    it('returns the message when the handler creates no user', async () => {
      signupHandler.mockImplementation(async ({ username }) => {
        // Someone else signs up with the same username while this runs
        await db.user.create({ data: { id: 8, email: username, salt: null } })
        return 'You need an invitation'
      })

      const response = await signUpWith(new SoftwarePasskey())

      expect(response.body).toEqual({ message: 'You need an invitation' })
      expect(db.userCredential.records).toEqual([])
      expect(db.user.records[0]).not.toHaveProperty('webAuthnUserHandle')
    })

    it('returns the message when the handler throws', async () => {
      signupHandler.mockRejectedValue(new Error('No more users'))

      expectSignupRejected(
        await signUpWith(new SoftwarePasskey()),
        'No more users',
      )
      expect(db.userCredential.records).toEqual([])
    })

    it('rejects a username that is taken, before and after the prompt', async () => {
      setSignup({ errors: { usernameTaken: 'Taken' } })
      const passkey = new SoftwarePasskey()
      const browser = new Browser()
      const signupOptions = await getSignupOptions(browser, '1@example.com')
      await createUser(1)

      expectSignupRejected(
        await signUp(browser, {
          username: '1@example.com',
          passkey: passkey.register(signupOptions.body),
        }),
        'Taken',
      )

      const response = await getSignupOptions(browser, '1@example.com')
      expect(response.statusCode).toBe(400)
      expect(response.body.error).toBe('Taken')
      expect(response.setCookies).toEqual([])
      expect(signupHandler).not.toHaveBeenCalled()
    })

    it.each([undefined, '', ' '])(
      'requires a username (%j)',
      async (username) => {
        const browser = new Browser()
        const response = await getSignupOptions(browser, username)
        expect(response.statusCode).toBe(400)
        expect(response.body.error).toBe('username is required')

        const { body } = await getSignupOptions(browser, '7@example.com')
        expectSignupRejected(
          await signUp(browser, {
            username,
            passkey: new SoftwarePasskey().register(body),
          }),
          'username is required',
          'field_required',
        )
        expectNoUser()
      },
    )

    it('requires a challenge that was created for a signup', async () => {
      const browser = new Browser()
      const { body } = await getSignupOptions(browser, '7@example.com')
      const signup = {
        username: '7@example.com',
        passkey: new SoftwarePasskey().register(body),
      }

      const withoutCookie = new Browser()
      expectSignupRejected(await signUp(withoutCookie, signup), 'has expired')

      const withLoginChallenge = new Browser()
      await withLoginChallenge.getOptions()
      withLoginChallenge.cookies.set(
        SIGNUP_CHALLENGE_COOKIE,
        withLoginChallenge.cookies.get(CHALLENGE_COOKIE) ?? '',
      )
      expectSignupRejected(
        await signUp(withLoginChallenge, signup),
        'has expired',
      )

      const withOtherChallenge = new Browser()
      await getSignupOptions(withOtherChallenge, '7@example.com')
      expectSignupRejected(
        await signUp(withOtherChallenge, signup),
        'Unexpected registration response challenge',
      )
      expectNoUser()
    })

    it('rejects an expired challenge, even if the cookie is still sent', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      const browser = new Browser()
      const { body } = await getSignupOptions(browser, '7@example.com')
      vi.advanceTimersByTime(30_001)

      expectSignupRejected(
        await signUp(browser, {
          username: '7@example.com',
          passkey: new SoftwarePasskey().register(body),
        }),
        'has expired',
      )
      expectNoUser()
    })

    it('rejects a passkey that is missing or already in use', async () => {
      const browser = new Browser()
      await getSignupOptions(browser, '7@example.com')
      expectSignupRejected(
        await signUp(browser, { username: '7@example.com' }),
        'The passkey is missing',
      )

      const passkey = await registerPasskey()
      expectSignupRejected(await signUpWith(passkey), 'already in use')
      expect(signupHandler).not.toHaveBeenCalled()
    })

    it.each([
      [
        'signup is disabled',
        () => (options.signup = { enabled: false }),
        'Signup flow is not enabled',
        'flow_not_enabled',
      ],
      [
        'passkeys are disabled',
        () => (options.passkeys = { enabled: false }),
        'Passkeys are not enabled',
        'flow_not_enabled',
      ],
      [
        'there is no field for the user handle',
        () => delete options.authFields.userHandle,
        'add a user handle field to your user model',
        'failed',
      ],
    ])('is rejected when %s', async (_reason, configure, error, errorCode) => {
      const browser = new Browser()
      const { body } = await getSignupOptions(browser, '7@example.com')
      configure()

      const response = await getSignupOptions(browser, '7@example.com')
      expect(response.statusCode).toBe(400)
      expect(response.body.error).toContain(error)

      expectSignupRejected(
        await signUp(browser, {
          username: '7@example.com',
          passkey: new SoftwarePasskey().register(body),
        }),
        error,
        errorCode,
      )
      expectNoUser()
    })

    it('creates a user that can not log in with a password until they set one', async () => {
      const username = '7@example.com'
      let resetToken = ''
      options.forgotPassword = {
        handler: (_user, token) => (resetToken = token),
        expires: 60,
      }
      options.resetPassword = { handler: () => true }
      const passkey = new SoftwarePasskey()
      await signUpWith(passkey)
      const browser = new Browser()
      const send = (body: object) => browser.send({ method: 'POST', body })

      for (const password of ['', ' ', 'undefined', 'null', 'secret']) {
        const response = await send({ method: 'login', username, password })
        expect(response.statusCode).toBe(400)
        expect(browser.cookies.has('session')).toBe(false)
      }

      await send({ method: 'forgotPassword', username })
      await send({ method: 'resetPassword', resetToken, password: 'secret' })
      browser.cookies.clear()

      const response = await send({
        method: 'login',
        username,
        password: 'secret',
      })
      expect(response.statusCode).toBe(200)
      expect(browser.cookies.has('session')).toBe(true)
      expectLoggedIn(await logInWith(passkey), 7)
    })
  })
})

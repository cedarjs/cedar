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
import type { DbAuthHandlerOptions } from '../DbAuthHandler.js'
import { encodeLoginChallenge } from '../loginChallenge.js'
import {
  dbAuthSession,
  decryptSession,
  encryptSession,
  getSession,
} from '../shared.js'

import { SoftwarePasskey } from './softwareAuthenticator.js'

const FIXTURE_PATH = path.resolve(
  __dirname,
  '../../../../../../__fixtures__/example-todo-main',
)

const CHALLENGE_COOKIE = 'passkey-login-challenge'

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
  findFirst = vi.fn(async (args: Where) => this.#find(args)[0] ?? null)
  findUnique = vi.fn(async (args: Where) => this.#find(args)[0] ?? null)
  findMany = vi.fn(async (args: Where) => this.#find(args))
}

class CredentialTable extends Table {
  users: Table

  constructor(users: Table) {
    super()
    this.users = users
  }

  // `webAuthnAuthOptions` includes the user when it looks up a credential
  findUnique = vi.fn(async ({ where }: Where) => {
    const credential = await this.findFirst({ where })
    const user = await this.users.findFirst({
      where: { id: credential?.ownerId },
    })

    return credential && { ...credential, user }
  })
}

let db: { user: Table; userCredential: CredentialTable }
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
  const user = new Table()
  db = { user, userCredential: new CredentialTable(user) }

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
    webAuthn: {
      enabled: true,
      expires: 60 * 30,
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

    getOptions(query: Record<string, string> = { discoverable: 'true' }) {
      return this.send({
        method: 'GET',
        query: { method: 'webAuthnAuthOptions', ...query },
      })
    }

    logIn(assertion: object, extra: object = { discoverable: true }) {
      return this.send({
        method: 'POST',
        body: { method: 'webAuthnAuthenticate', ...extra, ...assertion },
      })
    }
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

    const regOptions = await browser.send({
      method: 'GET',
      query: { method: 'webAuthnRegOptions' },
    })
    expect(regOptions.body.authenticatorSelection).toMatchObject({
      residentKey: 'required',
      requireResidentKey: true,
      userVerification: 'required',
    })

    const registration = await browser.send({
      method: 'POST',
      body: {
        method: 'webAuthnRegister',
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
  const expectRejected = (response: TestResponse, error: string | RegExp) => {
    expect(response.body.error).toMatch(error)
    expect(response.statusCode).toBe(400)
    expect(response.setCookies).toEqual([
      expect.stringMatching(
        /^passkey-login-challenge=;.*Expires=Thu, 01 Jan 1970/,
      ),
    ])
  }

  const EXPIRED = 'The passkey login has expired, please try again'

  describe('a login without knowing the user', () => {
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
          'webAuthn',
          CHALLENGE_COOKIE,
        ])
        expect(browser.cookies.get('webAuthn')).toBe(passkey.id)
        expect(browser.cookies.has(CHALLENGE_COOKIE)).toBe(false)
      },
    )

    it('sends options that do not depend on who is asking', async () => {
      const passkey = await registerPasskey()
      const browser = new Browser()
      browser.cookies.set('webAuthn', passkey.id)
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
        query: { method: 'webAuthnRegOptions' },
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
    // the server can detect. See the comment in `_authenticateDiscoverable`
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

  describe('a login where the server knows the user', () => {
    const startKnownUserLogin = async (passkey: SoftwarePasskey) => {
      const browser = new Browser()
      browser.cookies.set('webAuthn', passkey.id)
      const authOptions = await browser.getOptions({})
      expect(authOptions.body.allowCredentials).toMatchObject([
        { id: passkey.id },
      ])
      expect(authOptions.setCookies).toEqual([])

      return { browser, authOptions }
    }

    it.each([1, 'clx3v9k2j0000'])(
      'logs in the user with id %j, with and without a user handle',
      async (userId) => {
        const passkey = await registerPasskey(userId)

        for (const override of [{}, { userHandle: undefined }]) {
          const { browser, authOptions } = await startKnownUserLogin(passkey)
          const assertion = passkey.authenticate(authOptions.body)
          const response = await browser.logIn(
            {
              ...assertion,
              response: { ...assertion.response, ...override },
            },
            {},
          )

          expectLoggedIn(response, userId)
          expect(response.setCookies.map((c) => c.split('=')[0])).toEqual([
            'auth-provider',
            'session',
            'webAuthn',
          ])
          expect(db.user.records[0].webAuthnChallenge).toBeNull()
        }
      },
    )

    it('rejects a user handle that is not the id of the owner', async () => {
      const passkey = await registerPasskey()
      const { browser, authOptions } = await startKnownUserLogin(passkey)
      const assertion = passkey.authenticate(authOptions.body)
      const userHandle = Buffer.from('2').toString('base64url')

      const response = await browser.logIn(
        { ...assertion, response: { ...assertion.response, userHandle } },
        {},
      )

      expect(response.statusCode).toBe(400)
      expect(response.body.error).toMatch('user handle')
      expect(response.setCookies).toEqual([])
      expect(db.user.records[0].webAuthnChallenge).toBeNull()
    })

    it("rejects another user's passkey", async () => {
      const passkey = await registerPasskey(1)
      const otherPasskey = await registerPasskey(2)
      const { browser, authOptions } = await startKnownUserLogin(passkey)

      const response = await browser.logIn(
        otherPasskey.authenticate(authOptions.body),
        {},
      )

      expect(response.statusCode).toBe(400)
      expect(response.body.error).toMatch(
        'Unexpected authentication response challenge',
      )
      expect(response.setCookies).toEqual([])
    })

    it('does not accept a challenge from the cookie', async () => {
      const passkey = await registerPasskey()
      const browser = new Browser()
      const authOptions = await browser.getOptions()

      const response = await browser.logIn(
        passkey.authenticate(authOptions.body),
        {},
      )

      expect(response.statusCode).toBe(400)
      expect(response.body.error).toMatch(
        'Unexpected authentication response challenge',
      )
      expect(response.setCookies).toEqual([])
    })

    it('has a challenge that a login without knowing the user does not accept', async () => {
      const passkey = await registerPasskey()
      const { browser, authOptions } = await startKnownUserLogin(passkey)
      const assertion = passkey.authenticate(authOptions.body)

      // Without a challenge cookie
      expectRejected(await browser.logIn(assertion), EXPIRED)

      // With a valid cookie that has another challenge
      browser.cookies.set(
        CHALLENGE_COOKIE,
        encodeLoginChallenge('other', new Date(Date.now() + 30_000)),
      )
      expectRejected(
        await browser.logIn(assertion),
        'Unexpected authentication response challenge',
      )

      // The challenge on the user is left alone, so that login still works
      expect(db.user.records[0].webAuthnChallenge).toBe(
        authOptions.body.challenge,
      )
      expectLoggedIn(await browser.logIn(assertion, {}), 1)
    })
  })
})

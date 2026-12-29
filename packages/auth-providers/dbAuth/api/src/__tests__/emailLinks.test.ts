import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { DbAuthHandlerOptions } from '../DbAuthHandler.js'
import { DbAuthHandler } from '../DbAuthHandler.js'
import { PasswordValidationError } from '../errors.js'
import { isIdentityConfirmed } from '../identityConfirmation.js'
import { createSessions } from '../sessions.js'
import { hashPassword, hashToken } from '../shared.js'

vi.hoisted(() => {
  process.env.SESSION_SECRET = 'nREjs1HPS7cFia6tQHK70EWGtfhOgbqJQKsHQz3S'
})

type Row = Record<string, any>

// PostgreSQL and SQLite do by default
let isDbCaseSensitive = false

// Compares strings like MySQL does by default, where `É`, `é` and `e` are equal
const collate = (value: unknown) => {
  return typeof value === 'string' && !isDbCaseSensitive
    ? value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    : value
}

// Supports the parts of Prisma's filters that dbAuth uses
function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, filter]) => {
    if (key === 'OR') {
      return filter.some((or: Row) => matches(row, or))
    }

    if (typeof filter === 'object' && filter !== null) {
      return Object.entries(filter).every(([operator, value]: [string, any]) =>
        operator === 'gt' ? row[key] > value : row[key] <= value,
      )
    }

    return collate(row[key]) === collate(filter)
  })
}

class Table {
  rows: Row[] = []

  async create({ data }: { data: Row }) {
    const row = { id: this.rows.length + 1, ...data }
    this.rows.push(row)
    return { ...row }
  }

  async findFirst({ where }: { where: Row }) {
    const row = this.rows.find((row) => matches(row, where))
    return row ? { ...row } : null
  }

  findUnique(args: { where: Row }) {
    return this.findFirst(args)
  }

  async findMany({ where }: { where: Row }) {
    return this.rows.filter((row) => matches(row, where))
  }

  async update({ where, data }: { where: Row; data: Row }) {
    const row = this.rows.find((row) => matches(row, where))
    return Object.assign(row ?? {}, data)
  }

  async count({ where }: { where: Row }) {
    return this.rows.filter((row) => matches(row, where)).length
  }

  async deleteMany({ where }: { where: Row }) {
    const count = this.rows.length
    this.rows = this.rows.filter((row) => !matches(row, where))
    return { count: count - this.rows.length }
  }
}

const createDb = () => ({
  user: new Table(),
  userSession: new Table(),
  userCredential: new Table(),
  emailLink: new Table(),
})

type Db = ReturnType<typeof createDb>
type Options = DbAuthHandlerOptions<Row, Row, Db>

let db: Db
let options: Options
// The emails that the app has sent
let emails: { email: string; token: string | undefined }[]
let emailLink: Extract<Options['emailLink'], { expires: number }>
let signup: Extract<Options['signup'], { handler: unknown }>

beforeEach(() => {
  db = createDb()
  isDbCaseSensitive = false
  emails = []

  emailLink = {
    handler: vi.fn(async (email) => {
      emails.push(email)
    }),
    expires: 60 * 15,
  }

  signup = {
    handler: vi.fn(({ username, hashedPassword, salt, userAttributes }) =>
      db.user.create({
        data: {
          email: username,
          hashedPassword,
          salt,
          name: userAttributes?.name,
        },
      }),
    ),
    passwordValidation: async (password) => {
      if (password.length < 15) {
        throw new PasswordValidationError('Too short')
      }

      return true
    },
  }

  options = {
    db,
    authModelAccessor: 'user',
    emailLinkModelAccessor: 'emailLink',
    credentialModelAccessor: 'userCredential',
    authFields: {
      id: 'id',
      username: 'email',
      hashedPassword: 'hashedPassword',
      salt: 'salt',
      resetToken: 'resetToken',
      resetTokenExpiresAt: 'resetTokenExpiresAt',
      challenge: 'webAuthnChallenge',
      userHandle: 'webAuthnUserHandle',
    },
    cookie: { name: 'session' },
    sessions: createSessions({
      db,
      cookieName: 'session',
      modelAccessor: 'userSession',
    }),
    emailLink,
    login: { handler: vi.fn((user) => user), expires: 3600 },
    signup,
    forgotPassword: { enabled: false },
    resetPassword: { enabled: false },
    changePassword: { enabled: false },
    passkeys: {
      enabled: true,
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
  }
})

afterEach(() => {
  vi.useRealTimers()
})

/** Sends a POST request with a body, or a GET request for the method */
async function send(bodyOrMethod: Row | string, cookie = '') {
  const isGet = typeof bodyOrMethod === 'string'
  const query = isGet ? `?method=${bodyOrMethod}` : ''
  const request = new Request(`http://localhost:8910/auth${query}`, {
    method: isGet ? 'GET' : 'POST',
    headers: {
      host: 'localhost:8910',
      origin: 'http://localhost:8910',
      'content-type': 'application/json',
      cookie,
    },
    body: isGet ? undefined : JSON.stringify(bodyOrMethod),
  })
  // The handler doesn't use the context
  const response = await new DbAuthHandler(
    request,
    {} as ConstructorParameters<typeof DbAuthHandler>[1],
    options,
  ).invoke()
  const headers = new Map(Object.entries(response.headers ?? {}))
  const setCookies = [headers.get('set-cookie') ?? []].flat()

  return {
    statusCode: response.statusCode,
    body: response.body ? JSON.parse(response.body) : undefined,
    cookie: setCookies.map((setCookie) => setCookie.split(';')[0]).join('; '),
  }
}

/** Asks for a link, and returns the token that's sent in the email */
async function getLink(email: string) {
  await send({ method: 'sendEmailLink', email })
  return emails.at(-1)?.token
}

const addUser = (data: Row = {}) => {
  return db.user.create({
    data: { email: 'ada@example.com', hashedPassword: '', ...data },
  })
}

const useLink = (emailLinkToken: unknown, attributes: Row = {}) => {
  return send({ method: 'emailLinkLogin', emailLinkToken, ...attributes })
}

const requestWith = (cookie: string) => {
  return new Request('http://localhost:8910', { headers: { cookie } })
}

const loggedOut = expect.not.stringContaining('session=')

describe('sendEmailLink', () => {
  it('gives the same response with and without an account', async () => {
    await addUser()

    const existing = await send({
      method: 'sendEmailLink',
      email: 'ada@example.com',
    })
    const missing = await send({
      method: 'sendEmailLink',
      email: 'bob@example.com',
    })

    expect(existing).toEqual({ statusCode: 200, body: {}, cookie: '' })
    expect(missing).toEqual(existing)
    expect(emails).toEqual([
      { email: 'ada@example.com', token: expect.any(String) },
      { email: 'bob@example.com', token: expect.any(String) },
    ])
  })

  it('only saves a hash of the token', async () => {
    const token = await getLink('ada@example.com')

    expect(db.emailLink.rows).toEqual([
      {
        id: expect.any(Number),
        tokenHash: hashToken(token ?? ''),
        email: 'ada@example.com',
        expiresAt: expect.any(Date),
      },
    ])
  })

  it('does not give the app a token that nobody can use', async () => {
    options.signup = { enabled: false }
    await addUser()

    expect(await getLink('ada@example.com')).toEqual(expect.any(String))

    const response = await send({
      method: 'sendEmailLink',
      email: 'bob@example.com',
    })

    expect(response).toEqual({ statusCode: 200, body: {}, cookie: '' })
    expect(emails.at(-1)).toEqual({
      email: 'bob@example.com',
      token: undefined,
    })
  })

  it.each([
    undefined,
    '',
    'ada',
    'ada@',
    '@example.com',
    'ada@example.com,bob@example.com',
    'ada@example.com;bob@example.com',
    'Ada <ada@example.com>',
    'ada @example.com',
    'ada@example.com\nBcc: bob@example.com',
    'ada\u0000@example.com',
    'ada\u200b@example.com',
    'ada@bob@example.com',
    `${'a'.repeat(250)}@example.com`,
    ['ada@example.com'],
    { contains: '@' },
  ])('does not send anything to %j', async (email) => {
    const { statusCode, body } = await send({ method: 'sendEmailLink', email })

    expect(statusCode).toBe(400)
    expect(body).toEqual({
      error: 'Enter a valid email address',
      errorCode: 'failed',
    })
    expect(emails).toEqual([])
    expect(db.emailLink.rows).toEqual([])
  })

  it('lets the app stop it', async () => {
    emailLink.beforeSend = ({ email }) => {
      throw new Error(`Too many attempts for ${email}`)
    }

    const { statusCode, body } = await send({
      method: 'sendEmailLink',
      email: 'ada@example.com',
    })

    expect(statusCode).toBe(400)
    expect(body.error).toBe('Too many attempts for ada@example.com')
    expect(emails).toEqual([])
    expect(db.emailLink.rows).toEqual([])
  })

  it('allows three unused links for each address', async () => {
    const tokens = [
      await getLink('ada@example.com'),
      await getLink('ada@example.com'),
      await getLink('ada@example.com'),
    ]
    const { statusCode, body } = await send({
      method: 'sendEmailLink',
      email: 'ada@example.com',
    })

    expect(statusCode).toBe(400)
    expect(body.errorCode).toBe('too_many_email_links')
    expect(emails).toHaveLength(3)

    await getLink('bob@example.com')
    expect(emails).toHaveLength(4)

    // The links that were sent still work
    expect((await useLink(tokens[0])).statusCode).toBe(201)

    // Using one makes it possible to get new ones
    await getLink('ada@example.com')
    expect(emails).toHaveLength(5)
  })

  it('never sends more than three links, also when asked at the same time', async () => {
    await Promise.all(
      Array.from({ length: 10 }, () =>
        send({ method: 'sendEmailLink', email: 'ada@example.com' }),
      ),
    )

    expect(emails.length).toBeLessThanOrEqual(3)
    expect(db.emailLink.rows.length).toBeLessThanOrEqual(3)
  })

  it('does not count links that have expired, and removes them after a day', async () => {
    vi.useFakeTimers()

    for (let i = 0; i < 3; i++) {
      await getLink('ada@example.com')
    }

    vi.advanceTimersByTime(emailLink.expires * 1000)
    await getLink('ada@example.com')
    expect(emails).toHaveLength(4)
    expect(db.emailLink.rows).toHaveLength(4)

    vi.advanceTimersByTime(24 * 60 * 60 * 1000)
    await getLink('bob@example.com')
    expect(db.emailLink.rows).toHaveLength(2)
  })

  it('tells the user when the email could not be sent', async () => {
    emailLink.handler = () => {
      throw new Error('Could not send the email')
    }

    for (let i = 0; i < 4; i++) {
      const { statusCode, body } = await send({
        method: 'sendEmailLink',
        email: 'ada@example.com',
      })

      expect(statusCode).toBe(400)
      expect(body.error).toBe('Could not send the email')
    }

    expect(db.emailLink.rows).toEqual([])
  })
})

describe('validateEmailLink', () => {
  const validate = (emailLinkToken: unknown) => {
    return send({ method: 'validateEmailLink', emailLinkToken })
  }

  it('tells who the link is for, without using it up', async () => {
    await addUser()
    const ada = await getLink('ada@example.com')
    const bob = await getLink('bob@example.com')

    for (let i = 0; i < 2; i++) {
      expect(await validate(ada)).toEqual({
        statusCode: 200,
        body: { email: 'ada@example.com', isNewUser: false },
        cookie: '',
      })
      expect((await validate(bob)).body).toEqual({
        email: 'bob@example.com',
        isNewUser: true,
      })
    }
  })

  it.each([undefined, null, '', 'wrong', 1, ['a'], { not: 'a' }])(
    'does not accept %j',
    async (token) => {
      await getLink('ada@example.com')

      expect((await validate(token)).body.errorCode).toBe('email_link_invalid')
      expect((await useLink(token)).body.errorCode).toBe('email_link_invalid')
    },
  )

  it('does not accept a link that has expired', async () => {
    vi.useFakeTimers()
    const token = await getLink('ada@example.com')
    vi.advanceTimersByTime(emailLink.expires * 1000)

    expect((await validate(token)).body.errorCode).toBe('email_link_expired')
    expect((await useLink(token)).body.errorCode).toBe('email_link_expired')
    expect(signup.handler).not.toHaveBeenCalled()
  })
})

describe('emailLinkLogin', () => {
  it('logs in a user who has an account', async () => {
    const user = await addUser()
    const response = await useLink(await getLink('ada@example.com'))

    expect(response.statusCode).toBe(200)
    expect(response.body).toEqual({ id: user.id, email: 'ada@example.com' })
    expect(response.cookie).toContain('session=')
    expect(db.userSession.rows).toMatchObject([{ userId: user.id }])
    expect(options.login.handler).toHaveBeenCalledExactlyOnceWith(user, {
      emailConfirmed: true,
    })
    expect(signup.handler).not.toHaveBeenCalled()
  })

  it('creates a user without a password', async () => {
    const response = await useLink(await getLink('ada@example.com'), {
      name: 'Ada',
      // Only the link decides who the user is
      username: 'bob@example.com',
    })

    expect(response.statusCode).toBe(201)
    expect(response.body.email).toBe('ada@example.com')
    expect(response.cookie).toContain('session=')
    expect(signup.handler).toHaveBeenCalledExactlyOnceWith({
      username: 'ada@example.com',
      hashedPassword: '',
      salt: expect.any(String),
      userAttributes: { name: 'Ada' },
      emailConfirmed: true,
    })
    expect(options.login.handler).not.toHaveBeenCalled()
  })

  it('creates a user with a password', async () => {
    const password = 'correct horse battery staple'
    await useLink(await getLink('ada@example.com'), { password })

    const { hashedPassword, salt } = db.user.rows[0]
    expect(await hashPassword(password, { salt })).toEqual([
      hashedPassword,
      salt,
    ])
    expect(signup.handler).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ userAttributes: {} }),
    )
  })

  it.each(['short', '', null, 1])(
    'can be tried again when the password is %j',
    async (password) => {
      const token = await getLink('ada@example.com')

      const response = await useLink(token, { password })
      expect(response.statusCode).toBe(400)
      expect(response.cookie).toEqual(loggedOut)
      expect(db.user.rows).toEqual([])

      const retry = await useLink(token, { password: 'long enough password' })
      expect(retry.statusCode).toBe(201)
    },
  )

  it('only works once', async () => {
    const token = await getLink('ada@example.com')

    expect((await useLink(token)).statusCode).toBe(201)
    expect(await useLink(token)).toEqual({
      statusCode: 400,
      body: { error: expect.any(String), errorCode: 'email_link_invalid' },
      cookie: '',
    })
  })

  it.each([true, false])(
    'only works for one of two simultaneous requests (existing user: %s)',
    async (isExistingUser) => {
      if (isExistingUser) {
        await addUser()
      }

      const token = await getLink('ada@example.com')
      const responses = await Promise.all([useLink(token), useLink(token)])

      expect(
        responses.filter(({ cookie }) => cookie.includes('session=')),
      ).toHaveLength(1)
      expect(db.user.rows).toHaveLength(1)
      expect(db.userSession.rows).toHaveLength(1)
    },
  )

  it("ends the user's other links, but not other users'", async () => {
    const first = await getLink('ada@example.com')
    const second = await getLink('ada@example.com')
    const bob = await getLink('bob@example.com')

    await useLink(second)

    expect((await useLink(first)).body.errorCode).toBe('email_link_invalid')
    expect((await useLink(bob)).statusCode).toBe(201)
  })

  it('keeps out users that `login.handler()` does not accept', async () => {
    await addUser()
    options.login.handler = () => {
      throw new Error('You are banned')
    }
    const token = await getLink('ada@example.com')

    const response = await useLink(token)
    expect(response.body).toEqual({
      error: 'You are banned',
      errorCode: 'login_rejected',
    })
    expect(response.cookie).toEqual(loggedOut)

    // The link is used up
    expect((await useLink(token)).body.errorCode).toBe('email_link_invalid')
  })

  it('returns a message from `signup.handler()` without logging in', async () => {
    signup.handler = () => 'We will let you know when you can log in'

    expect(await useLink(await getLink('ada@example.com'))).toEqual({
      statusCode: 201,
      body: { message: 'We will let you know when you can log in' },
      cookie: '',
    })
  })

  it('does not create a user when signup is turned off', async () => {
    const token = await getLink('ada@example.com')
    options.signup = { enabled: false }

    const response = await useLink(token)
    expect(response.body.errorCode).toBe('flow_not_enabled')
    expect(response.cookie).toEqual(loggedOut)
  })

  it('finds the user when only the case of A-Z is different', async () => {
    const user = await addUser({ email: 'Ada@Example.com' })
    const response = await useLink(await getLink('ada@example.com'))

    expect(response.body.id).toBe(user.id)
  })

  it('gives one account to all ways to type the address, also when the database is case-sensitive', async () => {
    isDbCaseSensitive = true

    const { body } = await useLink(await getLink('Ada@Example.com'))
    expect(db.user.rows).toMatchObject([{ email: 'ada@example.com' }])

    const sameCase = await useLink(await getLink('ada@example.com'))
    const otherCase = await useLink(await getLink('ADA@example.com'))
    expect(sameCase.body.id).toBe(body.id)
    expect(otherCase.body.id).toBe(body.id)

    expect(db.user.rows).toHaveLength(1)
  })

  it('counts the links for all ways to type the address together', async () => {
    isDbCaseSensitive = true

    for (const email of [
      'ada@example.com',
      'Ada@example.com',
      'ADA@example.com',
      'adA@example.com',
    ]) {
      await send({ method: 'sendEmailLink', email })
    }

    expect(emails).toHaveLength(3)
  })

  it('does not log in to an account that only matches in the database', async () => {
    await addUser({ email: 'andre@example.com' })
    const token = await getLink('andré@example.com')

    // The test database thinks it's the same address
    expect(
      await db.user.findFirst({ where: { email: 'andré@example.com' } }),
    ).toMatchObject({ email: 'andre@example.com' })

    const response = await useLink(token)
    expect(response.statusCode).toBe(400)
    expect(response.cookie).toEqual(loggedOut)
    expect(options.login.handler).not.toHaveBeenCalled()
    expect(db.user.rows).toHaveLength(1)
  })

  it('lets the user try again when signup.handler() throws an error', async () => {
    const createUser = signup.handler
    signup.handler = (user) => {
      if (user.userAttributes?.name === 'taken') {
        throw new Error('That name is taken')
      }

      return createUser(user)
    }

    const token = await getLink('ada@example.com')

    const rejected = await useLink(token, { name: 'taken' })
    expect(rejected.body.error).toBe('That name is taken')
    expect(rejected.cookie).toEqual(loggedOut)
    expect(db.user.rows).toHaveLength(0)

    expect((await useLink(token, { name: 'Ada' })).statusCode).toBe(201)
    expect(db.emailLink.rows).toHaveLength(0)
  })

  it('works when passwords are turned off', async () => {
    options.passwords = { enabled: false }
    const token = await getLink('ada@example.com')

    const withPassword = await useLink(token, {
      password: 'long enough password',
    })
    expect(withPassword.body.errorCode).toBe('flow_not_enabled')

    expect((await useLink(token)).statusCode).toBe(201)
  })
})

describe('emailLink.findUser', () => {
  beforeEach(async () => {
    const user = await addUser({ backupEmail: 'ada@backup.example' })

    // Finds `adá@backup.example` too, like MySQL does by default
    emailLink.findUser = vi.fn(async ({ email }) => {
      return collate(email) === collate(user.backupEmail)
        ? { user, email: user.backupEmail }
        : null
    })
  })

  it('logs in the user that the address belongs to', async () => {
    options.login.secondFactor = { isRequired: () => true, verify: () => true }

    const token = await getLink('Ada@Backup.example')
    expect(emails).toEqual([{ email: 'ada@backup.example', token }])

    const pending = await useLink(token)
    const { body, cookie } = await send(
      { method: 'secondFactorLogin', secondFactorCode: '123456' },
      pending.cookie,
    )
    expect(body).toMatchObject({ email: 'ada@example.com' })
    expect(isIdentityConfirmed(requestWith(cookie), 'session')).toBe(true)
    // The link wasn't sent to the address in `authFields.username`
    expect(options.login.handler).toHaveBeenCalledWith(expect.anything(), {
      emailConfirmed: false,
    })
  })

  it('is not used for usernames, or for addresses that only look the same', async () => {
    await getLink('ada@example.com')
    expect(emailLink.findUser).not.toHaveBeenCalled()

    const token = await getLink('adá@backup.example')
    const { body } = await send({
      method: 'validateEmailLink',
      emailLinkToken: token,
    })
    expect(body).toEqual({ email: 'adá@backup.example', isNewUser: true })
  })

  it('has to find the user when the link is used too', async () => {
    const token = await getLink('ada@backup.example')
    emailLink.findUser = () => null
    signup.enabled = false

    expect((await useLink(token)).cookie).toEqual(loggedOut)
  })
})

describe('confirming who the user is', () => {
  it.each([true, false])(
    'is done by using a link (existing user: %s)',
    async (isExistingUser) => {
      if (isExistingUser) {
        await addUser()
      }

      const { cookie } = await useLink(await getLink('ada@example.com'))

      expect(isIdentityConfirmed(requestWith(cookie), 'session')).toBe(true)
    },
  )

  it('is done when the user has entered the code for a two-factor login', async () => {
    await addUser()
    options.login.secondFactor = {
      isRequired: ({ loginMethod }) => loginMethod === 'emailLink',
      verify: ({ code }) => code === '123456',
    }

    await getLink('ada@example.com')
    const pending = await useLink(await getLink('ada@example.com'))
    expect(pending.body.errorCode).toBe('second_factor_required')
    expect(pending.cookie).toEqual(loggedOut)
    expect(db.emailLink.rows).toEqual([])

    const { cookie } = await send(
      { method: 'secondFactorLogin', secondFactorCode: '123456' },
      pending.cookie,
    )
    expect(isIdentityConfirmed(requestWith(cookie), 'session')).toBe(true)
    expect(options.login.handler).toHaveBeenCalledWith(expect.anything(), {
      emailConfirmed: true,
    })
  })

  it('is only for the new session', async () => {
    await addUser()
    const first = await useLink(await getLink('ada@example.com'))
    const second = await useLink(await getLink('ada@example.com'))

    const firstSession = first.cookie.match(/session=[^;]+/)?.[0]
    const secondConfirmation = second.cookie.match(
      /identity-confirmation=[^;]+/,
    )?.[0]

    expect(
      isIdentityConfirmed(
        requestWith(`${firstSession}; ${secondConfirmation}`),
        'session',
      ),
    ).toBe(false)
  })

  it('lets a new user add a passkey, but only once', async () => {
    const login = await useLink(await getLink('ada@example.com'))
    const getOptions = (cookie: string) => {
      return send('passkeyRegOptions', cookie)
    }

    const first = await getOptions(login.cookie)
    expect(first.statusCode).toBe(200)
    expect(first.body.user.name).toBe('ada@example.com')

    // The response removes the confirmation from the browser
    expect(first.cookie).toBe('identity-confirmation=')
    const second = await getOptions(
      login.cookie.replace(/identity-confirmation=[^;]+/, first.cookie),
    )
    expect(second.body.errorCode).toBe('confirmation_required')
  })

  it('lets users delete their last passkey, because they can log in with a link', async () => {
    const user = await addUser()
    await db.userCredential.create({ data: { id: 'key', userId: user.id } })
    const { cookie } = await useLink(await getLink('ada@example.com'))

    const response = await send(
      { method: 'passkeyDeleteCredential', id: 'key' },
      cookie,
    )

    expect(response.statusCode).toBe(200)
    expect(db.userCredential.rows).toEqual([])
  })

  it('keeps the last passkey of users who can not get a link', async () => {
    const user = await addUser()
    await db.userCredential.create({ data: { id: 'key', userId: user.id } })
    const { cookie } = await useLink(await getLink('ada@example.com'))
    db.user.rows[0].email = 'ada'

    const response = await send(
      { method: 'passkeyDeleteCredential', id: 'key' },
      cookie,
    )

    expect(response.body.errorCode).toBe('cannot_delete_last_passkey')
    expect(db.userCredential.rows).toHaveLength(1)
  })
})

describe('signing up without a link', () => {
  const signUp = () => {
    return send({
      method: 'signup',
      username: 'ada@example.com',
      password: 'long enough password',
    })
  }
  const startPasskeySignup = () => {
    return send({
      method: 'passkeySignupOptions',
      username: 'ada@example.com',
    })
  }

  it('gives the same error whether or not the username is taken', async () => {
    const free = await signUp()
    const freePasskey = await startPasskeySignup()
    await addUser()

    expect(free.statusCode).toBe(400)
    expect(free.body).toEqual({
      error: expect.stringContaining('signup.allowUnconfirmedEmail'),
      errorCode: 'flow_not_enabled',
    })
    expect(freePasskey.body).toEqual(free.body)
    expect((await send({ method: 'passkeySignup' })).body).toEqual(free.body)
    expect(await signUp()).toEqual(free)
    expect(await startPasskeySignup()).toEqual(freePasskey)
    expect(signup.handler).not.toHaveBeenCalled()
  })

  it('can be allowed', async () => {
    signup.allowUnconfirmedEmail = true

    expect((await startPasskeySignup()).statusCode).toBe(200)
    expect((await signUp()).statusCode).toBe(201)
    expect(signup.handler).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ emailConfirmed: false }),
    )
  })

  it.each([undefined, { enabled: false } as const])(
    'works when email links are off (%j)',
    async (value) => {
      options.emailLink = value

      expect((await signUp()).statusCode).toBe(201)
    },
  )
})

describe('options', () => {
  it.each([undefined, { enabled: false } as const])(
    'refuses all email link methods when they are off (%j)',
    async (value) => {
      const token = await getLink('ada@example.com')
      options.emailLink = value

      for (const response of [
        await send({ method: 'sendEmailLink', email: 'ada@example.com' }),
        await send({ method: 'validateEmailLink', emailLinkToken: token }),
        await useLink(token),
      ]) {
        expect(response.statusCode).toBe(400)
        expect(response.body.errorCode).toBe('flow_not_enabled')
      }
    },
  )

  it('explains what is missing', async () => {
    const email = { method: 'sendEmailLink', email: 'ada@example.com' }
    const error = /emailLinkModelAccessor/

    options.emailLinkModelAccessor = undefined
    await expect(send(email)).rejects.toThrow(error)

    // What it looks like before the model has been added
    options.emailLinkModelAccessor = 'emailLinks' as 'emailLink'
    await expect(send(email)).rejects.toThrow(error)

    options.emailLinkModelAccessor = 'emailLink'
    options.emailLink = { ...emailLink, expires: 0 }
    await expect(send(email)).rejects.toThrow(error)
  })

  it('tells `login.handler()` that a password login does not confirm the address', async () => {
    const password = 'long enough password'
    const [hashedPassword, salt] = await hashPassword(password)
    const user = await addUser({ hashedPassword, salt })

    await send({ method: 'login', username: 'ada@example.com', password })

    expect(options.login.handler).toHaveBeenCalledExactlyOnceWith(user, {
      emailConfirmed: false,
    })
  })
})

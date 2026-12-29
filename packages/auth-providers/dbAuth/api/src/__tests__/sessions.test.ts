import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AuthMethodNames, DbAuthHandlerOptions } from '../DbAuthHandler.js'
import { DbAuthHandler } from '../DbAuthHandler.js'
import { createAuthDecoder } from '../decoder.js'
import {
  createExpiresAtDate,
  createLoginResponse,
  createSessionCookieString,
} from '../session.js'
import { createSessions } from '../sessions.js'
import {
  dbAuthSession,
  decryptSession,
  hashPassword,
  hashToken,
} from '../shared.js'

vi.hoisted(() => {
  process.env.SESSION_SECRET = 'nREjs1HPS7cFia6tQHK70EWGtfhOgbqJQKsHQz3S'
})

type Row = Record<string, any>

// Supports the parts of Prisma's filters that dbAuth uses. Like in Prisma, a
// filter that's `undefined` matches everything
function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, filter]) => {
    if (key === 'OR') {
      return filter.some((or: Row) => matches(row, or))
    }

    if (filter === undefined) {
      return true
    }

    if (typeof filter === 'object' && filter !== null) {
      return Object.entries(filter).every(([operator, value]: [string, any]) =>
        operator === 'gt'
          ? row[key] > value
          : operator === 'lte'
            ? row[key] <= value
            : row[key] !== value,
      )
    }

    return row[key] === filter
  })
}

class Table {
  rows: Row[] = []

  async create({ data }: { data: Row }) {
    const row = { createdAt: new Date(), ...data }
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
    return this.rows
      .filter((row) => matches(row, where))
      .sort((a, b) => b.createdAt - a.createdAt)
  }

  async update({ where, data }: { where: Row; data: Row }) {
    await this.updateMany({ where, data })
    return this.findFirst({ where })
  }

  async updateMany({ where, data }: { where: Row; data: Row }) {
    const rows = this.rows.filter((row) => matches(row, where))
    rows.forEach((row) => Object.assign(row, data))
    return { count: rows.length }
  }

  async deleteMany({ where }: { where: Row }) {
    const count = this.rows.length
    this.rows = this.rows.filter((row) => !matches(row, where))
    return { count: count - this.rows.length }
  }
}

let db: { user: Table; userSession: Table }
let sessions: ReturnType<typeof createSessions>

beforeEach(() => {
  db = { user: new Table(), userSession: new Table() }
  sessions = createSessions({
    db,
    cookieName: 'session',
    modelAccessor: 'userSession',
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

function getSessionCookie(setCookies: string[]) {
  return setCookies.find((cookie) => cookie.startsWith('session='))
}

const requestWith = (cookie?: string, headers = {}) => {
  return new Request('http://localhost:8911/auth', {
    headers: { ...(cookie && { cookie }), ...headers },
  })
}

// Logs a user in, and returns the request that their browser then sends
async function logIn(userId: string, request?: Request) {
  const [, headers] = await createLoginResponse(
    { id: userId, email: `${userId}@example.com` },
    { expiresAt: createExpiresAtDate(3600), sessions, request },
  )

  return requestWith(getSessionCookie(headers.getSetCookie())?.split(';')[0])
}

describe('createSessions', () => {
  it('saves the session and the browser', async () => {
    await logIn('ada', requestWith(undefined, { 'user-agent': 'Firefox' }))

    expect(db.userSession.rows).toEqual([
      {
        id: expect.any(String),
        userId: 'ada',
        userAgent: 'Firefox',
        createdAt: expect.any(Date),
        expiresAt: expect.any(Date),
      },
    ])
  })

  it('shortens the user agent to what fits in the column', async () => {
    const userAgent = 'x'.repeat(500)
    await logIn('ada', requestWith(undefined, { 'user-agent': userAgent }))

    expect(db.userSession.rows[0].userAgent).toHaveLength(191)
  })

  it('reads what the cookie holds', async () => {
    const request = await logIn('ada')

    expect(await sessions.read(request)).toEqual({
      id: 'ada',
      email: 'ada@example.com',
    })
    expect(await sessions.current(request)).toMatchObject({ userId: 'ada' })
  })

  it('works with Lambda events', async () => {
    const request = await logIn('ada')
    const event = { headers: { Cookie: request.headers.get('cookie') } }

    expect(await sessions.read(event)).toMatchObject({ id: 'ada' })
  })

  it.each([undefined, null, {}, 'cookie', requestWith()])(
    'finds no session in %s',
    async (request) => {
      expect(await sessions.read(request)).toBeNull()
      expect(await sessions.current(request)).toBeNull()
      await expect(sessions.endCurrent(request)).resolves.toBeUndefined()
      await expect(sessions.endOthers(request)).rejects.toThrow()
    },
  )

  it('does not accept a session that has expired', async () => {
    const request = await logIn('ada')
    db.userSession.rows[0].expiresAt = new Date(Date.now() - 1)

    expect(await sessions.read(request)).toBeNull()
    expect(await sessions.list('ada')).toEqual([])
  })

  it('does not accept a cookie without a session id, and explains why', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const cookie = createSessionCookieString({
      data: { id: 'ada' },
      csrfToken: 'csrf',
      expiresAt: createExpiresAtDate(3600),
    }).split(';')[0]

    expect(await sessions.read(requestWith(cookie))).toBeNull()
    expect(await sessions.read(requestWith(cookie))).toBeNull()
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('pass `sessions` to `DbAuthHandler`'),
    )
  })

  it('ends one session', async () => {
    const phone = await logIn('ada')
    const laptop = await logIn('ada')
    const session = await sessions.current(phone)

    expect(await sessions.end({ id: session!.id, userId: 'ada' })).toBe(true)
    expect(await sessions.read(phone)).toBeNull()
    expect(await sessions.read(laptop)).toMatchObject({ id: 'ada' })
  })

  it("does not end another user's session", async () => {
    const request = await logIn('ada')
    const session = await sessions.current(request)

    expect(await sessions.end({ id: session!.id, userId: 'eve' })).toBe(false)
    expect(await sessions.read(request)).toMatchObject({ id: 'ada' })
  })

  it('ends all other sessions', async () => {
    const phone = await logIn('ada')
    const laptop = await logIn('ada')
    const bob = await logIn('bob')

    expect(await sessions.endOthers(phone)).toBe(1)
    expect(await sessions.read(phone)).toMatchObject({ id: 'ada' })
    expect(await sessions.read(laptop)).toBeNull()
    expect(await sessions.read(bob)).toMatchObject({ id: 'bob' })
  })

  it('ends all sessions of a user', async () => {
    const phone = await logIn('ada')
    const bob = await logIn('bob')
    await logIn('ada')

    expect(await sessions.endAll('ada')).toBe(2)
    expect(await sessions.read(phone)).toBeNull()
    expect(await sessions.read(bob)).toMatchObject({ id: 'bob' })
  })

  it.each([undefined, null, { not: '' }])(
    'throws when the user id is %s',
    async (userId: any) => {
      await logIn('ada')
      const { id } = db.userSession.rows[0]

      await expect(sessions.endAll(userId)).rejects.toThrow('`userId` is')
      await expect(sessions.list(userId)).rejects.toThrow('`userId` is')
      await expect(sessions.end({ id, userId })).rejects.toThrow('`userId` is')
      expect(db.userSession.rows).toHaveLength(1)
    },
  )

  it('replaces the session in the browser, and removes expired ones', async () => {
    const expired = await logIn('ada')
    const other = await logIn('ada')
    const replaced = await logIn('bob')
    db.userSession.rows[0].expiresAt = new Date(Date.now() - 1)

    const current = await logIn('ada', replaced)

    expect(await sessions.read(expired)).toBeNull()
    expect(await sessions.read(replaced)).toBeNull()
    expect(await sessions.read(other)).toMatchObject({ id: 'ada' })
    expect(await sessions.read(current)).toMatchObject({ id: 'ada' })
    expect(db.userSession.rows).toHaveLength(2)
  })

  it('tells how to add the model when it is missing', async () => {
    const withoutModel = createSessions<Record<string, unknown>>({
      db: {},
      cookieName: 'session',
      modelAccessor: 'userSession',
    })

    await expect(withoutModel.list('ada')).rejects.toThrow('schema.prisma')
  })
})

describe('reading a session without looking it up', () => {
  it('throws in dbAuthSession', async () => {
    const request = await logIn('ada')

    expect(() => dbAuthSession(request, 'session')).toThrow(
      'await sessions.read(request)',
    )
  })

  it('throws in a decoder that was not given `sessions`', async () => {
    const request = await logIn('ada')
    const decoder = createAuthDecoder('session')

    await expect(decoder('', 'dbAuth', { event: request })).rejects.toThrow(
      'createAuthDecoder(cookieName, { sessions })',
    )
  })
})

describe('createAuthDecoder', () => {
  it('returns the session, and `false` when it has ended', async () => {
    const decoder = createAuthDecoder('session', { sessions })
    const request = await logIn('ada')

    expect(await decoder('', 'dbAuth', { event: request })).toMatchObject({
      id: 'ada',
    })

    await sessions.endAll('ada')

    expect(await decoder('', 'dbAuth', { event: request })).toBe(false)
  })

  it('returns `null` for other auth providers', async () => {
    const decoder = createAuthDecoder('session', { sessions })

    expect(await decoder('', 'clerk', { event: requestWith() })).toBeNull()
  })
})

describe('the session cookie', () => {
  it('can hold data with a semicolon', () => {
    const data = { id: 'ada', name: 'Ada; Countess; {"a":1}' }
    const cookie = createSessionCookieString({
      data,
      csrfToken: 'csrf',
      sessionId: 'session-id',
      expiresAt: createExpiresAtDate(3600),
    })
    const value = cookie.split(';')[0].replace('session=', '')

    expect(decryptSession(value)).toEqual([data, 'csrf', 'session-id'])
  })
})

describe('DbAuthHandler with sessions', () => {
  const password = 'correct horse battery'

  beforeEach(async () => {
    const [hashedPassword, salt] = await hashPassword(password)
    db.user.rows.push({
      id: 'ada',
      email: 'ada@example.com',
      hashedPassword,
      salt,
      resetToken: hashToken('reset-me'),
      resetTokenExpiresAt: new Date(Date.now() + 60_000),
    })
  })

  // Sends a request, and returns the response together with the request that the
  // browser sends next
  async function send(
    method: AuthMethodNames,
    from: Request,
    params: Record<string, unknown> = {},
    options: Partial<DbAuthHandlerOptions<any, any, any>> = {},
  ) {
    const verb = DbAuthHandler.VERBS[method]
    const request = new Request(
      `http://localhost:8911/auth${verb === 'GET' ? `?method=${method}` : ''}`,
      {
        method: verb,
        headers: from.headers,
        body:
          verb === 'POST' ? JSON.stringify({ method, ...params }) : undefined,
      },
    )
    const handler = new DbAuthHandler<any, any, any>(request, {} as any, {
      db,
      authModelAccessor: 'user',
      authFields: {
        id: 'id',
        username: 'email',
        hashedPassword: 'hashedPassword',
        salt: 'salt',
        resetToken: 'resetToken',
        resetTokenExpiresAt: 'resetTokenExpiresAt',
      },
      sessions,
      login: { handler: (user) => user, expires: 3600 },
      signup: {
        handler: ({ username, hashedPassword, salt }) =>
          db.user.create({
            data: { id: username, email: username, hashedPassword, salt },
          }),
      },
      forgotPassword: { handler: () => ({}), expires: 3600 },
      resetPassword: { handler: () => true, allowReusedPassword: true },
      changePassword: { handler: () => true },
      ...options,
    })
    const response = await handler.invoke()
    const cookies = [response.headers['set-cookie'] ?? []].flat()
    const cookie = getSessionCookie(cookies)?.split(';')[0]

    return {
      ...response,
      // `getToken` returns the user's id as plain text
      body:
        method !== 'getToken' && response.body
          ? JSON.parse(response.body)
          : response.body,
      next: cookie === undefined ? from : requestWith(cookie),
      cookie,
    }
  }

  const credentials = { username: 'ada@example.com', password }

  it('saves the session when the user logs in', async () => {
    const { next } = await send('login', requestWith(), credentials)

    expect(await sessions.current(next)).toMatchObject({ userId: 'ada' })
    expect((await send('getToken', next)).body).toBe('ada')
  })

  it('saves the session when the user signs up', async () => {
    const { next } = await send('signup', requestWith(), {
      username: 'bob',
      password,
    })

    expect(await sessions.current(next)).toMatchObject({ userId: 'bob' })
  })

  it('ends the session when the user logs out', async () => {
    const { next } = await send('login', requestWith(), credentials)
    const { cookie } = await send('logout', next)

    expect(cookie).toBe('session=')
    expect(await sessions.read(next)).toBeNull()
  })

  it('logs the user out when their session has ended', async () => {
    const request = await logIn('ada')
    await sessions.endAll('ada')

    const { body, cookie } = await send('getToken', request)

    expect(body).toBe('')
    expect(cookie).toBe('session=')
  })

  it('lets the user log in again when their session has ended', async () => {
    const request = await logIn('ada')
    await sessions.endAll('ada')

    const { next } = await send('login', request, credentials)

    expect(await sessions.read(next)).toMatchObject({ id: 'ada' })
  })

  it('does not let an ended session change the password', async () => {
    const request = await logIn('ada')
    await sessions.endAll('ada')

    const { statusCode, body } = await send('changePassword', request, {
      currentPassword: password,
      newPassword: 'a whole new password',
    })

    expect(statusCode).toBe(400)
    expect(body.errorCode).toBe('not_authenticated')
  })

  it('ends other sessions when the password changes', async () => {
    const other = await logIn('ada')
    const request = await logIn('ada')

    const { next } = await send('changePassword', request, {
      currentPassword: password,
      newPassword: 'a whole new password',
    })

    expect(await sessions.read(other)).toBeNull()
    expect(await sessions.read(request)).toBeNull()
    expect(await sessions.read(next)).toMatchObject({ id: 'ada' })
  })

  it('ends other sessions when this one ends while the password changes', async () => {
    const other = await logIn('ada')
    const request = await logIn('ada')
    const updateMany = db.user.updateMany.bind(db.user)
    vi.spyOn(db.user, 'updateMany').mockImplementation(async (args) => {
      await sessions.endOthers(other)
      return updateMany(args)
    })

    const { next } = await send('changePassword', request, {
      currentPassword: password,
      newPassword: 'a whole new password',
    })

    expect(await sessions.read(other)).toBeNull()
    expect(await sessions.read(next)).toMatchObject({ id: 'ada' })
  })

  it.each([
    ['changes', 'a whole new password', 'invalid_credentials'],
    // Like when another login saves a stronger hash of the password
    ['is hashed again', password, undefined],
  ])(
    'checks the password again when it %s during a login',
    async (_, newPassword, errorCode) => {
      let changedIn = requestWith()
      const [hashedPassword, salt] = await hashPassword(newPassword)
      const { body, next } = await send('login', requestWith(), credentials, {
        login: {
          handler: async (user) => {
            await db.user.updateMany({
              where: { id: 'ada' },
              data: { hashedPassword, salt },
            })
            await sessions.endAll('ada')
            // The browser that changed the password gets a new session
            changedIn = await logIn('ada')

            return user
          },
          expires: 3600,
        },
      })

      expect(body.errorCode).toBe(errorCode)
      expect(db.userSession.rows).toHaveLength(errorCode ? 1 : 2)
      expect(await sessions.read(changedIn)).toMatchObject({ id: 'ada' })
      expect((await sessions.read(next)) === null).toBe(Boolean(errorCode))
    },
  )

  it.each(['changePassword', 'resetPassword'] as const)(
    'does not log the user in after %s when the password changes again',
    async (method) => {
      const request = await logIn('ada')
      const [hashedPassword, salt] = await hashPassword('the latest password')
      const handler = async () => {
        await db.user.updateMany({
          where: { id: 'ada' },
          data: { hashedPassword, salt },
        })
        await sessions.endAll('ada')

        return true
      }

      const { statusCode, body } = await send(
        method,
        request,
        {
          currentPassword: password,
          newPassword: 'a whole new password',
          resetToken: 'reset-me',
          password: 'a whole new password',
        },
        { [method]: { handler } },
      )

      expect(statusCode).toBe(400)
      expect(body.errorCode).toBe('invalid_credentials')
      expect(db.userSession.rows).toEqual([])
    },
  )

  it('deletes the cookie when the session could not be ended', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const request = await logIn('ada')
    const error = new Error('DB unavailable')
    vi.spyOn(db.userSession, 'findUnique').mockRejectedValue(error)
    vi.spyOn(db.userSession, 'deleteMany').mockRejectedValue(error)

    const { statusCode, cookie } = await send('logout', request)

    expect(statusCode).toBe(200)
    expect(cookie).toBe('session=')
    expect(consoleError).toHaveBeenCalled()
  })

  it('ends all sessions when the password changes and the user is logged out', async () => {
    await logIn('ada')
    const request = await logIn('ada')

    const { cookie } = await send(
      'changePassword',
      request,
      { currentPassword: password, newPassword: 'a whole new password' },
      { changePassword: { handler: () => false } },
    )

    expect(cookie).toBe('session=')
    expect(db.userSession.rows).toEqual([])
  })

  it('keeps other sessions when the current password is wrong', async () => {
    const other = await logIn('ada')
    const request = await logIn('ada')

    await send('changePassword', request, {
      currentPassword: 'wrong',
      newPassword: 'a whole new password',
    })

    expect(await sessions.read(other)).toMatchObject({ id: 'ada' })
  })

  it('ends all sessions when the password is reset', async () => {
    const other = await logIn('ada')

    const { next } = await send('resetPassword', requestWith(), {
      resetToken: 'reset-me',
      password: 'a whole new password',
    })

    expect(await sessions.read(other)).toBeNull()
    expect(await sessions.read(next)).toMatchObject({ id: 'ada' })
  })

  it('does not overwrite a password that is reset at the same time', async () => {
    const request = await logIn('ada')
    const [resetHash] = await hashPassword('from the reset', {
      salt: db.user.rows[0].salt,
    })
    const updateMany = db.user.updateMany.bind(db.user)
    vi.spyOn(db.user, 'updateMany').mockImplementation(async (args) => {
      db.user.rows[0].hashedPassword = resetHash
      return updateMany(args)
    })

    const { statusCode, body } = await send('changePassword', request, {
      currentPassword: password,
      newPassword: 'a whole new password',
    })

    expect(statusCode).toBe(400)
    expect(body.errorCode).toBe('invalid_credentials')
    expect(db.user.rows[0].hashedPassword).toBe(resetHash)
  })

  it('makes the user log in again when the app stops using sessions', async () => {
    const request = await logIn('ada')

    const { body, cookie } = await send(
      'getToken',
      request,
      {},
      { sessions: undefined },
    )

    expect(body).toBe('')
    expect(cookie).toBe('session=')
  })

  it('requires an expiration time', async () => {
    await expect(
      send(
        'getToken',
        requestWith(),
        {},
        // @ts-expect-error - JavaScript apps can leave out `expires`
        { login: { handler: (user) => user } },
      ),
    ).rejects.toThrow('expiration time')
  })
})

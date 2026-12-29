import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { DbAuthHandlerOptions } from '../DbAuthHandler.js'
import { DbAuthHandler } from '../DbAuthHandler.js'
import type { SecondFactorOptions } from '../secondFactor.js'
import { hashPassword, hashToken } from '../shared.js'

vi.hoisted(() => {
  process.env.SESSION_SECRET = 'nREjs1HPS7cFia6tQHK70EWGtfhOgbqJQKsHQz3S'
})

const PASSWORD = 'correct horse'

let user: Record<string, any>
let options: DbAuthHandlerOptions
let secondFactor: SecondFactorOptions

beforeEach(async () => {
  vi.useRealTimers()

  const [hashedPassword, salt] = await hashPassword(PASSWORD)
  user = {
    id: 'ada;1',
    email: 'ada@example.com',
    hashedPassword,
    salt,
    resetToken: hashToken('reset'),
    resetTokenExpiresAt: new Date(Date.now() + 60_000),
  }

  const findUser = async ({ where }: { where: Record<string, unknown> }) => {
    const isMatch = Object.entries(where).every(([key, value]) => {
      return user[key] === value
    })
    return isMatch ? { ...user } : null
  }

  secondFactor = {
    isRequired: vi.fn(() => true),
    sendCode: vi.fn(),
    verify: vi.fn(({ code }) => code === '123456'),
  }

  options = {
    db: {
      user: {
        findFirst: findUser,
        findUnique: findUser,
        updateMany: async ({ data }: { data: Record<string, unknown> }) => {
          Object.assign(user, data)
          return { count: 1 }
        },
      },
    },
    authModelAccessor: 'user',
    authFields: {
      id: 'id',
      username: 'email',
      hashedPassword: 'hashedPassword',
      salt: 'salt',
      resetToken: 'resetToken',
      resetTokenExpiresAt: 'resetTokenExpiresAt',
    },
    cookie: { name: 'session' },
    login: { handler: vi.fn((user) => user), expires: 3600, secondFactor },
    signup: { enabled: false },
    forgotPassword: { enabled: false },
    resetPassword: { handler: () => true, allowReusedPassword: true },
    changePassword: { enabled: false },
  }
})

async function send(body: Record<string, unknown>, cookie = '') {
  const isGet = body.method === 'getToken'
  const request = new Request(
    `http://localhost:8910/auth${isGet ? '?method=getToken' : ''}`,
    {
      method: isGet ? 'GET' : 'POST',
      headers: {
        host: 'localhost:8910',
        origin: 'http://localhost:8910',
        'content-type': 'application/json',
        cookie,
      },
      body: isGet ? undefined : JSON.stringify(body),
    },
  )
  // The handler doesn't use the context
  const response = await new DbAuthHandler(
    request,
    {} as ConstructorParameters<typeof DbAuthHandler>[1],
    options,
  ).invoke()
  const headers = new Map(Object.entries(response.headers ?? {}))
  const setCookies = [headers.get('set-cookie') ?? []].flat()

  return {
    body: response.body ? JSON.parse(response.body) : undefined,
    cookie: setCookies.map((setCookie) => setCookie.split(';')[0]).join('; '),
  }
}

const logIn = () => {
  return send({ method: 'login', username: user.email, password: PASSWORD })
}

const enterCode = (secondFactorCode: unknown, cookie: string) => {
  return send({ method: 'secondFactorLogin', secondFactorCode }, cookie)
}

const hasSession = (cookie: string) => /(^|; )session=[^;]/.test(cookie)

describe('login.secondFactor', () => {
  it('logs the user in when they have entered the code', async () => {
    const pending = await logIn()

    expect(pending.body.errorCode).toBe('second_factor_required')
    expect(hasSession(pending.cookie)).toBe(false)
    expect(options.login.handler).not.toHaveBeenCalled()
    expect(secondFactor.sendCode).toHaveBeenCalledOnce()

    for (const code of ['000000', '', undefined, { not: 'a string' }]) {
      const wrong = await enterCode(code, pending.cookie)
      expect(wrong.body.errorCode).toBe('second_factor_invalid')
      expect(hasSession(wrong.cookie)).toBe(false)
    }

    const right = await enterCode('123456', pending.cookie)

    expect(right.body).toEqual({ id: 'ada;1', email: 'ada@example.com' })
    expect(hasSession(right.cookie)).toBe(true)
    expect(right.cookie).toMatch(/pending-login=$/)
    expect(options.login.handler).toHaveBeenCalledOnce()
  })

  it('only lets users in without a code when isRequired() returns false', async () => {
    secondFactor.isRequired = () => false
    expect(hasSession((await logIn()).cookie)).toBe(true)

    // Only possible in JavaScript apps
    secondFactor.isRequired = (() => undefined) as unknown as () => boolean
    expect(hasSession((await logIn()).cookie)).toBe(false)
  })

  it('does not accept the pending login as a session', async () => {
    const { cookie } = await logIn()
    const forged = cookie.replace('pending-login=', 'session=')

    expect((await send({ method: 'getToken' }, forged)).body).not.toBe(1)
    expect((await enterCode('123456', '')).body.errorCode).toBe(
      'second_factor_expired',
    )
  })

  it('has to be finished in time, with the same username and password', async () => {
    const { cookie } = await logIn()

    for (const field of ['email', 'hashedPassword']) {
      const value = user[field]
      user[field] = 'changed'
      expect((await enterCode('123456', cookie)).body.errorCode).toBe(
        'second_factor_expired',
      )
      user[field] = value
    }

    vi.useFakeTimers({ now: Date.now() + 5 * 60 * 1000, toFake: ['Date'] })
    expect((await enterCode('123456', cookie)).body.errorCode).toBe(
      'second_factor_expired',
    )
    expect(secondFactor.verify).not.toHaveBeenCalled()
  })

  it('returns the message when verify() throws', async () => {
    const { cookie } = await logIn()
    secondFactor.verify = () => {
      throw new Error('Too many attempts')
    }

    expect((await enterCode('123456', cookie)).body).toEqual({
      error: 'Too many attempts',
      errorCode: 'login_rejected',
    })
  })

  it('makes users log in after they have reset their password', async () => {
    const reset = { method: 'resetPassword', resetToken: 'reset' }
    const response = await send({ ...reset, password: 'new password' })

    expect(response.body).toEqual({})
    expect(hasSession(response.cookie)).toBe(false)
    expect(secondFactor.sendCode).not.toHaveBeenCalled()
  })
})

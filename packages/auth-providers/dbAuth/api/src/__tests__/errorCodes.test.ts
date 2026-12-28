import path from 'node:path'

import type { Context } from 'aws-lambda'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { DbAuthHandler } from '../DbAuthHandler.js'
import type { DbAuthHandlerOptions } from '../DbAuthHandler.js'
import { PasswordValidationError } from '../errors.js'
import { encryptSession, hashPassword, hashToken } from '../shared.js'

const FIXTURE_PATH = path.resolve(
  __dirname,
  '../../../../../../__fixtures__/example-todo-main',
)

const USERNAME = 'ada@example.com'
const PASSWORD = 'correct'

type DbRecord = Record<string, unknown>

let users: DbRecord[]
let options: DbAuthHandlerOptions

// Prisma's errors have a `code` too
const prismaError = () => {
  return Object.assign(new Error('Unique constraint failed'), { code: 'P2002' })
}

const send = async (
  body: DbRecord,
  { userId, origin }: { userId?: number; origin?: string } = {},
) => {
  const session = encryptSession(JSON.stringify({ id: userId }) + ';token')
  const request = new Request('http://localhost:8910/auth', {
    method: 'POST',
    headers: {
      host: 'localhost:8910',
      origin: origin ?? 'http://localhost:8910',
      'content-type': 'application/json',
      cookie: userId ? `session=${session}` : '',
    },
    body: JSON.stringify(body),
  })

  // The handler doesn't use the context
  const handler = new DbAuthHandler(request, {} as Context, options)
  const response = await handler.invoke()

  return {
    statusCode: response.statusCode,
    ...JSON.parse(response.body || '{}'),
  }
}

beforeAll(() => {
  vi.stubEnv('CEDAR_CWD', FIXTURE_PATH)
  vi.stubEnv('SESSION_SECRET', '540d03ebb00b441f8f7442cbc39958ad')
})

afterAll(() => {
  vi.unstubAllEnvs()
})

beforeEach(async () => {
  const [hashedPassword, salt] = await hashPassword(PASSWORD)
  const inOneHour = new Date(Date.now() + 60 * 60 * 1000)

  users = [
    {
      id: 1,
      email: USERNAME,
      hashedPassword,
      salt,
      resetToken: hashToken('valid'),
      resetTokenExpiresAt: inOneHour,
    },
    {
      id: 2,
      email: 'no-password@example.com',
      hashedPassword: null,
      salt: null,
      resetToken: hashToken('expired'),
      resetTokenExpiresAt: new Date(0),
    },
  ]

  const find = async ({ where }: { where: DbRecord }) => {
    return users.find((user) =>
      Object.entries(where).every(([key, value]) => user[key] === value),
    )
  }

  options = {
    db: {
      user: {
        findFirst: find,
        findUnique: find,
        updateMany: async () => ({ count: 1 }),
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
    login: { handler: (user) => user, expires: 60 },
    signup: {
      handler: () => {
        throw prismaError()
      },
      passwordValidation: (password) => {
        if (password.trim() === 'weak') {
          throw new PasswordValidationError('Too weak')
        }

        return true
      },
    },
    forgotPassword: { handler: (user) => user, expires: 60 },
    resetPassword: { handler: () => true, allowReusedPassword: false },
    changePassword: { handler: () => true, allowReusedPassword: false },
  }
})

describe('the error code in the response', () => {
  it.each([
    [{ username: USERNAME, password: '' }, 'field_required'],
    [{ username: USERNAME, password: 'wrong' }, 'invalid_credentials'],
    [{ username: 'eve@example.com', password: 'x' }, 'invalid_credentials'],
    [
      { username: 'no-password@example.com', password: 'x' },
      'invalid_credentials',
    ],
  ])('is for a login with %j', async (credentials, errorCode) => {
    expect(await send({ method: 'login', ...credentials })).toEqual({
      statusCode: 400,
      error: expect.any(String),
      errorCode,
    })
  })

  it('tells when login.handler() has kept the user out', async () => {
    const login = { method: 'login', username: USERNAME, password: PASSWORD }

    options.login = {
      expires: 60,
      handler: () => {
        throw new Error('Verify your email address first')
      },
    }

    expect(await send(login)).toEqual({
      statusCode: 400,
      error: 'Verify your email address first',
      errorCode: 'login_rejected',
    })

    options.login.handler = () => {
      throw new Error()
    }
    expect(await send(login)).toMatchObject({
      error: 'You are not allowed to log in',
      errorCode: 'login_rejected',
    })

    // A mistake in the app, and not a user who was kept out
    options.login = { expires: 60, handler: () => ({}) }
    expect(await send(login)).toMatchObject({ errorCode: 'failed' })

    options.passwords = { enabled: false }
    expect(await send(login)).toMatchObject({ errorCode: 'flow_not_enabled' })
  })

  it.each([
    [{ username: '', password: 'x' }, 'field_required'],
    [{ username: 'new@example.com', password: 'weak' }, 'password_rejected'],
    [{ username: 'new@example.com', password: 'x' }, 'failed'],
  ])('is for a signup with %j', async (attributes, errorCode) => {
    expect(await send({ method: 'signup', ...attributes })).toMatchObject({
      statusCode: 400,
      errorCode,
    })
  })

  // Apps can change the messages to hide which usernames exist, but not the codes
  it('is the same general one when it would reveal a username', async () => {
    const taken = { method: 'signup', username: USERNAME, password: 'x' }
    expect(await send(taken)).toMatchObject({
      error: `Username \`${USERNAME}\` already in use`,
      errorCode: 'failed',
    })

    const unknown = { method: 'forgotPassword', username: 'eve@example.com' }
    expect(await send(unknown)).toMatchObject({
      statusCode: 400,
      errorCode: 'failed',
    })
  })

  it.each([[1], [true], [['a']], [{}]])(
    'is field_required when the username or password is %j',
    async (value) => {
      const requests = [
        { method: 'login', username: value, password: PASSWORD },
        { method: 'login', username: USERNAME, password: value },
        { method: 'signup', username: value, password: PASSWORD },
        { method: 'signup', username: 'new@example.com', password: value },
        { method: 'forgotPassword', username: value },
      ]

      for (const request of requests) {
        expect(await send(request)).toMatchObject({
          statusCode: 400,
          errorCode: 'field_required',
        })
      }
    },
  )

  it.each([
    [{ resetToken: '', password: 'new' }, 'reset_token_invalid'],
    [{ resetToken: 'wrong', password: 'new' }, 'reset_token_invalid'],
    [{ resetToken: 'expired', password: 'new' }, 'reset_token_expired'],
    [{ resetToken: 'valid', password: '' }, 'field_required'],
    [{ resetToken: 'valid', password: 'weak' }, 'password_rejected'],
    [{ resetToken: 'valid', password: PASSWORD }, 'password_reused'],
  ])('is for a password reset with %j', async (attributes, errorCode) => {
    expect(
      await send({ method: 'resetPassword', ...attributes }),
    ).toMatchObject({ statusCode: 400, errorCode })
  })

  it.each([
    [undefined, 'x', 'new', 'not_authenticated'],
    // Logged in as a user that has been deleted
    [3, 'x', 'new', 'not_authenticated'],
    [2, 'x', 'new', 'password_not_set'],
    [1, 'wrong', 'new', 'invalid_credentials'],
    [1, PASSWORD, 'weak', 'password_rejected'],
    [1, PASSWORD, PASSWORD, 'password_reused'],
  ])(
    'is for a password change by user %j, from %j to %j',
    async (userId, currentPassword, newPassword, errorCode) => {
      expect(
        await send(
          { method: 'changePassword', currentPassword, newPassword },
          { userId },
        ),
      ).toMatchObject({ statusCode: 400, errorCode })
    },
  )

  it('tells when the origin is not trusted', async () => {
    expect(
      await send({ method: 'logout' }, { origin: 'https://evil.example' }),
    ).toMatchObject({ statusCode: 403, errorCode: 'untrusted_origin' })
  })
})

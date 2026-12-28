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
import type { DbAuthHandlerOptionsWithoutPasswords } from '../DbAuthHandler.js'
import { encryptSession } from '../shared.js'

const FIXTURE_PATH = path.resolve(
  __dirname,
  '../../../../../../__fixtures__/example-todo-main',
)

const db = {
  user: {
    findFirst: vi.fn(),
    findUnique: vi.fn(async () => ({ id: 1, email: 'ada@example.com' })),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
}
const signupHandler = vi.fn()

// There are no options for forgot, reset and change password
const options: DbAuthHandlerOptionsWithoutPasswords = {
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
  cookie: { name: 'session' },
  passwords: { enabled: false },
  login: { handler: (user) => user, expires: 60 },
  signup: { handler: signupHandler },
}

const send = async (method: string) => {
  const session = encryptSession(JSON.stringify({ id: 1 }) + ';token')
  const isGet = method === 'getToken'
  const request = new Request(
    `http://localhost:8910/auth${isGet ? `?method=${method}` : ''}`,
    {
      method: isGet ? 'GET' : 'POST',
      headers: {
        host: 'localhost:8910',
        origin: 'http://localhost:8910',
        'content-type': 'application/json',
        cookie: `session=${session}`,
      },
      body: isGet
        ? undefined
        : JSON.stringify({
            method,
            username: 'ada@example.com',
            password: 'password',
            currentPassword: 'password',
            newPassword: 'new password',
            resetToken: 'token',
          }),
    },
  )

  // The handler doesn't use the context
  return new DbAuthHandler(request, {} as Context, options).invoke()
}

beforeAll(() => {
  vi.stubEnv('CEDAR_CWD', FIXTURE_PATH)
  vi.stubEnv('SESSION_SECRET', '540d03ebb00b441f8f7442cbc39958ad')
})

afterAll(() => {
  vi.unstubAllEnvs()
})

beforeEach(() => {
  vi.clearAllMocks()
})

describe('passwords: { enabled: false }', () => {
  it.each([
    'changePassword',
    'confirmPassword',
    'forgotPassword',
    'login',
    'resetPassword',
    'signup',
    'validateResetToken',
  ])('refuses %s', async (method) => {
    const response = await send(method)

    expect(response.statusCode).toBe(400)
    expect(JSON.parse(response.body ?? '')).toEqual({
      error: 'Passwords are not enabled',
      errorCode: 'flow_not_enabled',
    })
    expect(signupHandler).not.toHaveBeenCalled()

    for (const query of Object.values(db.user)) {
      expect(query).not.toHaveBeenCalled()
    }
  })

  it.each(['getToken', 'logout'])('does not affect %s', async (method) => {
    expect((await send(method)).statusCode).toBe(200)
  })
})

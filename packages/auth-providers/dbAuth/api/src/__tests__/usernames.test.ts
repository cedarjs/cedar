import path from 'node:path'

import type { Context } from 'aws-lambda'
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
import * as shared from '../shared.js'

const FIXTURE_PATH = path.resolve(
  __dirname,
  '../../../../../../__fixtures__/example-todo-main',
)

const USERNAME = 'ada@example.com'
const UNKNOWN_USERNAME = 'eve@example.com'
const PASSWORD = 'correct'

const sendResetLink = vi.fn()
const updateUser = vi.fn()

let options: DbAuthHandlerOptions

// Returns everything that the browser can see
const send = async (body: Record<string, unknown>) => {
  const request = new Request('http://localhost:8910/auth', {
    method: 'POST',
    headers: {
      host: 'localhost:8910',
      origin: 'http://localhost:8910',
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  })

  // The handler doesn't use the context
  const handler = new DbAuthHandler(request, {} as Context, options)
  const { statusCode, body: responseBody, headers } = await handler.invoke()

  return {
    statusCode,
    body: JSON.parse(responseBody || 'null'),
    headers: [...new Headers(headers)],
  }
}

beforeAll(() => {
  vi.stubEnv('CEDAR_CWD', FIXTURE_PATH)
  vi.stubEnv('SESSION_SECRET', '540d03ebb00b441f8f7442cbc39958ad')
})

afterAll(() => {
  vi.unstubAllEnvs()
})

afterEach(() => {
  vi.restoreAllMocks()
})

beforeEach(async () => {
  const [hashedPassword, salt] = await shared.hashPassword(PASSWORD)
  const user = { id: 1, email: USERNAME, hashedPassword, salt }
  const findUser = async ({ where }: { where: { email?: string } }) =>
    where.email === USERNAME ? user : null

  sendResetLink.mockReset()
  updateUser.mockReset().mockResolvedValue(user)

  options = {
    db: {
      user: { findFirst: findUser, findUnique: findUser, update: updateUser },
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
    signup: { handler: () => 'Signed up' },
    forgotPassword: { handler: sendResetLink, expires: 60 },
    resetPassword: { handler: () => true, allowReusedPassword: false },
    changePassword: { handler: () => true, allowReusedPassword: false },
  }
})

describe('responses that do not reveal which usernames exist', () => {
  it('gives the same answer to a forgotten password', async () => {
    const consoleError = vi.spyOn(console, 'error').mockReturnValue()
    const error = new Error('No connection to the email server')
    const forgot = (username: string) =>
      send({ method: 'forgotPassword', username })

    const unknown = await forgot(UNKNOWN_USERNAME)
    expect(unknown).toMatchObject({ statusCode: 200, body: {} })
    expect(unknown.body).toEqual({})
    expect(sendResetLink).not.toHaveBeenCalled()

    sendResetLink.mockImplementation((user) => user)
    expect(await forgot(USERNAME)).toEqual(unknown)
    expect(sendResetLink).toHaveBeenCalledOnce()
    expect(consoleError).not.toHaveBeenCalled()

    sendResetLink.mockRejectedValue(error)
    expect(await forgot(USERNAME)).toEqual(unknown)
    expect(consoleError).toHaveBeenLastCalledWith(expect.any(String), error)

    updateUser.mockRejectedValue(new Error('No connection to the database'))
    expect(await forgot(USERNAME)).toEqual(unknown)
    expect(sendResetLink).toHaveBeenCalledTimes(2)
    expect(consoleError).toHaveBeenCalledTimes(2)
  })

  it('gives the same answer to a login, after the same amount of work', async () => {
    const hashPassword = vi.spyOn(shared, 'hashPassword')
    const logIn = (username: string) =>
      send({ method: 'login', username, password: 'wrong' })

    const wrongPassword = await logIn(USERNAME)
    expect(wrongPassword).toMatchObject({
      statusCode: 400,
      body: {
        error: 'Incorrect username or password',
        errorCode: 'invalid_credentials',
      },
    })
    expect(hashPassword).toHaveBeenCalledOnce()

    expect(await logIn(UNKNOWN_USERNAME)).toEqual(wrongPassword)
    expect(hashPassword).toHaveBeenCalledTimes(2)
  })
})

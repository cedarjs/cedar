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
import { hashPassword } from '../shared.js'

const FIXTURE_PATH = path.resolve(
  __dirname,
  '../../../../../../__fixtures__/example-todo-main',
)

const USERNAME = 'ada@example.com'
const NEW_USERNAME = 'eve@example.com'
const PASSWORD = 'correct'

const flows = [
  { method: 'login', username: USERNAME },
  { method: 'forgotPassword', username: USERNAME },
  { method: 'signup', username: NEW_USERNAME },
] as const

type Flow = (typeof flows)[number]['method']

const beforeLookup = vi.fn()
const findUser = vi.fn()
const handlers = { login: vi.fn(), forgotPassword: vi.fn(), signup: vi.fn() }

let options: DbAuthHandlerOptions

const send = async (method: Flow, body: Record<string, unknown>) => {
  const request = new Request('http://localhost:8910/auth', {
    method: 'POST',
    headers: {
      host: 'localhost:8910',
      origin: 'http://localhost:8910',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ method, password: PASSWORD, ...body }),
  })

  // The handler doesn't use the context
  const handler = new DbAuthHandler(request, {} as Context, options)
  const response = await handler.invoke()

  return {
    statusCode: response.statusCode,
    ...JSON.parse(response.body || '{}'),
  }
}

const setBeforeLookup = (flow: Flow) => {
  options[flow] = { ...options[flow], beforeLookup }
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
  const user = { id: 1, email: USERNAME, hashedPassword, salt }

  beforeLookup.mockReset()
  findUser.mockReset()
  findUser.mockImplementation(async ({ where }) =>
    where.email === USERNAME ? user : null,
  )
  handlers.login.mockReset().mockImplementation((user) => user)
  handlers.forgotPassword.mockReset().mockImplementation((user) => user)
  handlers.signup
    .mockReset()
    .mockImplementation(({ username }) => ({ id: 2, email: username }))

  options = {
    db: {
      user: {
        findFirst: findUser,
        findUnique: findUser,
        update: async () => user,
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
    login: { handler: handlers.login, expires: 60 },
    signup: { handler: handlers.signup },
    forgotPassword: { handler: handlers.forgotPassword, expires: 60 },
    resetPassword: { handler: () => true, allowReusedPassword: false },
    changePassword: { handler: () => true, allowReusedPassword: false },
  }
})

describe('beforeLookup()', () => {
  it.each(flows)(
    'is called with the username, before the user is looked up, for $method',
    async ({ method, username }) => {
      // Waits, so that this fails if the lookup doesn't wait for it
      beforeLookup.mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5))
        expect(findUser).not.toHaveBeenCalled()
      })
      setBeforeLookup(method)

      const { statusCode } = await send(method, { username })

      expect(statusCode).toBeLessThan(300)
      expect(beforeLookup.mock.calls).toEqual([[{ username }]])
      expect(findUser).toHaveBeenCalled()
      expect(handlers[method]).toHaveBeenCalledOnce()
    },
  )

  it.each([
    { method: 'login', errorCode: 'login_rejected' },
    { method: 'forgotPassword', errorCode: 'failed' },
    { method: 'signup', errorCode: 'failed' },
  ] as const)(
    'stops $method when it throws, whether the user exists or not',
    async ({ method, errorCode }) => {
      setBeforeLookup(method)

      for (const stop of [
        () => {
          throw new Error('Too many attempts')
        },
        () => Promise.reject(new Error('Too many attempts')),
      ]) {
        beforeLookup.mockImplementation(stop)

        for (const username of [USERNAME, NEW_USERNAME]) {
          expect(await send(method, { username })).toEqual({
            statusCode: 400,
            error: 'Too many attempts',
            errorCode,
          })
        }
      }

      expect(findUser).not.toHaveBeenCalled()
      expect(handlers[method]).not.toHaveBeenCalled()
    },
  )

  it.each(flows)(
    'is not called for $method without a username, or when it is turned off',
    async ({ method, username }) => {
      setBeforeLookup(method)
      expect(await send(method, { username: ' ' })).toMatchObject({
        statusCode: 400,
      })

      if (method === 'login') {
        options.passwords = { enabled: false }
      } else {
        options[method] = { ...options[method], enabled: false }
      }

      expect(await send(method, { username })).toMatchObject({
        errorCode: 'flow_not_enabled',
      })

      expect(beforeLookup).not.toHaveBeenCalled()
    },
  )

  it.each(flows)(
    'is only called for its own method, and not for $method',
    async ({ method, username }) => {
      flows
        .filter((flow) => flow.method !== method)
        .forEach((flow) => setBeforeLookup(flow.method))

      const { statusCode } = await send(method, { username })

      expect(statusCode).toBeLessThan(300)
      expect(beforeLookup).not.toHaveBeenCalled()
    },
  )
})

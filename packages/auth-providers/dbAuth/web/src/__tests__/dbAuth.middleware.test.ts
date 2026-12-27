import { act, renderHook } from '@testing-library/react'
import { vi, beforeAll, afterAll, describe, it, expect } from 'vitest'

import type { CustomProviderHooks } from '@cedarjs/auth'

import type { DbAuthClientArgs } from '../dbAuth.js'
import { createDbAuthClient, createAuth } from '../dbAuth.js'
import WebAuthnClient from '../webAuthn.js'

import { fetchMock } from './dbAuth.test.js'

const defaultArgs = {
  fetchConfig: {
    credentials: 'include' as const,
  },
}

export function getMwDbAuth(
  args: DbAuthClientArgs & CustomProviderHooks = defaultArgs,
) {
  const dbAuthClient = createDbAuthClient({ ...args })
  const { useAuth, AuthProvider } = createAuth(dbAuthClient, {
    useCurrentUser: args.useCurrentUser,
    useHasRole: args.useHasRole,
  })
  const { result } = renderHook(() => useAuth(), {
    wrapper: AuthProvider,
  })

  return result
}

// These tests are on top of the other tests in dbAuth.test.ts
// They test the middleware specific things about the dbAuth client

describe('dbAuth web ~ cookie/middleware auth', () => {
  let originalEnv: string

  // This tells the dbAuth client to setup in middleware mode
  beforeAll(() => {
    originalEnv = globalThis.RWJS_ENV
    globalThis.RWJS_ENV = {
      RWJS_EXP_STREAMING_SSR: true,
    }
  })

  afterAll(() => {
    globalThis.RWJS_ENV = originalEnv
  })

  it('will create a middleware version of the auth client', async () => {
    const { current: dbAuthInstance } = getMwDbAuth()

    // Middleware auth clients should not return tokens
    expect(await dbAuthInstance.getToken()).toBeNull()

    const currentUser = await dbAuthInstance.getCurrentUser()

    expect(globalThis.fetch).toHaveBeenCalledWith(
      // Doesn't speak to graphql!
      '/middleware/dbauth/currentUser',
      expect.objectContaining({
        credentials: 'include',
        method: 'GET', // in mw auth, we use GET for currentUser
      }),
    )

    expect(currentUser).toEqual({
      id: 'middleware-user-555',
      username: 'user@middleware.auth',
    })
  })

  it('can still override getCurrentUser', async () => {
    const mockedCustomCurrentUser = vi.fn()
    const { current: dbAuthInstance } = getMwDbAuth({
      useCurrentUser: mockedCustomCurrentUser,
    })
    await act(async () => {
      await dbAuthInstance.getCurrentUser()
    })

    expect(mockedCustomCurrentUser).toHaveBeenCalled()
  })

  it('allows you to override the middleware endpoint', async () => {
    const auth = getMwDbAuth({
      dbAuthUrl: '/hello/handsome',
    }).current

    await act(async () => await auth.forgotPassword('username'))

    expect(fetchMock).toHaveBeenCalledWith(
      '/hello/handsome',
      expect.any(Object),
    )
  })

  it('sends passkey requests to the middleware endpoint', () => {
    const webAuthn = new WebAuthnClient()
    createDbAuthClient({ webAuthn })

    expect(webAuthn.authApiUrl).toBe('/middleware/dbauth')
  })

  it('sends passkey requests to dbAuthUrl when it is set', () => {
    const webAuthn = new WebAuthnClient()
    createDbAuthClient({ webAuthn, dbAuthUrl: '/hello/handsome' })

    expect(webAuthn.authApiUrl).toBe('/hello/handsome')
  })

  it('keeps the url of the WebAuthn client without the middleware', () => {
    const webAuthn = new WebAuthnClient()
    webAuthn.setAuthApiUrl('/custom/auth')
    createDbAuthClient({ webAuthn, middleware: false })

    expect(webAuthn.authApiUrl).toBe('/custom/auth')
  })

  it('calls login at the middleware endpoint', async () => {
    const auth = getMwDbAuth().current

    await act(
      async () =>
        await auth.logIn({ username: 'username', password: 'password' }),
    )

    expect(globalThis.fetch).toHaveBeenCalledWith(
      '/middleware/dbauth',
      expect.any(Object),
    )
  })

  it('calls middleware endpoint for logout', async () => {
    const auth = getMwDbAuth().current
    await act(async () => {
      await auth.logOut()
    })

    expect(globalThis.fetch).toHaveBeenCalledWith('/middleware/dbauth', {
      body: '{"method":"logout"}',
      credentials: 'include',
      method: 'POST',
    })
  })

  it('calls reset password at the correct endpoint', async () => {
    const auth = getMwDbAuth().current

    await act(
      async () =>
        await auth.resetPassword({
          resetToken: 'reset-token',
          password: 'password',
        }),
    )

    expect(globalThis.fetch).toHaveBeenCalledWith(
      '/middleware/dbauth',
      expect.objectContaining({
        body: '{"resetToken":"reset-token","password":"password","method":"resetPassword"}',
      }),
    )
  })

  it('calls change password at the correct endpoint', async () => {
    const auth = getMwDbAuth().current

    await act(
      async () =>
        await auth.changePassword({
          currentPassword: 'password',
          newPassword: 'new-password',
        }),
    )

    expect(globalThis.fetch).toHaveBeenCalledWith(
      '/middleware/dbauth',
      expect.objectContaining({
        body: '{"currentPassword":"password","newPassword":"new-password","method":"changePassword"}',
      }),
    )
  })

  it('passes through fetchOptions to signup calls', async () => {
    const auth = getMwDbAuth().current

    await act(
      async () =>
        await auth.signUp({
          username: 'username',
          password: 'password',
        }),
    )

    expect(globalThis.fetch).toHaveBeenCalledWith(
      '/middleware/dbauth',
      expect.objectContaining({
        method: 'POST',
        body: '{"username":"username","password":"password","method":"signup"}',
      }),
    )
  })
})

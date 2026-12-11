import { useCallback } from 'react'

import type { AuthImplementation } from '../AuthImplementation.js'

import type { AuthProviderState } from './AuthProviderState.js'
import type { useCurrentUser } from './useCurrentUser.js'
import { useToken } from './useToken.js'

const notAuthenticatedState = {
  isAuthenticated: false,
  currentUser: null,
  userMetadata: null,
  loading: false,
  hasError: false,
} as const

// A caught value can be anything. An Error is kept as it is, a value with a
// string `message` keeps that message, and anything else is converted to text.
// Inspecting or converting the value can itself throw (a throwing `message`
// getter, an object without a prototype), so any failure here gives a fixed
// message instead of replacing the original error.
const toError = (e: unknown): Error => {
  try {
    if (e instanceof Error) {
      return e
    }

    if (typeof e === 'object' && e !== null) {
      const message: unknown = Reflect.get(e, 'message')

      if (typeof message === 'string') {
        return new Error(message)
      }
    }

    return new Error(String(e))
  } catch {
    return new Error('The thrown value could not be converted to a string')
  }
}

export const useReauthenticate = <TUser>(
  authImplementation: AuthImplementation<TUser>,
  setAuthProviderState: React.Dispatch<
    React.SetStateAction<AuthProviderState<TUser>>
  >,
  getCurrentUser: ReturnType<typeof useCurrentUser>,
) => {
  const getToken = useToken(authImplementation)

  return useCallback(async () => {
    // Setting `loading` to `true` in the AuthProvider's state causes Set components to render their `whileLoadingAuthProp`,
    // so it has to be used a bit carefully. But having a stale auth state can be worse, mainly in Clerk's case.
    // It results in infinite redirects since Clerk thinks the user is authenticated, but the Router thinks otherwise.
    // So Redwood's Clerk integration sets `loadWhileReauthenticating` to true. We may migrate more auth providers over in the future,
    // but right now there's no known issues with them.
    if (authImplementation.loadWhileReauthenticating) {
      setAuthProviderState((oldState) => ({
        ...oldState,
        loading: true,
      }))
    }

    try {
      // This call here is a local check against the auth provider's client.
      // e.g. if the auth sdk has logged you out, it'll throw an error
      const token = await getToken()
      let currentUser
      if (token || authImplementation.middlewareAuthEnabled) {
        currentUser = await getCurrentUser()
      }

      if (!currentUser) {
        let loading = false

        if (authImplementation.clientHasLoaded) {
          loading = !authImplementation.clientHasLoaded()
        }

        setAuthProviderState({
          ...notAuthenticatedState,
          loading,
          client: authImplementation.client,
        })
      } else {
        const userMetadata = await authImplementation.getUserMetadata()

        setAuthProviderState((oldState) => ({
          ...oldState,
          userMetadata,
          currentUser,
          isAuthenticated: !!currentUser,
          loading: false,
          client: authImplementation.client,
        }))
      }
    } catch (e) {
      setAuthProviderState({
        ...notAuthenticatedState,
        hasError: true,
        error: toError(e),
      })
    }
  }, [authImplementation, setAuthProviderState, getToken, getCurrentUser])
}

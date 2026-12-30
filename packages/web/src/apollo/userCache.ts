import React from 'react'

import type { InMemoryCache } from '@apollo/client'

import type { UseAuth } from '@cedarjs/auth'

type AuthState = Pick<
  ReturnType<UseAuth>,
  'loading' | 'isAuthenticated' | 'currentUser'
>

const VISITOR = 'visitor'

/**
 * Identifies who the data in the cache was fetched for: a logged in user, or
 * a visitor who isn't logged in. `undefined` while that isn't known yet.
 */
export function getUserKey({
  loading,
  isAuthenticated,
  currentUser,
}: AuthState): string | undefined {
  if (!isAuthenticated) {
    return loading ? undefined : VISITOR
  }

  // The app's `getCurrentUser` decides what `currentUser` is. It has an `id`
  // in most apps, and a `sub` when it's a decoded JWT. Without either of them
  // any difference counts as another user
  const user: { id?: unknown; sub?: unknown } | null = currentUser

  return `user:${JSON.stringify(user?.id ?? user?.sub ?? user)}`
}

/**
 * How many times the user has changed. Cells use it as a key, because what
 * stays mounted keeps things from the user before: a query hook returns their
 * data as `previousData`, and an error boundary still has their error
 */
export const UserChangesContext = React.createContext(0)

const sharedCaches = new WeakMap<InMemoryCache, InMemoryCache>()

/** Returns the cache itself, given a handle from `createCacheHandle` */
export function getSharedCache(cache: InMemoryCache): InMemoryCache {
  return sharedCaches.get(cache) ?? cache
}

interface CacheHandle<TCache extends InMemoryCache> {
  cache: TCache
  /** Makes everything that uses the handle use `replacement` from now on */
  disconnect: (replacement: TCache) => void
}

/**
 * Apollo Client writes the answer to a request to the cache that its client
 * had when the request was sent, and has no way to stop a mutation from doing
 * that. So the clients get this handle, which works like `sharedCache` until
 * it's disconnected.
 */
function createCacheHandle<TCache extends InMemoryCache>(
  sharedCache: TCache,
): CacheHandle<TCache> {
  let target = sharedCache

  const cache = new Proxy(sharedCache, {
    get(_, property) {
      const value: unknown = Reflect.get(target, property, target)

      return typeof value === 'function' ? value.bind(target) : value
    },
    set(_, property, value) {
      return Reflect.set(target, property, value, target)
    },
  })

  sharedCaches.set(cache, sharedCache)

  return {
    cache,
    disconnect: (replacement) => {
      target = replacement
    },
  }
}

interface Options<TCache extends InMemoryCache> {
  /** The cache to share between all clients. Is kept when the user changes */
  cache: TCache
  createCache: () => TCache
  authState: AuthState
}

/**
 * Empties the cache when the current user changes, so that nobody is shown
 * what was fetched for someone else. That's when a user logs out or their
 * session has ended, when someone logs in, and when one user is replaced by
 * another.
 *
 * Returns the cache to create Apollo clients with. An Apollo client must not be
 * used for more than one user, so create a new one when `userChanges` does.
 */
export function useUserCache<TCache extends InMemoryCache>({
  cache,
  createCache,
  authState,
}: Options<TCache>) {
  const userKey = getUserKey(authState)
  const ref = React.useRef<{
    sharedCache: TCache
    handle: CacheHandle<TCache>
    userKey: string | undefined
    userChanges: number
  }>(undefined)

  ref.current ??= {
    sharedCache: cache,
    handle: createCacheHandle(cache),
    userKey,
    userChanges: 0,
  }

  const current = ref.current

  // `CedarApolloProvider` creates a new cache every time it renders, unless the
  // app passes its own. The components below are still the same ones though, so
  // changes of the user have to be tracked across caches
  if (current.sharedCache !== cache) {
    current.sharedCache = cache
    current.handle = createCacheHandle(cache)
  }

  // This has to happen while rendering. In an effect it would be too late: the
  // components below have then already rendered what's in the cache
  if (userKey !== undefined && userKey !== current.userKey) {
    const previousUserKey = current.userKey
    current.userKey = userKey

    // On the first load, requests are sent before it's known who is logged in.
    // They have the user's credentials, so what they fetched is the user's own
    if (previousUserKey !== undefined) {
      current.userChanges++

      // Answers to requests a user sent before logging out must not end up in
      // the cache. Those a visitor sent are let through, since a mutation right
      // after `await logIn()` or `await signUp()` is sent before React has
      // rendered the new user
      if (previousUserKey !== VISITOR) {
        current.handle.disconnect(createCache())
        current.handle = createCacheHandle(cache)
      }

      void cache.reset({ discardWatches: true })
    }
  }

  return { cache: current.handle.cache, userChanges: current.userChanges }
}

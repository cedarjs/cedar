# GraphQL Caching

## Client Caching

Apollo Client stores the results of your GraphQL queries in a local, normalized, in-memory cache.

Cedar provides a custom hook called `useCache` that makes it more convenience to access and use the cache object.

Please refer to Apollo's documentation for complete information about [Caching in Apollo Client](https://www.apollographql.com/docs/react/caching/overview).

### When the User Changes

What's in the cache was fetched for one user, and nobody else should see it. So Cedar empties the cache every time the current user changes:

- when a user logs out
- when their session has ended, for example because it expired or was ended from another device, and `reauthenticate()` finds out about it
- when a visitor logs in or signs up
- when one user is replaced by another

Queries on the page are then fetched again for the new user, and their Cells render `Loading` until the answer arrives. If a request was sent before a user logged out and is answered afterwards, whoever sent it gets the answer, but it isn't cached.

The cache is kept when the user stays the same, such as when the page has just loaded and Cedar finds out who is logged in, or when you call `reauthenticate()`. Cedar tells users apart by the `id` in `currentUser`, or by `sub` if there's no `id`. If your `getCurrentUser` returns neither, any change to `currentUser` counts as a new user, so return an `id`.

This needs `useAuth` to be passed to `CedarApolloProvider`, which `yarn cedar setup auth` does for you. It also works with a `cache` of your own in `graphQLClientConfig`.

If you keep data of your own in the cache, like a shopping cart that isn't stored on the server, it's emptied too. Use React state, a [reactive variable](https://www.apollographql.com/docs/react/local-state/reactive-variables) or `localStorage` for what should still be there after logging in.

A component that calls `useQuery` itself, and stays on the page when the user changes, still gets the data of the user before as `previousData`. Don't show it there, or give the component a `key` with the user's id. Cells don't have this problem.

Clients that you create with `useCreateApolloClient` have a cache of their own, which you have to clear yourself. The ones that [tenancy](../tenancy.md) creates for organizations are taken care of.

### useCache Hook

`useCache` is a custom hook that returns the cache object and some useful methods to interact with the cache.

```ts title="Example of useCache() hook"
import { useCache } from '@cedarjs/web/apollo'

const CacheExample = () => {
  const { cache, evict, extract, identify, modify, resetStore, clearStore } =
    useCache()

  // ...
}
```

### Helper Methods

#### cache

The cache object itself, typed as Apollo's `InMemoryCache`.

With `cache` you can access methods on the cache not exposed as helpers here, such as `readQuery` or `gc` for garbage collections. See Apollo's [caching interaction](https://www.apollographql.com/docs/react/caching/cache-interaction) documentation.

:::tip
To help understand the structure of your cached data, you can install the [Apollo Client Devtools](https://www.apollographql.com/docs/react/development-testing/developer-tooling/#apollo-client-devtools).

This browser extension includes an inspector that enables you to view all of the normalized objects contained in your cache.
:::

Alternatively, see [extract](#extract) to get a normalized cache object you can inspect.

#### evict

Either removes a normalized object from the cache or removes a specific field from a normalized object in the cache.

```ts title="Example of evict"
import { useCache } from '@cedarjs/web/apollo'

const CacheExample = () => {
  const { evict } = useCache()

  // You can remove any normalized object from the cache using the evict method:
  evict({ id: 'Post:123' })

  // You can also remove a single field from a cached object by providing the name of the field to remove
  evict({ id: 'Post:123', fieldName: 'title' })
}
```

#### extract

Returns a serialized representation of the cache's current contents

```ts title="Example of extract"
import { useCache } from '@cedarjs/web/apollo'

const CacheExample = () => {
  const { extract } = useCache()

  console.log(extract())
}
```

#### identify

If a type in your cache uses a custom cache ID (or even if it doesn't), you can use the `cache.identify` method to obtain the cache ID for an object of that type.

This method takes an object and computes its ID based on both its `__typename` and its identifier field(s).

This means you don't have to keep track of which fields make up each type's cache ID.

```ts title="Example of identify"
import { useCache } from '@cedarjs/web/apollo'

const CacheExample = () => {
  const { identify } = useCache()

  const id = identify({ __typename: 'User', id: 1 })

  console.log(id)
}
```

#### modify

Modifies one or more field values of a cached object.

You must provide a modifier function for each field to modify. A modifier function takes a cached field's current value and returns the value that should replace it.

Returns `true` if the cache was modified successfully and `false` otherwise.

```ts title="Example of modify"
import { useCache } from '@cedarjs/web/apollo'

const CacheExample = () => {
  const { modify } = useCache()

  const id = identify({ __typename: 'User', id: 1 })

  modify(id, {
    name: 'David',
  })
}
```

#### resetStore

Empty the cache and fetch all active queries again. You don't need it when a user logs in or out, see [When the User Changes](#when-the-user-changes).

See Apollo's [Resetting the Cache](https://www.apollographql.com/docs/react/caching/advanced-topics#resetting-the-cache) for more details.

```ts title="Example of resetStore"
import { useCache } from '@cedarjs/web/apollo'

const RefreshButton = () => {
  const { resetStore } = useCache()

  return (
    <button onClick={() => resetStore()}>
      Refresh
    </button>
  )
}
```

#### clearStore

To reset the cache without refetching active queries, use `clearStore`.

See Apollo's documentation on [Resetting the Cache](https://www.apollographql.com/docs/react/caching/advanced-topics#resetting-the-cache) for more details.

```ts title="Example of clearStore"
import { useCache } from '@cedarjs/web/apollo'

const ClearCacheButton = () => {
  const { clearStore } = useCache()

  return (
    <button onClick={() => clearStore()}>
      Clear cache
    </button>
  )
}
```

### Persisting Cache

Apollo Client allows you [persist and rehydrate](https://www.apollographql.com/docs/react/caching/advanced-topics/#persisting-the-cache) the `InMemoryCache` from a storage provider like `AsyncStorage` or `localStorage`. To do so, use the `apollo3-cache-persist` package. This package works with a variety of storage providers.

To get started, pass your `cache` from the `useCache` hook and a storage provider to `persistCache`. By default, the contents of your cache are immediately restored asynchronously, and they're persisted on every write to the cache with a short, configurable debounce interval.

:::note

The persistCache method is async and returns a Promise.

:::

```jsx title="Example of persisting cache"
import { persistCache, LocalStorageWrapper } from 'apollo3-cache-persist'

import { useCache } from '@cedarjs/web/apollo'

const PersistCacheExample = async () => {
  const { cache } = useCache()

  await persistCache({
    cache,
    storage: new LocalStorageWrapper(window.localStorage),
  })

  // ...
}
```

:::warning

What you've persisted isn't deleted when Cedar [empties the cache](#when-the-user-changes). To keep one user's data from being restored for another, delete it when a user logs out. `apollo3-cache-persist` has a `CachePersistor` class with a `purge()` method for this.

:::

## Response Caching

[Response caching](https://the-guild.dev/graphql/yoga-server/docs/features/response-caching) is a technique for reducing server load by caching GraphQL query operation results. For incoming GraphQL Query operations with the same variable values, the same response is returned from a cache instead of executed again.

Cedar's GraphQL Server offers response caching via the `useResponseCache` [GraphQL Yoga plugin](https://github.com/dotansimha/graphql-yoga/tree/main/packages/plugins/response-cache).

### Setup

To setup response caching, first install `@graphql-yoga/plugin-response-cache`:

```bash
yarn workspace api add @graphql-yoga/plugin-response-cache
```

And then modify your `api/src/functions/graphql.ts` function to add (and configure) the `useResponseCache` plugin to the handler's `extraPlugins`:

```ts title="Example of GraphQL Response Caching"
import { useResponseCache } from '@graphql-yoga/plugin-response-cache'

import { createGraphQLHandler } from '@cedarjs/graphql-server'

import directives from 'src/directives/**/*.{js,ts}'
import sdls from 'src/graphql/**/*.sdl.{js,ts}'
import services from 'src/services/**/*.{js,ts}'

import { db } from 'src/lib/db'
import { logger } from 'src/lib/logger'

export const handler = createGraphQLHandler({
  loggerConfig: { logger, options: {} },
  directives,
  sdls,
  services,
  extraPlugins: [
    useResponseCache({
      session: () => null,
      ttlPerSchemaCoordinate: {
        'Query.recentPosts': 10 * 1_000, // cache the `recentPosts` query for 10 seconds
      },
    }),
  ],
  onException: () => {
    // Disconnect from your database with an unhandled exception.
    db.$disconnect()
  },
})
```

### In-Memory vs External Caching

By default, the response cache stores all the cached query results in memory. That means if you have deployed to a serverless hosting platform, the cache only lives per-request.

In this case you would want to use an [External Cache](https://the-guild.dev/graphql/yoga-server/docs/features/response-caching#external-cache) like Redis.

## HTTP Caching

GraphQL responses often depend on who is logged in, so the GraphQL server sends them with `Cache-Control: no-store`. It tells browsers, CDNs and proxies not to keep a copy.

To let some responses be cached, set the header yourself in a plugin. The GraphQL server doesn't change a `Cache-Control` header that's already there. This example lets a CDN keep the answers to `GET` requests from visitors who aren't logged in for a minute:

```ts title="api/src/functions/graphql.ts"
const cacheableRequests = new WeakSet<Request>()

export const handler = createGraphQLHandler({
  // ...
  extraPlugins: [
    {
      onResultProcess({ request, result }) {
        const isLoggedOut =
          !request.headers.has('cookie') &&
          !request.headers.has('authorization')

        if (
          request.method === 'GET' &&
          isLoggedOut &&
          'data' in result &&
          !result.errors
        ) {
          cacheableRequests.add(request)
        }
      },
      onResponse({ request, response }) {
        if (cacheableRequests.has(request)) {
          response.headers.set('Cache-Control', 'public, max-age=60')
          response.headers.append('Vary', 'Cookie, Authorization')
        }
      },
    },
  ],
})
```

The example checks `result.errors`, because a response with errors from your services can also have the status 200.

If your responses depend on anything else in the request, like a custom header, add it to `Vary` too. Check that your CDN supports `Vary`. One that doesn't can give a logged in user the response for a logged out visitor.

`useResponseCache` adds an `ETag` to its responses, which lets a browser ask whether the copy it has is still current. Browsers don't keep a copy of a `no-store` response. To use this with `GET` requests, set `Cache-Control` to `private, no-cache`.

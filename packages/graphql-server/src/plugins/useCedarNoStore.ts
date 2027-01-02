import type { Plugin } from 'graphql-yoga'

/**
 * The parts of the `onResponse` payload used here. `ambient.d.ts` replaces the
 * types that Yoga's own type for it is built on, which makes it `any`.
 */
interface OnResponsePayload {
  response: Response
}

/**
 * Tells browsers, CDNs and proxies not to store GraphQL responses. They often
 * depend on who is logged in, and both `GET` and `QUERY` responses can be
 * cached.
 *
 * A response that already has a `Cache-Control` header keeps it, so a plugin
 * in `extraPlugins` can allow caching.
 */
export const useCedarNoStore = (): Plugin => {
  return {
    onResponse({ response }: OnResponsePayload) {
      if (!response.headers.has('cache-control')) {
        response.headers.set('cache-control', 'no-store')
      }
    },
  }
}

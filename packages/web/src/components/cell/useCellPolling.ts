import { useContext, useEffect, useRef } from 'react'

import type { ApolloCache } from '@apollo/client'
import { canonicalStringify, print } from '@apollo/client/utilities'

import { UserChangesContext } from '../../apollo/userCache.js'

import { CellQueryContext } from './CellOperationVariablesContext.js'

// The polls in flight. Cells with the same cache, query and variables show the
// same data, so one request is enough for all of them.
const pollsByCache = new WeakMap<ApolloCache, Map<string, Poll>>()

interface Poll {
  request: Promise<void>
  sentAt: number
}

interface PollingOptions {
  while: boolean
  /** Milliseconds between requests. Defaults to 3 seconds. */
  pollInterval?: number
  /** Milliseconds of visible time to poll for. Defaults to 2 minutes. */
  pollFor?: number
}

function checkDuration(value: number, name: string) {
  if (!Number.isFinite(value) || value < 1 || value > 2_147_483_647) {
    throw new Error(`${name} must be a positive timer duration in milliseconds`)
  }
}

/**
 * Runs the nearest query Cell's `QUERY` again, with its current variables,
 * until `while` is `false`. Works in the Cell's own `Success` and `Empty`, in
 * fragment Cells, and in any other component rendered below them. Without a
 * query Cell above, like when a test renders `Success` by itself, it does
 * nothing.
 *
 * A failed poll leaves the current data on screen. Successful ones update the
 * Cell through Apollo's cache.
 */
export function useCellPolling({
  while: active,
  pollInterval = 3000,
  pollFor = 120_000,
}: PollingOptions) {
  const { client, observable, query, variables } = useContext(CellQueryContext)

  if (observable?.options.fetchPolicy === 'no-cache') {
    throw new Error(
      "useCellPolling can't update a Cell with `fetchPolicy: 'no-cache'`, " +
        "because the Cell doesn't read from the cache. Set `pollInterval` in " +
        "the Cell's `beforeQuery` instead.",
    )
  }

  // A new variables object on every render must not restart the time limit.
  const key = query && print(query) + canonicalStringify(variables)
  const cache = client?.cache
  const user = useContext(UserChangesContext)

  // The request this hook last waited for. Toggling `while` can start a new run
  // before it settles.
  const lastRequest = useRef<Promise<void>>(undefined)

  // Read current options without resetting the clock when the Cell re-renders.
  const operation = { client, query, variables, observable }
  const latest = useRef(operation)
  useEffect(() => {
    latest.current = operation
  })

  useEffect(() => {
    if (
      !active ||
      !key ||
      !cache ||
      typeof document === 'undefined' ||
      globalThis.__REDWOOD__PRERENDERING
    ) {
      return
    }

    checkDuration(pollInterval, 'pollInterval')
    checkDuration(pollFor, 'pollFor')
    let remaining = pollFor
    let visibleSince = document.hidden ? undefined : Date.now()
    let timer: ReturnType<typeof setTimeout>
    let stopped = false
    const polls = pollsByCache.get(cache) ?? new Map<string, Poll>()
    pollsByCache.set(cache, polls)
    // A new user must not get an answer that was requested for the previous one
    const requestKey = `${user}:${key}`
    let polling = false

    async function sendRequest() {
      const { client, query, variables, observable } = latest.current
      if (!query || !client) {
        return
      }

      try {
        // A separate request keeps a failed poll out of the Cell's Failure state.
        await client.query({
          query,
          variables,
          context: {
            ...observable?.options.context,
            // With deduplication, a refetch after a mutation would get this
            // poll's answer, which can be from before the mutation.
            queryDeduplication: false,
          },
          fetchPolicy: 'network-only',
          errorPolicy: 'none',
        })
      } catch {
        // Leave the current data on screen and try again at the next interval.
      }
    }

    async function attempt() {
      const { observable } = latest.current
      if (
        observable?.options.fetchPolicy === 'cache-only' ||
        observable?.getCurrentResult().loading ||
        observable?.options.skipPollAttempt?.()
      ) {
        return
      }

      // Don't join an old request from another hook. If it never gets an answer,
      // Cells that render later would never poll.
      const shared = polls.get(requestKey)
      if (
        shared &&
        (shared.request === lastRequest.current ||
          Date.now() - shared.sentAt < pollInterval)
      ) {
        lastRequest.current = shared.request
        await shared.request
        return
      }

      const request = sendRequest().finally(() => {
        if (polls.get(requestKey)?.request === request) {
          polls.delete(requestKey)
        }
      })
      polls.set(requestKey, { request, sentAt: Date.now() })
      lastRequest.current = request
      await request
    }

    function schedule() {
      if (
        !stopped &&
        visibleSince !== undefined &&
        Date.now() - visibleSince + pollInterval < remaining
      ) {
        timer = setTimeout(poll, pollInterval)
      }
    }

    async function poll() {
      if (
        stopped ||
        polling ||
        visibleSince === undefined ||
        document.hidden ||
        Date.now() - visibleSince >= remaining
      ) {
        return
      }
      polling = true
      await attempt()
      polling = false
      schedule()
    }

    function visibilityChanged() {
      if (document.hidden && visibleSince !== undefined) {
        clearTimeout(timer)
        remaining -= Date.now() - visibleSince
        visibleSince = undefined
      } else if (!document.hidden && visibleSince === undefined) {
        visibleSince = Date.now()
        void poll()
      }
    }

    schedule()
    document.addEventListener('visibilitychange', visibilityChanged)
    return () => {
      stopped = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', visibilityChanged)
    }
  }, [active, cache, user, key, pollInterval, pollFor])
}

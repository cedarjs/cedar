import { useContext, useEffect, useRef } from 'react'

import { canonicalStringify, print } from '@apollo/client/utilities'

import { UserChangesContext } from '../../apollo/userCache.js'

import { CellQueryContext } from './CellOperationVariablesContext.js'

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
  // Toggling while can start a new run before the previous request settles.
  // A different operation or a different user has its own requests.
  const inFlight = useRef(new Set<string>())
  useEffect(() => {
    inFlight.current = new Set()
  }, [cache, user])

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
    const pending = inFlight.current
    const requestKey = key
    let polling = false

    async function attempt() {
      const { client, query, variables, observable } = latest.current
      if (
        !query ||
        !client ||
        pending.has(requestKey) ||
        observable?.options.fetchPolicy === 'cache-only' ||
        observable?.getCurrentResult().loading ||
        observable?.options.skipPollAttempt?.()
      ) {
        return
      }

      pending.add(requestKey)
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
      } finally {
        pending.delete(requestKey)
      }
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

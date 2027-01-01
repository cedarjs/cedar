import {
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import type {
  ApolloClient,
  ObservableQuery,
  OperationVariables,
} from '@apollo/client'
import { canonicalStringify, print } from '@apollo/client/utilities'

import { UserChangesContext } from '../../apollo/userCache.js'

import type { DataObject } from './cellTypes.js'

interface PollingOptions {
  refetch: () => Promise<{ error?: unknown } | void>
  observable?: ObservableQuery<DataObject>
  active: boolean
  variables?: OperationVariables
  client: ApolloClient
  pollInterval?: number
  pollFor?: number
}

function checkDuration(value: number, name: string) {
  if (!Number.isFinite(value) || value < 1 || value > 2_147_483_647) {
    throw new Error(`${name} must be a positive timer duration in milliseconds`)
  }
}

/**
 * Poll one operation at a time. Apollo's built-in polling is inactive for a
 * standby query, which is exactly how a fragment avoids a request on mount.
 */
export function useCellPolling({
  refetch,
  observable,
  active,
  client,
  variables,
  pollInterval = 3000,
  pollFor = 120_000,
}: PollingOptions) {
  // The parent can supply a fresh variables object on every render. Neither
  // that nor the result of a poll should restart the time limit.
  const query = observable && print(observable.query)
  const key = canonicalStringify(variables)
  const user = useContext(UserChangesContext)
  const cache = client.cache
  const target = useMemo(
    () => ({ cache, user, query, key, active }),
    [cache, user, query, key, active],
  )
  const [manual, setManual] = useState<{
    target: typeof target
    interval?: number
  }>()
  const startPolling = useCallback(
    (interval: number) => {
      checkDuration(interval, 'startPolling interval')
      setManual({ target, interval })
    },
    [target],
  )
  const stopPolling = useCallback(() => {
    setManual({ target })
  }, [target])

  const inFlight = useRef<typeof target | undefined>(undefined)
  const refresh = useRef(refetch)
  useEffect(() => {
    refresh.current = refetch
  }, [refetch])

  useEffect(() => {
    const interval =
      manual?.target === target
        ? manual.interval
        : active
          ? pollInterval
          : undefined
    if (
      interval === undefined ||
      typeof document === 'undefined' ||
      globalThis.__REDWOOD__PRERENDERING
    ) {
      return
    }

    checkDuration(interval, 'pollInterval')
    checkDuration(pollFor, 'pollFor')
    const delay = interval
    const deadline = Date.now() + pollFor
    let stopped = false
    let timer: ReturnType<typeof setTimeout>

    function schedule() {
      if (!stopped && Date.now() + delay < deadline) {
        timer = setTimeout(poll, delay)
      }
    }

    function poll() {
      if (stopped || Date.now() >= deadline) {
        return
      }
      if (
        document.hidden ||
        inFlight.current === target ||
        observable?.getCurrentResult().loading ||
        observable?.options.skipPollAttempt?.()
      ) {
        schedule()
        return
      }

      // Keep a streaming Cell's current result visible during a slow poll.
      startTransition(() => {
        void run()
      })
    }

    async function run() {
      try {
        inFlight.current = target
        const result = await refresh.current()
        if (result?.error) {
          return
        }
      } catch {
        // A failed request ends this run. A manual refetch can still retry.
        return
      } finally {
        if (inFlight.current === target) {
          inFlight.current = undefined
        }
      }
      schedule()
    }

    schedule()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [active, manual, observable, pollInterval, pollFor, target])

  return { startPolling, stopPolling }
}

/** Mounted only in the Success branch of a query Cell that opts in. */
export function CellPolling(props: PollingOptions) {
  useCellPolling(props)
  return null
}

import { useContext, useEffect, useRef } from 'react'

import type { OperationVariables, TypedDocumentNode } from '@apollo/client'
import { getApolloContext } from '@apollo/client/react'
import { canonicalStringify, print } from '@apollo/client/utilities'
import type { DocumentNode } from 'graphql'

import { UserChangesContext } from '../../apollo/userCache.js'

import { CellQueryContext } from './CellOperationVariablesContext.js'

type QueryVariables<TVariables extends OperationVariables> =
  Record<string, never> extends TVariables
    ? { variables?: NoInfer<TVariables> }
    : { variables: NoInfer<TVariables> }

type PollingOptions<TVariables extends OperationVariables> = {
  while: boolean
  /** Milliseconds between requests. Defaults to 3 seconds. */
  pollInterval?: number
  /** Milliseconds of visible time to poll for. Defaults to 2 minutes. */
  pollFor?: number
} & (
  | { query?: never; variables?: never }
  | ({
      query: TypedDocumentNode<unknown, TVariables>
    } & QueryVariables<TVariables>)
)

function checkDuration(value: number, name: string) {
  if (!Number.isFinite(value) || value < 1 || value > 2_147_483_647) {
    throw new Error(`${name} must be a positive timer duration in milliseconds`)
  }
}

/**
 * Poll the nearest query Cell, or supply a smaller query and its variables.
 * Successful requests update Cells through Apollo's cache.
 */
export function useCellPolling<
  TVariables extends OperationVariables = OperationVariables,
>({
  while: active,
  query,
  variables,
  pollInterval = 3000,
  pollFor = 120_000,
}: PollingOptions<TVariables>) {
  const cell = useContext(CellQueryContext)
  const apollo = useContext(getApolloContext())
  // A query Cell can select a client in beforeQuery. Use that client for
  // explicit queries too, unless a fragment or a nested ApolloProvider owns
  // the cache the component reads.
  const client = query && apollo !== cell.provider ? apollo.client : cell.client
  const observable = query ? undefined : cell.observable
  const documentNode: DocumentNode | undefined = query ?? cell.query
  const inputs = query ? variables : cell.variables

  // A new variables object on every render must not restart the time limit.
  const key = documentNode && print(documentNode) + canonicalStringify(inputs)
  const cache = client?.cache
  const user = useContext(UserChangesContext)
  // Toggling while can start a new run before the previous request settles.
  // A different operation or a different user has its own requests.
  const inFlight = useRef(new Set<string>())
  useEffect(() => {
    inFlight.current = new Set()
  }, [cache, user])

  // Read current options without resetting the clock when the Cell re-renders.
  const operation = { client, documentNode, inputs, observable }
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
      const { client, documentNode, inputs, observable } = latest.current
      if (
        !documentNode ||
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
          query: documentNode,
          variables: inputs,
          context: observable?.options.context,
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

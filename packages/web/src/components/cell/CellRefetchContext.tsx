import React, { createContext, useCallback, useContext, useState } from 'react'

type CellRefetch = () => Promise<unknown>

/**
 * Holds the `refetch` function of the nearest query Cell.
 *
 * Only Cells that run a query provide a value. Fragment Cells never provide a
 * value of their own, so components in nested fragment Cells reach the query
 * Cell that fetched their data.
 */
const CellRefetchContext = createContext<CellRefetch | undefined>(undefined)

interface ProviderProps {
  /**
   * `undefined` when the Cell can't refetch, which is the case while
   * prerendering
   */
  refetch: CellRefetch | undefined
  children?: React.ReactNode
}

export const CellRefetchProvider = ({ refetch, children }: ProviderProps) => {
  return (
    <CellRefetchContext.Provider value={refetch}>
      {children}
    </CellRefetchContext.Provider>
  )
}

export type UseCellRefetchResult = [
  refetch: () => Promise<void>,
  state: {
    /**
     * `true` while a refetch started by this hook's `refetch` is in flight.
     * Refetches started elsewhere don't affect it.
     *
     * React holds back state updates made inside a transition, and this is one
     * of them. Use `isPending` from `useTransition` when calling `refetch` in
     * `startTransition`.
     */
    refetching: boolean
  },
]

/**
 * Lets a component fetch the data of the nearest query Cell above it again,
 * typically after a mutation that changes what other parts of the page show.
 * Works in a Cell's own components, in fragment Cells, and in any other
 * component rendered below a query Cell.
 *
 * `refetch` runs the Cell's whole query with its current variables. It takes
 * no arguments, so it can be passed as is to `onCompleted` or `onClick`. The
 * promise it returns resolves when the refetch is done, and never rejects: a
 * failed refetch makes the Cell render its `Failure` component.
 *
 * Without a query Cell above, like when a test or a story renders `Success` by
 * itself, `refetch` does nothing.
 *
 * @example
 * ```tsx
 * const [refetch, { refetching }] = useCellRefetch()
 * const [cancelOrder, { loading }] = useMutation(CANCEL_ORDER, {
 *   onCompleted: refetch,
 * })
 *
 * return (
 *   <button
 *     disabled={loading || refetching}
 *     onClick={() => cancelOrder({ variables: { id } })}
 *   >
 *     Cancel order
 *   </button>
 * )
 * ```
 */
export function useCellRefetch(): UseCellRefetchResult {
  const cellRefetch = useContext(CellRefetchContext)
  // A count, because calls can overlap
  const [inFlightCount, setInFlightCount] = useState(0)

  const refetch = useCallback(async () => {
    if (!cellRefetch) {
      if (process.env.NODE_ENV === 'development') {
        console.warn(
          'The `refetch` function from `useCellRefetch()` did nothing, ' +
            'because there is no Cell with a `QUERY` above the component ' +
            'that called it. Render the component inside the Cell it should ' +
            "refetch, or use the `refetchQueries` option of Apollo Client's " +
            '`useMutation` to refetch a query that lives somewhere else.',
        )
      }

      return
    }

    setInFlightCount((count) => count + 1)

    try {
      await cellRefetch()
    } catch {
      // The Cell gets the same error from its query, and renders `Failure`
    } finally {
      setInFlightCount((count) => count - 1)
    }
  }, [cellRefetch])

  return [refetch, { refetching: inFlightCount > 0 }]
}

import React, { createContext, useContext, useMemo } from 'react'

import type {
  ApolloClient,
  ObservableQuery,
  OperationVariables,
} from '@apollo/client'
import type { ApolloContextValue } from '@apollo/client/react'
import { getApolloContext } from '@apollo/client/react'
import type { DocumentNode } from 'graphql'

import type { DataObject } from './cellTypes.js'

/**
 * Holds the nearest query Cell's Apollo operation and its current variables.
 * useCellPolling runs the operation again through the same client.
 *
 * Fragment Cells use the query's variables to read their fragment from the
 * GraphQL client's cache. This gives fields like `comments(first: $count)`
 * the same cache keys the query used.
 *
 * GraphQL operation variables are global to the whole document, which is why
 * passing them on unchanged to every fragment spread inside the query is
 * correct.
 */
interface CellQuery {
  variables: OperationVariables | undefined
  client?: ApolloClient
  observable?: ObservableQuery<DataObject>
  query?: DocumentNode
  provider?: ApolloContextValue
}

export const CellQueryContext = createContext<CellQuery>({
  variables: undefined,
})

interface ProviderProps extends Omit<CellQuery, 'query' | 'provider'> {
  children?: React.ReactNode
}

export const CellOperationVariablesProvider = ({
  variables,
  client,
  observable,
  children,
}: ProviderProps) => {
  // Apollo transforms observable.query for each request. Start from the
  // source document so dynamic transforms run again on each poll.
  const query = observable?.options.query
  const apollo = useContext(getApolloContext())
  const provider = client ? apollo : undefined
  const operation = useMemo(
    () => ({ client, observable, query, variables, provider }),
    [client, observable, query, variables, provider],
  )

  return (
    <CellQueryContext.Provider value={operation}>
      {children}
    </CellQueryContext.Provider>
  )
}

// Fragments read the ApolloProvider's cache. Keep the parent operation for
// implicit polls, but let explicit queries use the fragment's provider.
export function FragmentCellProvider({ children }: React.PropsWithChildren) {
  const parent = useContext(CellQueryContext)
  const operation = useMemo(
    () => ({ ...parent, provider: undefined }),
    [parent],
  )
  return (
    <CellQueryContext.Provider value={operation}>
      {children}
    </CellQueryContext.Provider>
  )
}

/**
 * The variables of the nearest query Cell's operation, or `undefined` when
 * not rendered inside a query Cell.
 */
export function useCellOperationVariables() {
  return useContext(CellQueryContext).variables
}

/**
 * Loading and Failure can render fragments from a parent Cell's data.
 * Keep the variables for those reads without polling the parent's query.
 */
export function CellQueryFallback({ children }: React.PropsWithChildren) {
  const variables = useCellOperationVariables()

  return (
    <CellOperationVariablesProvider variables={variables}>
      {children}
    </CellOperationVariablesProvider>
  )
}

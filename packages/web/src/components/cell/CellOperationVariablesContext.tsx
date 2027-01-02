import React, { createContext, useContext, useMemo } from 'react'

import type {
  ApolloClient,
  ObservableQuery,
  OperationVariables,
} from '@apollo/client'
import type { DocumentNode } from 'graphql'

import type { DataObject } from './cellTypes.js'

/**
 * Holds the nearest query Cell's Apollo operation and its current variables.
 * useCellPolling runs the operation again through the same client.
 *
 * Only Cells that run a query provide a value. Fragment Cells read it and use
 * it to read their fragment from the GraphQL client's cache, so that fields
 * with arguments that reference operation variables (like
 * `comments(first: $count)`) resolve to the same cache entries the query
 * wrote. Fragment Cells never provide a value of their own, so nested
 * fragment Cells see the variables of the nearest query Cell above them.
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
}

export const CellQueryContext = createContext<CellQuery>({
  variables: undefined,
})

interface ProviderProps extends Omit<CellQuery, 'query'> {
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
  const operation = useMemo(
    () => ({ client, observable, query, variables }),
    [client, observable, query, variables],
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

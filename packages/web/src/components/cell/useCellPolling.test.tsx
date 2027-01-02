import React from 'react'

import {
  ApolloClient,
  ApolloLink,
  DocumentTransform,
  InMemoryCache,
} from '@apollo/client'
import { ApolloProvider } from '@apollo/client/react'
import { act, render, screen } from '@testing-library/react'
import { GraphQLError, parse } from 'graphql'
import { Subject } from 'rxjs'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { fragmentRegistry } from '../../apollo/fragmentRegistry.js'
import { UserChangesContext } from '../../apollo/userCache.js'

import { CellCacheContextProvider } from './CellCacheContext.js'
import { createCell } from './createCell.js'
import { createSuspendingCell } from './createSuspendingCell.js'
import { useCellPolling } from './useCellPolling.js'

const QUERY = parse('query Status($id: Int!) { pending(id: $id) }')

function makeClient(documentTransform?: DocumentTransform) {
  const requests: Subject<ApolloLink.Result>[] = []
  const fetch = vi.fn((_operation: ApolloLink.Operation) => {
    const result = new Subject<ApolloLink.Result>()
    requests.push(result)
    return result
  })
  const client = new ApolloClient({
    cache: new InMemoryCache({ fragments: fragmentRegistry }),
    link: new ApolloLink(fetch),
    documentTransform,
  })
  return { client, fetch, requests }
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('RWJS_ENV', { RWJS_EXP_STREAMING_SSR: false })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe.each([
  { kind: 'query', create: createCell },
  { kind: 'streaming query', create: createSuspendingCell },
])('useCellPolling in a $kind Cell', ({ create }) => {
  test('keeps Success visible through a failed poll and retries until ready', async () => {
    const { client, fetch, requests } = makeClient()
    client.writeQuery({
      query: QUERY,
      variables: { id: 1 },
      data: { pending: true },
    })
    const other = makeClient()
    const skipPollAttempt = vi
      .fn()
      .mockReturnValueOnce(true)
      .mockReturnValue(false)
    const StatusCell = create({
      QUERY,
      beforeQuery: () => ({
        client,
        skipPollAttempt,
        variables: { id: 1 },
        context: { tenant: 'store' },
        fetchPolicy: 'cache-first' as const,
      }),
      Loading: () => <>Loading</>,
      Failure: () => <>Failure</>,
      Success: ({ pending }) => {
        useCellPolling({ while: pending, pollInterval: 100 })
        return <>{pending ? 'Pending' : 'Ready'}</>
      },
    })
    render(
      <ApolloProvider client={other.client}>
        <StatusCell />
      </ApolloProvider>,
    )
    screen.getByText('Pending')
    expect(fetch).not.toHaveBeenCalled()
    await advance(100)
    expect(fetch).not.toHaveBeenCalled()
    await advance(100)
    await advance(500)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch.mock.calls[0][0].variables).toEqual({ id: 1 })
    expect(fetch.mock.calls[0][0].getContext().tenant).toBe('store')
    screen.getByText('Pending')
    await act(async () => {
      requests[0].error(new Error('offline'))
    })
    screen.getByText('Pending')
    await advance(100)
    expect(fetch).toHaveBeenCalledTimes(2)
    await act(async () => {
      requests[1].next({ data: { pending: false } })
      requests[1].complete()
      await vi.advanceTimersByTimeAsync(1)
    })
    screen.getByText('Ready')
    expect(other.fetch).not.toHaveBeenCalled()
    await advance(500)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  test('a refetch during a poll gets its own request', async () => {
    const { client, fetch, requests } = makeClient()
    client.writeQuery({
      query: QUERY,
      variables: { id: 1 },
      data: { pending: true },
    })
    const StatusCell = create({
      QUERY,
      beforeQuery: () => ({
        variables: { id: 1 },
        fetchPolicy: 'cache-first' as const,
      }),
      Success: ({ pending }) => {
        useCellPolling({ while: pending, pollInterval: 100 })
        return <>{pending ? 'Pending' : 'Ready'}</>
      },
    })
    render(
      <ApolloProvider client={client}>
        <StatusCell />
      </ApolloProvider>,
    )
    await advance(100)
    const [poll] = requests

    // The server reads the answer to the poll before it saves the new file
    await act(async () => {
      void client.mutate({
        mutation: parse('mutation AddFile { addFile }'),
        refetchQueries: ['Status'],
      })
      await vi.advanceTimersByTimeAsync(1)
      requests[1].next({ data: { addFile: true } })
      requests[1].complete()
      await vi.advanceTimersByTimeAsync(1)
    })
    await act(async () => {
      poll.next({ data: { pending: false } })
      poll.complete()
      await vi.advanceTimersByTimeAsync(1)
    })
    await act(async () => {
      requests.at(2)?.next({ data: { pending: true } })
      requests.at(2)?.complete()
      await vi.advanceTimersByTimeAsync(1)
    })

    screen.getByText('Pending')
    expect(
      fetch.mock.calls.map(([operation]) => operation.operationName),
    ).toEqual(['Status', 'AddFile', 'Status'])
    await advance(100)
    expect(fetch).toHaveBeenCalledTimes(4)
  })

  test('copies of a Cell share a poll, also when the one that sent it unmounts', async () => {
    const { client, fetch, requests } = makeClient()
    for (const id of [1, 2]) {
      client.writeQuery({
        query: QUERY,
        variables: { id },
        data: { pending: true },
      })
    }
    const StatusCell = create<
      { id: number; label: string },
      { id: number },
      { pending: boolean }
    >({
      QUERY,
      beforeQuery: ({ id }) => ({
        variables: { id },
        fetchPolicy: 'cache-first' as const,
      }),
      Success: ({ pending, label }: { pending: boolean; label: string }) => {
        useCellPolling({ while: pending, pollInterval: 100 })
        return (
          <p>
            {label} {pending ? 'pending' : 'ready'}
          </p>
        )
      },
    })
    const view = (showFirst: boolean) => (
      <ApolloProvider client={client}>
        {showFirst && <StatusCell key="first" id={1} label="First" />}
        <StatusCell key="second" id={1} label="Second" />
        <StatusCell key="other" id={2} label="Other" />
      </ApolloProvider>
    )
    const { rerender } = render(view(true))
    await advance(100)
    expect(fetch.mock.calls.map(([operation]) => operation.variables)).toEqual([
      { id: 1 },
      { id: 2 },
    ])

    // The copies stay in step after a shared poll
    await act(async () => {
      requests[0].next({ data: { pending: true } })
      requests[0].complete()
    })
    await advance(100)
    expect(fetch).toHaveBeenCalledTimes(3)

    rerender(view(false))
    await act(async () => {
      requests[2].next({ data: { pending: false } })
      requests[2].complete()
      await vi.advanceTimersByTimeAsync(1)
    })
    screen.getByText('Second ready')
    screen.getByText('Other pending')
    await advance(500)
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  test('nested Loading and Failure keep fragment variables but cannot poll the parent', async () => {
    const { client, fetch, requests } = makeClient()
    const Files = createCell({
      FRAGMENT: parse(`
        fragment RecentFilesFragment on Order {
          id
          files(first: $count) { id name }
        }
      `),
      Success: ({
        order,
      }: {
        order: { id: number; files?: { name: string }[] }
      }) => <>{order.files?.[0]?.name ?? 'Missing files'}</>,
    })
    const parentQuery = parse(`
      query OrderFiles($count: Int!) {
        order { ...RecentFilesFragment }
      }
    `)
    const order = { __typename: 'Order', id: 1 }
    client.writeQuery({
      query: client.cache.transformDocument(parentQuery),
      variables: { count: 1 },
      data: {
        order: {
          ...order,
          files: [{ __typename: 'File', id: 2, name: 'Cover' }],
        },
      },
    })
    function Placeholder({ label }: { label: string }) {
      useCellPolling({ while: true })
      return (
        <>
          <p>{label}</p>
          <Files order={order} />
        </>
      )
    }
    const Child = create({
      QUERY,
      beforeQuery: () => ({ variables: { id: 2 } }),
      Loading: () => <Placeholder label="Waiting" />,
      Failure: () => <Placeholder label="Failed" />,
      Success: () => <>Ready</>,
    })
    const Parent = create({
      QUERY: parentQuery,
      beforeQuery: () => ({
        variables: { count: 1 },
        fetchPolicy: 'cache-first' as const,
      }),
      Success: () => <Child />,
    })
    await act(async () => {
      render(
        <ApolloProvider client={client}>
          <Parent />
        </ApolloProvider>,
      )
    })
    screen.getByText('Waiting')
    expect.soft(screen.queryByText('Cover')).toBeInTheDocument()
    await advance(3000)
    expect(fetch).toHaveBeenCalledTimes(1)

    // React and CellErrorBoundary report the deliberately failed query.
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await act(async () => {
      requests[0].error(new Error('offline'))
    })
    await advance(1)
    screen.getByText('Failed')
    expect.soft(screen.queryByText('Cover')).toBeInTheDocument()
    await advance(3000)
    expect(fetch.mock.calls.map(([operation]) => operation.variables)).toEqual([
      { id: 2 },
    ])
  })

  test("throws in a Cell with fetchPolicy: 'no-cache'", async () => {
    const { client, requests } = makeClient()
    const StatusCell = create({
      QUERY,
      beforeQuery: () => ({
        variables: { id: 1 },
        fetchPolicy: 'no-cache' as const,
      }),
      Failure: ({ error }) => <>{error?.message}</>,
      Success: () => {
        useCellPolling({ while: false })
        return <>Success</>
      },
    })
    const onError = vi.fn()
    class ErrorBoundary extends React.Component<React.PropsWithChildren> {
      state = { failed: false }
      static getDerivedStateFromError() {
        return { failed: true }
      }
      componentDidCatch(error: Error) {
        onError(error.message)
      }
      render() {
        return this.state.failed ? null : this.props.children
      }
    }
    // React and CellErrorBoundary report the error
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await act(async () => {
      render(
        <ErrorBoundary>
          <ApolloProvider client={client}>
            <StatusCell />
          </ApolloProvider>
        </ErrorBoundary>,
      )
    })
    await act(async () => {
      requests[0].next({ data: { pending: true } })
      requests[0].complete()
      await vi.advanceTimersByTimeAsync(1)
    })
    const message = document.body.textContent || onError.mock.calls[0]?.[0]
    expect(message).toMatch(/fetchPolicy: 'no-cache'.*`pollInterval`/)
  })

  test('polls from Empty until the first result arrives', async () => {
    const { client, fetch, requests } = makeClient()
    client.writeQuery({
      query: QUERY,
      variables: { id: 0 },
      data: { pending: null },
    })
    const StatusCell = create({
      QUERY,
      beforeQuery: () => ({
        variables: { id: 0 },
        fetchPolicy: 'cache-first' as const,
      }),
      Empty: () => {
        useCellPolling({ while: true })
        return <>Waiting</>
      },
      Success: () => <>Ready</>,
    })
    render(
      <ApolloProvider client={client}>
        <StatusCell />
      </ApolloProvider>,
    )
    screen.getByText('Waiting')
    await advance(2999)
    expect(fetch).not.toHaveBeenCalled()
    await advance(1)
    await act(async () => {
      requests[0].next({ data: { pending: false } })
      requests[0].complete()
      await vi.advanceTimersByTimeAsync(1)
    })
    screen.getByText('Ready')
    await advance(3000)
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})

test("polls the parent Cell's query from a fragment Cell", async () => {
  const provider = makeClient()
  const { client, fetch, requests } = makeClient()
  const parent = parse(`
    query Orders($limit: Int!) {
      orders(limit: $limit) { ...PendingFilesFragment }
    }
  `)
  const order = { __typename: 'Order', id: 0, pending: true }
  const OrderCell = createCell({
    FRAGMENT: parse('fragment PendingFilesFragment on Order { id pending }'),
    Success: ({ order }: { order: { pending: boolean } }) => {
      useCellPolling({ while: order.pending })
      return <>{order.pending ? 'Pending' : 'Ready'}</>
    },
  })
  const ListCell = createCell<
    Record<string, unknown>,
    { limit: number },
    { orders: (typeof order)[] }
  >({
    QUERY: parent,
    beforeQuery: () => ({
      client,
      variables: { limit: 10 },
      fetchPolicy: 'cache-first' as const,
      context: { tenant: 'store' },
    }),
    Success: ({ orders }: { orders: (typeof order)[] }) => (
      <OrderCell order={orders[0]} />
    ),
  })
  client.writeQuery({
    query: parent,
    variables: { limit: 10 },
    data: { orders: [order] },
  })
  render(
    <ApolloProvider client={provider.client}>
      <ListCell />
    </ApolloProvider>,
  )
  screen.getByText('Pending')
  await advance(3000)
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(provider.fetch).not.toHaveBeenCalled()
  const [operation] = fetch.mock.calls[0]
  expect(operation.operationName).toBe('Orders')
  expect(operation.variables).toEqual({ limit: 10 })
  expect(operation.getContext().tenant).toBe('store')
  await act(async () => {
    requests[0].next({ data: { orders: [{ ...order, pending: false }] } })
    requests[0].complete()
    await vi.advanceTimersByTimeAsync(5)
  })
  screen.getByText('Ready')
  await advance(3000)
  expect(fetch).toHaveBeenCalledTimes(1)
})

test('applies the current document transform to the original Cell query', async () => {
  let operation = 'InitialStatus'
  const transform = new DocumentTransform(
    () => parse(`query ${operation}($id: Int!) { pending(id: $id) }`),
    { cache: false },
  )
  const { client, fetch } = makeClient(transform)
  client.writeQuery({
    query: QUERY,
    variables: { id: 1 },
    data: { pending: true },
  })
  const StatusCell = createCell({
    QUERY,
    beforeQuery: () => ({
      variables: { id: 1 },
      fetchPolicy: 'cache-first' as const,
    }),
    Success: () => {
      useCellPolling({ while: true })
      return <>Pending</>
    },
  })
  render(
    <ApolloProvider client={client}>
      <StatusCell />
    </ApolloProvider>,
  )
  screen.getByText('Pending')
  operation = 'CurrentStatus'
  await advance(3000)
  expect(fetch.mock.calls[0][0].operationName).toBe('CurrentStatus')
})

test('a GraphQL error leaves the last complete result in the cache', async () => {
  const { client, requests, fetch } = renderPoll()
  const options = { query: QUERY, variables: { id: 1 } }
  await advance(100)
  await act(async () => {
    requests[0].next({
      data: { pending: null },
      errors: [new GraphQLError('offline')],
    })
    requests[0].complete()
  })
  expect(client.readQuery(options)).toEqual({ pending: true })
  await advance(100)
  expect(fetch).toHaveBeenCalledTimes(2)
})

function setHidden(hidden: boolean) {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(hidden)
  document.dispatchEvent(new Event('visibilitychange'))
}

interface PollProps {
  id: number
  active: boolean
}

function renderPoll(
  usePolling = ({ active }: PollProps) => {
    useCellPolling({ while: active, pollInterval: 100, pollFor: 350 })
  },
) {
  const { client, fetch, requests } = makeClient()
  for (const id of [1, 2]) {
    client.writeQuery({
      query: QUERY,
      variables: { id },
      data: { pending: true },
    })
  }
  // Only used when prerendering
  const queryCache = {
    'Status_{"id":1,"active":true}': {
      query: QUERY,
      variables: { id: 1 },
      hasProcessed: true,
      data: { pending: true },
    },
  }
  const PollCell = createCell<PollProps, { id: number }>({
    QUERY,
    beforeQuery: ({ id }) => ({
      variables: { id },
      fetchPolicy: 'cache-first' as const,
    }),
    Success: (props: PollProps) => {
      usePolling(props)
      return <>Polling</>
    },
  })
  const view = (props: PollProps, userChanges = 0) => (
    <UserChangesContext.Provider value={userChanges}>
      <ApolloProvider client={client}>
        <CellCacheContextProvider queryCache={queryCache}>
          <PollCell {...props} />
        </CellCacheContextProvider>
      </ApolloProvider>
    </UserChangesContext.Provider>
  )
  const { rerender, unmount } = render(view({ id: 1, active: true }))
  screen.getByText('Polling')

  return {
    client,
    fetch,
    requests,
    unmount,
    rerender: (props: PollProps, userChanges?: number) =>
      rerender(view(props, userChanges)),
  }
}

test('pauses the time limit while hidden and checks immediately on return', async () => {
  const { fetch, requests, rerender } = renderPoll()
  await advance(90)
  setHidden(true)
  await advance(5000)
  setHidden(true)
  expect(fetch).not.toHaveBeenCalled()
  setHidden(false)
  setHidden(false)
  expect(fetch).toHaveBeenCalledTimes(1)
  await act(async () => requests[0].error(new Error('offline')))
  await advance(100)
  expect(fetch).toHaveBeenCalledTimes(2)
  rerender({ id: 1, active: true })
  await act(async () => requests[1].error(new Error('offline')))
  await advance(100)
  expect(fetch).toHaveBeenCalledTimes(3)
  await act(async () => requests[2].error(new Error('offline')))
  await advance(100)
  setHidden(true)
  await advance(5000)
  setHidden(false)
  expect(fetch).toHaveBeenCalledTimes(3)
})

test('keeps one poll in flight across pause and restart, and cleans up on unmount', async () => {
  const { fetch, requests, rerender, unmount } = renderPoll()
  await advance(100)
  setHidden(true)
  await advance(1000)
  setHidden(false)
  rerender({ id: 1, active: false })
  rerender({ id: 1, active: true })
  await advance(100)
  expect(fetch).toHaveBeenCalledTimes(1)
  await act(async () => requests[0].error(new Error('offline')))
  await advance(100)
  expect(fetch).toHaveBeenCalledTimes(2)
  unmount()
  await act(async () => requests[1].error(new Error('offline')))
  setHidden(true)
  setHidden(false)
  await advance(1000)
  expect(fetch).toHaveBeenCalledTimes(2)
})

test('starts a new time limit when variables change during an outstanding request', async () => {
  const { fetch, rerender } = renderPoll()
  await advance(300)
  rerender({ id: 2, active: true })
  await advance(100)
  expect(fetch.mock.calls.map(([operation]) => operation.variables)).toEqual([
    { id: 1 },
    { id: 2 },
  ])
})

test('hooks in one Cell keep their own intervals and stop independently', async () => {
  const { fetch, requests, rerender } = renderPoll(({ active }) => {
    useCellPolling({ while: active, pollInterval: 100 })
    useCellPolling({ while: true, pollInterval: 250 })
  })
  await advance(100)
  expect(fetch).toHaveBeenCalledTimes(1)
  await act(async () => requests[0].error(new Error('offline')))
  await advance(100)
  expect(fetch).toHaveBeenCalledTimes(2)
  rerender({ id: 1, active: false })
  await act(async () => requests[1].error(new Error('offline')))
  await advance(49)
  expect(fetch).toHaveBeenCalledTimes(2)
  await advance(1)
  expect(fetch).toHaveBeenCalledTimes(3)
})

test('hooks in one Cell share a request that is already in flight', async () => {
  const { fetch, requests } = renderPoll(({ active }) => {
    useCellPolling({ while: active, pollInterval: 100 })
    useCellPolling({ while: active, pollInterval: 150 })
  })
  await advance(200)
  expect(fetch).toHaveBeenCalledTimes(1)
  await act(async () => requests[0].error(new Error('offline')))
  await advance(100)
  expect(fetch).toHaveBeenCalledTimes(2)
})

test('a Cell polls even if an earlier poll never gets an answer', async () => {
  const { client, fetch, unmount } = renderPoll()
  await advance(100)
  expect(fetch).toHaveBeenCalledTimes(1)
  unmount()
  const StatusCell = createCell({
    QUERY,
    beforeQuery: () => ({
      variables: { id: 1 },
      fetchPolicy: 'cache-first' as const,
    }),
    Success: () => {
      useCellPolling({ while: true, pollInterval: 100 })
      return <>Pending</>
    },
  })
  render(
    <ApolloProvider client={client}>
      <StatusCell />
    </ApolloProvider>,
  )
  await advance(100)
  expect(fetch).toHaveBeenCalledTimes(2)
})

test("doesn't share a poll that was sent for another user", async () => {
  const { fetch, rerender } = renderPoll()
  await advance(100)
  expect(fetch).toHaveBeenCalledTimes(1)
  rerender({ id: 1, active: true }, 1)
  await advance(100)
  expect(fetch).toHaveBeenCalledTimes(2)
})

test('skips prerendering', async () => {
  vi.stubGlobal('__REDWOOD__PRERENDERING', true)
  const { fetch } = renderPoll()
  await advance(500)
  expect(fetch).not.toHaveBeenCalled()
})

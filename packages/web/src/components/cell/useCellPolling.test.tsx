import React from 'react'

import {
  ApolloClient,
  ApolloLink,
  DocumentTransform,
  InMemoryCache,
} from '@apollo/client'
import { ApolloProvider } from '@apollo/client/react'
import { act, render, renderHook, screen } from '@testing-library/react'
import { GraphQLError, parse } from 'graphql'
import { Subject } from 'rxjs'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { fragmentRegistry } from '../../apollo/fragmentRegistry.js'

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
    queryDeduplication: false,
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

  test.each([true, null])(
    'polls an explicit query on the Cell client with pending = %s',
    async (pending) => {
      const provider = makeClient()
      const { client, fetch, requests } = makeClient()
      const options = { query: QUERY, variables: { id: 1 } }
      client.writeQuery({ ...options, data: { pending } })
      provider.client.writeQuery({ ...options, data: { pending: true } })
      const StatusCell = create({
        QUERY,
        beforeQuery: () => ({
          client,
          variables: { id: 1 },
          context: { tenant: 'store' },
          fetchPolicy: 'cache-first' as const,
        }),
        Empty: () => {
          useCellPolling({ while: true, ...options })
          return <>Waiting</>
        },
        Success: ({ pending }) => {
          useCellPolling({ while: pending, ...options })
          return <>{pending ? 'Pending' : 'Ready'}</>
        },
      })
      render(
        <ApolloProvider client={provider.client}>
          <StatusCell />
        </ApolloProvider>,
      )
      screen.getByText(pending ? 'Pending' : 'Waiting')
      await advance(3000)
      expect(provider.fetch).not.toHaveBeenCalled()
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(fetch.mock.calls[0][0].getContext().tenant).toBeUndefined()
      await act(async () => {
        requests[0].next({ data: { pending: false } })
        requests[0].complete()
        await vi.advanceTimersByTimeAsync(1)
      })
      screen.getByText('Ready')
      expect(provider.client.readQuery(options)).toEqual({ pending: true })
    },
  )

  test('uses a nested ApolloProvider for an explicit query', async () => {
    const outer = makeClient()
    const cell = makeClient()
    const nested = makeClient()
    const variables = { id: 1 }
    cell.client.writeQuery({ query: QUERY, variables, data: { pending: true } })
    function Child() {
      useCellPolling({ while: true, query: QUERY, variables })
      return <>Pending</>
    }
    const StatusCell = create({
      QUERY,
      beforeQuery: () => ({
        client: cell.client,
        variables,
        fetchPolicy: 'cache-first' as const,
      }),
      Success: () => (
        <ApolloProvider client={nested.client}>
          <Child />
        </ApolloProvider>
      ),
    })
    render(
      <ApolloProvider client={outer.client}>
        <StatusCell />
      </ApolloProvider>,
    )
    await advance(3000)
    expect(nested.fetch).toHaveBeenCalledTimes(1)
    expect(cell.fetch).not.toHaveBeenCalled()
    expect(outer.fetch).not.toHaveBeenCalled()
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

test.each([true, false])(
  'polls from a fragment with an explicit query: %s',
  async (explicit) => {
    const provider = makeClient()
    const parentCell = makeClient()
    const { client, fetch, requests } = explicit ? provider : parentCell
    const parentClient = parentCell.client
    const parent = parse(`
      query Orders($limit: Int!) {
        orders(limit: $limit) { ...PendingFilesFragment }
      }
    `)
    const refresh = parse(`
      query CheckFiles($slug: String!) {
        order(slug: $slug) { ...PendingFilesFragment }
      }
    `)
    const order = { __typename: 'Order', id: 0, slug: 'alpha', pending: true }
    const OrderCell = createCell({
      FRAGMENT: parse(
        'fragment PendingFilesFragment on Order { id slug pending }',
      ),
      Success: ({ order }: { order: { slug: string; pending: boolean } }) => {
        useCellPolling(
          explicit
            ? {
                while: order.pending,
                query: refresh,
                variables: { slug: order.slug },
              }
            : { while: order.pending },
        )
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
        client: parentClient,
        variables: { limit: 10 },
        fetchPolicy: 'cache-first' as const,
        context: { tenant: 'store' },
      }),
      Success: ({ orders }: { orders: (typeof order)[] }) => (
        <OrderCell order={orders[0]} />
      ),
    })
    parentClient.writeQuery({
      query: parent,
      variables: { limit: 10 },
      data: { orders: [order] },
    })
    if (explicit) {
      client.writeQuery({
        query: refresh,
        variables: { slug: order.slug },
        data: { order },
      })
    }
    render(
      <ApolloProvider client={provider.client}>
        <ListCell />
      </ApolloProvider>,
    )
    screen.getByText('Pending')
    await advance(3000)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(explicit ? parentCell.fetch : provider.fetch).not.toHaveBeenCalled()
    const [operation] = fetch.mock.calls[0]
    expect(operation.operationName).toBe(explicit ? 'CheckFiles' : 'Orders')
    expect(operation.variables).toEqual(
      explicit ? { slug: 'alpha' } : { limit: 10 },
    )
    expect(operation.getContext().tenant).toBe(explicit ? undefined : 'store')
    const ready = { ...order, pending: false }
    await act(async () => {
      requests[0].next({
        data: explicit ? { order: ready } : { orders: [ready] },
      })
      requests[0].complete()
      await vi.advanceTimersByTimeAsync(5)
    })
    screen.getByText('Ready')
    await advance(3000)
    expect(fetch).toHaveBeenCalledTimes(1)
  },
)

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
  client.writeQuery({ ...options, data: { pending: true } })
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

function renderPoll() {
  const { client, fetch, requests } = makeClient()
  const { rerender, unmount } = renderHook(
    ({ id, active }) =>
      useCellPolling({
        while: active,
        query: QUERY,
        variables: { id },
        pollInterval: 100,
        pollFor: 350,
      }),
    {
      initialProps: { id: 1, active: true },
      wrapper: ({ children }) => (
        <ApolloProvider client={client}>{children}</ApolloProvider>
      ),
    },
  )
  return { client, rerender, unmount, fetch, requests }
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

test('independent hooks keep their own intervals and stop independently', async () => {
  const { client, fetch } = makeClient()
  const { rerender } = renderHook(
    (active) => {
      useCellPolling({
        while: active,
        query: QUERY,
        variables: { id: 1 },
        pollInterval: 100,
      })
      useCellPolling({
        while: true,
        query: QUERY,
        variables: { id: 2 },
        pollInterval: 200,
      })
    },
    {
      initialProps: true,
      wrapper: ({ children }) => (
        <ApolloProvider client={client}>{children}</ApolloProvider>
      ),
    },
  )
  await advance(100)
  rerender(false)
  await advance(100)
  expect(fetch.mock.calls.map(([operation]) => operation.variables)).toEqual([
    { id: 1 },
    { id: 2 },
  ])
})

test('skips prerendering', async () => {
  vi.stubGlobal('__REDWOOD__PRERENDERING', true)
  const { fetch } = renderPoll()
  await advance(500)
  expect(fetch).not.toHaveBeenCalled()
})

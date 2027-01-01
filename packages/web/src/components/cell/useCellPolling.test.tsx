import React, { StrictMode } from 'react'

import { ApolloClient, ApolloLink, InMemoryCache } from '@apollo/client'
import { ApolloProvider } from '@apollo/client/react'
import { act, render, renderHook, screen } from '@testing-library/react'
import { parse } from 'graphql'
import { Subject } from 'rxjs'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type { CreateCellProps } from './cellTypes.js'
import { createCell } from './createCell.js'
import { createSuspendingCell } from './createSuspendingCell.js'
import { useCellPolling } from './useCellPolling.js'

function makeClient(link = ApolloLink.empty()) {
  return new ApolloClient({ cache: new InMemoryCache(), link })
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

describe('Cell polling', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  test.each([false, true])(
    'polls a query Cell until the transformed result is ready (streaming: %s)',
    async (streaming) => {
      vi.stubGlobal('RWJS_ENV', { RWJS_EXP_STREAMING_SSR: streaming })
      const QUERY = parse('query Status { pending }')
      const result = new Subject<ApolloLink.Result>()
      const fetch = vi.fn(() => result)
      const client = makeClient(new ApolloLink(fetch))
      client.writeQuery({ query: QUERY, data: { pending: true } })
      const options: CreateCellProps<Record<string, unknown>> = {
        QUERY,
        beforeQuery: () => ({
          variables: {},
          fetchPolicy: 'cache-first' as const,
        }),
        afterQuery: ({ pending }) => ({ ready: !pending }),
        pollWhile: ({ ready }) => !ready,
        pollInterval: 100,
        Loading: () => <>Loading</>,
        Success: ({ ready }) => <>{ready ? 'Ready' : 'Pending'}</>,
      }
      const StatusCell = streaming
        ? createSuspendingCell(options)
        : createCell(options)

      render(
        <ApolloProvider client={client}>
          <StatusCell />
        </ApolloProvider>,
      )
      screen.getByText('Pending')
      expect(fetch).not.toHaveBeenCalled()
      await advance(100)
      await advance(500)
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(screen.queryByText('Loading')).not.toBeInTheDocument()
      screen.getByText('Pending')
      await act(async () => {
        result.next({ data: { pending: false } })
        result.complete()
        await vi.advanceTimersByTimeAsync(1)
      })
      screen.getByText('Ready')
      await advance(500)
      expect(fetch).toHaveBeenCalledTimes(1)
    },
  )

  test.each([false, true])(
    'pollWhile also stops Apollo polling configured elsewhere (streaming: %s)',
    async (streaming) => {
      vi.stubGlobal('RWJS_ENV', { RWJS_EXP_STREAMING_SSR: false })
      const QUERY = parse('query Completed { pending }')
      const fetch = vi.fn(() => new Subject<ApolloLink.Result>())
      const client = makeClient(new ApolloLink(fetch))
      client.defaultOptions.watchQuery = { pollInterval: 100 }
      client.writeQuery({ query: QUERY, data: { pending: false } })
      const options: CreateCellProps<Record<string, unknown>> = {
        QUERY,
        beforeQuery: () => ({
          variables: {},
          fetchPolicy: 'cache-first' as const,
          ...(streaming && { pollInterval: 100 }),
        }),
        pollWhile: () => false,
        Success: () => <>Complete</>,
      }
      const Cell = streaming
        ? createSuspendingCell(options)
        : createCell(options)
      render(
        <ApolloProvider client={client}>
          <Cell />
        </ApolloProvider>,
      )
      screen.getByText('Complete')
      await advance(500)
      expect(fetch).not.toHaveBeenCalled()
    },
  )

  test.each([false, true])(
    'leaves cache-only Cells offline (default: %s)',
    async (fromClient) => {
      vi.stubGlobal('RWJS_ENV', { RWJS_EXP_STREAMING_SSR: false })
      const QUERY = parse('query Offline { pending }')
      const fetch = vi.fn(() => new Subject<ApolloLink.Result>())
      const client = makeClient(new ApolloLink(fetch))
      client.writeQuery({ query: QUERY, data: { pending: true } })
      if (fromClient) {
        client.defaultOptions.watchQuery = { fetchPolicy: 'cache-only' }
      }
      const OfflineCell = createCell({
        QUERY,
        beforeQuery: () => ({
          variables: {},
          ...(!fromClient && { fetchPolicy: 'cache-only' as const }),
        }),
        pollWhile: () => true,
        Success: () => <>Cached</>,
      })
      render(
        <ApolloProvider client={client}>
          <OfflineCell />
        </ApolloProvider>,
      )
      screen.getByText('Cached')
      await advance(10_000)
      expect(fetch).not.toHaveBeenCalled()
    },
  )

  test.each([false, true])(
    'starts a new deadline for a different query with the same variables (streaming: %s)',
    async (streaming) => {
      vi.stubGlobal('RWJS_ENV', { RWJS_EXP_STREAMING_SSR: false })
      const first = parse('query First { pending }')
      const second = parse('query Second { pending }')
      const fetch = vi.fn(() => new Subject<ApolloLink.Result>())
      const client = makeClient(new ApolloLink(fetch))
      client.writeQuery({ query: first, data: { pending: true } })
      let query = first
      const options: CreateCellProps<Record<string, unknown>> = {
        QUERY: () => query,
        beforeQuery: () => ({ variables: {} }),
        pollWhile: () => true,
        pollFor: 150,
        pollInterval: 100,
        Success: () => <>Pending</>,
      }
      const Cell = streaming
        ? createSuspendingCell(options)
        : createCell(options)
      const view = () => (
        <ApolloProvider client={client}>
          <Cell />
        </ApolloProvider>
      )
      const { rerender } = render(view())
      screen.getByText('Pending')
      await advance(80)
      query = second
      rerender(view())
      await advance(30)
      expect(fetch).not.toHaveBeenCalled()
      await advance(70)
      expect(fetch).toHaveBeenCalledTimes(1)
    },
  )

  test.each([false, true])(
    'respects skipPollAttempt and outstanding requests (streaming: %s)',
    async (streaming) => {
      vi.stubGlobal('RWJS_ENV', { RWJS_EXP_STREAMING_SSR: false })
      const QUERY = parse('query Busy { pending }')
      const fetch = vi.fn(() => new Subject<ApolloLink.Result>())
      const client = makeClient(new ApolloLink(fetch))
      client.writeQuery({ query: QUERY, data: { pending: true } })
      const skipPollAttempt = vi.fn(() => true)
      const options: CreateCellProps<Record<string, unknown>> = {
        QUERY,
        beforeQuery: () => ({ variables: {}, skipPollAttempt }),
        pollWhile: () => true,
        pollInterval: 100,
        Success: () => <>Pending</>,
      }
      const Cell = streaming
        ? createSuspendingCell(options)
        : createCell(options)
      render(
        <ApolloProvider client={client}>
          <Cell />
        </ApolloProvider>,
      )
      await advance(100)
      expect(skipPollAttempt).toHaveBeenCalledTimes(1)
      expect(fetch).not.toHaveBeenCalled()
      skipPollAttempt.mockReturnValue(false)
      const [observable] = client.getObservableQueries()
      const refetch = vi.spyOn(observable, 'refetch')
      void observable.refetch()
      await advance(200)
      expect(refetch).toHaveBeenCalledTimes(1)
    },
  )

  test('a resolved Apollo error ends the run', async () => {
    const client = makeClient()
    const refetch = vi.fn(async () => ({ error: new Error('offline') }))
    renderHook(() => useCellPolling({ active: true, client, refetch }))
    await advance(10_000)
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  test('restarting waits for a pending request', async () => {
    const client = makeClient()
    const request = Promise.withResolvers<void>()
    const refetch = vi.fn(() => request.promise)
    const { result } = renderHook(() =>
      useCellPolling({ active: false, client, refetch }),
    )
    act(() => result.current.startPolling(100))
    await advance(100)
    act(() => result.current.stopPolling())
    act(() => result.current.startPolling(100))
    await advance(300)
    expect(refetch).toHaveBeenCalledTimes(1)
    request.resolve()
    await advance(100)
    expect(refetch).toHaveBeenCalledTimes(2)
  })

  test('preserves the deadline across renders and hidden tabs', async () => {
    const client = makeClient()
    const refetch = vi.fn(async () => {})
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    const { rerender } = renderHook(
      ({ id }) =>
        useCellPolling({
          active: true,
          client,
          variables: { id },
          refetch,
          pollInterval: 100,
          pollFor: 350,
        }),
      { initialProps: { id: 1 }, wrapper: StrictMode },
    )

    await advance(100)
    expect(refetch).toHaveBeenCalledTimes(1)
    hidden.mockReturnValue(true)
    await advance(100)
    rerender({ id: 1 })
    hidden.mockReturnValue(false)
    await advance(1000)
    expect(refetch).toHaveBeenCalledTimes(2)
    rerender({ id: 2 })
    await advance(100)
    expect(refetch).toHaveBeenCalledTimes(3)
  })

  test('a pending request only blocks its own target', async () => {
    const client = makeClient()
    const first = Promise.withResolvers<void>()
    const second = Promise.withResolvers<void>()
    const refetch = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValue(second.promise)
    const { rerender, result } = renderHook(
      ({ id }) =>
        useCellPolling({
          active: true,
          client,
          variables: { id },
          refetch,
          pollInterval: 100,
        }),
      { initialProps: { id: 1 } },
    )
    await advance(100)
    rerender({ id: 2 })
    await advance(100)
    expect(refetch).toHaveBeenCalledTimes(2)
    first.resolve()
    act(() => result.current.startPolling(100))
    await advance(200)
    expect(refetch).toHaveBeenCalledTimes(2)
    second.resolve()
  })

  test('waits for the outstanding poll and never restarts after cleanup', async () => {
    const request = Promise.withResolvers<void>()
    const refetch = vi.fn(() => request.promise)
    const client = makeClient()
    const { unmount } = renderHook(() =>
      useCellPolling({ active: true, client, refetch }),
    )

    await advance(10_000)
    expect(refetch).toHaveBeenCalledTimes(1)
    unmount()
    request.resolve()
    await advance(10_000)
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  test('does not start polling when prerendering', async () => {
    vi.stubGlobal('__REDWOOD__PRERENDERING', true)
    const refetch = vi.fn(async () => {})
    const client = makeClient()
    renderHook(() => useCellPolling({ active: true, client, refetch }))
    await advance(10_000)
    expect(refetch).not.toHaveBeenCalled()
  })

  test('can restart a manual poll at the same interval after an error', async () => {
    const client = makeClient()
    const refetch = vi.fn().mockRejectedValue(new Error('offline'))
    const { result } = renderHook(() =>
      useCellPolling({ active: false, client, refetch }),
    )
    act(() => result.current.startPolling(100))
    await advance(1000)
    expect(refetch).toHaveBeenCalledTimes(1)
    act(() => result.current.startPolling(100))
    await advance(1000)
    expect(refetch).toHaveBeenCalledTimes(2)
  })
})

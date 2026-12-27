import React, { useTransition } from 'react'

import {
  ApolloClient,
  ApolloLink,
  InMemoryCache,
  Observable,
} from '@apollo/client'
import { ApolloProvider, useMutation } from '@apollo/client/react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { parse } from 'graphql'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { fragmentRegistry } from '../../apollo/fragmentRegistry.js'

import { CellCacheContextProvider } from './CellCacheContext.js'
import { CellRefetchProvider, useCellRefetch } from './CellRefetchContext.js'
import { createCell } from './createCell.js'
import { createSuspendingCell } from './createSuspendingCell.js'

// These tests use a real Apollo Client, with a link that stands in for the
// server

interface Server {
  status: string
  failQueries: boolean
  /** The operation name and variables of every operation, in order */
  operations: [name: string | undefined, variables: Record<string, unknown>][]
}

let server: Server

function makeClient() {
  return new ApolloClient({
    cache: new InMemoryCache({ fragments: fragmentRegistry }),
    link: new ApolloLink((operation) => {
      server.operations.push([operation.operationName, operation.variables])

      return new Observable((observer) => {
        // Answers in a later task, like a network request does
        const timer = setTimeout(() => {
          if (operation.operationName === 'CancelOrder') {
            server.status = 'cancelled'
            // The answer says nothing about the order, so the page only shows
            // the new status if its query runs again
            observer.next({ data: { cancelOrder: true } })
          } else if (server.failQueries) {
            observer.error(new Error('Server is down'))
            return
          } else {
            observer.next({
              data: {
                order: { __typename: 'Order', id: 1, status: server.status },
              },
            })
          }

          observer.complete()
        })

        return () => clearTimeout(timer)
      })
    }),
  })
}

const FIND_ORDER = parse(`
  query FindOrder($id: Int!) {
    order(id: $id) {
      id
      ...StatusCellFragment
      ...ActionsCellFragment
    }
  }
`)

const CANCEL_ORDER = parse(`
  mutation CancelOrder {
    cancelOrder
  }
`)

interface OrderProps {
  order: { id: number; status: string }
}

const StatusCell = createCell({
  FRAGMENT: parse(`fragment StatusCellFragment on Order { id status }`),
  displayName: 'StatusCell',
  Success: ({ order }: OrderProps) => <p>Status: {order.status}</p>,
})

function CancelButton() {
  const [refetch, { refetching }] = useCellRefetch()
  const [cancelOrder, { loading }] = useMutation(CANCEL_ORDER, {
    onCompleted: refetch,
  })

  return (
    <button disabled={loading || refetching} onClick={() => cancelOrder()}>
      Cancel order
    </button>
  )
}

const ActionsCell = createCell({
  FRAGMENT: parse(`fragment ActionsCellFragment on Order { id }`),
  displayName: 'ActionsCell',
  Success: () => <CancelButton />,
})

function OrderPage({ order }: OrderProps) {
  return (
    <>
      <StatusCell order={order} />
      <ActionsCell order={order} />
    </>
  )
}

function RefetchButton({ label = 'Refetch' }: { label?: string }) {
  const [refetch, { refetching }] = useCellRefetch()

  return (
    <button disabled={refetching} onClick={refetch}>
      {label}
    </button>
  )
}

function Failure({ error }: { error?: { message: string } }) {
  return (
    <>
      <p>Failure: {error?.message}</p>
      <RefetchButton label="Try again" />
    </>
  )
}

async function renderWithClient(element: React.ReactElement) {
  // Streaming Cells suspend, and React only commits the resolved tree when the
  // render runs inside an awaited `act`
  await act(async () => {
    render(<ApolloProvider client={makeClient()}>{element}</ApolloProvider>)
  })
}

async function click(name: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }))
  })
}

// React and `CellErrorBoundary` log the errors these tests cause on purpose
function silenceExpectedErrors() {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
}

beforeEach(() => {
  globalThis.RWJS_ENV = { RWJS_EXP_STREAMING_SSR: false }
  server = { status: 'open', failQueries: false, operations: [] }
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe.each([
  { kind: 'query Cell', create: createCell },
  { kind: 'streaming query Cell', create: createSuspendingCell },
])('useCellRefetch below a $kind', ({ create }) => {
  test('runs the query again from a component in a fragment Cell', async () => {
    const OrderCell = create({ QUERY: FIND_ORDER, Success: OrderPage })

    await renderWithClient(<OrderCell id={1} />)
    await screen.findByText('Status: open')

    await click('Cancel order')
    await screen.findByText('Status: cancelled')

    // The mutation's data, which `onCompleted` passes to `refetch`, doesn't
    // end up in the query's variables
    expect(server.operations).toEqual([
      ['FindOrder', { id: 1 }],
      ['CancelOrder', {}],
      ['FindOrder', { id: 1 }],
    ])
  })

  test('renders Failure when the refetch fails, without rejecting', async () => {
    silenceExpectedErrors()

    let refetchPromise: Promise<void> | undefined

    const Success = ({ order }: OrderProps) => {
      const [refetch] = useCellRefetch()

      return (
        <>
          <StatusCell order={order} />
          <button onClick={() => (refetchPromise = refetch())}>Refetch</button>
        </>
      )
    }

    const OrderCell = create({ QUERY: FIND_ORDER, Success, Failure })

    await renderWithClient(<OrderCell id={1} />)
    await screen.findByText('Status: open')

    server.failQueries = true
    await click('Refetch')
    await screen.findByText('Failure: Server is down')

    expect(refetchPromise).toBeInstanceOf(Promise)
    await expect(refetchPromise).resolves.toBeUndefined()
  })

  test('runs the query again from a component in Failure', async () => {
    silenceExpectedErrors()
    server.failQueries = true

    const OrderCell = create({ QUERY: FIND_ORDER, Success: OrderPage, Failure })

    await renderWithClient(<OrderCell id={1} />)
    await screen.findByText('Failure: Server is down')

    server.failQueries = false
    await click('Try again')
    await screen.findByText('Status: open')
  })

  test('refetches the nearest query Cell', async () => {
    const InnerCell = create({
      QUERY: parse(`query Inner { order { id status } }`),
      beforeQuery: () => ({ variables: {} }),
      Success: () => <RefetchButton label="Refetch inner" />,
    })
    const OuterCell = create({
      QUERY: parse(`query Outer { order { id status } }`),
      beforeQuery: () => ({ variables: {}, fetchPolicy: 'network-only' }),
      Success: () => (
        <>
          <RefetchButton label="Refetch outer" />
          <InnerCell />
        </>
      ),
    })

    await renderWithClient(<OuterCell />)
    await screen.findByText('Refetch inner')

    server.operations = []
    await click('Refetch inner')
    await vi.waitFor(() => expect(server.operations).toEqual([['Inner', {}]]))

    await vi.waitFor(() =>
      expect(screen.getByText('Refetch outer')).toBeEnabled(),
    )
    server.operations = []
    await click('Refetch outer')
    await vi.waitFor(() => expect(server.operations).toEqual([['Outer', {}]]))
  })
})

/**
 * Clicks the button, and returns every state that's visible to the user from
 * then on, until the button is enabled next to the new status
 */
async function clickAndRecordStates() {
  const states: string[] = []

  const record = () => {
    const button = screen.getByText<HTMLButtonElement>('Cancel order')
    const status = screen.getByText(/^Status: /)
    // A streaming Cell that suspends keeps `Success` in the DOM, but hides it
    const state =
      status.style.display === 'none'
        ? 'Loading'
        : `${status.textContent}, ${button.disabled ? 'busy' : 'ready'}`

    if (states.at(-1) !== state) {
      states.push(state)
    }
  }

  const observer = new MutationObserver(record)
  observer.observe(document.body, {
    attributes: true,
    characterData: true,
    childList: true,
    subtree: true,
  })

  fireEvent.click(screen.getByText('Cancel order'))
  await vi.waitFor(() => {
    expect(states.at(-1)).toBe('Status: cancelled, ready')
  })
  observer.disconnect()

  return states
}

describe('the button that refetches', () => {
  test('is busy until a query Cell has its new data', async () => {
    const OrderCell = createCell({ QUERY: FIND_ORDER, Success: OrderPage })

    await renderWithClient(<OrderCell id={1} />)
    await screen.findByText('Status: open')

    const states = await clickAndRecordStates()

    expect(states[0]).toBe('Status: open, busy')
    expect(states).not.toContain('Status: open, ready')
  })

  test('is busy or hidden until a streaming Cell has its new data', async () => {
    const OrderCell = createSuspendingCell({
      QUERY: FIND_ORDER,
      Loading: () => <>Loading...</>,
      Success: OrderPage,
    })

    await renderWithClient(<OrderCell id={1} />)
    await screen.findByText('Status: open')

    const states = await clickAndRecordStates()

    expect(states[0]).toBe('Status: open, busy')
    expect(states).toContain('Loading')
    expect(states).not.toContain('Status: open, ready')
  })

  test('is busy with `isPending` when a streaming Cell refetches in a transition', async () => {
    const TransitionButton = () => {
      const [refetch] = useCellRefetch()
      const [isPending, startTransition] = useTransition()
      const [cancelOrder, { loading }] = useMutation(CANCEL_ORDER, {
        onCompleted: () => startTransition(refetch),
      })

      return (
        <button disabled={loading || isPending} onClick={() => cancelOrder()}>
          Cancel order
        </button>
      )
    }

    const OrderCell = createSuspendingCell({
      QUERY: FIND_ORDER,
      Loading: () => <>Loading...</>,
      Success: ({ order }: OrderProps) => (
        <>
          <StatusCell order={order} />
          <TransitionButton />
        </>
      ),
    })

    await renderWithClient(<OrderCell id={1} />)
    await screen.findByText('Status: open')

    const states = await clickAndRecordStates()

    expect(states[0]).toBe('Status: open, busy')
    // The transition keeps the current page visible
    expect(states).not.toContain('Loading')
    expect(states).not.toContain('Status: open, ready')
  })
})

describe('useCellRefetch', () => {
  test('keeps `refetching` true until all overlapping calls are done', async () => {
    const finish: (() => void)[] = []
    const cellRefetch = () =>
      new Promise<void>((resolve) => {
        finish.push(resolve)
      })

    const Probe = () => {
      const [refetch, { refetching }] = useCellRefetch()

      return <button onClick={refetch}>{refetching ? 'busy' : 'ready'}</button>
    }

    render(
      <CellRefetchProvider refetch={cellRefetch}>
        <Probe />
      </CellRefetchProvider>,
    )

    await click('ready')
    await click('busy')
    expect(finish).toHaveLength(2)

    await act(async () => finish[1]())
    screen.getByText('busy')

    await act(async () => finish[0]())
    screen.getByText('ready')
  })

  test('does nothing without a query Cell above', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    render(<RefetchButton />)
    await click('Refetch')

    expect(screen.getByText('Refetch')).toBeEnabled()
    expect(warn).not.toHaveBeenCalled()
  })

  test('warns in development without a query Cell above', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    render(<RefetchButton />)
    expect(warn).not.toHaveBeenCalled()

    await click('Refetch')

    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('no Cell with a `QUERY` above'),
    )
  })

  test('returns a callable `refetch` while prerendering', async () => {
    globalThis.__REDWOOD__PRERENDERING = true

    try {
      const OrderCell = createCell({
        QUERY: FIND_ORDER,
        Success: () => <RefetchButton />,
      })

      await renderWithClient(
        <CellCacheContextProvider
          queryCache={{
            'FindOrder_{"id":1}': {
              query: FIND_ORDER,
              hasProcessed: true,
              data: { order: { __typename: 'Order', id: 1, status: 'open' } },
            },
          }}
        >
          <OrderCell id={1} />
        </CellCacheContextProvider>,
      )

      const operationCount = server.operations.length
      await click('Refetch')

      expect(screen.getByText('Refetch')).toBeEnabled()
      expect(server.operations).toHaveLength(operationCount)
    } finally {
      globalThis.__REDWOOD__PRERENDERING = false
    }
  })
})

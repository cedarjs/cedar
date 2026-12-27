import React from 'react'

import {
  ApolloClient,
  ApolloLink,
  InMemoryCache,
  Observable,
} from '@apollo/client'
import { ApolloProvider } from '@apollo/client/react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { parse } from 'graphql'
import { beforeEach, describe, expect, test } from 'vitest'

import { createSuspendingCell } from './createSuspendingCell.js'

// These tests use a real Apollo Client, because what they cover depends on when
// Apollo Client disposes the query reference that the Cell reads from

const QUERY = parse(`
  query FindGreeting($name: String!) {
    greeting(name: $name)
  }
`)

interface QueryResultProps {
  queryResult: {
    refetch: (variables?: Record<string, unknown>) => Promise<unknown>
  }
}

function ignoreError() {}

function Success({
  greeting,
  queryResult,
}: QueryResultProps & { greeting: string }) {
  return (
    <>
      <p>{greeting}</p>
      <button onClick={() => queryResult.refetch().catch(ignoreError)}>
        Refetch
      </button>
    </>
  )
}

interface FailureProps extends QueryResultProps {
  error?: { message: string }
}

function Failure({ error, queryResult }: FailureProps) {
  return (
    <>
      <p>Failure: {error?.message}</p>
      <button onClick={() => queryResult.refetch().catch(ignoreError)}>
        Retry
      </button>
      <button
        onClick={() => queryResult.refetch({ name: 'Bob' }).catch(ignoreError)}
      >
        Retry with Bob
      </button>
    </>
  )
}

const GreetingCell = createSuspendingCell<{ name: string }>({
  QUERY,
  Loading: () => <>Loading...</>,
  Failure,
  Success,
})

/**
 * A client whose link answers asynchronously, like a network request. Answers
 * are numbered, so tests can tell which request the rendered data comes from
 */
function makeNetwork() {
  const network = { online: true, requestCount: 0 }

  const client = new ApolloClient({
    cache: new InMemoryCache(),
    link: new ApolloLink((operation) => {
      const requestNumber = ++network.requestCount
      const { online } = network

      return new Observable((observer) => {
        const timeoutId = setTimeout(() => {
          if (!online) {
            observer.error(new Error('Network down'))
            return
          }

          observer.next({
            data: {
              greeting: `Hello ${operation.variables.name} #${requestNumber}`,
            },
          })
          observer.complete()
        })

        return () => clearTimeout(timeoutId)
      })
    }),
  })

  return { network, client }
}

/** Lets pending requests, and Apollo Client's dispose timers, run */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
}

async function click(name: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }))
  })
}

async function renderAndSettle(element: React.ReactElement) {
  let result: ReturnType<typeof render> | undefined

  await act(async () => {
    result = render(element)
  })
  await settle()

  return result
}

describe('refetching from a streaming Cell’s `Failure`', () => {
  beforeEach(() => {
    globalThis.RWJS_ENV = { RWJS_EXP_STREAMING_SSR: true }
  })

  test('recovers when called as soon as `Failure` mounts', async () => {
    const { network, client } = makeNetwork()

    // Effects run before the timer that Apollo Client starts when `Success`
    // unmounts, so this refetch is in flight when that timer fires
    function RetryingFailure({ error, queryResult }: FailureProps) {
      const { refetch } = queryResult

      React.useEffect(() => {
        // Only retry once, to not loop if the retry fails too
        if (!network.online) {
          network.online = true
          refetch().catch(ignoreError)
        }
      }, [refetch])

      return <p>Failure: {error?.message}</p>
    }

    const RetryingCell = createSuspendingCell<{ name: string }>({
      QUERY,
      Loading: () => <>Loading...</>,
      Failure: RetryingFailure,
      Success,
    })

    await renderAndSettle(
      <ApolloProvider client={client}>
        <RetryingCell name="Ann" />
      </ApolloProvider>,
    )
    await screen.findByText('Hello Ann #1')

    network.online = false
    await click('Refetch')
    await settle()

    await screen.findByText('Hello Ann #3')
    expect(network.requestCount).toBe(3)
  })

  test('uses new variables when called a while after a refetch failed', async () => {
    const { network, client } = makeNetwork()

    await renderAndSettle(
      <ApolloProvider client={client}>
        <GreetingCell name="Ann" />
      </ApolloProvider>,
    )
    await screen.findByText('Hello Ann #1')

    network.online = false
    await click('Refetch')
    await settle()
    await screen.findByText('Failure: Network down')
    await settle()

    network.online = true
    await click('Retry with Bob')
    await settle()

    await screen.findByText('Hello Bob #3')
    expect(network.requestCount).toBe(3)
  })

  test('recovers when the first load failed', async () => {
    const { network, client } = makeNetwork()

    network.online = false
    await renderAndSettle(
      <ApolloProvider client={client}>
        <GreetingCell name="Ann" />
      </ApolloProvider>,
    )
    await screen.findByText('Failure: Network down')

    network.online = true
    await click('Retry')
    await settle()

    await screen.findByText('Hello Ann #2')
    expect(network.requestCount).toBe(2)
  })

  test('recovers again after a retry that failed', async () => {
    const { network, client } = makeNetwork()

    await renderAndSettle(
      <ApolloProvider client={client}>
        <GreetingCell name="Ann" />
      </ApolloProvider>,
    )

    network.online = false
    await click('Refetch')
    await settle()
    await click('Retry')
    await settle()
    await screen.findByText('Failure: Network down')

    network.online = true
    await click('Retry')
    await settle()

    await screen.findByText('Hello Ann #4')
  })
})

describe('a streaming Cell’s query', () => {
  beforeEach(() => {
    globalThis.RWJS_ENV = { RWJS_EXP_STREAMING_SSR: true }
  })

  test('is stopped when the Cell unmounts while rendering `Failure`', async () => {
    const { network, client } = makeNetwork()

    network.online = false
    const result = await renderAndSettle(
      <ApolloProvider client={client}>
        <GreetingCell name="Ann" />
      </ApolloProvider>,
    )
    await screen.findByText('Failure: Network down')
    expect(client.getObservableQueries().size).toBe(1)

    result?.unmount()
    await settle()

    expect(client.getObservableQueries().size).toBe(0)
  })

  test('runs again when a skipped Cell becomes active', async () => {
    const { client } = makeNetwork()

    const SkippableCell = createSuspendingCell<{ name: string; skip: boolean }>(
      {
        QUERY,
        beforeQuery: ({ name, skip }) => ({
          variables: { name },
          skip: Boolean(skip),
        }),
        Loading: () => <>Loading...</>,
        Success,
      },
    )

    const makeElement = (name: string, skip: boolean) => (
      <ApolloProvider client={client}>
        <SkippableCell name={name} skip={skip} />
      </ApolloProvider>
    )

    const result = await renderAndSettle(makeElement('Ann', false))
    await screen.findByText('Hello Ann #1')

    await act(async () => result?.rerender(makeElement('Ann', true)))
    await settle()
    expect(result?.container.innerHTML).toBe('')

    await act(async () => result?.rerender(makeElement('Bob', false)))
    await settle()
    await screen.findByText('Hello Bob #2')
  })

  test('throws a refetch error to the nearest boundary without a `Failure`', async () => {
    const { network, client } = makeNetwork()

    class Boundary extends React.Component<
      { children: React.ReactNode },
      { message?: string }
    > {
      state: { message?: string } = {}

      static getDerivedStateFromError(error: Error) {
        return { message: error.message }
      }

      render() {
        return this.state.message
          ? `Boundary: ${this.state.message}`
          : this.props.children
      }
    }

    const CellWithoutFailure = createSuspendingCell<{ name: string }>({
      QUERY,
      Loading: () => <>Loading...</>,
      Success,
    })

    await renderAndSettle(
      <ApolloProvider client={client}>
        <Boundary>
          <CellWithoutFailure name="Ann" />
        </Boundary>
      </ApolloProvider>,
    )
    await screen.findByText('Hello Ann #1')

    network.online = false
    await click('Refetch')
    await settle()

    await screen.findByText('Boundary: Network down')
  })
})

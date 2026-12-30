import React from 'react'

import type { ApolloClient } from '@apollo/client'
import { gql, InMemoryCache } from '@apollo/client'
import { useApolloClient, useMutation } from '@apollo/client/react'
import { InMemoryCache as StreamingInMemoryCache } from '@apollo/client-react-streaming'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type { CurrentUser, UseAuth } from '@cedarjs/auth'
import { useNoAuth } from '@cedarjs/auth'

import { createCell } from '../components/cell/createCell.js'

import type { GraphQLClientConfigProp } from './apolloLinkTypes.js'
import { CedarApolloProvider } from './CedarApolloProvider.js'
import { CedarApolloProvider as StreamingCedarApolloProvider } from './suspense.js'
import { useCache } from './useCache.js'

globalThis.RWJS_API_GRAPHQL_URL = 'https://example.com/graphql'

interface AuthState {
  loading: boolean
  isAuthenticated: boolean
  currentUser: CurrentUser
}

const LOADING: AuthState = {
  loading: true,
  isAuthenticated: false,
  currentUser: null,
}
const LOGGED_OUT: AuthState = { ...LOADING, loading: false }
const loggedIn = (currentUser: object): AuthState => ({
  loading: false,
  isAuthenticated: true,
  currentUser,
})
const anna = () => loggedIn({ id: 'anna' })
const bert = () => loggedIn({ id: 'bert' })

// Stands in for the app's `AuthProvider`: `setAuth` is what `logIn`, `logOut`
// and `reauthenticate` do to its state
const AuthStateContext = React.createContext<AuthState>(LOADING)
let setAuth: (state: AuthState) => Promise<void>

const AuthProvider = ({
  initialState,
  children,
}: {
  initialState: AuthState
  children: React.ReactNode
}) => {
  const [state, setState] = React.useState(initialState)
  setAuth = (newState) => act(async () => setState(newState))

  return <AuthStateContext value={state}>{children}</AuthStateContext>
}

const useAuth: UseAuth = () => ({
  ...useNoAuth(),
  ...React.useContext(AuthStateContext),
})

// Whose session cookie the browser has. The server answers for this user
let cookie: string | undefined

interface Request {
  operationName: string
  respond: () => Promise<void>
  fail: () => Promise<void>
}

// The requests the server hasn't answered yet
let pending: Request[]
let requestCount: number

function stubServer() {
  vi.stubGlobal(
    'fetch',
    vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      const { operationName } = JSON.parse(String(init?.body))
      const user = cookie ?? 'visitor'
      const data =
        operationName === 'AddNote'
          ? { addNote: { __typename: 'Note', id: 'n1', text: `note ${user}` } }
          : { diary: { __typename: 'Diary', id: user, text: `diary ${user}` } }

      requestCount++

      return new Promise<Response>((resolve, reject) => {
        const settle = (callback: () => void) => async () => {
          pending = pending.filter((r) => r !== request)

          await act(async () => {
            callback()
            // Apollo Client delivers results over a few macrotasks
            await new Promise((resolve) => setTimeout(resolve, 10))
          })
        }

        const request = {
          operationName,
          respond: settle(() =>
            resolve(
              new Response(JSON.stringify({ data }), {
                headers: { 'content-type': 'application/json' },
              }),
            ),
          ),
          fail: settle(() => reject(new Error('offline'))),
        }

        pending.push(request)
      })
    }),
  )
}

async function respondToAll() {
  await waitFor(() => expect(pending).not.toHaveLength(0))

  while (pending.length > 0) {
    await pending[0].respond()
  }
}

const DIARY_QUERY = gql`
  query DiaryQuery {
    diary {
      id
      text
    }
  }
`

const ADD_NOTE = gql`
  mutation AddNote {
    addNote {
      id
      text
    }
  }
`

// Everything the Cell has rendered since the user last changed
let rendered: string[]

const show = (text: string) => {
  rendered.push(text)
  return <p>{text}</p>
}

const providers = [
  {
    name: 'CedarApolloProvider',
    Provider: CedarApolloProvider,
    Cache: InMemoryCache,
  },
  {
    name: 'streaming provider',
    Provider: StreamingCedarApolloProvider,
    Cache: StreamingInMemoryCache,
  },
]

describe.each(providers)('$name when the user changes', (options) => {
  // The two providers differ in the names of the links that `link` functions
  // get, which these tests don't use
  const Provider = options.Provider as typeof CedarApolloProvider
  const streaming = Provider !== CedarApolloProvider

  let client: ApolloClient
  let cache: InMemoryCache
  let addNote: () => Promise<unknown>

  const Capture = () => {
    client = useApolloClient()
    cache = useCache().cache
    addNote = useMutation(ADD_NOTE)[0]
    return null
  }

  async function renderApp({
    auth = anna(),
    graphQLClientConfig,
    withAuth = true,
    rerenderProvider = false,
  }: {
    auth?: AuthState
    graphQLClientConfig?: GraphQLClientConfigProp
    withAuth?: boolean
    // Whether the component that renders the provider uses the auth state too
    rerenderProvider?: boolean
  } = {}) {
    const DiaryCell = createCell({
      QUERY: DIARY_QUERY,
      Loading: ({ queryResult }: any) =>
        show(queryResult?.previousData?.diary.text ?? 'loading'),
      Failure: ({ error }) => show(`failure ${error?.message}`),
      Success: ({ diary }: any) => show(diary.text),
    })

    const App = () => {
      if (rerenderProvider) {
        React.use(AuthStateContext)
      }

      return (
        <Provider
          logLevel="silent"
          graphQLClientConfig={graphQLClientConfig}
          useAuth={withAuth ? useAuth : undefined}
        >
          <Capture />
          <DiaryCell />
        </Provider>
      )
    }

    const app = (
      <AuthProvider initialState={auth}>
        <App />
      </AuthProvider>
    )

    await act(async () => {
      render(app)
    })
  }

  async function changeUser(state: AuthState, newCookie?: string) {
    cookie = newCookie
    rendered = []
    await setAuth(state)
  }

  beforeEach(() => {
    globalThis.RWJS_ENV = { RWJS_EXP_STREAMING_SSR: streaming }
    cookie = 'anna'
    pending = []
    requestCount = 0
    rendered = []
    stubServer()
  })

  afterEach(() => {
    cleanup()
    // The streaming provider keeps its client here
    Reflect.deleteProperty(window, Symbol.for('ApolloClientSingleton'))
    globalThis.RWJS_ENV = {}
    vi.unstubAllGlobals()
  })

  test('logging out empties the cache and fetches what is on the page again', async () => {
    await renderApp()
    await respondToAll()
    screen.getByText('diary anna')

    await changeUser(LOGGED_OUT)

    expect(JSON.stringify(cache.extract())).not.toContain('anna')
    screen.getByText('loading')

    await respondToAll()

    screen.getByText('diary visitor')
    expect([...new Set(rendered)]).toEqual(['loading', 'diary visitor'])
  })

  test('a user never sees the data of the user before', async () => {
    await renderApp()
    await respondToAll()

    await changeUser(bert(), 'bert')
    await respondToAll()

    screen.getByText('diary bert')
    expect([...new Set(rendered)]).toEqual(['loading', 'diary bert'])
  })

  test('a failed request does not show the data of the user before', async () => {
    await renderApp()
    await respondToAll()

    await changeUser(LOGGED_OUT)
    await changeUser(bert(), 'bert')
    await waitFor(() => expect(pending).not.toHaveLength(0))
    while (pending.length > 0) {
      await pending[0].fail()
    }

    screen.getByText('failure offline')
    expect(rendered.join()).not.toContain('anna')
  })

  test('logging in empties the cache of what was fetched for a visitor', async () => {
    cookie = undefined
    await renderApp({ auth: LOGGED_OUT })
    await respondToAll()
    screen.getByText('diary visitor')

    await changeUser(anna(), 'anna')
    await respondToAll()

    screen.getByText('diary anna')
    expect([...new Set(rendered)]).toEqual(['loading', 'diary anna'])
  })

  test('it works when the provider is rendered again too', async () => {
    await renderApp({ rerenderProvider: true })
    await respondToAll()

    await changeUser(LOGGED_OUT)
    await respondToAll()

    screen.getByText('diary visitor')
    expect([...new Set(rendered)]).toEqual(['loading', 'diary visitor'])

    // The user stays the same, so the Cell stays mounted
    await changeUser({ ...LOGGED_OUT })

    expect([...new Set(rendered)]).toEqual(['diary visitor'])
  })

  test('an error that a visitor got is gone after logging in', async () => {
    cookie = undefined
    await renderApp({ auth: LOGGED_OUT })
    await waitFor(() => expect(pending).not.toHaveLength(0))
    while (pending.length > 0) {
      await pending[0].fail()
    }
    screen.getByText('failure offline')

    await changeUser(anna(), 'anna')
    await respondToAll()

    screen.getByText('diary anna')
    expect([...new Set(rendered)]).toEqual(['loading', 'diary anna'])
  })

  test('finding out who is logged in on the first load keeps the cache', async () => {
    await renderApp({ auth: LOADING })
    await respondToAll()
    screen.getByText('diary anna')

    await changeUser(anna(), 'anna')

    expect(rendered).not.toContain('loading')
    screen.getByText('diary anna')
  })

  test('reauthenticating the same user keeps the cache', async () => {
    await renderApp()
    await respondToAll()

    // Auth providers with `loadWhileReauthenticating` do this first
    await changeUser({ ...anna(), loading: true }, 'anna')
    await changeUser({ ...LOADING }, 'anna')
    await changeUser(anna(), 'anna')

    expect(rendered).not.toContain('loading')
    screen.getByText('diary anna')
  })

  test('the answer to a request sent before logging out is not cached', async () => {
    await renderApp()
    await respondToAll()

    const query = client.query({
      query: DIARY_QUERY,
      fetchPolicy: 'network-only',
    })
    const mutation = addNote()
    await waitFor(() => expect(pending).toHaveLength(2))
    const [first, second] = pending

    await changeUser(LOGGED_OUT)
    await first.respond()
    await second.respond()

    // Whoever sent them still gets the answer
    await expect(query).resolves.toMatchObject({
      data: { diary: { text: 'diary anna' } },
    })
    await expect(mutation).resolves.toMatchObject({
      data: { addNote: { text: 'note anna' } },
    })
    expect(JSON.stringify(cache.extract())).not.toContain('anna')
    expect(rendered.join()).not.toContain('anna')
  })

  test('the answer to a mutation sent while logging in is cached', async () => {
    cookie = undefined
    await renderApp({ auth: LOGGED_OUT })
    await respondToAll()

    // `await logIn()` is done before React has rendered the new user, so a
    // mutation right after it starts out as the visitor's
    cookie = 'anna'
    const mutation = addNote()
    await waitFor(() => expect(pending).toHaveLength(1))
    await changeUser(anna(), 'anna')
    await respondToAll()
    await mutation

    expect(cache.extract()['Note:n1']).toMatchObject({ text: 'note anna' })
  })

  test('the cache can also be cleared by hand after logging out', async () => {
    await renderApp()
    await respondToAll()
    const oldClient = client

    await changeUser(LOGGED_OUT)
    await act(async () => {
      await oldClient.clearStore()
    })
    await respondToAll()

    screen.getByText('diary visitor')
    expect(rendered.join()).not.toContain('failure')
    expect(rendered.join()).not.toContain('anna')
  })

  test('a cache passed in graphQLClientConfig is emptied and kept', async () => {
    const ownCache = new options.Cache()
    await renderApp({ graphQLClientConfig: { cache: ownCache } })
    await respondToAll()
    expect(JSON.stringify(ownCache.extract())).toContain('anna')

    await changeUser(LOGGED_OUT)
    expect(ownCache.extract()).toEqual({})

    await respondToAll()
    expect(JSON.stringify(ownCache.extract())).toContain('visitor')
    expect(cache).toBe(ownCache)
  })

  test('nothing is cleared in an app without auth', async () => {
    await renderApp({ withAuth: false })
    await respondToAll()

    await changeUser(LOGGED_OUT, 'anna')

    expect(rendered).not.toContain('loading')
    screen.getByText('diary anna')
    expect(requestCount).toBe(1)
  })
})

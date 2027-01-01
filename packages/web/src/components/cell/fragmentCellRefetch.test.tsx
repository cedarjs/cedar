import React from 'react'

import { ApolloClient, ApolloLink, InMemoryCache } from '@apollo/client'
import { ApolloProvider } from '@apollo/client/react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { parse } from 'graphql'
import { renderToString } from 'react-dom/server'
import { of } from 'rxjs'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { CedarApolloProvider } from '../../apollo/CedarApolloProvider.js'
import { fragmentRegistry } from '../../apollo/fragmentRegistry.js'

import { CellOperationVariablesProvider } from './CellOperationVariablesContext.js'
import { useCellRefetch } from './CellRefetchContext.js'
import type { FragmentCellRefetchProps } from './cellTypes.js'
import { createCell } from './createCell.js'

const FRAGMENT = parse(`
  fragment FileCellFragment on File {
    id
    name(locale: $locale)
  }
`)
const REFETCH = parse(`
  query RefreshFile($id: Int!, $locale: String!) {
    file(id: $id) { ...FileCellFragment }
  }
`)

type FileProps = { file: { id: number; name: string } }
type ControlProps = FileProps & FragmentCellRefetchProps

function Controls({ file, refetch, startPolling, stopPolling }: ControlProps) {
  const [refreshParent] = useCellRefetch()
  return (
    <>
      <p>File: {file?.name}</p>
      <button onClick={refetch}>Refresh</button>
      <button onClick={() => startPolling(100)}>Start</button>
      <button onClick={stopPolling}>Stop</button>
      <button onClick={refreshParent}>Refresh parent</button>
    </>
  )
}

const FileCell = createCell({
  FRAGMENT,
  REFETCH,
  Success: Controls,
  Empty: () => <>No file</>,
})

function makeClient() {
  const requests: [string | undefined, Record<string, unknown>][] = []
  const client = new ApolloClient({
    cache: new InMemoryCache({ fragments: fragmentRegistry }),
    link: new ApolloLink(({ operationName, variables }) => {
      requests.push([operationName, variables])
      return of({
        data: {
          file: {
            __typename: 'File',
            id: operationName === 'FindFolder' ? 0 : variables.id,
            name: operationName === 'FindFolder' ? 'Original' : 'Ready',
          },
        },
      })
    }),
  })
  return { client, requests }
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

describe('fragment Cells with REFETCH', () => {
  beforeEach(() => {
    vi.stubGlobal('RWJS_ENV', { RWJS_EXP_STREAMING_SSR: false })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  test('requires a query to poll a fragment', () => {
    const pollWhile = () => true
    expect(() =>
      createCell({ FRAGMENT, pollWhile, Success: Controls }),
    ).toThrow(/pollWhile.*requires a REFETCH query/)
  })

  test('requires the query to reach the fragment, including through spreads', () => {
    const query = (spread: string) =>
      parse(`
      query Refresh($id: Int!, $locale: String!) {
        file(id: $id) { ${spread} }
      }
      fragment Wrapper on File { ...FileCellFragment }
    `)

    expect(() =>
      createCell({ FRAGMENT, REFETCH: query('id'), Success: Controls }),
    ).toThrow(/must spread.*FileCellFragment/)
    expect(() =>
      createCell({ FRAGMENT, REFETCH: query('...Wrapper'), Success: Controls }),
    ).not.toThrow()
  })

  test('refreshes through a fragment registered by the provider after Cell creation', async () => {
    const Card = createCell({
      FRAGMENT,
      REFETCH: parse(`
        query Refresh($id: Int!, $locale: String!) {
          file(id: $id) { ...Listing }
        }
      `),
      Success: Controls,
    })
    const { client, requests } = makeClient()
    render(
      <CedarApolloProvider
        fragments={[parse('fragment Listing on File { ...FileCellFragment }')]}
        graphQLClientConfig={{ link: client.link }}
      >
        <CellOperationVariablesProvider variables={{ locale: 'sv' }}>
          <Card file={{ __typename: 'File', id: 0, name: 'Original' }} />
        </CellOperationVariablesProvider>
      </CedarApolloProvider>,
    )
    expect(requests).toEqual([])
    fireEvent.click(screen.getByText('Refresh'))
    await screen.findByText('File: Ready')
    expect(requests).toEqual([['Refresh', { id: 0, locale: 'sv' }]])
  })

  test('rejects a registered fragment that does not reach the Cell', () => {
    const Card = createCell({
      FRAGMENT,
      REFETCH: parse(`
        query Refresh($id: Int!) { file(id: $id) { ...Unrelated } }
      `),
      Success: Controls,
    })
    expect(() =>
      render(
        <CedarApolloProvider
          fragments={[parse('fragment Unrelated on File { id }')]}
        >
          <Card file={{ __typename: 'File', id: 0, name: 'Original' }} />
        </CedarApolloProvider>,
      ),
    ).toThrow(/must spread.*FileCellFragment/)
  })

  test('renders a snapshot on the server without a network request', () => {
    const { client, requests } = makeClient()
    const html = renderToString(
      <ApolloProvider client={client}>
        <CellOperationVariablesProvider variables={{ locale: 'en' }}>
          <FileCell file={{ __typename: 'File', id: 1, name: 'Snapshot' }} />
        </CellOperationVariablesProvider>
      </ApolloProvider>,
    )
    expect(html).toContain('Snapshot')
    expect(requests).toEqual([])
  })

  test('refreshes both cache readers without running the parent query', async () => {
    const PreviewCell = createCell({
      FRAGMENT: parse(`
        fragment PreviewCellFragment on File { id name(locale: $locale) }
      `),
      Success: ({ file }: FileProps) => <>Preview: {file.name}</>,
    })
    const FolderCell = createCell<
      { id: number; locale: string; limit: number },
      Record<string, unknown>,
      FileProps
    >({
      QUERY: parse(`
        query FindFolder($id: Int!, $locale: String!, $limit: Int!) {
          file: firstFile(folderId: $id, limit: $limit) {
            ...FileCellFragment
            ...PreviewCellFragment
          }
        }
      `),
      Success: ({ file }: FileProps) => (
        <>
          <FileCell file={file} />
          <PreviewCell file={file} />
        </>
      ),
    })
    const { client, requests } = makeClient()
    const parentVariables = { id: 42, locale: 'sv', limit: 1 }
    render(
      <ApolloProvider client={client}>
        <FolderCell {...parentVariables} />
      </ApolloProvider>,
    )

    await screen.findByText('File: Original')
    screen.getByText('Preview: Original')
    expect(requests).toEqual([['FindFolder', parentVariables]])

    fireEvent.click(screen.getByText('Refresh'))
    await screen.findByText('File: Ready')
    await screen.findByText('Preview: Ready')
    expect(requests).toEqual([
      ['FindFolder', parentVariables],
      ['RefreshFile', { id: 0, locale: 'sv' }],
    ])

    await act(async () => {
      fireEvent.click(screen.getByText('Refresh parent'))
    })
    expect(requests.at(-1)).toEqual(['FindFolder', parentVariables])
  })

  test('starts and stops polling on demand for the current file', async () => {
    vi.useFakeTimers()
    const { client, requests } = makeClient()
    const view = (id: number | null, locale: string, userClient = client) => (
      <ApolloProvider client={userClient}>
        <CellOperationVariablesProvider variables={{ id: 42, locale }}>
          <FileCell file={id === null ? null : { __typename: 'File', id }} />
        </CellOperationVariablesProvider>
      </ApolloProvider>
    )

    const { rerender } = render(view(1, 'en'))
    fireEvent.click(screen.getByText('Start'))
    await advance(100)
    expect(requests).toEqual([['RefreshFile', { id: 1, locale: 'en' }]])
    fireEvent.click(screen.getByText('Stop'))
    await advance(500)
    expect(requests).toHaveLength(1)

    rerender(view(2, 'sv'))
    fireEvent.click(screen.getByText('Start'))
    await advance(100)
    expect(requests.at(-1)).toEqual(['RefreshFile', { id: 2, locale: 'sv' }])

    const otherUser = makeClient()
    rerender(view(2, 'sv', otherUser.client))
    await advance(500)
    expect(requests).toHaveLength(2)
    expect(otherUser.requests).toHaveLength(0)
    fireEvent.click(screen.getByText('Start'))
    await advance(100)
    expect(otherUser.requests).toEqual([
      ['RefreshFile', { id: 2, locale: 'sv' }],
    ])

    rerender(view(null, 'sv', otherUser.client))
    screen.getByText('No file')
    await advance(500)
    expect(otherUser.requests).toHaveLength(1)
  })

  test('polls while the transformed fragment reports pending work', async () => {
    vi.useFakeTimers()
    const PendingCell = createCell({
      FRAGMENT,
      REFETCH,
      afterQuery: ({ file }) => ({
        file,
        pending:
          !!file &&
          typeof file === 'object' &&
          'name' in file &&
          file.name === 'Waiting',
      }),
      pollWhile: ({ pending }) => !!pending,
      pollInterval: 100,
      pollFor: 1_000,
      Success: Controls,
    })
    const { client, requests } = makeClient()
    render(
      <ApolloProvider client={client}>
        <CellOperationVariablesProvider variables={{ locale: 'en' }}>
          <PendingCell file={{ __typename: 'File', id: 1, name: 'Waiting' }} />
        </CellOperationVariablesProvider>
      </ApolloProvider>,
    )

    await advance(99)
    expect(requests).toHaveLength(0)
    // Apollo broadcasts the cache update in a separate task.
    await advance(2)
    screen.getByText('File: Ready')
    await advance(500)
    expect(requests).toEqual([['RefreshFile', { id: 1, locale: 'en' }]])
  })

  test.each([
    [{ name: 'Unknown' }, { id: 42, locale: 'sv' }, /requires an id/],
    [{ id: 1 }, {}, /requires \$locale/],
  ] as const)(
    'rejects missing variables for %o',
    (file, variables, message) => {
      const { client, requests } = makeClient()
      const consoleError = vi
        .spyOn(console, 'error')
        .mockImplementation(() => {})

      try {
        expect(() => {
          render(
            <ApolloProvider client={client}>
              <CellOperationVariablesProvider variables={variables}>
                <FileCell file={file} />
              </CellOperationVariablesProvider>
            </ApolloProvider>,
          )
        }).toThrow(message)
        expect(requests).toHaveLength(0)
      } finally {
        consoleError.mockRestore()
      }
    },
  )
})

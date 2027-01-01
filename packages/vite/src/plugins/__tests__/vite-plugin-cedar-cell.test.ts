import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'

import { cedarCellTransform } from '../vite-plugin-cedar-cell.js'

describe('redwoodCellTransform', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.mocked(console).warn.mockRestore()
  })

  const plugin = cedarCellTransform()

  it('should transform a basic cell with QUERY export', async () => {
    const input = `
      export const QUERY = gql\`
        query UserQuery($id: Int!) {
          user(id: $id) {
            id
            name
          }
        }
      \`

      export const Loading = () => <div>Loading...</div>

      export const Success = ({ user }) => {
        return <div>Hello {user.name}</div>
      }

      export const Failure = ({ error }) => {
        return <div>Error: {error.message}</div>
      }
    `

    // @ts-expect-error The PluginOption type doesn't guarantee transform method exists
    const result = await plugin.transform(input, '/path/to/UserCell.tsx')

    expect(result).toBeTruthy()
    expect(result.code).toContain('import { createCell } from "@cedarjs/web"')
    expect(result.code).toContain('const UserCell = createCell({')
    expect(result.code).toContain('export default UserCell;')
    expect(result.code).toContain('QUERY,')
    expect(result.code).toContain('Loading,')
    expect(result.code).toContain('Success,')
    expect(result.code).toContain('Failure,')
    expect(result.code).toContain('displayName: "UserCell"')
  })

  it('should transform a server cell with data export', async () => {
    const input = `
      export const data = async ({ id }) => {
        return { user: { id, name: 'John' } }
      }

      export const Loading = () => <div>Loading...</div>

      export const Success = ({ user }) => {
        return <div>Hello {user.name}</div>
      }
    `

    // @ts-expect-error The PluginOption type doesn't guarantee transform method exists
    const result = await plugin.transform(input, '/path/to/ServerUserCell.tsx')

    expect(result).toBeTruthy()
    expect(result.code).toContain(
      'import { createServerCell } from "@cedarjs/web/dist/components/cell/createServerCell"',
    )
    expect(result.code).toContain('const ServerUserCell = createServerCell({')
    expect(result.code).toContain('export default ServerUserCell;')
    expect(result.code).toContain('data,')
    expect(result.code).toContain('Loading,')
    expect(result.code).toContain('Success,')
    expect(result.code).toContain('displayName: "ServerUserCell"')
  })

  it('should transform a fragment cell with FRAGMENT export', async () => {
    const input = `
      export const FRAGMENT = gql\`
        fragment AuthorCell_author on User {
          email
          fullName
        }
      \`

      export const Success = ({ author }) => {
        return <div>By {author.fullName}</div>
      }
    `

    // @ts-expect-error The PluginOption type doesn't guarantee transform method exists
    const result = await plugin.transform(input, '/path/to/AuthorCell.tsx')

    expect(result).toBeTruthy()
    expect(result.code).toContain('import { createCell } from "@cedarjs/web"')
    expect(result.code).toContain('const AuthorCell = createCell({')
    expect(result.code).toContain('export default AuthorCell;')
    expect(result.code).toContain('FRAGMENT,')
    expect(result.code).toContain('Success,')
    expect(result.code).toContain('displayName: "AuthorCell"')
  })

  describe('polling exports', () => {
    const fragment = 'export const FRAGMENT = gql`fragment Card on User { id }`'
    const query = 'export const QUERY = gql`query { user { id } }`'
    const polling = `
      export function pollWhile({ user }) { return user.pending }
      export const pollInterval = 500, pollFor = 5000
    `

    function transform(input: string, cellPlugin = plugin) {
      // @ts-expect-error The PluginOption type doesn't guarantee transform method exists
      return cellPlugin.transform(input, '/path/to/UserCell.tsx')
    }

    it('passes the refetch query and polling options to a fragment Cell', () => {
      const result = transform(`
        ${fragment}
        export const REFETCH = gql\`
          query Refresh($id: ID!) { user(id: $id) { ...Card } }
        \`
        ${polling}
      `)

      expect(result.code).toContain(
        'createCell({ FRAGMENT, REFETCH, pollWhile, pollInterval, pollFor,',
      )
    })

    it('polls QUERY even when the Cell also exports a fragment', () => {
      const result = transform(`${fragment}\n${query}\n${polling}`)
      expect(result.code).toContain(
        'createCell({ FRAGMENT, QUERY, pollWhile, pollInterval, pollFor,',
      )
    })

    it('uses the same options and an anonymous export for prerender', () => {
      const result = transform(
        `${fragment}
          export const REFETCH = userDocument
          ${polling}
        `,
        cedarCellTransform({ prerender: true }),
      )
      expect(result.code).toContain(
        'export default createCell({ FRAGMENT, REFETCH, pollWhile, pollInterval, pollFor,',
      )
    })

    describe.each([false, true])(
      'named exports (prerender: %s)',
      (prerender) => {
        const cellPlugin = cedarCellTransform({ prerender })
        function wrap(input: string) {
          return transform(input, cellPlugin)
        }

        it('uses a separately exported REFETCH with inline polling', () => {
          const result = wrap(`${fragment}
            const REFETCH = gql\`query ($id: ID!) { user(id: $id) { ...Card } }\`
            export { REFETCH }
            ${polling}
          `)
          expect(result.code).toContain(
            'createCell({ FRAGMENT, REFETCH, pollWhile,',
          )
        })

        it('passes a separately exported pollWhile to a query Cell', () => {
          const result = wrap(`${query}
            function pollWhile({ user }) { return user.pending }
            export { pollWhile }
          `)
          expect(result.code).toContain('createCell({ QUERY, pollWhile,')
        })

        it('uses the local bindings for aliased exports', () => {
          const result = wrap(`
            import { refresh, pending, Result as UserCell } from './polling'
            export { card as FRAGMENT, refresh as REFETCH, pending as pollWhile, UserCell as Success }
            const card = gql\`fragment Card on User { id }\`
          `)
          expect(result.code).toContain(
            'createCell({ FRAGMENT: card, REFETCH: refresh, pollWhile: pending, Success: UserCell,',
          )
        })

        it('avoids duplicating local names used by the wrapper', () => {
          const result = wrap(`
            import { UserCell, createCell } from './user'
            export { UserCell as QUERY, createCell as pollWhile }
          `)
          expect(result.code).toContain(
            'createCell_({ QUERY: UserCell, pollWhile: createCell,',
          )
          if (!prerender) {
            expect(result.code).toContain('const UserCell_ = createCell_(')
          }
        })

        it('validates documents declared after their export', () => {
          function wrapCell() {
            return wrap(`
              export { card as FRAGMENT, refresh as REFETCH }
              const card = gql\`fragment Card on User { id }\`
              const refresh = gql\`query ($id: ID!) { user(id: $id) { id } }\`
            `)
          }
          expect(wrapCell).toThrow(/UserCell.*REFETCH.*\.\.\.Card/)
        })

        it('skips type-only exports and re-exports without local bindings', () => {
          const result = wrap(`${query}
            import type { Predicate } from './types'
            import { type Duration } from './time'
            type Interval = number
            export { Predicate as pollWhile, type Interval as pollInterval, Duration as pollFor }
            export type { Interval as REFETCH }
            export { Loading } from './components'
          `)
          expect(result.code).toContain('createCell({ QUERY, displayName:')
        })

        it('leaves an explicit default and unrelated modules alone', () => {
          const wrapped = `${query}
            const Wrapped = () => null
            export { Wrapped as default }
          `
          expect(wrap(wrapped)).toBeNull()
          expect(
            wrap(`${query}\nexport { default } from './Wrapped'`),
          ).toBeNull()
          expect(wrap('const REFETCH = 1; export { REFETCH }')).toBeNull()
        })
      },
    )

    it('keeps polling options out of server Cells', () => {
      const result = transform(`export const data = () => ({}); ${polling}`)
      expect(result.code).toContain('createServerCell({ data, displayName:')
    })

    it('requires REFETCH for fragment polling', () => {
      expect(() => transform(`${fragment}\n${polling}`)).toThrow(
        /UserCell.*pollWhile.*REFETCH/,
      )
    })

    it.each([query, 'export const data = () => ({})'])(
      'rejects REFETCH alongside %s',
      (other) => {
        expect(() =>
          transform(`${fragment}\n${other}\nexport const REFETCH = document`),
        ).toThrow(/UserCell.*REFETCH.*fragment Cell/)
      },
    )

    it('requires a query that spreads the Cell fragment', () => {
      expect(() =>
        transform(`import { gql } from 'graphql-tag'
          ${fragment}
          export const REFETCH = graphql(
            'query ($id: ID!) { user(id: $id) { ...Other } } fragment Other on User { id }',
            [FRAGMENT],
          ) as TypedDocumentNode
        `),
      ).toThrow(/UserCell.*REFETCH.*\.\.\.Card/)
      expect(() =>
        transform(`${fragment}
          export const REFETCH = gql\`mutation { save { ...Card } }\`
        `),
      ).toThrow(/UserCell.*REFETCH.*query/)
      expect(() =>
        transform(`${fragment}
          export const REFETCH = gql\`query { viewer { ...Card } }\`
        `),
      ).toThrow(/UserCell.*REFETCH.*\$id/)
    })

    it('defers dynamic documents to the Cell', () => {
      const result = transform(`${fragment}
        export const REFETCH = gql\`query { user { \${selection} } }\`
      `)
      expect(result.code).toContain('createCell({ FRAGMENT, REFETCH,')
    })

    it('leaves document lookups for runtime validation', () => {
      const result = transform(`${fragment}
        export const REFETCH = getDocument('RefreshUser')
      `)
      expect(result.code).toContain('createCell({ FRAGMENT, REFETCH,')
    })

    it('leaves unrelated components with a REFETCH constant alone', () => {
      expect(transform('export const REFETCH = 1')).toBeNull()
    })

    it('defers a spread through a registered fragment to the Cell', () => {
      const result = transform(`${fragment}
        export const REFETCH = gql\`query ($id: ID!) { user(id: $id) { ...Details } }\`
      `)
      expect(result.code).toContain('createCell({ FRAGMENT, REFETCH,')
    })

    it('allows a spread reached through another fragment', () => {
      const result = transform(`${fragment}
        export const REFETCH = gql\`
          query ($id: ID!) { user(id: $id) { ...Details } }
          fragment Details on User { ...Card }
        \`
      `)
      expect(result.code).toContain('createCell({ FRAGMENT, REFETCH,')
    })
  })

  it('should not transform files that do not end with Cell', async () => {
    const input = `
      export const QUERY = gql\`query { users { id } }\`
      export const Success = ({ users }) => <div>{users.length}</div>
    `

    // @ts-expect-error The PluginOption type doesn't guarantee transform method exists
    const result = await plugin.transform(input, '/path/to/UserComponent.tsx')

    expect(result).toBeNull()
  })

  it('should not transform cells that already have a default export', async () => {
    const input = `
      export const QUERY = gql\`query { users { id } }\`
      export const Success = ({ users }) => <div>{users.length}</div>
      export default function MyCell() { return null }
    `

    // @ts-expect-error The PluginOption type doesn't guarantee transform method exists
    const result = await plugin.transform(input, '/path/to/MyCell.tsx')

    expect(result).toBeNull()
  })

  it('should not transform files without QUERY or data exports', async () => {
    const input = `
      export const Loading = () => <div>Loading...</div>
      export const Success = () => <div>Success</div>
    `

    // @ts-expect-error The PluginOption type doesn't guarantee transform method exists
    const result = await plugin.transform(input, '/path/to/NotACell.tsx')

    expect(result).toBeNull()
  })

  it('should handle function declarations', async () => {
    const input = `
      export const QUERY = gql\`query { users { id } }\`

      export function Loading() {
        return <div>Loading...</div>
      }

      export function Success({ users }) {
        return <div>{users.length}</div>
      }

      export function Failure({ error }) {
        return <div>Error: {error.message}</div>
      }
    `

    // @ts-expect-error The PluginOption type doesn't guarantee transform method exists
    const result = await plugin.transform(input, '/path/to/UsersCell.tsx')

    expect(result).toBeTruthy()
    expect(result.code).toContain('import { createCell } from "@cedarjs/web"')
    expect(result.code).toContain('const UsersCell = createCell({')
    expect(result.code).toContain('export default UsersCell;')
    expect(result.code).toContain('QUERY,')
    expect(result.code).toContain('Loading,')
    expect(result.code).toContain('Success,')
    expect(result.code).toContain('Failure,')
    expect(result.code).toContain('displayName: "UsersCell"')
  })

  it('should handle all possible cell exports', async () => {
    const input = `
      export const beforeQuery = (props) => ({ ...props, enhanced: true })
      export const QUERY = gql\`query { users { id } }\`
      export const isEmpty = (data) => !data.users.length
      export const afterQuery = (data) => ({ ...data, processed: true })
      export const Loading = () => <div>Loading...</div>
      export const Success = ({ users }) => <div>{users.length}</div>
      export const Failure = ({ error }) => <div>Error</div>
      export const Empty = () => <div>No data</div>
    `

    // @ts-expect-error The PluginOption type doesn't guarantee transform method exists
    const result = await plugin.transform(input, '/path/to/CompleteCell.tsx')

    expect(result).toBeTruthy()
    expect(result.code).toContain('beforeQuery,')
    expect(result.code).toContain('QUERY,')
    expect(result.code).toContain('isEmpty,')
    expect(result.code).toContain('afterQuery,')
    expect(result.code).toContain('Loading,')
    expect(result.code).toContain('Success,')
    expect(result.code).toContain('Failure,')
    expect(result.code).toContain('Empty,')
    expect(result.code).toContain('displayName: "CompleteCell"')
  })

  it('should handle cells with .js extension', async () => {
    const input = `
      export const QUERY = gql\`query { users { id } }\`
      export const Success = ({ users }) => <div>{users.length}</div>
    `

    // @ts-expect-error The PluginOption type doesn't guarantee transform method exists
    const result = await plugin.transform(input, '/path/to/UsersCell.js')

    expect(result).toBeTruthy()
    expect(result.code).toContain('displayName: "UsersCell"')
  })

  it('should handle cells with .jsx extension', async () => {
    const input = `
      export const QUERY = gql\`query { users { id } }\`
      export const Success = ({ users }) => <div>{users.length}</div>
    `

    // @ts-expect-error The PluginOption type doesn't guarantee transform method exists
    const result = await plugin.transform(input, '/path/to/UsersCell.jsx')

    expect(result).toBeTruthy()
    expect(result.code).toContain('displayName: "UsersCell"')
  })

  it('should gracefully handle parse errors', async () => {
    const input = `
      export const QUERY = gql\`query { users { id } }\`
      export const Success = ({ users }) => <div>{users.length}</div>
      // This is invalid syntax
      export const Invalid = {{{
    `

    // @ts-expect-error The PluginOption type doesn't guarantee transform method exists
    const result = await plugin.transform(input, '/path/to/BrokenCell.tsx')

    expect(result).toBeNull()
  })
})

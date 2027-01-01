import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const { mockPrismaClientPath } = await vi.hoisted(async () => {
  const path = await import('node:path')

  return {
    mockPrismaClientPath: path.resolve(
      import.meta.dirname,
      '__fixtures__/graphqlCodeGen/mockPrismaClient.mjs',
    ),
  }
})

import { dedent } from 'ts-dedent'
import ts from 'typescript'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'

import type * as ProjectConfig from '@cedarjs/project-config'

import { generateTypeDefGraphQLWeb } from '../generate/graphqlCodeGen.js'
import { generateGraphQLSchema } from '../generate/graphqlSchema.js'
import { generateMirrorCells } from '../generate/typeDefinitions.js'

import { copyFixture } from './copyFixture.js'

vi.mock('@cedarjs/project-config', async (importOriginal) => {
  const originalProjectConfig = await importOriginal<typeof ProjectConfig>()

  return {
    ...originalProjectConfig,
    resolveGeneratedPrismaClient: () =>
      Promise.resolve({ clientPath: mockPrismaClientPath, error: undefined }),
  }
})

const FIXTURE_PATH = path.resolve(
  __dirname,
  '../../../../__fixtures__/example-todo-main',
)
const WEB_CELL_TYPES_PATH = path.resolve(
  __dirname,
  '../../../web/src/components/cell',
)

const SCHEMA = dedent`
  export const schema = gql\`
    interface Node {
      id: ID!
    }

    type Company {
      id: ID!
      name: String!
      phone: String
    }

    type User implements Node {
      id: ID!
      email: String!
      company: Company
    }

    type Post implements Node {
      id: ID!
      title: String!
      author: User!
      reviewers: [User!]!
    }

    union SearchHit = User | Post

    type Query {
      post(id: ID!): Post @skipAuth
      node(id: ID!): Node @skipAuth
      search: [SearchHit!]! @skipAuth
    }
  \`
`

const CELLS = {
  // Its FRAGMENT is also spread in its own file, where the fields are readable
  AuthorCell: dedent`
    import type { AuthorCellFragment, RefreshAuthor } from 'types/graphql'

    export const FRAGMENT = gql\`
      fragment AuthorCellFragment on User {
        id
        email
        company {
          id
          name
        }
      }
    \`

    export const REFRESH = gql\`
      query RefreshAuthor($id: ID!) {
        post(id: $id) {
          author {
            ...AuthorCellFragment
          }
        }
      }
    \`

    export const refreshedEmail = (data: RefreshAuthor) =>
      data.post?.author.email

    export const Success = ({ user }: { user: AuthorCellFragment }) =>
      user.email
  `,
  // A fragment Cell with a fragment Cell of its own
  PostCell: dedent`
    import type { PostCellFragment } from 'types/graphql'

    import AuthorCell from 'src/components/AuthorCell'

    export const FRAGMENT = gql\`
      fragment PostCellFragment on Post {
        id
        title
        author {
          id
          ...AuthorCellFragment
        }
      }
    \`

    export const Success = ({ post }: { post: PostCellFragment }) => {
      // @ts-expect-error Only AuthorCell lists the email
      post.author.email

      return AuthorCell({ user: post.author })
    }
  `,
  NodeCell: dedent`
    import type { NodeCellFragment } from 'types/graphql'

    export const FRAGMENT = gql\`
      fragment NodeCellFragment on Node {
        id
        ... on User {
          email
        }
        ... on Post {
          title
        }
      }
    \`

    export const Success = ({ node }: { node: NodeCellFragment }) => node.id
  `,
  SearchHitCell: dedent`
    import type { SearchHitCellFragment } from 'types/graphql'

    export const FRAGMENT = gql\`
      fragment SearchHitCellFragment on SearchHit {
        ... on User {
          email
        }
        ... on Post {
          title
        }
      }
    \`

    export const Success = ({
      searchHit,
    }: {
      searchHit: SearchHitCellFragment
    }) => searchHit
  `,
  FindPostCell: dedent`
    import type { FindPost } from 'types/graphql'

    import type { CellSuccessProps, WithFragments } from '@cedarjs/web'

    import AuthorCell from 'src/components/AuthorCell'
    import NodeCell from 'src/components/NodeCell'
    import PostCell from 'src/components/PostCell'
    import SearchHitCell from 'src/components/SearchHitCell'

    const COMPANY_FIELDS = gql\`
      fragment CompanyFields on Company {
        id
        phone
      }
    \`

    export const QUERY = gql\`
      query FindPost($id: ID!) {
        post(id: $id) {
          id
          author {
            id
            company {
              ...CompanyFields
            }
            ...AuthorCellFragment
          }
          reviewers {
            ...AuthorCellFragment
          }
          ...PostCellFragment
        }
        node(id: $id) {
          ...NodeCellFragment
        }
        search {
          ...SearchHitCellFragment
        }
      }
      \${COMPANY_FIELDS}
    \`

    export const Success = ({
      post,
      node,
      search,
    }: CellSuccessProps<FindPost>) => {
      if (!post || !node) {
        return null
      }

      // From a fragment that isn't a Cell's
      post.author.company?.phone

      // @ts-expect-error Only AuthorCell lists the email
      post.author.email

      // @ts-expect-error Only AuthorCell lists the email
      post.reviewers[0].email

      // @ts-expect-error Only AuthorCell lists the company's name
      post.author.company?.name

      // @ts-expect-error Only PostCell lists the title
      post.title

      // @ts-expect-error This object doesn't have AuthorCell's data
      AuthorCell({ user: { id: post.author.id } })

      // @ts-expect-error This object has another Cell's data
      AuthorCell({ user: post })

      return [
        PostCell({ post }),
        AuthorCell({ user: post.author }),
        post.reviewers.map((user) => AuthorCell({ user })),
        NodeCell({ node }),
        search.map((searchHit) => SearchHitCell({ searchHit })),
      ]
    }

    export const standard = (): WithFragments<FindPost> => ({
      post: {
        id: '1',
        title: 'Hello',
        author: {
          id: '2',
          email: 'kris@example.com',
          company: { id: '3', name: 'Cedar', phone: null },
        },
        reviewers: [{ id: '4', email: 'alex@example.com', company: null }],
      },
      node: { id: '1', title: 'Hello' },
      search: [{ email: 'kris@example.com' }, { title: 'Hello' }],
    })

    export const renderStandard = () => Success(standard())

    export const standardWithoutEmail = (): WithFragments<FindPost> => ({
      post: {
        id: '1',
        title: 'Hello',
        // @ts-expect-error The email is missing
        author: { id: '2', company: null },
        reviewers: [],
      },
      node: null,
      search: [],
    })
  `,
}

let projectPath: string

beforeAll(() => {
  projectPath = fs.mkdtempSync(path.join(os.tmpdir(), 'cedar-masking-'))
  copyFixture(FIXTURE_PATH, projectPath)
  process.env.CEDAR_CWD = projectPath

  fs.writeFileSync(
    path.join(projectPath, 'api/src/graphql/posts.sdl.ts'),
    SCHEMA,
  )

  for (const [name, source] of Object.entries(CELLS)) {
    const cellDir = path.join(projectPath, 'web/src/components', name)
    fs.mkdirSync(cellDir, { recursive: true })
    fs.writeFileSync(path.join(cellDir, `${name}.tsx`), source)
  }
})

afterAll(() => {
  delete process.env.CEDAR_CWD
  fs.rmSync(projectPath, { recursive: true, force: true })
})

test("a parent Cell's types don't include the fields of its child Cells", async () => {
  await generateGraphQLSchema()
  const { errors } = await generateTypeDefGraphQLWeb()
  expect(errors).toEqual([])
  generateMirrorCells()

  const ambientTypes = path.join(projectPath, 'ambient.d.ts')
  const webTypes = path.join(projectPath, 'cedarWeb.d.ts')
  const dbTypes = path.join(projectPath, 'db.d.ts')

  fs.writeFileSync(
    ambientTypes,
    'declare function gql(strings: TemplateStringsArray, ...values: unknown[]): unknown',
  )
  fs.writeFileSync(
    webTypes,
    dedent`
      export type * from 'web-cell-types/cellTypes'
      export type * from 'web-cell-types/fragmentTypes'
    `,
  )
  fs.writeFileSync(
    dbTypes,
    dedent`
      export declare namespace Prisma {
        type JsonValue = unknown
        type JsonObject = { [key: string]: unknown }
      }
    `,
  )

  const cellFiles = Object.keys(CELLS).map((name) =>
    path.join(projectPath, 'web/src/components', name, `${name}.tsx`),
  )
  const mirrorPath = path.join(projectPath, '.cedar/types/mirror/web/src')

  const program = ts.createProgram([ambientTypes, ...cellFiles], {
    target: ts.ScriptTarget.ES2023,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.Preserve,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
    // The same mapping to the mirror types as in an app's web/tsconfig.json
    rootDirs: [path.join(projectPath, 'web/src'), mirrorPath],
    paths: {
      'src/*': [
        path.join(projectPath, 'web/src/*'),
        path.join(mirrorPath, '*'),
      ],
      'types/*': [path.join(projectPath, 'web/types/*')],
      '$api/src/lib/db': [dbTypes],
      '@cedarjs/web': [webTypes],
      'web-cell-types/*': [path.join(WEB_CELL_TYPES_PATH, '*')],
    },
  })

  const typeErrors = cellFiles.flatMap((file) => {
    const sourceFile = program.getSourceFile(file)

    return [
      ...program.getSyntacticDiagnostics(sourceFile),
      ...program.getSemanticDiagnostics(sourceFile),
    ].map(({ messageText, start }) => {
      const line = sourceFile?.getLineAndCharacterOfPosition(start ?? 0).line
      const message = ts.flattenDiagnosticMessageText(messageText, '\n')

      return `${path.basename(file)}:${(line ?? 0) + 1}: ${message}`
    })
  })

  expect(typeErrors).toEqual([])
})

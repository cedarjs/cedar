import { GraphQLObjectType, GraphQLSchema, GraphQLString } from 'graphql'
import { gql } from 'graphql-tag'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createLogger } from '@cedarjs/api/logger'

import { createGraphQLServer } from '../createGraphQLServer.js'
import { createValidatorDirective } from '../directives/makeDirectives.js'
import {
  assertSchemaHasDirectives,
  DIRECTIVE_REQUIRED_ERROR_MESSAGE,
} from '../rootFieldDirectives.js'
import type { GraphQLYogaOptions } from '../types.js'

vi.mock('@cedarjs/realtime', () => ({
  useCedarRealtime: vi.fn(() => ({})),
}))

const skipAuthSchema = gql`
  directive @skipAuth on FIELD_DEFINITION
`

const directives = {
  skipAuth_directive: {
    schema: skipAuthSchema,
    skipAuth: createValidatorDirective(skipAuthSchema, () => {}),
  },
}

function sdlsFor(schema: ReturnType<typeof gql>) {
  return { test: { schema, resolvers: {} } }
}

const logger = createLogger({ options: { level: 'silent' } })
const onException = vi.fn()

function startServer(options: Partial<GraphQLYogaOptions>) {
  return createGraphQLServer({
    loggerConfig: { logger },
    sdls: {},
    services: {},
    directives,
    onException,
    ...options,
  })
}

/** Starts a server that should crash, and returns the error it logs */
async function getStartError(options: Partial<GraphQLYogaOptions>) {
  await expect(startServer(options)).rejects.toThrow('process.exit(1)')

  expect(onException).toHaveBeenCalledOnce()
  expect(logger.fatal).toHaveBeenCalledOnce()

  const error: unknown = vi.mocked(logger.fatal).mock.calls[0][0]

  if (!(error instanceof Error)) {
    throw new Error('Expected the server to log an Error')
  }

  return error.message
}

beforeEach(() => {
  vi.spyOn(logger, 'fatal')
  // Throwing keeps the server from starting, like exiting does
  vi.spyOn(process, 'exit').mockImplementation((code) => {
    throw new Error(`process.exit(${code})`)
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  onException.mockClear()
})

describe('starting a server with unprotected root fields', () => {
  it('crashes and names every unprotected query and mutation', async () => {
    const message = await getStartError({
      sdls: sdlsFor(gql`
        type Query {
          posts: [String!]!
          publicPosts: [String!]! @skipAuth
        }

        type Mutation {
          createPost: String
          deletePost: String @skipAuth
        }
      `),
    })

    expect(message).toBe(
      `${DIRECTIVE_REQUIRED_ERROR_MESSAGE} for\n- posts Query\n- createPost Mutation \n`,
    )
  })

  it('crashes for SDL added through schemaOptions', async () => {
    const message = await getStartError({
      schemaOptions: { typeDefs: 'extend type Query { extra: String }' },
    })

    expect(message).toContain('- extra Query')
  })

  it('crashes for a schema built in code and added through schemaOptions', async () => {
    const message = await getStartError({
      schemaOptions: {
        typeDefs: new GraphQLSchema({
          query: new GraphQLObjectType({
            name: 'Query',
            fields: {
              unprotected: { type: GraphQLString },
              // graphql-tools turns this extension into a directive in the SDL
              protected: {
                type: GraphQLString,
                extensions: { directives: { skipAuth: {} } },
              },
            },
          }),
        }),
      },
    })

    expect(message).toContain('- unprotected Query')
    expect(message).not.toContain('- protected Query')
  })

  it('checks root types with other names than the default ones', async () => {
    const message = await getStartError({
      schemaOptions: {
        typeDefs: `
          schema { mutation: Changes }
          type Changes { deleteAll: String }
        `,
      },
    })

    expect(message).toContain('- deleteAll Changes')
  })

  it('only exempts the built-in names on Query', async () => {
    const message = await getStartError({
      sdls: sdlsFor(gql`
        type Mutation {
          currentUser: String
        }
      `),
    })

    expect(message).toContain('- currentUser Mutation')
  })

  it("does not count GraphQL's built-in directives as protection", async () => {
    const message = await getStartError({
      sdls: sdlsFor(gql`
        type Query {
          oldPosts: String @deprecated(reason: "Use posts")
          oldPublicPosts: String @deprecated(reason: "Use posts") @skipAuth
        }
      `),
    })

    expect(message).toContain('- oldPosts Query')
    expect(message).not.toContain('- oldPublicPosts Query')
  })

  it('crashes for unprotected subscriptions when realtime is not set up', async () => {
    const message = await getStartError({
      sdls: sdlsFor(gql`
        type Subscription {
          newMessage: String
        }
      `),
    })

    expect(message).toContain('- newMessage Subscription')
  })

  it('crashes for unprotected subscriptions when realtime is set up', async () => {
    const message = await getStartError({
      realtime: {
        subscriptions: {
          subscriptions: {
            newMessage_newMessage: {
              schema: gql`
                type Subscription {
                  newMessage: String
                }
              `,
              newMessage: { newMessage: { subscribe: () => {} } },
            },
          },
        },
      },
    })

    expect(message).toContain('- newMessage Subscription')
  })
})

describe('starting a server with protected root fields', () => {
  it('starts when every field has a directive', async () => {
    const { yoga } = await startServer({
      sdls: sdlsFor(gql`
        type Post {
          title: String
        }

        type Query {
          posts: [Post!]! @skipAuth
        }

        type Mutation {
          createPost: Post @skipAuth
        }

        type Subscription {
          newPost: Post @skipAuth
        }
      `),
      realtime: { subscriptions: {} },
    })

    expect(yoga).toBeTruthy()
    expect(process.exit).not.toHaveBeenCalled()
  })

  it('starts without directives on the built-in queries', async () => {
    const { yoga } = await startServer({
      sdls: sdlsFor(gql`
        type Query {
          cedarjs: String
          currentUser: JSON
        }
      `),
    })

    expect(yoga).toBeTruthy()
    expect(process.exit).not.toHaveBeenCalled()
  })
})

describe('assertSchemaHasDirectives', () => {
  it('counts a field without an AST node as unprotected', () => {
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Query',
        fields: { fromCode: { type: GraphQLString } },
      }),
    })

    expect(schema.getQueryType()?.getFields().fromCode.astNode).toBeUndefined()
    expect(() => assertSchemaHasDirectives(schema)).toThrow('- fromCode Query')
  })
})

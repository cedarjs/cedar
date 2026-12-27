import path from 'node:path'

import gql from 'graphql-tag'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createLogger } from '@cedarjs/api/logger'
import { createValidatorDirective } from '@cedarjs/graphql-server'
import type { GraphQLYogaOptions } from '@cedarjs/graphql-server/types'

import { createFastifyInstance } from '../fastify.js'
import { cedarFastifyGraphQLServer } from '../plugins/graphql.js'

const BODY_LIMIT = 10_000

const upload = vi.fn(async ({ file }: { file: File }) => {
  const bytes = Buffer.from(await file.arrayBuffer())
  return `${file.name} ${file.type} ${bytes.toString('hex')}`
})

const graphqlOptions: GraphQLYogaOptions = {
  loggerConfig: {
    logger: createLogger({ options: { level: 'fatal' } }),
    options: {},
  },
  sdls: {
    uploads: {
      schema: gql`
        type Query {
          ping: String @skipAuth
        }

        type Mutation {
          upload(file: File!): String @skipAuth
        }
      `,
      resolvers: {},
    },
  },
  directives: {
    skipAuth: {
      default: createValidatorDirective(
        gql`
          directive @skipAuth on FIELD_DEFINITION
        `,
        () => {},
      ),
    },
  },
  services: { uploads: { ping: () => 'pong', upload } },
}

/**
 * Creates a request body the way `apollo-upload-client` does. See
 * https://github.com/jaydenseric/graphql-multipart-request-spec
 */
async function createUpload(bytes: Uint8Array) {
  const form = new FormData()
  form.set(
    'operations',
    JSON.stringify({
      query: 'mutation ($file: File!) { upload(file: $file) }',
      variables: { file: null },
    }),
  )
  form.set('map', JSON.stringify({ 1: ['variables.file'] }))
  form.set('1', new File([bytes], 'avatar.png', { type: 'image/png' }))

  const request = new Request('http://localhost', {
    method: 'POST',
    body: form,
  })

  return {
    headers: { 'content-type': request.headers.get('content-type') ?? '' },
    payload: Buffer.from(await request.arrayBuffer()),
  }
}

describe('GraphQL multipart requests', () => {
  let fastify: Awaited<ReturnType<typeof createFastifyInstance>>

  beforeEach(async () => {
    vi.stubEnv(
      'CEDAR_CWD',
      path.join(__dirname, './fixtures/graphql/cedar-app'),
    )
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'info').mockImplementation(() => {})
    upload.mockClear()

    fastify = await createFastifyInstance({ bodyLimit: BODY_LIMIT })
    await fastify.register(cedarFastifyGraphQLServer, {
      cedar: { graphql: graphqlOptions },
    })
  })

  afterEach(async () => {
    await fastify.close()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('passes uploaded files on to the service unchanged', async () => {
    // These bytes aren't valid UTF-8, so they'd change if the body was handled
    // as text
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe])

    const response = await fastify.inject({
      method: 'POST',
      url: '/graphql',
      ...(await createUpload(bytes)),
    })

    expect(response.json().data).toEqual({
      upload: 'avatar.png image/png 89504e4700fffe',
    })
    expect(response.statusCode).toBe(200)
  })

  it('rejects uploads that are larger than the body limit', async () => {
    const response = await fastify.inject({
      method: 'POST',
      url: '/graphql',
      ...(await createUpload(new Uint8Array(BODY_LIMIT))),
    })

    expect(response.statusCode).toBe(413)
    expect(upload).not.toHaveBeenCalled()
  })
})

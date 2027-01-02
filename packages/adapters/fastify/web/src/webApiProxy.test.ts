import * as fs from 'node:fs'
import * as path from 'node:path'
import * as zlib from 'node:zlib'

import Fastify from 'fastify'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { getPaths } from '@cedarjs/project-config'

import { redwoodFastifyWeb } from './web.js'

// The first two bytes, "80", happen to form a valid zlib (deflate) header.
// dbAuth's `getToken` responds with the user's id as a plain string, so a
// user id like this one is a body that can start with those bytes
const userId = '806adb73-5f54-4678-af45-fe0eaac0e2db'

// Big enough to be above @fastify/compress' default 1024 byte threshold
const largeBody = `${userId}\n`.repeat(60)
const largeJsonBody = JSON.stringify({
  data: Array.from({ length: 100 }, (_, i) => ({ id: i, name: `item ${i}` })),
})

let originalCedarCwd: string | undefined
let apiFastify: FastifyInstance
let webFastify: FastifyInstance

beforeAll(async () => {
  originalCedarCwd = process.env.CEDAR_CWD
  process.env.CEDAR_CWD = path.join(__dirname, '__tests__/__fixtures__/main')

  apiFastify = Fastify()
  apiFastify.get('/auth', (_req, reply) => {
    reply.header('content-type', 'application/json')
    reply.send(Buffer.from(userId))
  })
  apiFastify.get('/large', (_req, reply) => {
    reply.header('content-type', 'application/json')
    reply.send(Buffer.from(largeBody))
  })
  apiFastify.get('/large-json', (_req, reply) => {
    reply.header('content-type', 'application/json')
    reply.send(Buffer.from(largeJsonBody))
  })
  apiFastify.get('/pre-gzipped', (_req, reply) => {
    reply.header('content-type', 'application/json')
    reply.header('content-encoding', 'gzip')
    reply.send(zlib.gzipSync(largeJsonBody))
  })
  apiFastify.route({
    method: 'QUERY',
    url: '/graphql',
    handler: (req, reply) => {
      reply.send({ method: req.method, body: req.body })
    },
  })
  await apiFastify.listen({ port: 0, host: '127.0.0.1' })

  const address = apiFastify.server.address()

  if (address === null || typeof address === 'string') {
    throw new Error('Expected the api server to listen on a TCP port')
  }

  webFastify = Fastify()
  await webFastify.register(redwoodFastifyWeb, {
    redwood: {
      apiUrl: '/.api/functions',
      apiProxyTarget: `http://127.0.0.1:${address.port}`,
    },
  })
  await webFastify.ready()
})

afterAll(async () => {
  await webFastify.close()
  await apiFastify.close()
  process.env.CEDAR_CWD = originalCedarCwd
})

function decode(contentEncoding: unknown, payload: Buffer) {
  switch (contentEncoding) {
    case undefined:
    case 'identity':
      return payload
    case 'zstd':
      return zlib.zstdDecompressSync(payload)
    case 'br':
      return zlib.brotliDecompressSync(payload)
    case 'gzip':
      return zlib.gunzipSync(payload)
    case 'deflate':
      return zlib.inflateSync(payload)
    default:
      throw new Error(`Unexpected content-encoding: ${String(contentEncoding)}`)
  }
}

const acceptEncodings = ['zstd', 'br', 'gzip', 'deflate']

describe('redwoodFastifyWeb compression of api proxy responses', () => {
  for (const acceptEncoding of acceptEncodings) {
    describe(`with "accept-encoding: ${acceptEncoding}"`, () => {
      it('sends a small body that starts with "80" decodably', async () => {
        const res = await webFastify.inject({
          method: 'GET',
          url: '/.api/functions/auth',
          headers: { 'accept-encoding': acceptEncoding },
        })

        expect(res.statusCode).toBe(200)
        expect(
          decode(res.headers['content-encoding'], res.rawPayload).toString(),
        ).toBe(userId)
      })

      for (const [name, url, body] of [
        ['a large body that starts with "80"', '/large', largeBody],
        ['a large JSON body', '/large-json', largeJsonBody],
      ]) {
        it(`compresses ${name}`, async () => {
          const res = await webFastify.inject({
            method: 'GET',
            url: `/.api/functions${url}`,
            headers: { 'accept-encoding': acceptEncoding },
          })

          expect(res.statusCode).toBe(200)
          expect(res.headers['content-encoding']).toBe(acceptEncoding)
          expect(
            decode(res.headers['content-encoding'], res.rawPayload).toString(),
          ).toBe(body)
        })
      }

      it('passes a response the api server compressed itself through as is', async () => {
        const res = await webFastify.inject({
          method: 'GET',
          url: '/.api/functions/pre-gzipped',
          headers: { 'accept-encoding': acceptEncoding },
        })

        expect(res.statusCode).toBe(200)
        expect(res.headers['content-encoding']).toBe('gzip')
        expect(zlib.gunzipSync(res.rawPayload).toString()).toBe(largeJsonBody)
      })
    })
  }

  it("compresses with an encoding from a browser's full accept-encoding", async () => {
    const res = await webFastify.inject({
      method: 'GET',
      url: '/.api/functions/large',
      headers: { 'accept-encoding': 'gzip, deflate, br, zstd' },
    })

    expect(res.statusCode).toBe(200)
    expect(res.headers['content-encoding']).toBeDefined()
    expect(
      decode(res.headers['content-encoding'], res.rawPayload).toString(),
    ).toBe(largeBody)
  })
})

describe('redwoodFastifyWeb api proxy methods', () => {
  it('passes on QUERY requests with their body', async () => {
    const body = { query: '{ me }' }

    const res = await webFastify.inject({
      method: 'QUERY',
      url: '/.api/functions/graphql',
      payload: body,
    })

    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ method: 'QUERY', body })
  })
})

describe('redwoodFastifyWeb compression of static files', () => {
  it('compresses a large text file that starts with "80"', async () => {
    const res = await webFastify.inject({
      method: 'GET',
      url: '/user-ids.txt',
      headers: { 'accept-encoding': 'gzip' },
    })

    expect(res.statusCode).toBe(200)
    expect(res.headers['content-encoding']).toBe('gzip')
    expect(zlib.gunzipSync(res.rawPayload).toString()).toBe(
      fs.readFileSync(path.join(getPaths().web.dist, 'user-ids.txt'), 'utf-8'),
    )
  })
})

import * as path from 'node:path'
import * as zlib from 'node:zlib'

import Fastify from 'fastify'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { redwoodFastifyWeb } from './web.js'

// The first two bytes, "80", happen to form a valid zlib (deflate) header.
// dbAuth's `getToken` responds with the user's id as a plain string, so a
// user id like this one is a body that can start with those bytes
const userId = '806adb73-5f54-4678-af45-fe0eaac0e2db'

// Big enough to be above @fastify/compress' default 1024 byte threshold
const largeBody = `${userId}\n`.repeat(60)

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

describe('redwoodFastifyWeb api proxy', () => {
  const acceptEncodings = [
    'zstd',
    'br',
    'gzip',
    'deflate',
    'gzip, deflate, br, zstd',
  ]

  for (const acceptEncoding of acceptEncodings) {
    it(`sends a decodable body for "accept-encoding: ${acceptEncoding}"`, async () => {
      for (const [url, body] of [
        ['/.api/functions/auth', userId],
        ['/.api/functions/large', largeBody],
      ]) {
        const res = await webFastify.inject({
          method: 'GET',
          url,
          headers: { 'accept-encoding': acceptEncoding },
        })

        expect(res.statusCode).toBe(200)
        expect(
          decode(res.headers['content-encoding'], res.rawPayload).toString(),
        ).toBe(body)
      }
    })
  }
})

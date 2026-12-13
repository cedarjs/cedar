import { Writable } from 'node:stream'

import Fastify from 'fastify'
import { afterEach, describe, expect, it } from 'vitest'

import { serializeRequest } from '../serializeRequest.js'

function createLogCapture() {
  const lines: string[] = []
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(...chunk.toString().split('\n').filter(Boolean))
      callback()
    },
  })

  return {
    stream,
    entries: () => lines.map((line) => JSON.parse(line)),
    raw: () => lines.join('\n'),
  }
}

describe('serializeRequest', () => {
  let fastify: ReturnType<typeof Fastify> | undefined

  afterEach(async () => {
    await fastify?.close()
    fastify = undefined
  })

  it('keeps query-string values out of Fastify request logs', async () => {
    const capture = createLogCapture()

    fastify = Fastify({
      logger: {
        level: 'info',
        serializers: { req: serializeRequest },
        stream: capture.stream,
      },
    })
    fastify.get('/marketingUnsubscribe', async () => 'ok')

    const response = await fastify.inject({
      method: 'GET',
      url: '/marketingUnsubscribe?token=secret-token&list=news',
    })

    expect(response.statusCode).toEqual(200)

    const incoming = capture
      .entries()
      .find((entry) => entry.msg === 'incoming request')

    expect(incoming.req).toMatchObject({
      method: 'GET',
      url: '/marketingUnsubscribe?token=[Redacted]&list=[Redacted]',
    })
    expect(capture.raw()).not.toContain('secret-token')
  })

  it('logs the same fields as Fastify’s built-in `req` serializer', async () => {
    const capture = createLogCapture()

    fastify = Fastify({
      logger: {
        level: 'info',
        serializers: { req: serializeRequest },
        stream: capture.stream,
      },
    })
    fastify.get('/hello', async () => 'ok')

    await fastify.inject({
      method: 'GET',
      url: '/hello',
      headers: { 'accept-version': '1.x' },
    })

    const incoming = capture
      .entries()
      .find((entry) => entry.msg === 'incoming request')

    expect(Object.keys(incoming.req).sort()).toEqual(
      ['host', 'method', 'remoteAddress', 'url', 'version'].sort(),
    )
    expect(incoming.req).toMatchObject({
      method: 'GET',
      url: '/hello',
      version: '1.x',
    })
  })
})

import { describe, expect, it } from 'vitest'

import { serializeRequest } from './serializeRequest.js'

import { createLogger } from './index.js'
import type { LoggerOptions } from './index.js'

function fastifyRequest(url: string) {
  return {
    raw: {},
    method: 'GET',
    url,
    headers: { 'accept-version': '1.x' },
    host: 'localhost:8911',
    ip: '127.0.0.1',
    socket: { remotePort: 51234 },
  }
}

function createCapturingLogger(options?: LoggerOptions) {
  const lines: string[] = []
  const logger = createLogger({
    options: { level: 'info', ...options },
    destination: { write: (line: string) => lines.push(line) },
  })

  return { logger, entries: () => lines.map((line) => JSON.parse(line)) }
}

describe('serializeRequest', () => {
  it('logs a Fastify request with its query-string values redacted', () => {
    expect(
      serializeRequest(fastifyRequest('/unsubscribe?token=secret-token')),
    ).toEqual({
      method: 'GET',
      url: '/unsubscribe?token=[Redacted]',
      version: '1.x',
      host: 'localhost:8911',
      remoteAddress: '127.0.0.1',
      remotePort: 51234,
    })
  })

  it('returns a value that is not a Fastify request unchanged', () => {
    const value = { url: '/hello?token=abc', userId: 1 }

    expect(serializeRequest(value)).toBe(value)
    expect(serializeRequest('a string')).toBe('a string')
    expect(serializeRequest(undefined)).toBeUndefined()
  })
})

describe('createLogger', () => {
  it('redacts query-string values of a logged Fastify request by default', () => {
    const { logger, entries } = createCapturingLogger()

    logger.info({ req: fastifyRequest('/unsubscribe?token=secret-token') })

    expect(entries()[0].req.url).toEqual('/unsubscribe?token=[Redacted]')
  })

  it('keeps the default `req` serializer next to serializers of its own', () => {
    const { logger, entries } = createCapturingLogger({
      serializers: { user: (user: { id: number }) => ({ id: user.id }) },
    })

    logger.info({
      req: fastifyRequest('/unsubscribe?token=secret-token'),
      user: { id: 1, email: 'a@b.com' },
    })

    expect(entries()[0].req.url).toEqual('/unsubscribe?token=[Redacted]')
    expect(entries()[0].user).toEqual({ id: 1 })
  })

  it('uses a `req` serializer of its own in place of the default', () => {
    const { logger, entries } = createCapturingLogger({
      serializers: { req: (req: { url: string }) => ({ path: req.url }) },
    })

    logger.info({ req: fastifyRequest('/hello?flag') })

    expect(entries()[0].req).toEqual({ path: '/hello?flag' })
  })
})

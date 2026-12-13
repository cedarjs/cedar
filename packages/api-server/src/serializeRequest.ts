import type { FastifyRequest } from 'fastify'

import { redactQueryString } from './redactQueryString.js'

/**
 * Logs the same fields as Fastify's built-in `req` serializer, with the
 * query-string values in `url` redacted.
 */
export function serializeRequest(request: FastifyRequest) {
  return {
    method: request.method,
    url: redactQueryString(request.url),
    version: request.headers['accept-version']?.toString(),
    host: request.host,
    remoteAddress: request.ip,
    remotePort: request.socket?.remotePort,
  }
}

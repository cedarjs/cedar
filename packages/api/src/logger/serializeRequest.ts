import { redactQueryString } from './redactQueryString.js'

/**
 * The parts of a Fastify request that `serializeRequest` logs. Declared here
 * so this package doesn't depend on Fastify.
 */
interface FastifyLikeRequest {
  raw: unknown
  method: string
  url: string
  headers: Record<string, string | string[] | undefined>
  host?: string
  ip?: string
  socket?: { remotePort?: number }
}

/** What `serializeRequest` logs for a Fastify request */
export interface SerializedRequest {
  method: string
  url: string
  version?: string
  host?: string
  remoteAddress?: string
  remotePort?: number
}

function isFastifyRequest(value: unknown): value is FastifyLikeRequest {
  return (
    typeof value === 'object' &&
    value !== null &&
    'raw' in value &&
    'method' in value &&
    'headers' in value &&
    'url' in value &&
    typeof value.url === 'string'
  )
}

/**
 * Logs the same fields as Fastify's built-in `req` serializer, with the
 * query-string values in `url` redacted.
 *
 * It's the default `req` serializer of loggers made with `createLogger`, so a
 * Fastify server that's given such a logger redacts its request logs too. A
 * `req` value that isn't a Fastify request is logged unchanged.
 */
export function serializeRequest(request: FastifyLikeRequest): SerializedRequest
export function serializeRequest(request: unknown): unknown
export function serializeRequest(request: unknown) {
  if (!isFastifyRequest(request)) {
    return request
  }

  return {
    method: request.method,
    url: redactQueryString(request.url),
    version: request.headers['accept-version']?.toString(),
    host: request.host,
    remoteAddress: request.ip,
    remotePort: request.socket?.remotePort,
  } satisfies SerializedRequest
}

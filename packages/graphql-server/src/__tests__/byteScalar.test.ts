import { gql } from 'graphql-tag'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { createLogger } from '@cedarjs/api/logger'

import { createGraphQLServer } from '../createGraphQLServer.js'
import { createValidatorDirective } from '../directives/makeDirectives.js'

const received = vi.fn()

const values: Record<string, unknown> = {
  // Prisma returns `Bytes` columns as plain `Uint8Array`s
  uint8Array: new Uint8Array([1, 2, 3]),
  // A view of the middle of a larger ArrayBuffer
  view: new Uint8Array([9, 9, 1, 2, 3, 9]).subarray(2, 5),
  emptyUint8Array: new Uint8Array(),
  buffer: Buffer.from([1, 2, 3]),
  emptyBuffer: Buffer.alloc(0),
  base64: 'AQID/w==',
  hex: 'ff0203',
  notBytes: { 0: 1 },
}

let yoga: Awaited<ReturnType<typeof createGraphQLServer>>['yoga']

beforeAll(async () => {
  const server = await createGraphQLServer({
    loggerConfig: { logger: createLogger({ options: { level: 'silent' } }) },
    sdls: {
      bytes: {
        schema: gql`
          type Query {
            bytes(name: String!): Byte @skipAuth
            echo(value: Byte!): Byte! @skipAuth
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
    services: {
      bytes: {
        bytes: ({ name }: { name: string }) => values[name],
        echo: ({ value }: { value: Uint8Array }) => {
          received(value)
          return value
        },
      },
    },
  })

  yoga = server.yoga
})

async function query(source: string, variables?: Record<string, unknown>) {
  const response = await yoga.fetch('http://localhost/graphql', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: source, variables }),
  })

  const { data, errors } = await response.json()

  return { data, errors }
}

const echo = (value: unknown) => {
  return query('query ($value: Byte!) { echo(value: $value) }', { value })
}

describe('Byte output', () => {
  it.each([
    ['uint8Array', [1, 2, 3]],
    ['view', [1, 2, 3]],
    ['emptyUint8Array', []],
    ['buffer', [1, 2, 3]],
    ['emptyBuffer', []],
    ['base64', [1, 2, 3, 255]],
    ['hex', [255, 2, 3]],
  ])('sends %s as the JSON representation of a Buffer', async (name, data) => {
    expect(await query(`{ bytes(name: "${name}") }`)).toEqual({
      data: { bytes: { type: 'Buffer', data } },
    })
  })

  it('returns an error for values that are not bytes', async () => {
    const result = await query('{ bytes(name: "notBytes") }')

    expect(result.data).toEqual({ bytes: null })
    expect(result.errors).toHaveLength(1)
  })
})

describe('Byte input', () => {
  it.each([
    ['base64', 'AQID/w==', [1, 2, 3, 255]],
    ['hex', 'ff0203', [255, 2, 3]],
    ['an empty string', '', []],
    ['a serialized Buffer', { type: 'Buffer', data: [0, 1, 255] }, [0, 1, 255]],
    ['an empty serialized Buffer', { type: 'Buffer', data: [] }, []],
  ])('accepts %s as a variable', async (_name, value, data) => {
    received.mockClear()

    expect(await echo(value)).toEqual({
      data: { echo: { type: 'Buffer', data } },
    })
    expect(received).toHaveBeenCalledWith(Buffer.from(data))
  })

  it('accepts a serialized Buffer as an inline literal', async () => {
    expect(
      await query('{ echo(value: { type: "Buffer", data: [0, 1, 255] }) }'),
    ).toEqual({ data: { echo: { type: 'Buffer', data: [0, 1, 255] } } })
  })

  it('returns every byte value unchanged when output is sent as input', async () => {
    const bytes = Array.from({ length: 100_000 }, (_, i) => i % 256)
    const first = await echo({ type: 'Buffer', data: bytes })
    const second = await echo(first.data.echo)

    expect(second.data.echo.data).toEqual(bytes)
  })

  it.each([
    ['a number above 255', { type: 'Buffer', data: [256] }],
    ['a negative number', { type: 'Buffer', data: [-1] }],
    ['a fraction', { type: 'Buffer', data: [1.5] }],
    ['data that is not numbers', { type: 'Buffer', data: ['1'] }],
    ['data that is not an array', { type: 'Buffer', data: 3 }],
    ['another type', { type: 'Uint8Array', data: [1] }],
    ['a string that is neither base64 nor hex', '!!'],
    ['a number', 5],
  ])('rejects %s', async (_name, value) => {
    received.mockClear()

    const result = await echo(value)

    expect(result.data).toBeUndefined()
    expect(result.errors).toHaveLength(1)
    expect(received).not.toHaveBeenCalled()
  })
})

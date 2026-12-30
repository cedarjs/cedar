import { gql } from 'graphql-tag'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { createLogger } from '@cedarjs/api/logger'

import { createGraphQLServer } from '../createGraphQLServer.js'
import { createValidatorDirective } from '../directives/makeDirectives.js'

const received = vi.fn()

const values: Record<string, unknown> = {
  // Prisma returns `Bytes` columns as plain `Uint8Array`s
  uint8Array: new Uint8Array([1, 2, 3, 255]),
  // A view of the middle of a larger ArrayBuffer
  view: new Uint8Array([9, 9, 1, 2, 3, 255, 9]).subarray(2, 6),
  emptyUint8Array: new Uint8Array(),
  buffer: Buffer.from([1, 2, 3, 255]),
  emptyBuffer: Buffer.alloc(0),
  base64: 'AQID/w==',
  hexLookingBase64: 'abcd',
  emptyString: '',
  invalidString: 'ff0203',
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
    ['uint8Array', 'AQID/w=='],
    ['view', 'AQID/w=='],
    ['emptyUint8Array', ''],
    ['buffer', 'AQID/w=='],
    ['emptyBuffer', ''],
    ['base64', 'AQID/w=='],
    ['hexLookingBase64', 'abcd'],
    ['emptyString', ''],
  ])('sends %s as base64', async (name, expected) => {
    expect(await query(`{ bytes(name: "${name}") }`)).toEqual({
      data: { bytes: expected },
    })
  })

  it.each(['invalidString', 'notBytes'])(
    'returns an error for %s',
    async (name) => {
      const result = await query(`{ bytes(name: "${name}") }`)

      expect(result.data).toEqual({ bytes: null })
      expect(result.errors).toHaveLength(1)
    },
  )
})

describe('Byte input', () => {
  const inputKinds = [
    ['a variable', echo],
    [
      'an inline literal',
      (value: unknown) => query(`{ echo(value: ${JSON.stringify(value)}) }`),
    ],
  ] as const

  describe.each(inputKinds)('as %s', (_kind, send) => {
    it.each([
      ['AQID/w==', [1, 2, 3, 255]],
      ['', []],
      // Also valid as hex
      ['abcd', [105, 183, 29]],
      ['00010203', [211, 77, 53, 211, 109, 55]],
    ])('reads "%s" as base64', async (value, bytes) => {
      received.mockClear()

      expect(await send(value)).toEqual({ data: { echo: value } })
      expect(received).toHaveBeenCalledWith(Buffer.from(bytes))
    })

    it.each([
      ['hex that is not valid base64', 'ff0203'],
      ['missing padding', 'AQID/w'],
      ['the URL-safe alphabet', 'AQID_w=='],
      ['whitespace', 'AQID /w=='],
      ['text after the padding', 'AQID/w==AQID'],
      ['unused bits that are not zero', 'AQID/x=='],
      ['characters that are not base64', '!!'],
      ['a number', 5],
      ['a list', [1, 2, 3]],
    ])('rejects %s', async (_name, value) => {
      received.mockClear()

      const result = await send(value)

      expect(result.data).toBeUndefined()
      expect(result.errors).toHaveLength(1)
      expect(result.errors[0].message).toContain(
        'Byte must be a base64 encoded string, with padding',
      )
      expect(received).not.toHaveBeenCalled()
    })
  })

  it('rejects a serialized Buffer', async () => {
    const message = 'Byte must be a base64 encoded string, with padding'
    const variable = await echo(Buffer.from([1, 2, 3]).toJSON())
    const literal = await query(
      '{ echo(value: { type: "Buffer", data: [1, 2, 3] }) }',
    )

    expect(variable.errors[0].message).toContain(message)
    expect(literal.errors[0].message).toContain(message)
  })

  it.each([255, 256, 257, 100_000])(
    'reads back the same %i bytes that were sent to the client',
    async (length) => {
      const bytes = Buffer.from(Array.from({ length }, (_, i) => i % 256))

      received.mockClear()
      const first = await echo(bytes.toString('base64'))
      await echo(first.data.echo)

      expect(received).toHaveBeenCalledTimes(2)
      expect(bytes.equals(received.mock.calls[0][0])).toBe(true)
      expect(bytes.equals(received.mock.calls[1][0])).toBe(true)
    },
  )

  it('sends and reads every byte value unchanged', async () => {
    for (let byte = 0; byte < 256; byte++) {
      received.mockClear()
      const base64 = Buffer.from([byte]).toString('base64')

      expect((await echo(base64)).data.echo).toBe(base64)
      expect(received).toHaveBeenCalledWith(Buffer.from([byte]))
    }
  })
})

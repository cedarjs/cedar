import { GraphQLScalarType } from 'graphql'
import { ByteResolver } from 'graphql-scalars'

interface BufferJson {
  type: 'Buffer'
  data: number[]
}

function isBufferJson(value: unknown): value is BufferJson {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    value.type === 'Buffer' &&
    'data' in value &&
    Array.isArray(value.data) &&
    value.data.every(
      (byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255,
    )
  )
}

/**
 * The `Byte` scalar from graphql-scalars, with support for the `Uint8Array`s
 * Prisma returns for `Bytes` fields.
 *
 * Bytes are sent to clients as the JSON representation of a `Buffer`, like
 * `{ "type": "Buffer", "data": [1, 2, 3] }`. Clients can send the same value
 * back as input. Base64 and hex strings are also accepted as input, but some
 * strings, like "abcd", are valid as both. They're read as hex, which is why
 * bytes aren't sent to clients as strings.
 */
export const CedarByteResolver = new GraphQLScalarType({
  ...ByteResolver.toConfig(),
  serialize(value) {
    if (value instanceof Uint8Array && !Buffer.isBuffer(value)) {
      // The array can be a view of a part of a larger ArrayBuffer
      return Buffer.from(value.buffer, value.byteOffset, value.byteLength)
    }

    return ByteResolver.serialize(value)
  },
  parseValue(value) {
    if (isBufferJson(value)) {
      return Buffer.from(value.data)
    }

    return ByteResolver.parseValue(value)
  },
})

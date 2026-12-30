import { GraphQLError, GraphQLScalarType, Kind } from 'graphql'
import type { ASTNode } from 'graphql'

function decodeBase64(value: unknown, node?: ASTNode) {
  if (typeof value === 'string') {
    const bytes = Buffer.from(value, 'base64')

    // `Buffer.from()` skips characters that aren't base64 and stops at the
    // first padding character. Encoding the bytes again finds those strings
    if (bytes.toString('base64') === value) {
      return bytes
    }
  }

  throw new GraphQLError(
    'Byte must be a base64 encoded string, with padding',
    node ? { nodes: node } : undefined,
  )
}

/**
 * Bytes, like the ones in a Prisma `Bytes` field. Clients send and receive them
 * as base64 encoded strings. Resolvers get a `Buffer`, and can return a
 * `Uint8Array`, a `Buffer` or a base64 encoded string.
 */
export const ByteResolver = new GraphQLScalarType({
  name: 'Byte',
  description:
    'The `Byte` scalar type represents bytes as a base64 encoded string',
  serialize(value) {
    if (value instanceof Uint8Array) {
      // The array can be a view of a part of a larger ArrayBuffer
      return Buffer.from(
        value.buffer,
        value.byteOffset,
        value.byteLength,
      ).toString('base64')
    }

    return decodeBase64(value).toString('base64')
  },
  parseValue(value) {
    return decodeBase64(value)
  },
  parseLiteral(node) {
    return decodeBase64(
      node.kind === Kind.STRING ? node.value : undefined,
      node,
    )
  },
  extensions: {
    codegenScalarType: 'Uint8Array | string',
    jsonSchema: { type: 'string', format: 'byte' },
  },
})

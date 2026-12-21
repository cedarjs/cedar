import { generateKeyPairSync, sign } from 'node:crypto'
import type { KeyObject } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import type { APIGatewayProxyEvent, Context as LambdaContext } from 'aws-lambda'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest'

import { clerkAuthDecoder } from '../decoder'

const req = {
  event: {} as APIGatewayProxyEvent,
  context: {} as LambdaContext,
}

const KEY_ID = 'ins_test'

// The `cat` header Clerk puts in its tokens to say what kind of token it is
const SESSION_TOKEN_CATEGORY = 'cl_B7d4PD111AAA'
const JWT_TEMPLATE_CATEGORY = 'cl_B7d4PD222AAA'

function createKeyPair(modulusLength: number) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength,
  })

  return {
    publicKey,
    privateKey,
    pem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  }
}

function createToken(
  privateKey: KeyObject,
  claims: Record<string, unknown> = {},
  category: string | undefined = SESSION_TOKEN_CATEGORY,
) {
  const now = Math.floor(Date.now() / 1000)
  const header = { alg: 'RS256', cat: category, kid: KEY_ID, typ: 'JWT' }
  const payload = {
    iss: 'https://clerk.example.com',
    sid: 'sess_123',
    sub: 'user_123',
    iat: now,
    nbf: now - 10,
    exp: now + 60,
    ...claims,
  }
  const signingInput = [header, payload]
    .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
    .join('.')
  const signature = sign('sha256', Buffer.from(signingInput), privateKey)

  return `${signingInput}.${signature.toString('base64url')}`
}

let key2048: ReturnType<typeof createKeyPair>
let key3072: ReturnType<typeof createKeyPair>

beforeAll(() => {
  key2048 = createKeyPair(2048)
  key3072 = createKeyPair(3072)
})

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubEnv('CLERK_API_URL', undefined)
  vi.stubEnv('CLERK_JWT_KEY', undefined)
  vi.stubEnv('CLERK_SECRET_KEY', undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('clerkAuthDecoder', () => {
  test('returns null for unsupported type', async () => {
    const decoded = await clerkAuthDecoder('token', 'netlify', req)

    expect(decoded).toBe(null)
  })

  test('rejects when the token is invalid', async () => {
    vi.stubEnv('CLERK_JWT_KEY', 'jwt-key')

    await expect(
      clerkAuthDecoder('invalid-token', 'clerk', req),
    ).rejects.toThrow()
  })

  test('rejects when no key is configured', async () => {
    const token = createToken(key3072.privateKey)

    await expect(clerkAuthDecoder(token, 'clerk', req)).rejects.toThrow(
      'Failed to resolve JWK during verification',
    )
  })

  describe('with CLERK_JWT_KEY', () => {
    test.each([2048, 3072])('verifies with a %i-bit key', async (bits) => {
      const { pem, privateKey } = bits === 2048 ? key2048 : key3072
      vi.stubEnv('CLERK_JWT_KEY', pem)

      const token = createToken(privateKey, { myClaim: 'my-value' })
      const decoded = await clerkAuthDecoder(token, 'clerk', req)

      expect(decoded).toMatchObject({
        id: 'user_123',
        sub: 'user_123',
        sid: 'sess_123',
        myClaim: 'my-value',
      })
    })

    test('verifies tokens created from a JWT template', async () => {
      vi.stubEnv('CLERK_JWT_KEY', key3072.pem)

      const token = createToken(key3072.privateKey, {}, JWT_TEMPLATE_CATEGORY)
      const decoded = await clerkAuthDecoder(token, 'clerk', req)

      expect(decoded).toMatchObject({ id: 'user_123', sub: 'user_123' })
    })

    test('rejects tokens of other categories', async () => {
      vi.stubEnv('CLERK_JWT_KEY', key3072.pem)

      const token = createToken(key3072.privateKey, {}, 'other-category')

      await expect(clerkAuthDecoder(token, 'clerk', req)).rejects.toThrow(
        'Invalid session token category',
      )
    })

    test('rejects a token signed with another key', async () => {
      vi.stubEnv('CLERK_JWT_KEY', key3072.pem)

      const token = createToken(createKeyPair(3072).privateKey)

      await expect(clerkAuthDecoder(token, 'clerk', req)).rejects.toThrow(
        'JWT signature is invalid',
      )
    })

    test('rejects an expired token', async () => {
      vi.stubEnv('CLERK_JWT_KEY', key3072.pem)

      const exp = Math.floor(Date.now() / 1000) - 60
      const token = createToken(key3072.privateKey, { exp })

      await expect(clerkAuthDecoder(token, 'clerk', req)).rejects.toThrow(
        'JWT is expired',
      )
    })
  })

  describe('with CLERK_SECRET_KEY', () => {
    test("verifies with a 3072-bit key from Clerk's API", async () => {
      const requests: { url?: string; authorization?: string }[] = []
      const server = createServer((request, response) => {
        requests.push({
          url: request.url,
          authorization: request.headers.authorization,
        })
        const jwk = key3072.publicKey.export({ format: 'jwk' })
        response.setHeader('Content-Type', 'application/json')
        response.end(
          JSON.stringify({
            keys: [{ ...jwk, kid: KEY_ID, alg: 'RS256', use: 'sig' }],
          }),
        )
      })
      await new Promise<void>((resolve) => {
        server.listen(0, '127.0.0.1', resolve)
      })

      try {
        // A server listening on a TCP port always has an AddressInfo address
        const { port } = server.address() as AddressInfo
        vi.stubEnv('CLERK_API_URL', `http://127.0.0.1:${port}`)
        vi.stubEnv('CLERK_SECRET_KEY', 'test-secret-key')

        const token = createToken(key3072.privateKey)
        const decoded = await clerkAuthDecoder(token, 'clerk', req)

        expect(decoded).toMatchObject({ id: 'user_123', sub: 'user_123' })
        expect(requests).toEqual([
          { url: '/v1/jwks', authorization: 'Bearer test-secret-key' },
        ])
      } finally {
        await new Promise((resolve) => server.close(resolve))
      }
    })
  })
})

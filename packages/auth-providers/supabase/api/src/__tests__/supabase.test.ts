import crypto from 'node:crypto'
import type { KeyObject } from 'node:crypto'

import type { APIGatewayProxyEvent, Context as LambdaContext } from 'aws-lambda'
import jwt from 'jsonwebtoken'
import { vi, beforeEach, afterEach, describe, test, expect } from 'vitest'

import { authDecoder, messageForSupabaseSettingsError } from '../decoder'

const JWT_SECRET = 'super-secret-jwt-token-with-at-least-32-characters'
const CLAIMS = { sub: 'abc123', role: 'authenticated' }

let projectRef = ''
let projectCount = 0

const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })

const toJwk = (key: KeyObject, kid: string, alg: string) => {
  return { ...key.export({ format: 'jwk' }), kid, alg, use: 'sig' }
}

const jwks = {
  keys: [
    toJwk(ec.publicKey, 'ec-key', 'ES256'),
    toJwk(rsa.publicKey, 'rsa-key', 'RS256'),
  ],
}

const signEs256 = (options: jwt.SignOptions = {}, key = ec.privateKey) => {
  return jwt.sign(CLAIMS, key, {
    algorithm: 'ES256',
    keyid: 'ec-key',
    expiresIn: '1h',
    ...options,
  })
}

const signRs256 = () => {
  return jwt.sign(CLAIMS, rsa.privateKey, {
    algorithm: 'RS256',
    keyid: 'rsa-key',
    expiresIn: '1h',
  })
}

const signHs256 = (secret = JWT_SECRET, options: jwt.SignOptions = {}) => {
  return jwt.sign(CLAIMS, secret, {
    algorithm: 'HS256',
    expiresIn: '1h',
    ...options,
  })
}

const base64url = (value: unknown) => {
  return Buffer.from(JSON.stringify(value)).toString('base64url')
}

// Builds a token by hand, for header/key combinations `jwt.sign` refuses
const forgeToken = (
  header: Record<string, unknown>,
  sign: (input: string) => string,
) => {
  const exp = Math.floor(Date.now() / 1000) + 3600
  const input = `${base64url(header)}.${base64url({ ...CLAIMS, exp })}`

  return `${input}.${sign(input)}`
}

const hmacWith = (secret: string | Buffer) => (input: string) => {
  return crypto.createHmac('sha256', secret).update(input).digest('base64url')
}

// Stands in for the Supabase Auth server. It serves the JWKS and rejects any
// token it's asked to verify itself
const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  const url = input instanceof Request ? input.url : String(input)

  if (url.endsWith('/auth/v1/.well-known/jwks.json')) {
    return Response.json(jwks)
  }

  return Response.json({ code: 'bad_jwt', msg: 'invalid JWT' }, { status: 403 })
})

const requestedUrls = () => fetchMock.mock.calls.map(([url]) => String(url))

const bearerRequest = {
  event: { headers: {} } as APIGatewayProxyEvent,
  context: {} as LambdaContext,
}

const cookieRequest = (accessToken?: string) => {
  const cookies = ['auth-provider=supabase']

  if (accessToken) {
    const session = {
      access_token: accessToken,
      refresh_token: 'refresh-token',
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: CLAIMS.sub },
    }

    // The Supabase client derives the cookie name from the project URL
    cookies.push(
      `sb-${projectRef}-auth-token=${encodeURIComponent(JSON.stringify(session))}`,
    )
  }

  return {
    event: new Request('http://localhost', {
      headers: { cookie: cookies.join('; ') },
    }),
  }
}

beforeEach(() => {
  // The Supabase SDK caches signing keys per project, so using a new project
  // for every test makes each one start with an empty cache
  projectRef = `project${projectCount++}`

  vi.stubEnv('SUPABASE_URL', `https://${projectRef}.supabase.co`)
  vi.stubEnv('SUPABASE_KEY', 'fake-key')
  vi.stubEnv('SUPABASE_JWT_SECRET', JWT_SECRET)
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  fetchMock.mockClear()
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Supabase Decoder', () => {
  test('returns null for unsupported type', async () => {
    expect(await authDecoder('token', 'clerk', bearerRequest)).toBe(null)
  })

  test('returns null for unsupported type without any env vars set', async () => {
    vi.stubEnv('SUPABASE_URL', undefined)
    vi.stubEnv('SUPABASE_KEY', undefined)
    vi.stubEnv('SUPABASE_JWT_SECRET', undefined)

    expect(await authDecoder('token', 'clerk', bearerRequest)).toBe(null)
  })

  describe('with tokens signed by an asymmetric key', () => {
    test.each([
      ['ES256', signEs256],
      ['RS256', signRs256],
    ])('verifies %s tokens against the JWKS', async (_alg, sign) => {
      const decoded = await authDecoder(sign(), 'supabase', bearerRequest)

      expect(decoded).toMatchObject(CLAIMS)
      expect(requestedUrls()).toEqual([
        `https://${projectRef}.supabase.co/auth/v1/.well-known/jwks.json`,
      ])
    })

    test('does not need SUPABASE_JWT_SECRET', async () => {
      vi.stubEnv('SUPABASE_JWT_SECRET', undefined)

      const decoded = await authDecoder(signEs256(), 'supabase', bearerRequest)

      expect(decoded).toMatchObject(CLAIMS)
    })

    test('caches the signing keys between calls', async () => {
      await authDecoder(signEs256(), 'supabase', bearerRequest)
      await authDecoder(signRs256(), 'supabase', bearerRequest)

      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    test.each(['SUPABASE_URL', 'SUPABASE_KEY'])(
      'throws if %s env var is not set',
      async (envVar) => {
        vi.stubEnv(envVar, undefined)

        await expect(
          authDecoder(signEs256(), 'supabase', bearerRequest),
        ).rejects.toThrow(messageForSupabaseSettingsError(envVar))
      },
    )

    // The middleware relies on the name of this error
    test('throws a retryable error if the JWKS cannot be fetched', async () => {
      fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'))

      await expect(
        authDecoder(signEs256(), 'supabase', bearerRequest),
      ).rejects.toMatchObject({ name: 'AuthRetryableFetchError' })
    })

    test('rejects tokens signed by another key', async () => {
      const otherKey = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
      const token = signEs256({}, otherKey.privateKey)

      await expect(
        authDecoder(token, 'supabase', bearerRequest),
      ).rejects.toThrow('Invalid JWT signature')
    })

    test('rejects tokens with an unknown key id', async () => {
      const token = signEs256({ keyid: 'unknown-key' })

      await expect(
        authDecoder(token, 'supabase', bearerRequest),
      ).rejects.toThrow('invalid JWT')
    })

    test('rejects expired tokens', async () => {
      const token = signEs256({ expiresIn: -10 })

      await expect(
        authDecoder(token, 'supabase', bearerRequest),
      ).rejects.toThrow('JWT has expired')
    })
  })

  describe('with tokens signed by the shared secret', () => {
    test('verifies HS256 tokens without any network requests', async () => {
      const decoded = await authDecoder(signHs256(), 'supabase', bearerRequest)

      expect(decoded).toMatchObject(CLAIMS)
      expect(fetchMock).not.toHaveBeenCalled()
    })

    test.each([undefined, ''])(
      'throws if SUPABASE_JWT_SECRET is %j',
      async (secret) => {
        vi.stubEnv('SUPABASE_JWT_SECRET', secret)

        await expect(
          authDecoder(signHs256(), 'supabase', bearerRequest),
        ).rejects.toThrow(
          messageForSupabaseSettingsError('SUPABASE_JWT_SECRET'),
        )
      },
    )

    test('rejects tokens signed with another secret', async () => {
      await expect(
        authDecoder(signHs256('wrong-secret'), 'supabase', bearerRequest),
      ).rejects.toThrow('invalid signature')
    })

    test('rejects expired tokens', async () => {
      const token = signHs256(JWT_SECRET, { expiresIn: -10 })

      await expect(
        authDecoder(token, 'supabase', bearerRequest),
      ).rejects.toThrow('jwt expired')
    })
  })

  describe('with forged tokens', () => {
    const publicKeyPem = ec.publicKey.export({ format: 'pem', type: 'spki' })

    test.each([JWT_SECRET, undefined])(
      'rejects HS256 tokens using a public key as the secret (secret: %j)',
      async (secret) => {
        vi.stubEnv('SUPABASE_JWT_SECRET', secret)

        const token = forgeToken(
          { alg: 'HS256', typ: 'JWT', kid: 'ec-key' },
          hmacWith(publicKeyPem),
        )

        await expect(
          authDecoder(token, 'supabase', bearerRequest),
        ).rejects.toThrow()
        expect(fetchMock).not.toHaveBeenCalled()
      },
    )

    test('rejects ES256 tokens with an HMAC signature', async () => {
      const token = forgeToken(
        { alg: 'ES256', typ: 'JWT', kid: 'ec-key' },
        hmacWith(publicKeyPem),
      )

      await expect(
        authDecoder(token, 'supabase', bearerRequest),
      ).rejects.toThrow('Invalid JWT signature')
    })

    test('rejects tokens whose alg does not match the key type', async () => {
      const token = forgeToken(
        { alg: 'RS256', typ: 'JWT', kid: 'ec-key' },
        hmacWith(publicKeyPem),
      )

      await expect(
        authDecoder(token, 'supabase', bearerRequest),
      ).rejects.toThrow()
    })

    test.each(['none', 'HS512', 'toString'])(
      'rejects tokens with alg %s',
      async (alg) => {
        const token = forgeToken({ alg, typ: 'JWT' }, () => '')

        await expect(
          authDecoder(token, 'supabase', bearerRequest),
        ).rejects.toThrow('Invalid or unsupported Supabase access token')
        expect(fetchMock).not.toHaveBeenCalled()
      },
    )

    test('rejects strings that are not JWTs', async () => {
      await expect(
        authDecoder('token', 'supabase', bearerRequest),
      ).rejects.toThrow('Invalid or unsupported Supabase access token')
    })
  })

  describe('with Supabase Cookie', () => {
    test.each(['SUPABASE_URL', 'SUPABASE_KEY'])(
      'throws if %s env var is not set',
      async (envVar) => {
        vi.stubEnv(envVar, undefined)

        await expect(
          authDecoder('token', 'supabase', cookieRequest(signHs256())),
        ).rejects.toThrow(messageForSupabaseSettingsError(envVar))
      },
    )

    test.each([
      ['ES256', signEs256],
      ['HS256', signHs256],
    ])('verifies the %s access token in the cookie', async (_alg, sign) => {
      const decoded = await authDecoder(
        'token',
        'supabase',
        cookieRequest(sign()),
      )

      expect(decoded).toMatchObject(CLAIMS)
    })

    test('throws if the access token in the cookie is invalid', async () => {
      await expect(
        authDecoder(
          'token',
          'supabase',
          cookieRequest(signHs256('wrong-secret')),
        ),
      ).rejects.toThrow('invalid signature')
    })

    test('throws if there is no session in the cookie', async () => {
      await expect(
        authDecoder('token', 'supabase', cookieRequest()),
      ).rejects.toThrow('No Supabase session found')
    })
  })
})

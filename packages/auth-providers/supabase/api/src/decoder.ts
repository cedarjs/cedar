import { createServerClient } from '@supabase/ssr'
import jwt from 'jsonwebtoken'

import { parseAuthorizationCookie } from '@cedarjs/api'
import type { Decoded, Decoder } from '@cedarjs/api'
import type { AuthorizationCookies } from '@cedarjs/api'

const ERROR_MESSAGE = `Your project's URL, Key and Secret are required to create a Supabase client!\n\nCheck your Supabase project's API settings to find these values\n\nhttps://supabase.com/dashboard/project/_/settings/api`

export const messageForSupabaseSettingsError = (envar: string) => {
  return `Your project's ${envar} envar is not set. ${ERROR_MESSAGE.replace(/\n/g, ' ')}`
}

export const throwSupabaseSettingsError = (envar: string) => {
  throw new Error(messageForSupabaseSettingsError(envar))
}

/**
 * Creates Supabase Server Client used to get the session cookie (only)
 * from a given collection of auth cookies
 */
const createSupabaseServerClient = (authCookies: AuthorizationCookies) => {
  if (!process.env.SUPABASE_URL) {
    throwSupabaseSettingsError('SUPABASE_URL')
  }

  if (!process.env.SUPABASE_KEY) {
    throwSupabaseSettingsError('SUPABASE_KEY')
  }

  return createServerClient(
    process.env.SUPABASE_URL || '',
    process.env.SUPABASE_KEY || '',
    {
      cookies: {
        get(name: string) {
          return authCookies?.parsedCookie?.[name]
        },
      },
    },
  )
}

/**
 * Get the Supabase access token from the cookie using the Supabase SDK and session
 */
const getSupabaseAccessTokenFromCookie = async (
  authCookies: AuthorizationCookies,
) => {
  const supabase = createSupabaseServerClient(authCookies)

  const { data, error } = await supabase.auth.getSession()

  if (!error) {
    const { session } = data
    if (session) {
      return session.access_token
    }
    throw new Error('No Supabase session found')
  } else {
    console.error(error)
    throw error
  }
}

/**
 * Verifies a Supabase access token and returns its claims.
 *
 * Supabase signs access tokens with either the project's asymmetric signing
 * key (ES256 or RS256) or with the legacy shared secret (HS256). The token's
 * `alg` header is attacker-controlled, so it's only used to pick between two
 * separate code paths: HS256 tokens are only ever checked against
 * `SUPABASE_JWT_SECRET`, and public keys are only ever used for ES256 and RS256.
 */
const verifyAccessToken = async (
  token: string,
  authCookies: AuthorizationCookies,
): Promise<Decoded> => {
  const alg = jwt.decode(token, { complete: true })?.header.alg

  if (alg === 'HS256') {
    const secret = process.env.SUPABASE_JWT_SECRET

    if (!secret) {
      throw new Error(messageForSupabaseSettingsError('SUPABASE_JWT_SECRET'))
    }

    return jwt.verify(token, secret, { algorithms: ['HS256'] }) as Decoded
  }

  if (alg === 'ES256' || alg === 'RS256') {
    // Verifies the token against the project's JWKS endpoint. The Supabase SDK
    // shares its key cache between client instances
    const { data, error } =
      await createSupabaseServerClient(authCookies).auth.getClaims(token)

    if (error) {
      throw error
    }

    if (!data) {
      throw new Error('Could not verify the Supabase access token')
    }

    return data.claims
  }

  throw new Error('Invalid or unsupported Supabase access token')
}

/**
 * Decodes a Supabase JWT with Bearer token or uses createServerClient verify an authenticated cookie header request
 */
export const authDecoder: Decoder = async (
  token: string,
  type: string,
  { event },
) => {
  if (type !== 'supabase') {
    return null
  }

  const authCookies = parseAuthorizationCookie(event)

  // If we have a Supabase auth-provider cookie, then use the SDK to get the access token
  // Otherwise, use the Bearer token provided in the Authorization header
  if (authCookies?.type === 'supabase') {
    token = await getSupabaseAccessTokenFromCookie(authCookies)
  }

  try {
    return await verifyAccessToken(token, authCookies)
  } catch (error) {
    console.error(error)
    throw error
  }
}

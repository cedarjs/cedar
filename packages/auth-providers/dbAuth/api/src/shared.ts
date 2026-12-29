import crypto from 'node:crypto'
import { promisify } from 'node:util'

import type { APIGatewayProxyEvent } from 'aws-lambda'

import type { CorsHeaders } from '@cedarjs/api'
import { getEventHeader, isFetchApiRequest } from '@cedarjs/api'
import { getConfig, getConfigPath } from '@cedarjs/project-config'

import * as DbAuthError from './errors.js'
import { DEFAULT_SCRYPT_OPTIONS } from './scryptOptions.js'
import type { ScryptOptions } from './scryptOptions.js'

const scrypt = promisify<
  crypto.BinaryLike,
  crypto.BinaryLike,
  number,
  ScryptOptions,
  Buffer
>(crypto.scrypt)

const getPort = () => {
  try {
    getConfigPath()
  } catch {
    // If this throws, we're in a serverless environment, and the cedar.toml
    // file doesn't exist.
    return 8911
  }

  return getConfig().api.port
}

// When in development environment, check for auth impersonation cookie
// if user has generated graphiql headers
const eventGraphiQLHeadersCookie = (event: APIGatewayProxyEvent | Request) => {
  if (process.env.NODE_ENV !== 'development') {
    return
  }

  const impersationationHeader = getEventHeader(
    event,
    'rw-studio-impersonation-cookie',
  )

  if (impersationationHeader) {
    return impersationationHeader
  }

  // TODO: Remove code below when we remove the old way of passing the cookie
  // from Studio, and decide it's OK to break compatibility with older Studio
  // versions
  try {
    if (!isFetchApiRequest(event)) {
      const jsonBody = JSON.parse(event.body ?? '{}')
      return (
        jsonBody?.extensions?.headers?.cookie ||
        jsonBody?.extensions?.headers?.Cookie
      )
    }
  } catch {
    // sometimes the event body isn't json
    return
  }
}

const SESSION_CIPHER = 'aes-256-gcm'
const SESSION_IV_LENGTH = 12
const SESSION_AUTH_TAG_LENGTH = 16
const MIN_SESSION_SECRET_LENGTH = 32

// The key is derived specifically for this cipher and purpose, so that
// `SESSION_SECRET` itself is never used directly as an encryption key
const getSessionKey = () => {
  const secret = process.env.SESSION_SECRET

  if (!secret || secret.length < MIN_SESSION_SECRET_LENGTH) {
    throw new Error(
      `SESSION_SECRET must be at least ${MIN_SESSION_SECRET_LENGTH} ` +
        'characters long. Use `yarn cedar g secret` to create one.',
    )
  }

  return Buffer.from(
    crypto.hkdfSync('sha256', secret, '', 'cedarjs-dbauth-session-gcm', 32),
  )
}

// Extracts the session cookie from an event, handling both
// development environment GraphiQL headers and production environment headers.
export const extractCookie = (event: APIGatewayProxyEvent | Request) => {
  return eventGraphiQLHeadersCookie(event) || getEventHeader(event, 'Cookie')
}

/**
 * Decrypts a value created by `encryptSession` and returns an array:
 * `[data, csrf, sessionId]`
 *
 * `sessionId` is only set for sessions that are saved in the database. This
 * doesn't look them up, so it doesn't tell if the session has ended.
 *
 * The contents of a session decide who the user is, so a session is only
 * accepted if its authentication tag proves that it was created with this
 * app's `SESSION_SECRET` and hasn't been modified. Don't add a fallback for
 * unauthenticated formats (like AES-CBC). It'd let users forge sessions for
 * other users.
 */
export const decryptSession = (text: string | null) => {
  if (!text || text.trim() === '') {
    return []
  }

  try {
    const parts = text.split('|')

    if (parts.length !== 3) {
      throw new Error('Unknown session format')
    }

    const [encryptedData, iv, authTag] = parts.map((part) =>
      Buffer.from(part, 'base64'),
    )

    // Specifying `authTagLength` makes node reject truncated tags, which would
    // be easier to forge
    const decipher = crypto.createDecipheriv(
      SESSION_CIPHER,
      getSessionKey(),
      iv,
      { authTagLength: SESSION_AUTH_TAG_LENGTH },
    )
    decipher.setAuthTag(authTag)

    // `final()` throws if the authentication tag doesn't match
    const decoded = Buffer.concat([
      decipher.update(encryptedData),
      decipher.final(),
    ]).toString('utf-8')

    const [data, csrf, sessionId] = decoded.split(';')
    const json = JSON.parse(data)

    return sessionId ? [json, csrf, sessionId] : [json, csrf]
  } catch {
    throw new DbAuthError.SessionDecryptionError()
  }
}

/**
 * Encrypts and authenticates session data with AES-256-GCM, using a key derived
 * from `SESSION_SECRET`. Returns `<encrypted data>|<iv>|<authentication tag>`,
 * with each part base64 encoded.
 */
export const encryptSession = (dataString: string) => {
  const iv = crypto.randomBytes(SESSION_IV_LENGTH)
  const cipher = crypto.createCipheriv(SESSION_CIPHER, getSessionKey(), iv, {
    authTagLength: SESSION_AUTH_TAG_LENGTH,
  })
  const encryptedData = Buffer.concat([
    cipher.update(dataString, 'utf-8'),
    cipher.final(),
  ])

  return [encryptedData, iv, cipher.getAuthTag()]
    .map((part) => part.toString('base64'))
    .join('|')
}

// returns the actual value of the session cookie
export const getSession = (
  text: string | undefined,
  cookieNameTemplate: string | undefined,
) => {
  if (typeof text === 'undefined' || text === null) {
    return null
  }

  const cookieName = generateCookieName(cookieNameTemplate)

  const cookies = text.split(';')
  const sessionCookie = cookies.find((cookie) => {
    return cookie.split('=')[0].trim() === cookieName
  })

  if (!sessionCookie || sessionCookie === `${cookieName}=`) {
    return null
  }

  return sessionCookie.replace(`${cookieName}=`, '').trim()
}

// Convenience function to get session, decrypt, and return session data all
// at once. Accepts the `event` argument from a Lambda function call and the
// name of the dbAuth session cookie. Throws for sessions that are saved in the
// database, because it can't tell if they have ended. Use `sessions.read()` for
// those
export const dbAuthSession = (
  event: APIGatewayProxyEvent | Request,
  cookieNameTemplate: string | undefined,
) => {
  const sessionCookie = extractCookie(event)

  if (!sessionCookie) {
    return null
  }

  // This is a browser making a request
  const [session, _csrfToken, sessionId] = decryptSession(
    getSession(sessionCookie, cookieNameTemplate),
  )

  if (sessionId) {
    throw new DbAuthError.UncheckedSessionError()
  }

  return session
}

export const hashToken = (token: string) => {
  return crypto.createHash('sha256').update(token).digest('hex')
}

// hashes a password using either the given `salt` argument, or creates a new
// salt and hashes using that. Either way, returns an array with [hash, salt]
// normalizes the string in case it contains unicode characters: https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/String/normalize
// TODO: Add validation that the options are valid values for the scrypt algorithm
export const hashPassword = async (
  text: string,
  {
    salt = crypto.randomBytes(32).toString('hex'),
    options = DEFAULT_SCRYPT_OPTIONS,
  }: { salt?: string; options?: ScryptOptions } = {},
): Promise<[hashedPassword: string, salt: string]> => {
  const { cost, blockSize, parallelization } = options
  const hash = await scrypt(text.normalize('NFC'), salt, 32, options)

  return [
    [hash.toString('hex'), cost, blockSize, parallelization].join('|'),
    salt,
  ]
}

// uses the old algorithm from CryptoJS:
//   CryptoJS.PBKDF2(password, salt, { keySize: 8 }).toString()
export const legacyHashPassword = (text: string, salt?: string) => {
  const useSalt = salt || crypto.randomBytes(32).toString('hex')
  return [
    crypto.pbkdf2Sync(text, useSalt, 1, 32, 'SHA1').toString('hex'),
    useSalt,
  ]
}

export function generateCookieName(template: string | undefined) {
  const port = getPort()
  const cookieName = template?.replace('%port%', '' + port) ?? 'session'

  return cookieName
}

/**
 * Returns a builder for a lambda response
 *
 * This is used as the final call to return a response from the dbAuth handler
 *
 * Converts "Set-Cookie" headers to an array of strings or a multiValueHeaders
 * object
 */
export function getDbAuthResponseBuilder(
  event: APIGatewayProxyEvent | Request,
) {
  return (
    response: {
      body?: string
      statusCode: number
      headers?: Headers
    },
    corsHeaders: CorsHeaders,
  ) => {
    const headers: Record<string, string | string[]> = {
      ...Object.fromEntries(response.headers?.entries() || []),
      ...corsHeaders,
    }

    const dbAuthResponse: {
      statusCode: number
      headers: Record<string, string | string[]>
      multiValueHeaders?: Record<string, string[]>
      body?: string
    } = {
      ...response,
      headers,
    }

    const setCookieHeaders = response.headers?.getSetCookie() || []

    if (setCookieHeaders.length > 0) {
      delete headers['set-cookie']
      delete headers['Set-Cookie']

      if (supportsMultiValueHeaders(event)) {
        dbAuthResponse.multiValueHeaders = {
          // Netlify wants 'Set-Cookie' headers to be capitalized
          // https://github.com/redwoodjs/redwood/pull/10889
          'Set-Cookie': setCookieHeaders,
        }
      } else {
        // If we do this for Netlify the lambda function will throw an error
        // https://github.com/redwoodjs/redwood/pull/10889
        headers['set-cookie'] = setCookieHeaders
      }
    }

    return dbAuthResponse
  }
}

// `'multiValueHeaders' in event` is true for both Netlify and Vercel
// but only Netlify actually supports it. Vercel will just ignore it
// https://github.com/vercel/vercel/issues/7820
function supportsMultiValueHeaders(event: APIGatewayProxyEvent | Request) {
  return (
    'multiValueHeaders' in event &&
    (!event.headers || !('x-vercel-id' in event.headers))
  )
}

export const extractHashingOptions = (text: string): ScryptOptions => {
  const [_hash, ...options] = text.split('|')

  if (options.length === 3) {
    return {
      cost: parseInt(options[0]),
      blockSize: parseInt(options[1]),
      parallelization: parseInt(options[2]),
    }
  } else {
    return {}
  }
}

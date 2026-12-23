import type { Context as LambdaContext } from 'aws-lambda'

import type { OAuthHandler } from '../OAuthHandler.js'
import { createTransactionCookieString } from '../transactionCookie.js'
import type { OAuthTransactionData } from '../transactionCookie.js'

export type OAuthResponse = Awaited<ReturnType<OAuthHandler['invoke']>>

/** `OAuthHandler` requires a Lambda context, but doesn't read it. */
export const lambdaContext: LambdaContext = {
  callbackWaitsForEmptyEventLoop: false,
  functionName: 'auth',
  functionVersion: '$LATEST',
  invokedFunctionArn: 'arn:aws:lambda:local:0:function:auth',
  memoryLimitInMB: '128',
  awsRequestId: 'test-request-id',
  logGroupName: '/aws/lambda/auth',
  logStreamName: 'test-log-stream',
  getRemainingTimeInMillis: () => 1000,
  done: () => undefined,
  fail: () => undefined,
  succeed: () => undefined,
}

/** Builds the `Cookie` header value for an OAuth transaction in progress. */
export function transactionCookieHeader(
  data: Partial<OAuthTransactionData> &
    Pick<OAuthTransactionData, 'provider' | 'flow'>,
): string {
  const full: OAuthTransactionData = {
    state: 'test-state',
    codeVerifier: 'test-verifier',
    createdAt: Date.now(),
    ...data,
  }
  return createTransactionCookieString({
    data: full,
    expiresSeconds: 600,
  }).split(';')[0]
}

/** Returns the URL the response redirects to. Throws if it doesn't redirect. */
export function locationOf(response: OAuthResponse): string {
  const { location } = response.headers
  if (typeof location !== 'string') {
    throw new Error('expected the response to have a Location header')
  }
  return location
}

/** Returns the OAuth error code in the redirect URL, if there is one. */
export function errorCodeOf(response: OAuthResponse): string | null {
  return new URL(locationOf(response), 'https://example.com').searchParams.get(
    'error',
  )
}

export function setCookiesOf(response: OAuthResponse): string[] {
  const value =
    response.headers['set-cookie'] ?? response.multiValueHeaders?.['Set-Cookie']
  if (!value) {
    return []
  }
  return Array.isArray(value) ? value : [value]
}

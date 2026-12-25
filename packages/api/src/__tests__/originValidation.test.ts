import { describe, expect, it } from 'vitest'

import { isRequestOriginTrusted } from '../originValidation.js'

function isTrusted(headers: Record<string, string>) {
  return isRequestOriginTrusted(
    {
      method: 'POST',
      headers: new Headers(headers),
      // What the api side sees behind a proxy that changes the `Host` header
      host: '127.0.0.1:8911',
      protocol: 'http',
    },
    {},
  )
}

describe('isRequestOriginTrusted', () => {
  it('trusts a request the browser marks as same-origin', () => {
    expect(
      isTrusted({
        origin: 'https://app.example.com',
        'sec-fetch-site': 'same-origin',
      }),
    ).toBe(true)
  })

  it.each(['same-site', 'cross-site', 'none'])(
    'does not trust a request the browser marks as %s',
    (site) => {
      expect(
        isTrusted({
          origin: 'https://app.example.com',
          'sec-fetch-site': site,
        }),
      ).toBe(false)
    },
  )

  it.each(['same-site', 'cross-site'])(
    'trusts a %s request from an origin in trustedOrigins',
    (site) => {
      const headers = new Headers({
        origin: 'https://app.example.com',
        'sec-fetch-site': site,
      })

      expect(
        isRequestOriginTrusted(
          { method: 'POST', headers, host: 'api.example.com' },
          { trustedOrigins: 'https://app.example.com' },
        ),
      ).toBe(true)
    },
  )

  it('does not trust another origin when the browser says nothing', () => {
    expect(isTrusted({ origin: 'https://app.example.com' })).toBe(false)
  })
})

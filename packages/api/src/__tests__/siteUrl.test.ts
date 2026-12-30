import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { getSiteUrl } from '../siteUrl.js'

const VARIABLES = [
  'SITE_URL',
  'SITE_ID',
  'URL',
  'VERCEL_ENV',
  'VERCEL_URL',
  'VERCEL_BRANCH_URL',
  'VERCEL_PROJECT_PRODUCTION_URL',
]

describe('getSiteUrl', () => {
  beforeEach(() => {
    VARIABLES.forEach((name) => vi.stubEnv(name, undefined))
    vi.stubEnv('NODE_ENV', 'production')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  describe('SITE_URL', () => {
    it.each([
      ['https://example.com', 'https://example.com'],
      ['https://example.com/', 'https://example.com'],
      ['https://Example.com', 'https://example.com'],
      ['http://192.168.1.10:8910', 'http://192.168.1.10:8910'],
    ])('turns %s into %s', (value, expected) => {
      vi.stubEnv('SITE_URL', value)

      expect(getSiteUrl()).toEqual(expected)
    })

    it.each([
      'example.com',
      'localhost:8910',
      'ftp://example.com',
      'https://example.com/app',
      'https://example.com?a=b',
      'https://user:secret@example.com',
    ])("doesn't accept %s", (value) => {
      vi.stubEnv('SITE_URL', value)

      expect(() => getSiteUrl()).toThrow(
        'The SITE_URL environment variable has to be an address',
      )
    })

    it('is used before the address from the host', () => {
      vi.stubEnv('SITE_URL', 'https://example.com')
      vi.stubEnv('SITE_ID', 'abc')
      vi.stubEnv('URL', 'https://my-app.netlify.app')

      expect(getSiteUrl()).toEqual('https://example.com')
    })

    it('is used in development', () => {
      vi.stubEnv('NODE_ENV', 'development')
      vi.stubEnv('SITE_URL', 'http://localhost:3000')

      expect(getSiteUrl()).toEqual('http://localhost:3000')
    })
  })

  it.each(['development', 'test'])('is localhost in %s', (nodeEnv) => {
    vi.stubEnv('NODE_ENV', nodeEnv)

    expect(getSiteUrl()).toEqual('http://localhost:8910')
  })

  it.each(['production', undefined])(
    'throws without an address when NODE_ENV is %s',
    (nodeEnv) => {
      vi.stubEnv('NODE_ENV', nodeEnv)

      expect(() => getSiteUrl()).toThrow('Set the SITE_URL environment')
    },
  )

  it('treats an empty SITE_URL as missing', () => {
    vi.stubEnv('SITE_URL', '')

    expect(() => getSiteUrl()).toThrow('Set the SITE_URL environment')
  })

  describe('Netlify', () => {
    it('uses URL', () => {
      vi.stubEnv('SITE_ID', 'abc')
      vi.stubEnv('URL', 'https://my-app.netlify.app')

      expect(getSiteUrl()).toEqual('https://my-app.netlify.app')
    })

    it('ignores URL on other hosts', () => {
      vi.stubEnv('URL', 'https://something-else.example.com')

      expect(() => getSiteUrl()).toThrow('Set the SITE_URL environment')
    })
  })

  describe('Vercel', () => {
    beforeEach(() => {
      vi.stubEnv('VERCEL_URL', 'my-app-abc123.vercel.app')
      vi.stubEnv('VERCEL_PROJECT_PRODUCTION_URL', 'example.com')
    })

    it('uses the production domain in production', () => {
      vi.stubEnv('VERCEL_ENV', 'production')

      expect(getSiteUrl()).toEqual('https://example.com')
    })

    it("uses the branch's address in a preview", () => {
      vi.stubEnv('VERCEL_ENV', 'preview')
      vi.stubEnv('VERCEL_BRANCH_URL', 'my-app-git-feature.vercel.app')

      expect(getSiteUrl()).toEqual('https://my-app-git-feature.vercel.app')
    })

    it("uses the deployment's address in a preview without a branch", () => {
      vi.stubEnv('VERCEL_ENV', 'preview')

      expect(getSiteUrl()).toEqual('https://my-app-abc123.vercel.app')
    })
  })
})

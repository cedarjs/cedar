import { describe, expect, it, vi } from 'vitest'

import {
  createIdentityConfirmationCookie,
  requireIdentityConfirmation,
} from '../identityConfirmation.js'
import type { DbAuthCookieConfig } from '../session.js'
import { encryptSession } from '../shared.js'

vi.hoisted(() => {
  process.env.SESSION_SECRET = 'nREjs1HPS7cFia6tQHK70EWGtfhOgbqJQKsHQz3S'
})

describe('the path of the confirmation cookie', () => {
  const session = `session=${encryptSession('{"id":1};csrf-token')}`

  // The cookie when the user confirms, and when the confirmation is used up
  const getCookies = async (attributes: DbAuthCookieConfig) => {
    const cookie = { name: 'session', ...attributes }
    const url = 'http://localhost:8910/auth/oauth/google/callback'

    const created = createIdentityConfirmationCookie({
      request: new Request(url, { headers: { cookie: session } }),
      cookie,
      identityConfirmation: undefined,
    })

    const headers = await requireIdentityConfirmation({
      operation: 'linkOAuthAccount',
      request: new Request(url, {
        headers: { cookie: `${session}; ${created.split(';')[0]}` },
      }),
      cookie,
      identityConfirmation: undefined,
      getUser: async () => null,
    })

    return [created, headers.get('set-cookie')]
  }

  it.each([
    ['no attributes', {}],
    ['attributes without a path', { attributes: { SameSite: 'Lax' } }],
  ])('is / with %s', async (_, config) => {
    for (const cookie of await getCookies(config)) {
      expect(cookie).toMatch(/;Path=\/;/)
    }
  })

  it.each([
    ['in attributes', { attributes: { Path: '/app' } }],
    ['directly on cookie', { Path: '/app' }],
  ])('is the one configured %s', async (_, config) => {
    for (const cookie of await getCookies(config)) {
      expect(cookie).toMatch(/;Path=\/app;/)
      expect(cookie).not.toMatch(/;Path=\/;/)
    }
  })
})

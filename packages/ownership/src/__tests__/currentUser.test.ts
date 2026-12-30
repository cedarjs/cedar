import { beforeEach, describe, expect, it } from 'vitest'

import { context } from '@cedarjs/context'
import { getAsyncStoreInstance } from '@cedarjs/context/dist/store.js'

import { requireCurrentUserId } from '../currentUser.js'
import { OwnershipError } from '../errors.js'
import { createOwnershipExtension } from '../prismaExtension.js'

import { rawDb, resetTestDb } from './helpers/testDb.js'

// Without `getUserId`, so the user comes from the request context
const db = rawDb.$extends(
  createOwnershipExtension<typeof rawDb>({
    models: { quest: 'userId', npc: 'userId', badge: 'userId' },
    unscoped: [
      'user',
      'profile',
      'journalEntry',
      'attachment',
      'tag',
      'home',
      'room',
    ],
  }),
)

function asUser<T>(currentUser: unknown, fn: () => Promise<T>) {
  return getAsyncStoreInstance().run(new Map(), async () => {
    Object.assign(context, { currentUser })
    return fn()
  })
}

beforeEach(resetTestDb)

describe('the current user', () => {
  it('is the one in the request context', async () => {
    const titles = async () =>
      (await db.quest.findMany()).map(({ title }) => title)

    const results = await Promise.all([
      asUser({ id: 'ilsa' }, titles),
      asUser({ id: 'eve' }, titles),
    ])
    expect(results).toEqual([["ilsa's quest"], ["eve's quest"]])
    expect(
      await asUser({ id: 'eve' }, async () => requireCurrentUserId()),
    ).toBe('eve')
  })

  it('has to be signed in', async () => {
    await expect(asUser(null, () => db.quest.findMany())).rejects.toThrow(
      'nobody is signed in. Add `@requireAuth`',
    )
    await expect(
      asUser(null, async () => requireCurrentUserId()),
    ).rejects.toThrow(OwnershipError)
  })

  it('is missing outside a request', async () => {
    await expect(db.quest.findMany()).rejects.toThrow(
      'running outside a request, so there is no current user',
    )
  })

  it('has to have a string id', async () => {
    await expect(
      asUser({ email: 'x' }, () => db.quest.findMany()),
    ).rejects.toThrow('The current user has no `id`')
    await expect(asUser({ id: 1 }, () => db.quest.findMany())).rejects.toThrow(
      '`id` is a number',
    )
  })
})

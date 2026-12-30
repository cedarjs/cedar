import { describe, expect, it } from 'vitest'

import { createOwnershipExtension } from '../prismaExtension.js'
import type { OwnershipConfig } from '../prismaExtension.js'

import { rawDb } from './helpers/testDb.js'

const valid = {
  models: {
    profile: 'userId',
    quest: 'userId',
    npc: 'userId',
    badge: 'userId',
    journalEntry: { through: 'quest' },
    attachment: { through: 'journalEntry' },
  },
  unscoped: ['user', 'tag', 'home', 'room'],
} satisfies OwnershipConfig<typeof rawDb>

function extend(config: { models?: object; unscoped?: string[] }) {
  // The types refuse most of these mistakes too
  const merged = { ...valid, ...config } as OwnershipConfig<typeof rawDb>
  return () => rawDb.$extends(createOwnershipExtension(merged))
}

describe('createOwnershipExtension config', () => {
  it('has to mention every model of the app', () => {
    expect(extend({})).not.toThrow()
    expect(extend({ unscoped: ['user', 'home', 'room'] })).toThrow(
      'Who owns the rows of "tag"?',
    )
    expect(extend({ models: { ...valid.models, quest: undefined } })).toThrow(
      'Who owns the rows of "quest"?',
    )
    expect(
      extend({ unscoped: ['user', 'tag', 'home', 'room', 'qest'] }),
    ).toThrow('There is no model called "qest"')
    expect(
      extend({ unscoped: ['user', 'tag', 'home', 'room', 'quest'] }),
    ).toThrow('"quest" can\'t be in both')
  })

  it('has to name a string field, or a relation that leads to one', () => {
    const withModel = (model: object) => ({
      models: { ...valid.models, ...model },
    })

    expect(extend(withModel({ quest: 'ownerId' }))).toThrow(
      '"Quest.ownerId" has to be a `String` field',
    )
    expect(extend(withModel({ quest: 'user' }))).toThrow(
      '"Quest.user" has to be a `String` field',
    )
    // Optional
    expect(extend(withModel({ journalEntry: { through: 'npc' } }))).toThrow(
      '"JournalEntry.npc" has to be a required relation',
    )
    // The foreign key is on the other model
    expect(extend(withModel({ npc: { through: 'mentions' } }))).toThrow(
      '"Npc.mentions" has to be a required relation',
    )
    // The model it leads to doesn't belong to a user
    expect(extend(withModel({ quest: { through: 'user' } }))).toThrow(
      '"User" doesn\'t belong to a user',
    )
  })
})

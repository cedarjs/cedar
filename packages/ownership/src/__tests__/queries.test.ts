import { beforeEach, describe, expect, it } from 'vitest'

import { OwnershipError } from '../errors.js'

import { db, rawDb, resetTestDb, user } from './helpers/testDb.js'

beforeEach(resetTestDb)

describe('reads', () => {
  it('only find the current user’s rows', async () => {
    expect(await db.quest.findMany({ select: { id: true } })).toEqual([
      { id: 'ilsa-quest' },
    ])
    expect(await db.quest.count()).toBe(1)
    expect(
      await db.quest.findFirst({ where: { title: "eve's quest" } }),
    ).toBeNull()
    expect(await db.quest.findUnique({ where: { id: 'eve-quest' } })).toBeNull()
  })

  it('find the rows that belong to the user through other rows', async () => {
    expect(await db.journalEntry.findMany({ select: { id: true } })).toEqual([
      { id: 'ilsa-entry' },
    ])
    expect(await db.attachment.findMany({ select: { id: true } })).toEqual([
      { id: 'ilsa-attachment' },
    ])
    expect(
      await db.attachment.findUnique({ where: { id: 'eve-attachment' } }),
    ).toBeNull()
  })

  it('keep the caller’s own filter on the owner', async () => {
    expect(
      await db.quest.findUnique({ where: { id: 'ilsa-quest', userId: 'eve' } }),
    ).toBeNull()
    expect(
      await db.journalEntry.findUnique({
        where: { id: 'ilsa-entry', quest: { title: 'Something else' } },
      }),
    ).toBeNull()
  })

  it('scope lists that are reached from an unscoped model', async () => {
    const tag = await db.tag.findUniqueOrThrow({
      where: { id: 'tag' },
      include: {
        quests: { include: { journalEntries: true } },
        _count: true,
      },
    })

    expect(tag.quests.map(({ id }) => id)).toEqual(['ilsa-quest'])
    expect(tag.quests[0].journalEntries).toHaveLength(1)
    expect(tag._count).toEqual({ quests: 1, entries: 0 })

    const eve = await db.user.findUniqueOrThrow({
      where: { id: 'eve' },
      include: { quests: true, npcs: true },
    })
    expect(eve.quests).toEqual([])
    expect(eve.npcs).toEqual([])
  })

  it('refuse a single row that is reached from an unscoped model', async () => {
    await expect(
      db.user.findMany({ include: { profile: true } }),
    ).rejects.toThrow(/Cannot read "User.profile"/)
    await expect(
      db.quest.findMany({ select: { user: { select: { profile: true } } } }),
    ).rejects.toThrow(OwnershipError)
    // What a relation resolver does
    await expect(
      db.user.findUnique({ where: { id: 'eve' } }).profile(),
    ).rejects.toThrow(OwnershipError)

    expect(
      await db.user.findMany({ select: { id: true, profile: false } }),
    ).toHaveLength(2)
  })
})

describe('updates and deletes', () => {
  it('only reach the current user’s rows', async () => {
    await db.quest.updateMany({ data: { title: 'Changed' } })
    await db.attachment.deleteMany()

    await expect(
      db.quest.update({ where: { id: 'eve-quest' }, data: { title: 'x' } }),
    ).rejects.toThrow()
    await expect(
      db.journalEntry.update({
        where: { id: 'eve-entry' },
        data: { body: 'x' },
      }),
    ).rejects.toThrow()
    await expect(
      db.journalEntry.delete({ where: { id: 'eve-entry' } }),
    ).rejects.toThrow()

    expect(
      await rawDb.quest.findUnique({ where: { id: 'eve-quest' } }),
    ).toEqual(expect.objectContaining({ title: "eve's quest" }))
    expect(await rawDb.attachment.findMany({ select: { id: true } })).toEqual([
      { id: 'eve-attachment' },
    ])
  })

  it('can’t give a row to another user', async () => {
    await expect(
      db.quest.update({
        where: { id: 'ilsa-quest' },
        data: { userId: 'eve' },
      }),
    ).rejects.toThrow('Cannot change "Quest.userId" to a different user')
    await expect(
      db.quest.update({
        where: { id: 'ilsa-quest' },
        data: { user: { connect: { id: 'eve' } } },
      }),
    ).rejects.toThrow('Cannot change the user of a "Quest"')
    await expect(
      db.user.update({
        where: { id: 'eve' },
        data: { quests: { connect: { id: 'ilsa-quest' } } },
      }),
    ).rejects.toThrow('that can change which user it belongs to')
    await expect(
      db.journalEntry.update({
        where: { id: 'ilsa-entry' },
        data: { questId: 'eve-quest' },
      }),
    ).rejects.toThrow('"JournalEntry.questId" has to point at a "Quest"')
    await expect(
      db.journalEntry.update({
        where: { id: 'ilsa-entry' },
        data: { quest: { connect: { id: 'eve-quest' } } },
      }),
    ).rejects.toThrow()
  })

  it('scope a single row that is reached from an unscoped model', async () => {
    const operations = [
      { update: { bio: 'x' } },
      { update: { data: { bio: 'x' } } },
      { update: { where: { bio: "eve's bio" }, data: { bio: 'x' } } },
      { delete: true },
      { delete: { bio: "eve's bio" } },
    ]

    for (const profile of operations) {
      await expect(
        db.user.update({ where: { id: 'eve' }, data: { profile } }),
      ).rejects.toThrow(/No 'Profile' record was found/)
    }

    await db.user.update({
      where: { id: 'ilsa' },
      data: { profile: { update: { bio: 'Changed' } } },
    })
    expect(await rawDb.profile.findMany({ select: { bio: true } })).toEqual([
      { bio: 'Changed' },
      { bio: "eve's bio" },
    ])
  })

  it('can’t change another user’s row that an own row points at', async () => {
    await rawDb.journalEntry.update({
      where: { id: 'ilsa-entry' },
      data: { npcId: 'eve-npc' },
    })

    const operations = [
      { update: { name: 'x' } },
      { update: { data: { name: 'x' } } },
      { delete: true },
      { delete: { name: "eve's NPC" } },
    ]

    for (const npc of operations) {
      await expect(
        db.journalEntry.update({ where: { id: 'ilsa-entry' }, data: { npc } }),
      ).rejects.toThrow(/No 'Npc' record/)
    }

    expect(await rawDb.npc.findUnique({ where: { id: 'eve-npc' } })).toEqual(
      expect.objectContaining({ name: "eve's NPC" }),
    )

    // The reference itself is the user's own, so it can be removed
    await db.journalEntry.update({
      where: { id: 'ilsa-entry' },
      data: { npc: { disconnect: true } },
    })
    expect(
      await rawDb.journalEntry.findUnique({ where: { id: 'ilsa-entry' } }),
    ).toEqual(expect.objectContaining({ npcId: null }))
  })

  it('change the user’s own row that an own row points at', async () => {
    const write = (npc: object) =>
      db.journalEntry.update({ where: { id: 'ilsa-entry' }, data: { npc } })

    await write({
      upsert: {
        create: { id: 'new', name: 'New', userId: 'ilsa' },
        update: { name: 'x' },
      },
    })
    expect(await rawDb.npc.findUnique({ where: { id: 'new' } })).toEqual(
      expect.objectContaining({ name: 'New' }),
    )

    await write({ connect: { id: 'ilsa-npc' } })
    await write({ update: { name: 'Changed' } })
    expect(await rawDb.npc.findUnique({ where: { id: 'ilsa-npc' } })).toEqual(
      expect.objectContaining({ name: 'Changed' }),
    )
    await db.journalEntry.update({
      where: { id: 'ilsa-entry' },
      data: { quest: { update: { title: 'Changed' } } },
    })

    await write({ delete: true })
    expect(await rawDb.npc.findUnique({ where: { id: 'ilsa-npc' } })).toBeNull()
  })

  it('can’t change another user’s row that points at an own row', async () => {
    await rawDb.badge.create({
      data: {
        id: 'eve-badge',
        name: "eve's badge",
        userId: 'eve',
        questId: 'ilsa-quest',
      },
    })

    const operations = [
      { update: { name: 'x' } },
      { delete: true },
      { disconnect: true },
    ]
    for (const badge of operations) {
      await db.quest
        .update({ where: { id: 'ilsa-quest' }, data: { badge } })
        .catch(() => {})
      expect(await rawDb.badge.findMany()).toEqual([
        {
          id: 'eve-badge',
          name: "eve's badge",
          userId: 'eve',
          questId: 'ilsa-quest',
        },
      ])
    }

    // The user's own badge can still be changed and disconnected
    await rawDb.badge.update({
      where: { id: 'eve-badge' },
      data: { questId: null },
    })
    const upsert = {
      create: { name: 'New', userId: 'ilsa' },
      update: { name: 'Changed' },
    }
    for (const badge of [{ upsert }, { upsert }, { disconnect: true }]) {
      await db.quest.update({ where: { id: 'ilsa-quest' }, data: { badge } })
    }
    expect(await db.badge.findMany()).toEqual([
      expect.objectContaining({ name: 'Changed', questId: null }),
    ])
  })

  it('update a field that is called `data` on a single row', async () => {
    await rawDb.journalEntry.update({
      where: { id: 'ilsa-entry' },
      data: { npcId: 'ilsa-npc' },
    })

    const updates = [
      { data: 'text' },
      { data: { age: 40 } },
      { data: { data: { age: 41 } } },
      { where: { name: "ilsa's NPC" }, data: { data: { age: 42 } } },
      { name: "ilsa's NPC", data: { age: 43 } },
    ]
    const saved: unknown[] = []

    for (const update of updates) {
      const entry = await db.journalEntry.update({
        where: { id: 'ilsa-entry' },
        data: { npc: { update } },
        include: { npc: true },
      })
      saved.push(entry.npc?.data)
    }

    expect(saved).toEqual([
      'text',
      { age: 40 },
      { age: 41 },
      { age: 42 },
      { age: 43 },
    ])

    await rawDb.journalEntry.update({
      where: { id: 'ilsa-entry' },
      data: { npcId: 'eve-npc' },
    })
    for (const update of updates) {
      await expect(
        db.journalEntry.update({
          where: { id: 'ilsa-entry' },
          data: { npc: { update } },
        }),
      ).rejects.toThrow(/No 'Npc' record/)
    }
  })

  it('can’t disconnect another user’s rows from a shared row', async () => {
    await expect(
      db.tag.update({ where: { id: 'tag' }, data: { quests: { set: [] } } }),
    ).rejects.toThrow('Cannot use `set` on "Tag.quests"')

    await db.tag.update({
      where: { id: 'tag' },
      data: { quests: { disconnect: { id: 'ilsa-quest' } } },
    })
    // From the quest it only replaces the quest's own tags
    await db.quest.update({
      where: { id: 'ilsa-quest' },
      data: { tags: { set: [{ id: 'tag' }] } },
    })
    await db.quest.update({
      where: { id: 'ilsa-quest' },
      data: { tags: { set: [] } },
    })

    expect(
      await rawDb.quest.findMany({ where: { tags: { some: {} } } }),
    ).toEqual([expect.objectContaining({ id: 'eve-quest' })])
  })

  it('can’t take a one-to-one relation from another user’s row', async () => {
    await rawDb.npc.update({
      where: { id: 'eve-npc' },
      data: { homeId: 'home' },
    })

    const home = { connect: { id: 'home' } }
    const npc = { id: 'new', name: 'New', userId: 'ilsa' }
    const residents = [
      { connect: { id: 'ilsa-npc' } },
      { create: npc },
      { connectOrCreate: { where: { id: 'ilsa-npc' }, create: npc } },
    ]
    const cannotConnect = /Cannot connect "(Npc.home|Home.resident)"/

    await expect(
      db.npc.update({ where: { id: 'ilsa-npc' }, data: { home } }),
    ).rejects.toThrow(cannotConnect)
    await expect(
      db.npc.create({
        data: { name: 'New', user: { connect: { id: 'ilsa' } }, home },
      }),
    ).rejects.toThrow(cannotConnect)
    for (const resident of residents) {
      await expect(
        db.home.update({ where: { id: 'home' }, data: { resident } }),
      ).rejects.toThrow(cannotConnect)
    }
    await expect(
      db.home.update({
        where: { id: 'home' },
        data: { resident: { upsert: { create: npc, update: { name: 'x' } } } },
      }),
    ).rejects.toThrow()
    await expect(
      db.npc.update({ where: { id: 'ilsa-npc' }, data: { homeId: 'home' } }),
    ).rejects.toThrow('Unique constraint failed')

    expect(await rawDb.npc.findUnique({ where: { id: 'eve-npc' } })).toEqual(
      expect.objectContaining({ homeId: 'home', name: "eve's NPC" }),
    )

    // A new home is empty, so it can be created from both sides
    const cabin = await db.home.create({
      data: {
        name: 'Cabin',
        resident: { create: { name: 'New', userId: 'ilsa' } },
      },
      select: { name: true },
    })
    expect(cabin).toEqual({ name: 'Cabin' })
    const moved = await db.npc.update({
      where: { id: 'ilsa-npc' },
      data: { home: { create: { name: 'Mill' } } },
      include: { home: true },
    })
    expect(moved.home?.name).toBe('Mill')
  })

  it('allow nested many operations from the row they belong through', async () => {
    await rawDb.journalEntry.update({
      where: { id: 'eve-entry' },
      data: { npcId: 'ilsa-npc' },
    })

    await db.quest.update({
      where: { id: 'ilsa-quest' },
      data: {
        journalEntries: {
          updateMany: { where: {}, data: { body: 'Changed' } },
        },
      },
    })
    await expect(
      db.npc.update({
        where: { id: 'ilsa-npc' },
        data: {
          mentions: { updateMany: { where: {}, data: { body: 'x' } } },
        },
      }),
    ).rejects.toThrow('Cannot use `updateMany` on "mentions"')
    await expect(
      db.npc.update({
        where: { id: 'ilsa-npc' },
        data: { mentions: { deleteMany: {} } },
      }),
    ).rejects.toThrow('Cannot use `deleteMany` on "mentions"')
    // Has the same relation name as `Quest.journalEntries`
    for (const entries of [
      { deleteMany: {} },
      { updateMany: { where: {}, data: { body: 'x' } } },
    ]) {
      await expect(
        db.tag.update({ where: { id: 'tag' }, data: { entries } }),
      ).rejects.toThrow('on "entries"')
    }

    expect(
      await rawDb.journalEntry.findMany({
        select: { body: true },
        orderBy: { id: 'asc' },
      }),
    ).toEqual([{ body: "eve's entry" }, { body: 'Changed' }])
  })
})

describe('creates', () => {
  it('belong to the current user', async () => {
    const quest = await db.quest.create({
      data: { title: 'New', userId: 'ilsa' },
    })
    expect(quest.userId).toBe('ilsa')

    await expect(
      db.quest.create({ data: { title: 'New', userId: 'eve' } }),
    ).rejects.toThrow('Cannot set "Quest.userId" to a different user')
    await expect(
      db.quest.createMany({ data: [{ title: 'New', userId: 'eve' }] }),
    ).rejects.toThrow(OwnershipError)
  })

  it('can’t point at another user’s rows', async () => {
    await expect(
      db.quest.create({
        data: { title: 'New', userId: 'ilsa', questGiverId: 'eve-npc' },
      }),
    ).rejects.toThrow(
      'has to point at a "Npc" that belongs to the current user',
    )
    await expect(
      db.quest.create({
        data: {
          title: 'New',
          userId: 'ilsa',
          involvedNpcs: { connect: { id: 'eve-npc' } },
        },
      }),
    ).rejects.toThrow()
    await expect(
      db.journalEntry.create({ data: { body: 'New', questId: 'eve-quest' } }),
    ).rejects.toThrow(OwnershipError)
    await expect(
      db.journalEntry.createMany({
        data: [
          { body: 'New', questId: 'ilsa-quest' },
          { body: 'New', questId: 'eve-quest' },
        ],
      }),
    ).rejects.toThrow(OwnershipError)
    await expect(
      db.attachment.create({
        data: { name: 'New', journalEntryId: 'eve-entry' },
      }),
    ).rejects.toThrow(OwnershipError)

    expect(await rawDb.journalEntry.count()).toBe(2)
    expect(await rawDb.quest.count()).toBe(2)
  })

  it('can connect rows instead of setting foreign keys', async () => {
    const quest = await db.quest.create({
      data: {
        title: 'New',
        user: { connect: { id: 'ilsa' } },
        questGiver: { connect: { id: 'ilsa-npc' } },
        journalEntries: { create: { body: 'New' } },
      },
      include: { journalEntries: true },
    })
    expect(quest).toMatchObject({ userId: 'ilsa', questGiverId: 'ilsa-npc' })
    expect(quest.journalEntries).toHaveLength(1)

    await expect(
      db.quest.create({
        data: { title: 'New', user: { connect: { id: 'eve' } } },
      }),
    ).rejects.toThrow('Cannot change the user of a "Quest"')
    await expect(
      db.quest.create({
        data: {
          title: 'New',
          user: { create: { email: 'new@example.com' } },
        },
      }),
    ).rejects.toThrow(OwnershipError)
    await expect(
      db.quest.create({
        data: {
          title: 'New',
          user: { connect: { id: 'ilsa' } },
          questGiver: { connect: { id: 'eve-npc' } },
        },
      }),
    ).rejects.toThrow()
    await expect(
      db.journalEntry.create({
        data: { body: 'New', quest: { connect: { id: 'eve-quest' } } },
      }),
    ).rejects.toThrow()
  })

  it('are refused through the user', async () => {
    await expect(
      db.user.update({
        where: { id: 'eve' },
        data: { npcs: { create: { name: 'New' } } },
      }),
    ).rejects.toThrow('Cannot create a "Npc" through "npcs"')
    await expect(
      db.user.update({
        where: { id: 'eve' },
        data: {
          profile: { upsert: { create: { bio: 'x' }, update: { bio: 'x' } } },
        },
      }),
    ).rejects.toThrow('Cannot create a "Profile" through "profile"')
  })

  it('don’t take over another user’s row in an upsert', async () => {
    await expect(
      db.quest.upsert({
        where: { id: 'eve-quest' },
        create: { id: 'eve-quest', title: 'x', userId: 'ilsa' },
        update: { title: 'x' },
      }),
    ).rejects.toThrow('Cannot upsert this "Quest"')

    expect(
      await rawDb.quest.findUnique({ where: { id: 'eve-quest' } }),
    ).toMatchObject({ title: "eve's quest", userId: 'eve' })
  })
})

describe('without a user', () => {
  it('refuses scoped models, and allows the others', async () => {
    user.id = undefined

    await expect(db.quest.findMany()).rejects.toThrow(OwnershipError)
    await expect(db.journalEntry.findMany()).rejects.toThrow(
      '"JournalEntry" belongs to a user',
    )
    await expect(
      db.journalEntry.create({ data: { body: 'x', questId: 'eve-quest' } }),
    ).rejects.toThrow(OwnershipError)
    await expect(
      db.tag.findMany({ include: { quests: true } }),
    ).rejects.toThrow(OwnershipError)
    expect(await db.user.count()).toBe(2)
  })
})

describe('$forUser and $forAllUsers', () => {
  it('work for another user, or for all of them', async () => {
    user.id = undefined

    const eves = await db.$forUser('eve').quest.findMany()
    expect(eves.map(({ id }) => id)).toEqual(['eve-quest'])

    const allUsers = db.$forAllUsers()
    expect(await allUsers.quest.count()).toBe(2)
    expect(await allUsers.$forUser('eve').quest.count()).toBe(1)
    expect(
      await allUsers.$queryRaw`SELECT count(*) AS n FROM Quest`,
    ).toHaveLength(1)
    // It's only in the client's type when the app uses `typedSql`
    const { $queryRawTyped } = db as unknown as {
      $queryRawTyped: (query: object) => Promise<unknown>
    }
    expect(() => $queryRawTyped({})).toThrow(OwnershipError)
    await expect(async () => db.$queryRaw`SELECT 1`).rejects.toThrow(
      'Use db.$forAllUsers() for raw queries',
    )
  })

  it('are refused on a transaction client, which stays scoped', async () => {
    await db.$transaction(async (tx) => {
      expect(await tx.quest.count()).toBe(1)

      const npc = await tx.npc.create({ data: { name: 'New', userId: 'ilsa' } })
      await tx.quest.create({
        data: { title: 'New', userId: 'ilsa', questGiverId: npc.id },
      })

      // The types don't allow these calls either
      const untyped = tx as unknown as typeof db
      expect(() => untyped.$forUser('eve')).toThrow(OwnershipError)
      expect(() => untyped.$forAllUsers()).toThrow(OwnershipError)
    })
    expect(await db.quest.count()).toBe(2)
  })
})

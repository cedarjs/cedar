import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3'

import { createOwnershipExtension } from '../../prismaExtension.js'
import { PrismaClient } from '../prisma-client/client.js'

const adapter = new PrismaBetterSqlite3({
  url: 'file:src/__tests__/for_unit_test.db',
})

/** The client without the extension, to look at every user's rows with. */
export const rawDb = new PrismaClient({ adapter })

/** The current user that the tests drive `db` with. */
export const user = { id: undefined as string | undefined }

export const db = rawDb.$extends(
  createOwnershipExtension<typeof rawDb>({
    models: {
      profile: 'userId',
      quest: 'userId',
      npc: 'userId',
      badge: 'userId',
      journalEntry: { through: 'quest' },
      attachment: { through: 'journalEntry' },
    },
    unscoped: ['user', 'tag', 'home', 'room'],
    getUserId: () => user.id,
  }),
)

/**
 * Creates two users, `ilsa` and `eve`, with the same rows each: a profile, an
 * NPC, and a quest with a journal entry that has an attachment. Every id
 * starts with the user's name. The current user is `ilsa`.
 */
export async function resetTestDb() {
  await rawDb.attachment.deleteMany()
  await rawDb.journalEntry.deleteMany()
  await rawDb.badge.deleteMany()
  await rawDb.quest.deleteMany()
  await rawDb.npc.deleteMany()
  await rawDb.home.deleteMany()
  await rawDb.tag.deleteMany()
  await rawDb.profile.deleteMany()
  await rawDb.user.deleteMany()

  await rawDb.tag.create({ data: { id: 'tag', name: 'Urgent' } })
  await rawDb.home.create({ data: { id: 'home', name: 'Lighthouse' } })

  for (const id of ['ilsa', 'eve']) {
    await rawDb.user.create({
      data: {
        id,
        email: `${id}@example.com`,
        profile: { create: { id: `${id}-profile`, bio: `${id}'s bio` } },
        npcs: { create: { id: `${id}-npc`, name: `${id}'s NPC` } },
      },
    })
    await rawDb.quest.create({
      data: {
        id: `${id}-quest`,
        title: `${id}'s quest`,
        user: { connect: { id } },
        tags: { connect: { id: 'tag' } },
        journalEntries: {
          create: {
            id: `${id}-entry`,
            body: `${id}'s entry`,
            attachments: {
              create: { id: `${id}-attachment`, name: `${id}'s map` },
            },
          },
        },
      },
    })
  }

  user.id = 'ilsa'
}

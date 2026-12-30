import prismaInternals from '@prisma/internals'
import { describe, expect, it } from 'vitest'

import { findOwners } from '../findOwners.js'

async function findOwnersIn(models: string) {
  const { datamodel } = await prismaInternals.getDMMF({
    datamodel: `datasource db {
      provider = "sqlite"
    }
    ${models}`,
  })
  return findOwners(datamodel.models)
}

describe('findOwners', () => {
  it('finds the owner of rows, directly and through other rows', async () => {
    const owners = await findOwnersIn(`
      model User {
        id          String           @id
        quests      Quest[]
        credentials UserCredential[]
      }
      model UserCredential {
        id     String @id
        userId String
        user   User   @relation(fields: [userId], references: [id])
      }
      model Attachment {
        id      String       @id
        entryId String
        entry   JournalEntry @relation(fields: [entryId], references: [id])
      }
      model JournalEntry {
        id          String       @id
        questId     String
        quest       Quest        @relation(fields: [questId], references: [id])
        attachments Attachment[]
      }
      model Quest {
        id      String         @id
        ownerId String
        owner   User           @relation(fields: [ownerId], references: [id])
        entries JournalEntry[]
      }
      model RW_DataMigration {
        version String @id
      }
    `)

    expect(owners).toEqual({
      models: {
        quest: 'ownerId',
        journalEntry: { through: 'quest' },
        attachment: { through: 'entry' },
      },
      unscoped: ['user', 'userCredential'],
      undecided: [],
    })
  })

  it('leaves models with no owner, or several possible ones, undecided', async () => {
    const owners = await findOwnersIn(`
      model User {
        id        String @id
        sent      Duel[] @relation("Challenger")
        received  Duel[] @relation("Opponent")
        reviewed  Page[]
      }
      model Duel {
        id           String @id
        challengerId String
        challenger   User   @relation("Challenger", fields: [challengerId], references: [id])
        opponentId   String
        opponent     User   @relation("Opponent", fields: [opponentId], references: [id])
      }
      model Page {
        id         String  @id
        reviewerId String?
        reviewer   User?   @relation(fields: [reviewerId], references: [id])
      }
      model Tag {
        id String @id
      }
    `)

    expect(owners).toEqual({
      models: {},
      unscoped: ['user'],
      undecided: ['duel', 'page', 'tag'],
    })
  })

  it('leaves a relation to another field than the user’s id undecided', async () => {
    const owners = await findOwnersIn(`
      model User {
        id    String @id
        email String @unique
        posts Post[]
      }
      model Post {
        id         String @id
        ownerEmail String
        owner      User   @relation(fields: [ownerEmail], references: [email])
      }
    `)

    expect(owners.undecided).toEqual(['post'])
  })

  it('finds the same owners in any order of the models', async () => {
    const user = `
      model User {
        id     String  @id
        quests Quest[]
      }
      model Quest {
        id      String   @id
        userId  String
        user    User     @relation(fields: [userId], references: [id])
        folders Folder[]
        entries Entry[]
      }`
    const folder = `
      model Folder {
        id      String  @id
        questId String
        quest   Quest   @relation(fields: [questId], references: [id])
        entries Entry[]
      }`
    const entry = `
      model Entry {
        id       String @id
        questId  String
        quest    Quest  @relation(fields: [questId], references: [id])
        folderId String
        folder   Folder @relation(fields: [folderId], references: [id])
      }`
    const expected = {
      models: { quest: 'userId', folder: { through: 'quest' } },
      unscoped: ['user'],
      undecided: ['entry'],
    }

    expect(await findOwnersIn(user + folder + entry)).toEqual(expected)
    expect(await findOwnersIn(user + entry + folder)).toEqual(expected)
  })
})

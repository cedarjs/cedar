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
})

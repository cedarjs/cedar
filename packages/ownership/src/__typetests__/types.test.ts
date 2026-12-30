import { expect, test } from 'tstyche'

import { createOwnershipExtension } from '@cedarjs/ownership'
import type { AllUsersClient, OwnershipConfig } from '@cedarjs/ownership'

import type { PrismaClient } from '../__tests__/prisma-client/client.js'

// tstyche only type-checks this file; it never runs
declare const prismaClient: PrismaClient

type Models = OwnershipConfig<PrismaClient>['models']

const db = prismaClient.$extends(
  createOwnershipExtension<typeof prismaClient>({
    models: {
      profile: 'userId',
      quest: 'userId',
      npc: 'userId',
      journalEntry: { through: 'quest' },
      attachment: { through: 'journalEntry' },
    },
    unscoped: ['user', 'tag', 'home'],
  }),
)

test('the config only takes models, fields and relations that exist', () => {
  expect<Models>().type.toBeAssignableFrom({ quest: 'userId' as const })
  expect<Models>().type.toBeAssignableFrom({
    journalEntry: { through: 'quest' as const },
  })
  expect<Models>().type.not.toBeAssignableFrom({ quest: 'ownerId' as const })
  expect<Models>().type.not.toBeAssignableFrom({ quest: 'user' as const })
  expect<Models>().type.not.toBeAssignableFrom({
    journalEntry: { through: 'questId' as const },
  })
  expect(createOwnershipExtension<PrismaClient>).type.not.toBeCallableWith({
    models: {},
    unscoped: ['qest'],
  })
})

test('the extension keeps the types of the models', () => {
  expect<ReturnType<typeof db.quest.findMany>>().type.toBe<
    ReturnType<typeof prismaClient.quest.findMany>
  >()
})

test('$forUser returns a client of the same type as db', () => {
  expect(db.$forUser('id')).type.toBe<typeof db>()
  expect(db.$forAllUsers().$forUser('id')).type.toBe<typeof db>()
})

test('$forAllUsers returns db’s model API, with raw SQL allowed', () => {
  const allUsers = db.$forAllUsers()

  expect(allUsers).type.toBe<AllUsersClient<typeof db, typeof prismaClient>>()
  expect(allUsers.quest).type.toBe<typeof db.quest>()
  expect(allUsers.$queryRaw`SELECT 1`).type.not.toRaiseError()
  expect(db.$queryRaw`SELECT 1`).type.toRaiseError()

  void allUsers.$transaction(async (tx) => {
    expect(tx.quest).type.toBe<typeof db.quest>()
    expect(tx.$executeRawUnsafe('SELECT 1')).type.not.toRaiseError()
  })
})

test('a transaction client has no $forUser or $forAllUsers to call', () => {
  void db.$transaction(async (tx) => {
    expect(tx.$forUser('id')).type.toRaiseError("'this' context")
    expect(tx.$forAllUsers()).type.toRaiseError("'this' context")
  })
})

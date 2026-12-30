import { describe, expect, test } from 'tstyche'

import type { Prisma, Quest, User } from '../__tests__/prisma-client/client.js'
import type { DefineScenario } from '../api/scenario.js'

// tstyche only type-checks this file; it never runs
declare const defineScenario: DefineScenario<Prisma.TypeMap>
declare const untypedDefineScenario: DefineScenario

describe('without type arguments', () => {
  const standard = defineScenario({
    user: {
      ilsa: { data: { email: 'ilsa@example.com', role: 'GAME_MASTER' } },
      bo: () => ({ data: { email: 'bo@example.com', role: 'PLAYER' } }),
    },
    quest: {
      dragon: (scenario) => ({
        data: { title: 'Dragon', userId: scenario.user.ilsa.id },
      }),
    },
  })

  test('the result has the created records', () => {
    expect<keyof typeof standard>().type.toBe<'user' | 'quest'>()
    expect<keyof typeof standard.user>().type.toBe<'ilsa' | 'bo'>()
    expect<keyof typeof standard.quest>().type.toBe<'dragon'>()

    expect(standard.user.ilsa).type.toBeAssignableTo<User>()
    expect(standard.quest.dragon).type.toBeAssignableTo<Quest>()
    expect(standard.user.ilsa.id).type.toBe<number>()
    expect(standard.quest.dragon.createdAt).type.toBe<Date>()
    expect(standard.quest.dragon).type.not.toHaveProperty('titel')
  })

  test('a function gets the records of the scenario', () => {
    defineScenario({
      user: { ilsa: { data: { email: 'ilsa@example.com' } } },
      quest: {
        dragon: (scenario) => {
          expect<keyof typeof scenario>().type.toBe<'user' | 'quest'>()
          expect(scenario.user.ilsa).type.toBeAssignableTo<User>()
          expect(scenario.user.ilsa.id).type.toBe<number>()
          expect(scenario.user).type.not.toHaveProperty('ilsaa')

          return { data: { title: 'Dragon', userId: scenario.user.ilsa.id } }
        },
      },
    })
  })

  test('a scenario can have only functions', () => {
    const onlyFunctions = defineScenario({
      user: {
        ilsa: () => ({ data: { email: 'ilsa@example.com' } }),
        bo: (scenario) => ({ data: { email: `x${scenario.user.ilsa.email}` } }),
      },
    })

    expect<keyof typeof onlyFunctions.user>().type.toBe<'ilsa' | 'bo'>()
    expect(onlyFunctions.user.bo.email).type.toBe<string>()
  })

  test('included relations can be used', () => {
    const withRelations = defineScenario({
      quest: {
        dragon: {
          data: {
            title: 'Dragon',
            user: { create: { email: 'ilsa@example.com' } },
          },
          include: { user: true },
        },
        troll: (scenario) => ({
          data: { title: 'Troll', userId: scenario.quest.dragon.user.id },
        }),
      },
    })

    expect(withRelations.quest.dragon.user.email).type.toBe<any>()
  })

  test('models have the name they have on `db`', () => {
    const names = defineScenario({
      aPIKey: { one: { data: { key: 'secret' } } },
      data: { one: { data: { value: 'x' } } },
    })

    expect(names.aPIKey.one.key).type.toBe<string>()
    expect(names.data.one.value).type.toBe<string>()
  })

  test('a scenario can be empty', () => {
    expect(defineScenario({})).type.toBeAssignableTo<Record<string, never>>()
  })

  // Each `@ts-expect-error` is right above the line that has to have the error
  test('mistakes are reported where they are', () => {
    defineScenario({
      user: {
        ilsa: {
          data: {
            // @ts-expect-error Type 'number' is not assignable to type 'string'
            email: 1,
          },
        },
        bo: {
          data: {
            email: 'bo@example.com',
            // @ts-expect-error Did you mean to write 'role'?
            rol: 'PLAYER',
          },
        },
        rick: {
          // @ts-expect-error 'email' does not exist in type
          email: 'rick@example.com',
        },
      },
      quest: {
        dragon: {
          // @ts-expect-error Property 'user' is missing
          data: { title: 'Dragon' },
        },
        // @ts-expect-error 'title' is missing
        troll: (scenario) => ({
          data: { userId: scenario.user.ilsa.id },
        }),
        goblin: (scenario) => ({
          data: {
            title: 'Goblin',
            // @ts-expect-error Did you mean 'ilsa'?
            userId: scenario.user.ilsaa.id,
          },
        }),
      },
      qest: {
        // @ts-expect-error qest is not a Prisma model
        dragon: { data: { title: 'Dragon', userId: 1 } },
      },
    })
  })
})

describe('with type arguments', () => {
  test('one model', () => {
    const standard = defineScenario<Prisma.UserCreateArgs>({
      user: { ilsa: { data: { email: 'ilsa@example.com' } } },
    })

    expect(standard.user.ilsa).type.toBe<any>()
  })

  test('several models', () => {
    defineScenario<Prisma.UserCreateArgs | Prisma.QuestCreateArgs>({
      user: { ilsa: { data: { email: 'ilsa@example.com' } } },
      quest: {
        dragon: (scenario) => ({
          data: { title: 'Dragon', userId: scenario.user.ilsa.id },
        }),
      },
    })
  })

  test('model names', () => {
    const standard = defineScenario<
      Prisma.UserCreateArgs | Prisma.QuestCreateArgs,
      'user' | 'quest'
    >({
      user: { ilsa: { data: { email: 'ilsa@example.com' } } },
      quest: {
        dragon: (scenario) => ({
          data: { title: 'Dragon', userId: scenario.user.ilsa.id },
        }),
      },
    })

    expect(standard).type.toBe<
      Record<'user' | 'quest', Record<string | number | symbol, any>>
    >()
  })

  test('model names and keys', () => {
    const standard = defineScenario<
      Prisma.UserCreateArgs,
      'user',
      'ilsa' | 'bo'
    >({
      user: {
        ilsa: { data: { email: 'ilsa@example.com' } },
        bo: () => ({ data: { email: 'bo@example.com' } }),
      },
    })

    expect(standard).type.toBe<Record<'user', Record<'ilsa' | 'bo', any>>>()

    defineScenario<Prisma.UserCreateArgs, 'user', 'ilsa' | 'bo'>({
      // @ts-expect-error Property 'bo' is missing
      user: { ilsa: { data: { email: 'ilsa@example.com' } } },
    })
  })

  test('mistakes are reported where they are', () => {
    defineScenario<Prisma.UserCreateArgs>({
      user: {
        ilsa: {
          data: {
            // @ts-expect-error Type 'number' is not assignable to type 'string'
            email: 1,
          },
        },
      },
    })
  })
})

describe('without a Prisma client', () => {
  test('scenarios are not checked', () => {
    // `any` is what a type that can't be resolved ends up as
    expect<DefineScenario<any>>().type.toBe<DefineScenario>()

    expect(
      untypedDefineScenario({ user: { ilsa: { data: { anything: 1 } } } }).user
        .ilsa,
    ).type.toBe<any>()
  })
})

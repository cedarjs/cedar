import dedent from 'ts-dedent'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { runBin } from '@cedarjs/cli-helpers/packageManager/exec'
import type ProjectConfig from '@cedarjs/project-config'

import { generateAuthPagesTask, getUserIdType } from '../shared.js'

const mocks = vi.hoisted(() => ({ schema: '' }))

vi.mock('@cedarjs/cli-helpers/packageManager/exec', () => ({
  runBin: vi.fn(),
}))

vi.mock('@cedarjs/cli-helpers/paths', () => ({
  getPaths: () => ({
    base: '/cedar-app',
    api: {
      lib: '/cedar-app/api/src/lib',
      functions: '/cedar-app/api/src/functions',
    },
  }),
}))

vi.mock('@cedarjs/project-config', async (importOriginal) => ({
  ...(await importOriginal<typeof ProjectConfig>()),
  getPrismaSchemas: async () => ({
    schemas: [['/cedar-app/api/db/schema.prisma', mocks.schema]],
  }),
}))

beforeEach(() => {
  vi.mocked(runBin).mockClear()
})

describe('getUserIdType', () => {
  function mockModel(model: string) {
    mocks.schema = dedent`
      datasource db {
        provider = "sqlite"
      }

      ${model}
    `
  }

  it('is a string when there is no User model', async () => {
    mockModel(dedent`
      model UserExample {
        id Int @id @default(autoincrement())
      }
    `)

    expect(await getUserIdType()).toBe('string')
  })

  it('is a string when the User model has string ids', async () => {
    mockModel(dedent`
      model User {
        id    String @id @default(uuid(7))
        count Int
      }
    `)

    expect(await getUserIdType()).toBe('string')
  })

  it('is a number when the User model has integer ids', async () => {
    mockModel(dedent`
      model User {
        id    Int    @id @default(autoincrement())
        email String @unique
      }
    `)

    expect(await getUserIdType()).toBe('number')
  })
})

describe('generateAuthPagesTask', () => {
  it('labels the username field "email" when the User model is generated', async () => {
    await generateAuthPagesTask(true).task()

    expect(runBin).toHaveBeenCalledWith(
      'cedar',
      [
        'g',
        'dbAuth',
        '--username-label',
        'email',
        '--password-label',
        'password',
      ],
      expect.anything(),
    )
  })

  it('lets the generator ask for labels when the app has its own User model', async () => {
    await generateAuthPagesTask(false).task()

    expect(runBin).toHaveBeenCalledWith(
      'cedar',
      ['g', 'dbAuth'],
      expect.anything(),
    )
  })
})

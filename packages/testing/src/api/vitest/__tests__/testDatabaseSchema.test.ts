import { beforeEach, describe, expect, it, vi } from 'vitest'

import { readTestDatabaseSchema } from '../testDatabaseSchema.js'

const { getPrismaSchemas } = vi.hoisted(() => ({ getPrismaSchemas: vi.fn() }))

vi.mock('@cedarjs/project-config', () => ({ getPrismaSchemas }))

function mockSchema(provider: string) {
  const schema = `
    datasource db {
      provider = "${provider}"
    }

    model User {
      id    Int    @id
      posts Post[]
    }

    model Post {
      id       Int  @id
      authorId Int
      author   User @relation(fields: [authorId], references: [id])

      @@map("blog_posts")
    }
  `

  getPrismaSchemas.mockResolvedValue({ schemas: [['schema.prisma', schema]] })
}

beforeEach(() => {
  getPrismaSchemas.mockReset()
})

describe('readTestDatabaseSchema', () => {
  it("returns the database's names for the tables", async () => {
    mockSchema('sqlite')

    expect(await readTestDatabaseSchema()).toEqual({
      provider: 'sqlite',
      tables: ['User', 'blog_posts'],
    })
  })

  it.each([
    ['postgresql', 'postgresql'],
    ['postgres', 'postgresql'],
    ['cockroachdb', 'cockroachdb'],
    ['mysql', 'mysql'],
  ])('returns the provider for "%s" as "%s"', async (provider, expected) => {
    mockSchema(provider)

    expect((await readTestDatabaseSchema()).provider).toBe(expected)
  })

  it("throws when the schema can't be read", async () => {
    getPrismaSchemas.mockRejectedValue(new Error('No schema'))

    await expect(readTestDatabaseSchema()).rejects.toThrow('No schema')
  })
})

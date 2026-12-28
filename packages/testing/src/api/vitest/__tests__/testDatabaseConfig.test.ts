// @vitest-environment node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

let directory: string
let configPath: string

beforeEach(() => {
  vi.resetModules()
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cedar prisma '))
  configPath = path.join(directory, 'prisma.config.ts')
  vi.stubEnv('CEDAR_TEST_PRISMA_CONFIG', configPath)
  vi.stubEnv('DATABASE_URL', 'postgres://host/test')
})

afterEach(() => {
  vi.unstubAllEnvs()
  fs.rmSync(directory, { recursive: true, force: true })
})

it('keeps schema and migrations relative to the project config', async () => {
  vi.stubEnv('DIRECT_DATABASE_URL', 'postgres://host/test')
  fs.writeFileSync(
    configPath,
    `export default {
       schema: 'db/schema.prisma',
       migrations: { path: 'db/history', seed: 'cedar exec seed' },
       datasource: { url: process.env.DIRECT_DATABASE_URL },
     }`,
  )

  const { default: config } = await import('../testDatabaseConfig.js')

  expect(config.datasource).toEqual({ url: 'postgres://host/test' })
  expect(config.schema).toBe(path.join(directory, 'db/schema.prisma'))
  expect(config.migrations).toEqual({
    path: path.join(directory, 'db/history'),
    seed: 'cedar exec seed',
  })
})

it.each([
  { rootSchema: 'missing', schemaDir: 'prisma' },
  { rootSchema: 'file', schemaDir: '.' },
  { rootSchema: 'directory', schemaDir: 'prisma' },
])(
  'finds Prisma defaults with a $rootSchema root schema',
  async ({ rootSchema, schemaDir }) => {
    fs.writeFileSync(
      configPath,
      'export default { datasource: { url: process.env.DATABASE_URL } }',
    )
    fs.mkdirSync(path.join(directory, 'prisma'))
    fs.writeFileSync(path.join(directory, 'prisma/schema.prisma'), '')
    const rootPath = path.join(directory, 'schema.prisma')
    if (rootSchema === 'file') {
      fs.writeFileSync(rootPath, '')
    } else if (rootSchema === 'directory') {
      fs.mkdirSync(rootPath)
    }

    const { default: config } = await import('../testDatabaseConfig.js')

    expect(config.schema).toBe(path.join(directory, schemaDir, 'schema.prisma'))
    expect(config.migrations.path).toBe(
      path.join(directory, schemaDir, 'migrations'),
    )
  },
)

it('requires an explicit schema for a schema directory', async () => {
  fs.writeFileSync(
    configPath,
    'export default { datasource: { url: process.env.DATABASE_URL } }',
  )
  fs.mkdirSync(path.join(directory, 'schema.prisma'))

  await expect(import('../testDatabaseConfig.js')).rejects.toThrow(/schema/)
})

it('refuses a config that changes the URL in the reset process', async () => {
  fs.writeFileSync(
    configPath,
    `process.env.DATABASE_URL = 'postgres://user:secret@host/app'
     export default { datasource: { url: process.env.DATABASE_URL } }`,
  )

  const config = import('../testDatabaseConfig.js')
  await expect(config).rejects.toThrow(/Refusing to reset/)
  await expect(config).rejects.not.toThrow(/secret/)
})

it('requires the reset environment before loading the project', async () => {
  vi.stubEnv('DATABASE_URL', undefined)
  await expect(import('../testDatabaseConfig.js')).rejects.toThrow(/Missing/)
})

it('keeps credentials in a project config error out of the reset output', async () => {
  fs.writeFileSync(
    configPath,
    "throw new Error('postgres://user:secret@host/app')",
  )
  const config = import('../testDatabaseConfig.js')
  await expect(config).rejects.toThrow(/Unable to load/)
  await expect(config).rejects.not.toThrow(/secret/)
})

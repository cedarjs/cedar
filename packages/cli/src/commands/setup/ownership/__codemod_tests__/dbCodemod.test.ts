import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { runTransform } from '../../../../lib/runTransform.js'
import { formatCode } from '../../../../testUtils/index.js'
import type { Owners } from '../findOwners.js'

const tenancyFixtures = path.join(
  import.meta.dirname,
  '../../tenancy/__testfixtures__',
)

const owners: Owners = {
  models: { quest: 'userId', journalEntry: { through: 'quest' } },
  unscoped: ['user'],
  undecided: [],
}

let tempDir: string

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cedar-ownership-'))
})

afterEach(() => {
  fs.rmSync(tempDir, { recursive: true, force: true })
})

async function run(source: string, fileName = 'db.ts') {
  const dbPath = path.join(tempDir, fileName)
  fs.writeFileSync(dbPath, source)
  const { error } = await runTransform({
    transformPath: path.join(import.meta.dirname, '../dbCodemod.ts'),
    targetPaths: [dbPath],
    options: { owners },
  })
  return { error, output: fs.readFileSync(dbPath, 'utf-8') }
}

const readFixture = (name: string) =>
  fs.readFileSync(path.join(tenancyFixtures, name), 'utf-8')

describe('ownership dbCodemod', () => {
  it('extends db, after any other extension', async () => {
    const extension = `createOwnershipExtension<typeof prismaClient>({
      models: { quest: 'userId', journalEntry: { through: 'quest' } },
      unscoped: ['user'],
    })`
    const { output } = await run(readFixture('defaultDb.input.ts'))
    const withUploads = await run(readFixture('uploadsDb.input.ts'))

    expect(await formatCode(output)).toContain(
      await formatCode(
        "import { createOwnershipExtension } from '@cedarjs/ownership'",
      ),
    )
    expect(await formatCode(output)).toContain(
      await formatCode(`export const db = prismaClient.$extends(${extension})`),
    )
    expect(await formatCode(withUploads.output)).toContain(
      await formatCode(
        `export const db = prismaClient.$extends(storagePrismaExtension).$extends(${extension})`,
      ),
    )
  })

  it('uses the name of the client that db is made from', async () => {
    const { output } = await run(`
      import { PrismaClient } from 'api/db/generated/prisma/client.mts'
      const client = new PrismaClient()
      export const db = client.$extends(uploads)
    `)

    expect(output).toContain('createOwnershipExtension<typeof client>({')
  })

  it('leaves the type argument out of a JavaScript file', async () => {
    const { output } = await run(readFixture('defaultDb.input.ts'), 'db.js')

    expect(output).toContain('$extends(createOwnershipExtension({')
    expect(output).not.toContain('typeof prismaClient')
  })

  it('adds the import only once', async () => {
    const { output } = await run(
      "import { createOwnershipExtension } from '@cedarjs/ownership'\n" +
        readFixture('defaultDb.input.ts'),
    )

    expect(output.match(/import { createOwnershipExtension }/g)).toHaveLength(1)
    expect(output).toContain('$extends(createOwnershipExtension<')
  })

  it('adds the import when there is one under another name', async () => {
    const { output } = await run(
      "import { createOwnershipExtension as own } from '@cedarjs/ownership'\n" +
        readFixture('defaultDb.input.ts'),
    )

    expect(output).toContain('import { createOwnershipExtension }')
  })

  it('leaves a comment about the extension as it is', async () => {
    const comment = '// TODO: createOwnershipExtension()'
    const { output } = await run(
      `${comment}\n${readFixture('defaultDb.input.ts')}`,
    )

    expect(output).toContain(comment)
    expect(output).toContain('$extends(createOwnershipExtension<')
  })

  it('leaves a db that already has the extension as it is', async () => {
    const { output } = await run(readFixture('defaultDb.input.ts'))

    expect(await run(output)).toEqual({ error: undefined, output })
  })

  it('refuses a db it can’t extend', async () => {
    expect((await run(readFixture('defaultDb.output.ts'))).error).toBe(
      'CEDAR_CODEMOD_ERR_TENANCY',
    )
    expect((await run(readFixture('oldFormat.input.ts'))).error).toBe(
      'CEDAR_CODEMOD_ERR_OLD_FORMAT',
    )
    expect(
      (await run('export const db = new PrismaClient().$extends(a)')).error,
    ).toBe('CEDAR_CODEMOD_ERR_OLD_FORMAT')
    expect((await run('export const prisma = {}')).error).toBe(
      'CEDAR_CODEMOD_ERR_DB_SHAPE_NOT_FOUND',
    )
  })
})

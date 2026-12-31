import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { runBinSync } from '@cedarjs/cli-helpers/packageManager/exec'

import type * as RunTransformModule from '../../../../lib/runTransform.js'
import { handler } from '../ownershipHandler.js'

const project = vi.hoisted(() => ({ base: '' }))

vi.mock('@cedarjs/cli-helpers/packageManager/display', () => ({
  formatCedarCommand: (args: string[] = []) => `yarn cedar ${args.join(' ')}`,
}))

vi.mock('@cedarjs/cli-helpers/packageManager/exec', () => ({
  runBinSync: vi.fn(),
}))

vi.mock('@cedarjs/cli-helpers/installHelpers', () => ({
  addApiPackages: () => ({ task: () => {} }),
}))

vi.mock('@cedarjs/telemetry', () => ({ errorTelemetry: vi.fn() }))

vi.mock('../../../../lib/index.js', () => ({
  getPaths: () => ({
    base: project.base,
    api: { lib: path.join(project.base, 'api/src/lib') },
  }),
}))

vi.mock('../../../../lib/project.js', () => ({
  isTypeScriptProject: () => true,
}))

vi.mock('../../../../lib/schemaHelpers.js', () => ({
  getSchemaDefinitions: async () => ({
    datamodel: {
      models: [
        { name: 'User', fields: [{ name: 'id', type: 'String', isId: true }] },
      ],
    },
  }),
}))

// The codemod is only a `.js` file in the build output
vi.mock('../../../../lib/runTransform.js', async (importOriginal) => {
  const { runTransform } = await importOriginal<typeof RunTransformModule>()

  return {
    runTransform: (options: RunTransformModule.RunTransform) =>
      runTransform({
        ...options,
        transformPath: options.transformPath.replace(/\.js$/, '.ts'),
      }),
  }
})

const DB_SOURCE = `import { PrismaClient } from 'api/db/generated/prisma/client.mts'

import { logger } from './logger.js'

const prismaClient = new PrismaClient({ log: logger })

export const db = prismaClient
`

describe('setup ownership', () => {
  let dbPath: string

  beforeEach(() => {
    project.base = fs.mkdtempSync(
      path.join(fs.realpathSync(os.tmpdir()), 'cedar-ownership-'),
    )
    dbPath = path.join(project.base, 'api/src/lib/db.ts')
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
    fs.writeFileSync(
      path.join(project.base, 'package.json'),
      '{"devDependencies":{}}',
    )

    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`process.exit(${code})`)
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.mocked(runBinSync).mockReset()
    fs.rmSync(project.base, { recursive: true, force: true })
  })

  it('lints the db file it changed, and only then', async () => {
    fs.writeFileSync(dbPath, DB_SOURCE)

    await handler()

    expect(runBinSync).toHaveBeenCalledExactlyOnceWith(
      'eslint',
      ['--fix', dbPath],
      { cwd: project.base },
    )

    const source = fs.readFileSync(dbPath, 'utf-8')
    await handler()

    expect(runBinSync).toHaveBeenCalledOnce()
    expect(fs.readFileSync(dbPath, 'utf-8')).toBe(source)
  })

  it('succeeds when the db file still has lint errors', async () => {
    fs.writeFileSync(dbPath, DB_SOURCE)
    vi.mocked(runBinSync).mockImplementation(() => {
      throw new Error('eslint failed')
    })

    await handler()

    expect(fs.readFileSync(dbPath, 'utf-8')).toContain(
      'createOwnershipExtension<typeof prismaClient>',
    )
  })

  it('fails when the db file can’t be parsed', async () => {
    const source = 'export const db = = (\n'
    fs.writeFileSync(dbPath, source)

    await expect(handler()).rejects.toThrow('process.exit(1)')

    expect(
      stripVTControlCharacters(
        vi.mocked(console.error).mock.calls.flat().join('\n'),
      ),
    ).toContain('Could not update api/src/lib/db')
    expect(fs.readFileSync(dbPath, 'utf-8')).toBe(source)
  })
})

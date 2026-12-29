import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as ProjectConfig from '@cedarjs/project-config'

const project = vi.hoisted(() => ({ base: '' }))

vi.mock('@cedarjs/project-config', async (importOriginal) => ({
  ...(await importOriginal<typeof ProjectConfig>()),
  getSchemaPath: async () => path.join(project.base, 'api/db/schema.prisma'),
}))

vi.mock('@cedarjs/cli-helpers/packageManager/display', () => ({
  formatCedarCommand: (args: string[] = []) => `yarn cedar ${args.join(' ')}`,
}))

vi.mock('../../../../lib/index.js', () => ({
  getPaths: () => ({
    base: project.base,
    api: { prismaConfig: path.join(project.base, 'api/prisma.config.cjs') },
    web: { src: path.join(project.base, 'web/src') },
  }),
  transformTSToJS: vi.fn(),
  writeFile: vi.fn(),
}))

import { handler } from '../tenancyHandler.js'

const INT_ID_SCHEMA = `model User {
  id    Int    @id @default(autoincrement())
  email String @unique
}
`

describe('setup tenancy with an Int User.id', () => {
  let schemaPath: string

  beforeEach(() => {
    project.base = fs.mkdtempSync(path.join(os.tmpdir(), 'cedar-tenancy-'))
    schemaPath = path.join(project.base, 'api/db/schema.prisma')

    fs.mkdirSync(path.dirname(schemaPath), { recursive: true })
    fs.mkdirSync(path.join(project.base, 'web/src'), { recursive: true })
    fs.writeFileSync(schemaPath, INT_ID_SCHEMA)
    fs.writeFileSync(path.join(project.base, 'web/src/auth.ts'), '')

    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`process.exit(${code})`)
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    fs.rmSync(project.base, { recursive: true, force: true })
  })

  it.each([false, true])(
    'stops with instructions before changing anything (force: %s)',
    async (force) => {
      await expect(
        handler({ tenantField: 'organizationId', force }),
      ).rejects.toThrow('process.exit(1)')

      const output = stripVTControlCharacters(
        vi.mocked(console.error).mock.calls.flat().join('\n'),
      )

      expect(output).toContain(
        `\`User.id\` in ${path.join('api', 'db', 'schema.prisma')} is an integer`,
      )
      expect(output).toContain('Tenancy needs string user ids')
      expect(output).toContain('id String @id @default(uuid(7))')
      expect(output).toContain('migrate dev --create-only')
      expect(fs.readFileSync(schemaPath, 'utf-8')).toBe(INT_ID_SCHEMA)
    },
  )
})

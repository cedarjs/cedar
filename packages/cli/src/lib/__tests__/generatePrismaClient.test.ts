import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type * as ProjectConfig from '@cedarjs/project-config'

let projectPath: string

vi.mock('@cedarjs/project-config', async (importOriginal) => ({
  ...(await importOriginal<typeof ProjectConfig>()),
  getConfig: () => ({ api: { prismaGenerateArgs: [] } }),
  getPrismaSchemas: async () => ({
    schemas: [['schema.prisma', 'model Quest {}']],
  }),
}))

vi.mock('../index.js', () => ({
  getPaths: () => ({
    api: { prismaConfig: path.join(projectPath, 'api/prisma.config.cjs') },
    generated: { base: path.join(projectPath, '.cedar') },
  }),
  runCommandTask: vi.fn(),
}))

import { generatePrismaClient } from '../generatePrismaClient.js'
import { runCommandTask } from '../index.js'

beforeEach(() => {
  projectPath = fs.mkdtempSync(path.join(os.tmpdir(), 'cedar-prisma-client-'))
  vi.mocked(runCommandTask).mockReset()
})

afterEach(() => {
  fs.rmSync(projectPath, { recursive: true, force: true })
})

it('skips a schema that there already is a client for, unless forced', async () => {
  vi.mocked(runCommandTask).mockResolvedValue(true)

  expect(await generatePrismaClient()).toBe(true)
  expect(await generatePrismaClient()).toBe(true)
  expect(runCommandTask).toHaveBeenCalledTimes(1)

  await generatePrismaClient({ force: true })
  expect(runCommandTask).toHaveBeenCalledTimes(2)
})

it('tries again after failing to generate the client', async () => {
  vi.mocked(runCommandTask).mockResolvedValue(false)

  expect(await generatePrismaClient()).toBe(false)
  expect(await generatePrismaClient()).toBe(false)

  expect(runCommandTask).toHaveBeenCalledTimes(2)
})

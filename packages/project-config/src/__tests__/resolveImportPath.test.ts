import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { resolveDirectoryModule, resolveImportPath } from '../paths.js'

let srcDir: string

const FILES = [
  'lib/auth.ts',
  'lib/both.js',
  'lib/both.ts',
  'lib/client.mts',
  'lib/users.json',
  'lib/users.service.ts',
  'lib/users.ts',
  'lib/Button.tsx',
  'events/events.ts',
  'integrations/index.ts',
  'integrations/integrations.ts',
  'chart.js/index.ts',
  'reports/reports.ts',
  'reports.ts',
  'empty/other.ts',
]

beforeAll(() => {
  srcDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cedar-resolve-import-path-'))

  for (const file of FILES) {
    const filePath = path.join(srcDir, file)
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(filePath, '')
  }
})

afterAll(() => {
  fs.rmSync(srcDir, { recursive: true, force: true })
})

describe('resolveImportPath', () => {
  it.each([
    ['a file', 'lib/auth.ts', 'lib/auth.ts'],
    ['a file that is not a source file', 'lib/users.json', 'lib/users.json'],
    ['a path without an extension', 'lib/auth', 'lib/auth.ts'],
    ['a name with a dot in it', 'lib/users.service', 'lib/users.service.ts'],
    ['.js for a .ts file', 'lib/auth.js', 'lib/auth.ts'],
    ['.js for a .tsx file', 'lib/Button.js', 'lib/Button.tsx'],
    ['.jsx for a .tsx file', 'lib/Button.jsx', 'lib/Button.tsx'],
    ['.mjs for a .mts file', 'lib/client.mjs', 'lib/client.mts'],
    ['the .js file when there is a .ts file too', 'lib/both', 'lib/both.js'],
    ['an existing .ts file', 'lib/both.ts', 'lib/both.ts'],
    ['a directory named module', 'events', 'events/events.ts'],
    ['an index file first', 'integrations', 'integrations/index.ts'],
    ['a directory with a JS extension', 'chart.js', 'chart.js/index.ts'],
    ['a file before a directory', 'reports', 'reports.ts'],
  ])('resolves %s', (_description, importPath, expected) => {
    expect(resolveImportPath(path.join(srcDir, importPath))).toBe(
      path.join(srcDir, expected),
    )
  })

  it.each([
    ['nothing exists at the path', 'lib/nope'],
    ['only the part before the last dot matches', 'lib/auth.service'],
    ['the directory has no matching file', 'empty'],
    ['the path has a virtual module id in it', '\0virtual:cedar-api'],
  ])('returns null when %s', (_description, importPath) => {
    expect(resolveImportPath(path.join(srcDir, importPath))).toBeNull()
  })
})

describe('resolveDirectoryModule', () => {
  it('only looks inside the directory', () => {
    expect(resolveDirectoryModule(path.join(srcDir, 'reports'))).toBe(
      path.join(srcDir, 'reports', 'reports.ts'),
    )
    expect(resolveDirectoryModule(path.join(srcDir, 'lib/auth'))).toBeNull()
  })
})

// Have to use `var` here to avoid "Temporal Dead Zone" issues
let mockBasePath = ''
globalThis.__dirname = __dirname

vi.mock('../../lib/paths', async (importOriginal) => {
  const path = require('path')
  const originalPaths = await importOriginal<typeof LibPaths>()

  return {
    ...originalPaths,
    getPaths: () => {
      const base = mockBasePath || '/mock/base/path'

      return {
        api: {
          src: path.join(base, 'api', 'src'),
          functions: path.join(base, 'api', 'src', 'functions'),
          lib: path.join(base, 'api', 'src', 'lib'),
        },
      }
    },
  }
})

vi.mock('../../lib/project', () => ({
  isTypeScriptProject: vi.fn(),
}))

import * as path from 'path'

import { vi, beforeEach, it, expect } from 'vitest'

import { getPaths } from '../../lib/paths.js'
import type * as LibPaths from '../../lib/paths.js'
import { isTypeScriptProject } from '../../lib/project.js'
import { apiSideFiles, generateUniqueFileNames } from '../authFiles.js'

beforeEach(() => {
  vi.mocked(isTypeScriptProject).mockReturnValue(true)
})

it('generates a record of TS files', async () => {
  const filePaths = Object.keys(
    await apiSideFiles({
      basedir: path.join(__dirname, 'fixtures/supertokensSetup'),
      webAuthn: false,
    }),
  ).sort()

  expect(filePaths).toEqual([
    path.join(getPaths().api.functions, 'auth.ts'),
    path.join(getPaths().api.lib, 'auth.ts'),
    path.join(getPaths().api.lib, 'supertokens.ts'),
  ])
})

it('generates a record of JS files', async () => {
  vi.mocked(isTypeScriptProject).mockReturnValue(false)

  const filePaths = Object.keys(
    await apiSideFiles({
      basedir: path.join(__dirname, 'fixtures/supertokensSetup'),
      webAuthn: false,
    }),
  ).sort()

  expect(filePaths).toEqual([
    path.join(getPaths().api.functions, 'auth.js'),
    path.join(getPaths().api.lib, 'auth.js'),
    path.join(getPaths().api.lib, 'supertokens.js'),
  ])
})

it.each([
  { webAuthn: false, oauth: false, loginMethods: ['password'] },
  { webAuthn: true, oauth: false, loginMethods: ['password', 'webAuthn'] },
  { webAuthn: false, oauth: true, loginMethods: ['password', 'oauth'] },
  {
    webAuthn: true,
    oauth: true,
    loginMethods: ['password', 'webAuthn', 'oauth'],
  },
  {
    webAuthn: false,
    oauth: false,
    emailLinks: true,
    loginMethods: ['password', 'emailLink'],
  },
])(
  'renders the blocks for webAuthn: $webAuthn, oauth: $oauth, emailLinks: $emailLinks',
  async ({ webAuthn, oauth, emailLinks, loginMethods }) => {
    const filesRecord = await apiSideFiles({
      basedir: path.join(__dirname, 'fixtures/dbAuthOAuthSetup'),
      webAuthn,
      oauth,
      emailLinks,
    })

    // The `${port}` is code in the generated file, and the tags don't leave empty
    // lines behind
    expect(filesRecord[path.join(getPaths().api.functions, 'auth.ts')]).toBe(
      [
        'export const getUrl = (port: number) => `http://localhost:${port}`',
        '',
        'export const loginMethods = [',
        ...loginMethods.map((loginMethod) => `  '${loginMethod}',`),
        ']',
        '',
      ].join('\n'),
    )
  },
)

it('generates new filenames to avoid overwriting existing files', () => {
  mockBasePath = path.join(__dirname, 'fixtures', 'app')

  const conflictingFilesRecord = {
    [path.join(mockBasePath, 'api', 'src', 'functions', 'auth.ts')]:
      'functions/auth.ts file content',
    [path.join(mockBasePath, 'api', 'src', 'lib', 'auth.ts')]:
      'lib/auth.ts file content',
    [path.join(mockBasePath, 'api', 'src', 'lib', 'supertokens.ts')]:
      'lib/supertokens.ts file content',
  }

  const filesRecord = generateUniqueFileNames(
    conflictingFilesRecord,
    'supertokens',
  )

  const filePaths = Object.keys(filesRecord).sort()

  expect(filePaths).toEqual([
    path.join(getPaths().api.functions, 'supertokensAuth2.ts'),
    path.join(getPaths().api.lib, 'supertokens2.ts'),
    path.join(getPaths().api.lib, 'supertokensAuth.ts'),
  ])
})

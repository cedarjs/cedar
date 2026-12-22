import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { resolveServerAction } from '../rscServerActions.js'

const CEDAR_CWD = process.env.CEDAR_CWD

const notFound = expect.objectContaining({
  message: 'Server action not found',
  statusCode: 404,
})

// Does what registerServerReference() from react-server-dom-webpack does. That
// package can only be imported with the "react-server" condition
const registerServerReferenceSrc = `
  function registerServerReference(fn, id, exportName) {
    Object.defineProperties(fn, {
      $$typeof: { value: Symbol.for('react.server.reference') },
      $$id: { value: id + '#' + exportName },
    })
  }
`

let projectDir: string
let actionsFile: string
let unlistedFile: string

function toId(filePath: string, exportName: string) {
  return filePath.replaceAll('\\', '/') + '#' + exportName
}

function writeActionModule(filePath: string) {
  const url = JSON.stringify(filePath.replaceAll('\\', '/'))

  fs.writeFileSync(
    filePath,
    `
      globalThis.__test_imported_modules.push(${url})
      ${registerServerReferenceSrc}
      export function greet(name) { return 'Hello ' + name }
      export default function save() { return 'saved' }
      export function helper() { return 'not an action' }
      export function mismatched() { return 'registered with another id' }
      registerServerReference(greet, ${url}, 'greet')
      registerServerReference(save, ${url}, 'default')
      registerServerReference(mismatched, ${url}, 'other')
    `,
  )
}

function writeEntries(content: string) {
  fs.writeFileSync(path.join(projectDir, 'web/dist/rsc/entries.mjs'), content)
}

beforeEach(() => {
  // realpath because os.tmpdir() is a symlink on macOS
  projectDir = fs.mkdtempSync(
    path.join(fs.realpathSync(os.tmpdir()), 'cedar-rsc-actions-'),
  )
  const assetsDir = path.join(projectDir, 'web/dist/rsc/assets')
  fs.mkdirSync(assetsDir, { recursive: true })
  fs.writeFileSync(path.join(projectDir, 'cedar.toml'), '')
  process.env.CEDAR_CWD = projectDir

  actionsFile = path.join(assetsDir, 'rsa-actions.ts-0.mjs')
  unlistedFile = path.join(assetsDir, 'unlisted.mjs')
  writeActionModule(actionsFile)
  writeActionModule(unlistedFile)
  writeEntries(
    'export const serverActionFiles = ["assets/rsa-actions.ts-0.mjs"]',
  )

  vi.stubGlobal('__test_imported_modules', [])
})

afterEach(() => {
  vi.unstubAllGlobals()
  fs.rmSync(projectDir, { recursive: true, force: true })

  if (CEDAR_CWD === undefined) {
    delete process.env.CEDAR_CWD
  } else {
    process.env.CEDAR_CWD = CEDAR_CWD
  }
})

function importedModules(): unknown {
  return Reflect.get(globalThis, '__test_imported_modules')
}

describe('resolveServerAction with built files', () => {
  it('returns named and default server actions', async () => {
    const greet = await resolveServerAction(toId(actionsFile, 'greet'))
    const save = await resolveServerAction(toId(actionsFile, 'default'))

    expect(greet('Cedar')).toBe('Hello Cedar')
    expect(save()).toBe('saved')
  })

  it.each([
    ['a file outside of the build output', '/etc/some-module.js#default'],
    ['a node built-in', 'node:child_process#execSync'],
    ['an id without an export name', '/etc/some-module.js'],
    ['an empty id', '#'],
  ])('rejects %s', async (_description, rsaId) => {
    await expect(resolveServerAction(rsaId)).rejects.toEqual(notFound)
  })

  it('rejects built files not listed as server action files, without importing them', async () => {
    await expect(
      resolveServerAction(toId(unlistedFile, 'greet')),
    ).rejects.toEqual(notFound)

    expect(importedModules()).toEqual([])
  })

  it('rejects paths that only resolve to a server action file', async () => {
    const indirectPath =
      path.dirname(actionsFile).replaceAll('\\', '/') +
      '/../assets/' +
      path.basename(actionsFile)

    await expect(resolveServerAction(indirectPath + '#greet')).rejects.toEqual(
      notFound,
    )
    await expect(
      resolveServerAction(toId(actionsFile + '?v=1', 'greet')),
    ).rejects.toEqual(notFound)

    expect(importedModules()).toEqual([])
  })

  it.each(['helper', 'mismatched', 'missing', 'toString', '__proto__', ''])(
    'rejects the export "%s", which is not a server action with that id',
    async (exportName) => {
      await expect(
        resolveServerAction(toId(actionsFile, exportName)),
      ).rejects.toEqual(notFound)
    },
  )

  it('rejects everything when the build lists no server action files', async () => {
    writeEntries('export const serverEntries = {}')

    await expect(
      resolveServerAction(toId(actionsFile, 'greet')),
    ).rejects.toEqual(notFound)
  })
})

describe('resolveServerAction in dev', () => {
  const runtimeImport = vi.fn((filePath: string) => import(filePath))

  beforeEach(() => {
    runtimeImport.mockClear()
    vi.stubGlobal('__cedarjs__vite_rsc_runtime', { import: runtimeImport })
  })

  it('returns actions in modules with registered server references', async () => {
    vi.stubGlobal(
      '__cedarjs__server_references',
      new Set([actionsFile.replaceAll('\\', '/')]),
    )

    const greet = await resolveServerAction(toId(actionsFile, 'greet'))

    expect(greet('Cedar')).toBe('Hello Cedar')
    await expect(
      resolveServerAction(toId(actionsFile, 'helper')),
    ).rejects.toEqual(notFound)
  })

  it.each([
    ['other modules are registered', new Set(['/some/other/module.ts'])],
    ['there is no registry', undefined],
  ])('does not import the module when %s', async (_description, references) => {
    vi.stubGlobal('__cedarjs__server_references', references)

    await expect(
      resolveServerAction(toId(actionsFile, 'greet')),
    ).rejects.toEqual(notFound)

    expect(runtimeImport).not.toHaveBeenCalled()
  })
})

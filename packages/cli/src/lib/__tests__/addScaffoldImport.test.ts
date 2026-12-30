globalThis.__dirname = import.meta.dirname

vi.mock('node:fs')

import fs from 'node:fs'

import { vol } from 'memfs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import '../test'

import { addScaffoldImport, getPaths } from '../index.js'

describe('addScaffoldImport', () => {
  beforeEach(() => {
    vol.reset()
  })

  function addImportTo(content: string) {
    const appPath = getPaths().web.app
    vol.fromJSON({ [appPath]: content })

    addScaffoldImport()

    return fs.readFileSync(appPath, 'utf-8')
  }

  it('adds the import below index.css and keeps the rest of the file', () => {
    expect(
      addImportTo("import './index.css'\n\nconst App = () => null\n"),
    ).toBe(
      "import './index.css'\nimport './scaffold.css'\n\nconst App = () => null\n",
    )
  })

  it('leaves files that already have the import alone', () => {
    const content = "import './index.css'\nimport './scaffold.css'\n"

    expect(addImportTo(content)).toBe(content)
  })
})

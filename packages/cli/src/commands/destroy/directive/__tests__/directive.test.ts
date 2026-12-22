globalThis.__dirname = __dirname

vi.mock('node:fs')
vi.mock('../../../../lib', async (importOriginal) => {
  const originalLib = await importOriginal<typeof Lib>()
  return {
    ...originalLib,
    generateTemplate: () => '',
  }
})

import fs from 'node:fs'

import { vol } from 'memfs'
import { vi, beforeEach, afterEach, test, expect } from 'vitest'

import '../../../../lib/test'

import type * as Lib from '../../../../lib/index.js'
import { files } from '../../../generate/directive/directiveHandler.js'
import { tasks } from '../directiveHandler.js'

beforeEach(async () => {
  vol.fromJSON(
    await files({ name: 'require-admin', type: 'validator', tests: true }),
  )
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  vol.reset()
  vi.spyOn(fs, 'unlinkSync').mockClear()
  vi.restoreAllMocks()
})

test('destroys directive files', async () => {
  const unlinkSpy = vi.spyOn(fs, 'unlinkSync')
  const t = tasks({
    componentName: 'directive',
    filesFn: (args: Parameters<typeof files>[0]) =>
      files({ ...args, type: 'validator' }),
    name: 'require-admin',
  })

  return t.run().then(async () => {
    const generatedFiles = Object.keys(
      await files({ name: 'require-admin', type: 'validator', tests: true }),
    )
    expect(generatedFiles.length).toEqual(unlinkSpy.mock.calls.length)
    generatedFiles.forEach((f) => expect(unlinkSpy).toHaveBeenCalledWith(f))
  })
})

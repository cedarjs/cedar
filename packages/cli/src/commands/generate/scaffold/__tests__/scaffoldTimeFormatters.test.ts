globalThis.__dirname = import.meta.dirname

import type * as NodeFs from 'node:fs'
import path from 'node:path'

import { vol, fs as memfs } from 'memfs'
import { ufs } from 'unionfs'
import { vi, describe, beforeEach, test, expect } from 'vitest'

// Load mocks
import '../../../../lib/test'

import { getDefaultArgs } from '../../../../lib/index.js'
import { getYargsDefaults } from '../../yargsCommandHelpers.js'
import * as scaffoldHandler from '../scaffoldHandler.js'

vi.mock('node:fs', async (importOriginal) => {
  const { wrapFsForUnionfs, wrapMemfsForUnionfs } =
    await import('../../../../__tests__/ufsFsProxy.js')
  ufs
    .use(wrapFsForUnionfs(await importOriginal<typeof NodeFs>()))
    .use(wrapMemfsForUnionfs(memfs))
  return { ...ufs, default: { ...ufs } }
})
vi.mock('execa')

const webSrc = '/path/to/project/web/src'

describe('dates in scaffolds', () => {
  const generate = async () => {
    const files = await scaffoldHandler.files({
      ...getDefaultArgs(getYargsDefaults()),
      docs: false,
      typescript: true,
      model: 'Post',
      tests: true,
      nestScaffoldByModel: true,
    })
    const component = (name: string) =>
      files[path.normalize(`${webSrc}/components/Post/${name}/${name}.tsx`)]

    return { list: component('Posts'), details: component('Post') }
  }

  beforeEach(() => {
    vol.reset()
    vol.fromJSON({ 'redwood.toml': '' }, '/')
  })

  test('have seconds on the details page, but not in the list', async () => {
    const { list, details } = await generate()

    expect(list).toContain('{timeTag(post.postedAt)}')
    expect(list).not.toContain('timeTagWithSeconds')
    expect(details).toMatch(/import {[^}]*\btimeTagWithSeconds\b[^}]*}/)
    expect(details).toContain('{timeTagWithSeconds(post.postedAt)}')
  })

  test("only use functions that the project's formatters have", async () => {
    vol.fromJSON({
      [`${webSrc}/lib/formatters.tsx`]: 'export function timeTag() {}',
    })

    const { details } = await generate()

    expect(details).toContain('{timeTag(post.postedAt)}')
    expect(details).not.toContain('timeTagWithSeconds')
  })
})

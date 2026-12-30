globalThis.__dirname = import.meta.dirname

import type * as NodeFs from 'node:fs'
import path from 'node:path'

import { vol, fs as memfs } from 'memfs'
import { ufs } from 'unionfs'
import { vi, describe, beforeAll, test, expect } from 'vitest'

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

describe('model with a BigInt id', () => {
  let files: Record<string, string>

  beforeAll(async () => {
    vol.fromJSON({ 'redwood.toml': '' }, '/')

    files = await scaffoldHandler.files({
      ...getDefaultArgs(getYargsDefaults()),
      docs: false,
      typescript: true,
      model: 'BigIntIdField',
      tests: true,
      nestScaffoldByModel: true,
    })
  })

  // Without whitespace and trailing commas, because Prettier wraps some of the
  // lines
  const componentFile = (name: string) =>
    files[
      path.normalize(
        `/path/to/project/web/src/components/BigIntIdField/${name}/${name}.tsx`,
      )
    ]
      .replace(/\s/g, '')
      .replaceAll(',}', '}')

  // An `:Int` param is parsed with `Number`, which changes ids larger than
  // `Number.MAX_SAFE_INTEGER`
  test('creates routes without a param type for the id', async () => {
    const routes = await scaffoldHandler.routes({
      model: 'BigIntIdField',
      nestScaffoldByModel: true,
    })

    expect(routes).toEqual([
      '<Route path="/big-int-id-fields/new" page={BigIntIdFieldNewBigIntIdFieldPage} name="newBigIntIdField" />',
      '<Route path="/big-int-id-fields/{id}/edit" page={BigIntIdFieldEditBigIntIdFieldPage} name="editBigIntIdField" />',
      '<Route path="/big-int-id-fields/{id}" page={BigIntIdFieldBigIntIdFieldPage} name="bigIntIdField" />',
      '<Route path="/big-int-id-fields" page={BigIntIdFieldBigIntIdFieldsPage} name="bigIntIdFields" />',
    ])
  })

  test('links to the edit page from the show component with a string id', () => {
    expect(componentFile('BigIntIdField')).toContain(
      'to={routes.editBigIntIdField({id:String(bigIntIdField.id)})}',
    )
  })

  test('links to the show and edit pages from the list with string ids', () => {
    const list = componentFile('BigIntIdFields')

    expect(list).toContain(
      'to={routes.bigIntIdField({id:String(bigIntIdField.id)})}',
    )
    expect(list).toContain(
      'to={routes.editBigIntIdField({id:String(bigIntIdField.id)})}',
    )
  })
})

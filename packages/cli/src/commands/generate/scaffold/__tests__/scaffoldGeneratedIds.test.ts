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

describe('generated string ids in the list', () => {
  const listFor = async (model: string, plural: string) => {
    const files = await scaffoldHandler.files({
      ...getDefaultArgs(getYargsDefaults()),
      docs: false,
      typescript: true,
      model,
      tests: true,
      nestScaffoldByModel: true,
    })

    return files[
      path.normalize(
        `/path/to/project/web/src/components/${model}/${plural}/${plural}.tsx`,
      )
    ]
  }

  beforeAll(() => {
    vol.fromJSON({ 'redwood.toml': '' }, '/')
  })

  test('shows the end of the id, with the full id as the title', async () => {
    const list = await listFor('PetOwner', 'PetOwners')

    expect(list).toContain(
      '<td title={petOwner.id}>{petOwner.id.slice(-8)}</td>',
    )
    expect(list).toContain('<td>{truncate(petOwner.name)}</td>')
  })

  test('shows the end of foreign keys that refer to generated ids', async () => {
    const list = await listFor('Pet', 'Pets')

    expect(list).toContain(
      '<td title={pet.ownerId}>{pet.ownerId.slice(-8)}</td>',
    )
  })

  test('handles generated ids that can be null', async () => {
    const list = await listFor('Pet', 'Pets')

    expect(list).toContain('<td title={pet.externalId ?? undefined}>')
    expect(list).toContain('{pet.externalId?.slice(-8)}')
  })

  test("doesn't shorten ids that are numbers or written by people", async () => {
    const pets = await listFor('Pet', 'Pets')
    const breeds = await listFor('PetBreed', 'PetBreeds')

    expect(pets).toContain('<td>{truncate(pet.id)}</td>')
    expect(pets).toContain('<td>{truncate(pet.breedSlug)}</td>')
    expect(breeds).toContain('<td>{truncate(petBreed.slug)}</td>')
  })

  test('only imports the formatters that the list uses', async () => {
    const collars = await listFor('PetCollar', 'PetCollars')
    const owners = await listFor('PetOwner', 'PetOwners')
    const visits = await listFor('PetVisit', 'PetVisits')

    expect(collars).toContain(
      "import { checkboxInputTag, timeTag } from 'src/lib/formatters.js'",
    )
    expect(owners).toContain("import { truncate } from 'src/lib/formatters.js'")
    expect(visits).not.toContain('src/lib/formatters')
  })
})

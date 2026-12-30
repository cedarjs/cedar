import { beforeEach, describe, expect, it } from 'vitest'

import { TenantScopeError } from '../errors.js'

import { db, rawDb, resetTestDb } from './helpers/testDb.js'

// `Tag` and `Subdomain` are global models. `tag1` is on a project of each
// organization, and `p2`, in `org2`, uses the subdomain `taken`. `db` is scoped
// to `org1`.
describe('createTenancyExtension - rows that organizations share', () => {
  beforeEach(async () => {
    await resetTestDb()
    await rawDb.tag.update({
      where: { id: 'tag1' },
      data: { projects: { connect: { id: 'p2' } } },
    })
    await rawDb.subdomain.create({
      data: { id: 'taken', name: 'taken', project: { connect: { id: 'p2' } } },
    })
    await rawDb.subdomain.create({ data: { id: 'free', name: 'free' } })
  })

  const getProjectsOfTag = async () => {
    const projects = await rawDb.project.findMany({
      where: { tags: { some: { id: 'tag1' } } },
      orderBy: { id: 'asc' },
    })
    return projects.map(({ id }) => id)
  }

  describe('set', () => {
    it('is refused on a list of a global row', async () => {
      for (const set of [[], [{ id: 'p1' }]]) {
        await expect(
          db.tag.update({
            where: { id: 'tag1' },
            data: { projects: { set } },
          }),
        ).rejects.toThrow(
          'Cannot use `set` on "Tag.projects", because it also disconnects ' +
            "other organizations' rows. Use `connect` and `disconnect` " +
            'instead, or `db.$withoutTenant()`.',
        )
      }

      expect(await getProjectsOfTag()).toEqual(['p1', 'p2'])
    })

    it('replaces what a row of the organization is connected to', async () => {
      await db.project.update({
        where: { id: 'p1' },
        data: { tags: { set: [] } },
      })
      expect(await getProjectsOfTag()).toEqual(['p2'])

      await db.project.update({
        where: { id: 'p1' },
        data: { tags: { set: [{ id: 'tag1' }] } },
      })
      expect(await getProjectsOfTag()).toEqual(['p1', 'p2'])
    })

    it('has connect and disconnect as an alternative', async () => {
      await db.project.create({
        data: { id: 'p1b', organizationId: 'org1', name: 'Project One B' },
      })
      await db.tag.update({
        where: { id: 'tag1' },
        data: {
          projects: { disconnect: { id: 'p1' }, connect: { id: 'p1b' } },
        },
      })

      expect(await getProjectsOfTag()).toEqual(['p1b', 'p2'])
    })
  })

  describe('a one-to-one relation', () => {
    const project = { id: 'new', organizationId: 'org1', name: 'New' }

    it('can’t be connected to a row that may be taken', async () => {
      const taken = { id: 'taken' }

      await expect(
        db.project.update({
          where: { id: 'p1' },
          data: { subdomain: { connect: taken } },
        }),
      ).rejects.toThrow(
        'Cannot connect "Project.subdomain", because that disconnects the ' +
          '"Project" that is connected already, which could be another ' +
          'organization\'s. Set "Project.subdomainId" instead, or use ' +
          '`db.$withoutTenant()`.',
      )
      await expect(
        db.project.create({
          data: {
            name: 'New',
            organization: { connect: { id: 'org1' } },
            subdomain: {
              connectOrCreate: { where: taken, create: { name: 'new' } },
            },
          },
        }),
      ).rejects.toThrow('Cannot connect "Project.subdomain"')

      const operations = [
        { connect: { id: 'p1' } },
        { create: project },
        { connectOrCreate: { where: { id: 'p1' }, create: project } },
      ]
      for (const operation of operations) {
        await expect(
          db.subdomain.update({ where: taken, data: { project: operation } }),
        ).rejects.toThrow(TenantScopeError)
      }

      expect(
        await rawDb.project.findUniqueOrThrow({ where: { id: 'p2' } }),
      ).toEqual(expect.objectContaining({ subdomainId: 'taken' }))
    })

    it('can be set with the foreign key, unless it’s taken', async () => {
      const where = { id: 'p1' }

      await db.project.update({ where, data: { subdomainId: 'free' } })
      await expect(
        db.project.update({ where, data: { subdomainId: 'taken' } }),
      ).rejects.toThrow('Unique constraint failed')

      expect(await db.project.findUnique({ where })).toEqual(
        expect.objectContaining({ subdomainId: 'free' }),
      )
    })

    it('can be connected to a new row', async () => {
      const updated = await db.project.update({
        where: { id: 'p1' },
        data: { subdomain: { create: { name: 'one' } } },
        include: { subdomain: true },
      })
      expect(updated.subdomain?.name).toBe('one')

      await db.subdomain.create({
        data: { id: 'two', name: 'two', project: { create: project } },
      })
      expect(await db.project.findUnique({ where: { id: 'new' } })).toEqual(
        expect.objectContaining({ subdomainId: 'two' }),
      )
    })
  })

  describe('reading a single row', () => {
    it('is refused from a global model', async () => {
      const message =
        'Cannot read "Subdomain.project", because Prisma can\'t filter a ' +
        "relation to a single row, so this could be another organization's " +
        '"Project". Query "Project" on its own instead, or use ' +
        '`db.$withoutTenant()`.'

      await expect(
        db.subdomain.findMany({ include: { project: true } }),
      ).rejects.toThrow(message)
      await expect(
        db.subdomain.findMany({
          select: { project: { select: { id: true } } },
        }),
      ).rejects.toThrow(message)
      // Through a row of the organization
      await expect(
        db.project.findMany({
          include: { subdomain: { include: { project: true } } },
        }),
      ).rejects.toThrow(message)
      // What a relation resolver does
      await expect(
        db.subdomain.findUnique({ where: { id: 'taken' } }).project(),
      ).rejects.toThrow(message)
    })

    it('works for a row of the organization, in both directions', async () => {
      await rawDb.project.update({
        where: { id: 'p1' },
        data: { subdomainId: 'free' },
      })

      expect(
        await db.project.findMany({
          select: { id: true, subdomain: { select: { name: true } } },
        }),
      ).toEqual([{ id: 'p1', subdomain: { name: 'free' } }])
      // The alternatives to `subdomain.include.project`
      expect(
        await db.project.findUnique({ where: { subdomainId: 'free' } }),
      ).toEqual(expect.objectContaining({ id: 'p1' }))
      expect(
        await db.project.findUnique({ where: { subdomainId: 'taken' } }),
      ).toBeNull()
    })
  })

  it('allows all of it on $withoutTenant', async () => {
    const unscoped = db.$withoutTenant()

    const { project } = await unscoped.subdomain.findUniqueOrThrow({
      where: { id: 'taken' },
      include: { project: true },
    })
    expect(project?.id).toBe('p2')

    await unscoped.project.update({
      where: { id: 'p1' },
      data: { subdomain: { connect: { id: 'taken' } } },
    })
    await unscoped.tag.update({
      where: { id: 'tag1' },
      data: { projects: { set: [] } },
    })
    expect(await getProjectsOfTag()).toEqual([])
  })
})

import { beforeEach, describe, expect, it } from 'vitest'

import { TenantScopeError } from '../errors.js'
import { createTenancyExtension } from '../prismaExtension.js'

import { db, rawDb, resetTestDb, tenant } from './helpers/testDb.js'

// `p1` belongs to `org1`, the current organization, and `p2` to `org2`
describe('createTenancyExtension - references to other rows', () => {
  beforeEach(async () => {
    await resetTestDb()
    await rawDb.task.create({
      data: { id: 't1', title: 'One', organizationId: 'org1', projectId: 'p1' },
    })
  })

  const expectRefused = async (write: Promise<unknown>) => {
    await expect(write).rejects.toThrow(TenantScopeError)

    const stored = await rawDb.task.findMany({ where: { projectId: 'p2' } })
    expect(stored).toEqual([])
  }

  describe('foreign keys', () => {
    it('accepts a row in the current organization', async () => {
      const task = await db.task.create({
        data: { title: 'Two', organizationId: 'org1', projectId: 'p1' },
      })
      expect(task.projectId).toBe('p1')

      const updated = await db.task.update({
        where: { id: 't1' },
        data: { projectId: { set: 'p1' } },
      })
      expect(updated.projectId).toBe('p1')
    })

    it('refuses a row in another organization on create', async () => {
      const data = { title: 'Two', organizationId: 'org1', projectId: 'p2' }

      await expectRefused(db.task.create({ data }))
      await expectRefused(db.task.createMany({ data: [data] }))
      await expectRefused(db.task.createManyAndReturn({ data }))
    })

    it('refuses a row in another organization on update', async () => {
      const where = { id: 't1' }

      await expectRefused(db.task.update({ where, data: { projectId: 'p2' } }))
      await expectRefused(
        db.task.update({ where, data: { projectId: { set: 'p2' } } }),
      )
      await expectRefused(
        db.task.updateMany({ where, data: { projectId: 'p2' } }),
      )
      await expectRefused(
        db.task.updateManyAndReturn({ where, data: { projectId: 'p2' } }),
      )
    })

    it('refuses a row in another organization on upsert', async () => {
      const create = { title: 'Two', organizationId: 'org1', projectId: 'p1' }

      await expectRefused(
        db.task.upsert({
          where: { id: 't1' },
          create,
          update: { projectId: 'p2' },
        }),
      )
      await expectRefused(
        db.task.upsert({
          where: { id: 'new' },
          create: { ...create, projectId: 'p2' },
          update: {},
        }),
      )
    })

    it('refuses a row in another organization in a nested write', async () => {
      const where = { id: 'p1' }
      const document = {
        title: 'Doc',
        organizationId: 'org1',
        belongsToProjectId: 'p2',
      }

      // `Membership` isn't tenant-owned, but the documents under it are
      const member = { where: { id: 'membership1' } }
      const writes = [
        { create: document },
        { createMany: { data: [document] } },
        { connectOrCreate: { where: { id: 'new' }, create: document } },
      ]
      await rawDb.document.create({
        data: {
          id: 'd1',
          title: 'Doc',
          organizationId: 'org1',
          ownerMembershipId: 'membership1',
        },
      })
      for (const ownedDocuments of writes) {
        await expect(
          db.membership.update({ ...member, data: { ownedDocuments } }),
        ).rejects.toThrow(TenantScopeError)

        // Both forms of an `update` on a relation to one row
        for (const update of [
          { ownedDocuments },
          { data: { ownedDocuments } },
        ]) {
          await expect(
            db.document.update({
              where: { id: 'd1' },
              data: { owner: { update } },
            }),
          ).rejects.toThrow(TenantScopeError)
        }
      }

      await expectRefused(
        db.project.update({
          where,
          data: {
            tasks: {
              update: { where: { id: 't1' }, data: { projectId: 'p2' } },
            },
          },
        }),
      )
      expect(await rawDb.document.count()).toBe(1)
    })

    it('refuses the whole write when one of several rows is refused', async () => {
      const row = { title: 'Two', organizationId: 'org1' }

      await expectRefused(
        db.task.createMany({
          data: [
            { ...row, projectId: 'p1' },
            { ...row, projectId: 'p1' },
            { ...row, projectId: 'p2' },
          ],
        }),
      )
      expect(await rawDb.task.count()).toBe(1)
    })

    it('refuses the same way when the row does not exist', async () => {
      const message = async (projectId: string) => {
        try {
          await db.task.update({ where: { id: 't1' }, data: { projectId } })
        } catch (e) {
          return e instanceof Error ? e.message : String(e)
        }
        return undefined
      }

      expect(await message('missing')).toMatch(/"Task\.projectId"/)
      expect(await message('missing')).toBe(await message('p2'))
    })

    it('checks a foreign key that is not named after its relation', async () => {
      const data = { title: 'Doc', organizationId: 'org1' }

      const document = await db.document.create({
        data: { ...data, belongsToProjectId: 'p1' },
      })
      expect(document.belongsToProjectId).toBe('p1')
      await expect(
        db.document.create({ data: { ...data, belongsToProjectId: 'p2' } }),
      ).rejects.toThrow(TenantScopeError)
    })

    it('checks the organization in a compound foreign key', async () => {
      // Both organizations have a folder with this id
      await rawDb.folder.createMany({
        data: [
          { id: 'f1', organizationId: 'org1' },
          { id: 'f1', organizationId: 'org2' },
        ],
      })
      const data = { organizationId: 'org1', folderId: 'f1' }

      const shortcut = await db.shortcut.create({
        data: { ...data, folderOrgId: 'org1' },
      })
      expect(shortcut.folderOrgId).toBe('org1')

      await expect(
        db.shortcut.create({ data: { ...data, folderOrgId: 'org2' } }),
      ).rejects.toThrow(TenantScopeError)
      await expect(
        db.shortcut.update({
          where: { id: shortcut.id },
          data: { folderOrgId: 'org2' },
        }),
      ).rejects.toThrow(TenantScopeError)
      expect(
        await rawDb.shortcut.count({ where: { folderOrgId: 'org2' } }),
      ).toBe(0)
    })

    // Here, `Reminder` isn't tenant-owned, and `Membership` is
    const reminderDb = rawDb.$extends(
      createTenancyExtension<typeof rawDb>({
        models: ['membership'],
        getTenantId: () => 'org1',
      }),
    )

    it('checks the organization on a model that is not scoped', async () => {
      const reminders = reminderDb.reminder
      const data = { assigneeId: 'membership1', organizationId: 'org1' }

      const { id } = await reminders.create({ data })
      await expect(
        reminders.create({ data: { ...data, organizationId: 'org2' } }),
      ).rejects.toThrow(TenantScopeError)
      await expect(
        reminders.update({ where: { id }, data: { organizationId: 'org2' } }),
      ).rejects.toThrow('Set all of assigneeId, organizationId')
    })

    it('can leave out an optional compound foreign key', async () => {
      const data = { organizationId: 'org1' }

      const reminder = await reminderDb.reminder.create({ data })
      expect(reminder.assigneeId).toBeNull()
      expect(await reminderDb.reminder.createMany({ data: [data] })).toEqual({
        count: 1,
      })
      // `organizationId` comes from the organization, so it isn't left out
      await expect(
        reminderDb.organization.update({
          where: { id: 'org2' },
          data: { reminders: { create: { assigneeId: 'membership1' } } },
        }),
      ).rejects.toThrow('Set all of assigneeId, organizationId')
    })

    it('tells the bytes in binary foreign keys apart', async () => {
      // As UTF-8, both of these are the replacement character
      const mine = Buffer.from([0x80])
      const theirs = Buffer.from([0x81])
      await rawDb.image.createMany({
        data: [
          { hash: mine, organizationId: 'org1' },
          { hash: theirs, organizationId: 'org2' },
        ],
      })
      const use = (imageHash: typeof mine) => ({
        imageHash,
        organizationId: 'org1',
      })

      await db.imageUse.create({ data: use(mine) })
      await expect(
        db.imageUse.createMany({ data: [use(theirs), use(mine)] }),
      ).rejects.toThrow(TenantScopeError)
      expect(await rawDb.imageUse.count()).toBe(1)
    })

    it('leaves null and undefined alone', async () => {
      const document = await db.document.create({
        data: {
          title: 'Doc',
          organizationId: 'org1',
          belongsToProjectId: null,
          ownerMembershipId: undefined,
        },
      })
      expect(document.belongsToProjectId).toBeNull()
    })

    it('checks more rows than fit in one lookup', async () => {
      const ids = Array.from({ length: 1001 }, (_, i) => `many-${i}`)
      await rawDb.project.createMany({
        data: ids.map((id) => ({ id, name: id, organizationId: 'org1' })),
      })
      const data = ids.map((projectId) => ({
        title: 'Many',
        organizationId: 'org1',
        projectId,
      }))

      expect(await db.task.createMany({ data })).toEqual({ count: 1001 })
      await expectRefused(
        db.task.createMany({
          data: [...data, { ...data[0], projectId: 'p2' }],
        }),
      )
    })

    it('follows the organization of a $forOrg client', async () => {
      const data = { title: 'Two', organizationId: 'org2', projectId: 'p2' }

      expect((await db.$forOrg('org2').task.create({ data })).projectId).toBe(
        'p2',
      )
      await expect(
        db.$forOrg('org2').task.create({ data: { ...data, projectId: 'p1' } }),
      ).rejects.toThrow(TenantScopeError)
    })

    it('does not check anything on a $withoutTenant client', async () => {
      const task = await db.$withoutTenant().task.update({
        where: { id: 't1' },
        data: { projectId: 'p2' },
      })
      expect(task.projectId).toBe('p2')
    })

    it('sees rows made earlier in an interactive transaction', async () => {
      await db.$transaction(async (tx) => {
        await tx.project.create({
          data: { id: 'p3', name: 'Three', organizationId: 'org1' },
        })
        const row = { title: 'Two', organizationId: 'org1', projectId: 'p3' }
        await tx.task.create({ data: row })
        await tx.task.createMany({ data: [row] })
      })
      expect(await db.task.count({ where: { projectId: 'p3' } })).toBe(2)
    })

    // The two ways the docs describe to create rows that point at each other
    describe('a tree', () => {
      const root = { id: 'root', name: 'Root', organizationId: 'org1' }
      const child = { ...root, id: 'child', parentId: 'root' }

      it('is created one level at a time', async () => {
        await expect(
          db.category.createMany({ data: [root, child] }),
        ).rejects.toThrow(TenantScopeError)

        await db.$transaction(async (tx) => {
          for (const rows of [[root], [child]]) {
            await tx.category.createMany({ data: rows })
          }
        })
        expect(await db.category.count()).toBe(2)
      })

      it('is created in one go on a $withoutTenant client', async () => {
        await db.$withoutTenant().category.createMany({ data: [root, child] })
        expect(await db.category.count()).toBe(2)
      })
    })

    it('refuses inside an interactive transaction', async () => {
      await expectRefused(
        db.$transaction((tx) =>
          tx.task.update({ where: { id: 't1' }, data: { projectId: 'p2' } }),
        ),
      )
    })
  })

  describe('the organization relation', () => {
    const organizationOf = async (id: string) =>
      (await rawDb.project.findUniqueOrThrow({ where: { id } })).organizationId

    it('refuses to move a row to another organization', async () => {
      const where = { id: 'p1' }
      const org = { id: 'org3', name: 'Org Three', slug: 'org-three' }
      const moves = [
        { connect: { id: 'org2' } },
        { connect: { slug: 'org-two' } },
        { create: org },
        { connectOrCreate: { where: { id: 'org3' }, create: org } },
      ]

      for (const organization of moves) {
        await expect(
          db.project.update({ where, data: { organization } }),
        ).rejects.toThrow(TenantScopeError)
      }
      expect(await organizationOf('p1')).toBe('org1')
    })

    it('accepts the current organization', async () => {
      const project = await db.project.update({
        where: { id: 'p1' },
        data: { name: 'Renamed', organization: { connect: { id: 'org1' } } },
      })
      expect(project).toMatchObject({ name: 'Renamed', organizationId: 'org1' })
    })

    it('refuses to move a row from the organization’s side', async () => {
      const moves = [
        { connect: { id: 'p1' } },
        { set: [{ id: 'p1' }] },
        {
          connectOrCreate: {
            where: { id: 'p1' },
            create: { name: 'New' },
          },
        },
      ]

      for (const projects of moves) {
        await expect(
          db.organization.update({
            where: { id: 'org2' },
            data: { projects },
          }),
        ).rejects.toThrow(TenantScopeError)
      }
      expect(await organizationOf('p1')).toBe('org1')
    })
  })

  describe('a compound foreign key that includes the organization', () => {
    beforeEach(async () => {
      await rawDb.membership.create({
        data: { id: 'membership2', role: 'owner', organizationId: 'org2' },
      })
      await rawDb.reminder.create({
        data: { id: 'r1', organizationId: 'org1' },
      })
    })

    const update = (data: Parameters<typeof db.reminder.update>[0]['data']) =>
      db.reminder.update({ where: { id: 'r1' }, data })

    const expectNotMoved = async () => {
      const reminder = await rawDb.reminder.findUniqueOrThrow({
        where: { id: 'r1' },
      })
      expect(reminder.organizationId).toBe('org1')
    }

    it('connects a row in the current organization', async () => {
      const connected = await update({
        assignee: { connect: { id: 'membership1' } },
      })
      expect(connected).toMatchObject({
        assigneeId: 'membership1',
        organizationId: 'org1',
      })
    })

    it('refuses to move a row through either relation', async () => {
      const id = 'membership2'
      const create = { id: 'new', role: 'owner', organizationId: 'org2' }

      await expect(update({ assignee: { connect: { id } } })).rejects.toThrow()
      await expectNotMoved()

      for (const assignee of [
        { connect: { id, organizationId: 'org2' } },
        { create },
        { connectOrCreate: { where: { id }, create } },
        { upsert: { create, update: {} } },
      ]) {
        await expect(update({ assignee })).rejects.toThrow(TenantScopeError)
      }
      await expect(
        update({ organization: { connect: { id: 'org2' } } }),
      ).rejects.toThrow(TenantScopeError)
      await expectNotMoved()
    })

    it('refuses to move a row from the other side', async () => {
      const data = { reminders: { connect: { id: 'r1' } } }

      await expect(
        db.membership.update({ where: { id: 'membership2' }, data }),
      ).rejects.toThrow(TenantScopeError)
      await expect(
        db.organization.update({ where: { id: 'org2' }, data }),
      ).rejects.toThrow(TenantScopeError)
      await expectNotMoved()
    })
  })

  it('throws TenantScopeError with no organization in scope', async () => {
    tenant.id = undefined
    await expect(
      db.task.update({ where: { id: 't1' }, data: { projectId: 'p1' } }),
    ).rejects.toThrow(TenantScopeError)
  })
})

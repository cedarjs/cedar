import { describe, expect, it } from 'vitest'

import { createOwnershipExtension } from '../prismaExtension.js'
import { parseForeignKeysFromSchema } from '../scoping.js'

describe('parseForeignKeysFromSchema', () => {
  it('reads the fields and what they reference', () => {
    const foreignKeys = parseForeignKeysFromSchema(`
      model Task {
        id        String   @id
        // old    Project  @relation(fields: [oldId], references: [id])
        projectId String   // see @@index
        project   Project  @relation(fields: [projectId], references: [id], onDelete: Cascade)
        reviewer  User?    @relation("Reviewer", references: [id], fields: [reviewedBy])
        parent    Task?    @relation("Sub", fields: [parentId, orgId], references: [id, orgId])
        children  Task[]   @relation("Sub")
        settings  Settings?
      }
      model Project {
        id    String @id
        tasks Task[]
      }
    `)

    expect(foreignKeys.get('Task')).toEqual([
      {
        relation: 'project',
        isRequired: true,
        target: 'Project',
        fields: ['projectId'],
        references: ['id'],
      },
      {
        relation: 'reviewer',
        isRequired: false,
        target: 'User',
        fields: ['reviewedBy'],
        references: ['id'],
      },
      {
        relation: 'parent',
        isRequired: false,
        target: 'Task',
        fields: ['parentId', 'orgId'],
        references: ['id', 'orgId'],
      },
    ])
    expect(foreignKeys.get('Project')).toEqual([])
  })

  it('ignores models that are commented out', () => {
    const foreignKeys = parseForeignKeysFromSchema(`
      // model Old {
      //   id String @id
      // }
      /*
      model Older {
      */
      datasource db {
        url = "file://dev.db"
      }
      model Task {
        projectId String
        project   Project @relation(fields: [projectId], references: [id])
      }
    `)

    expect([...foreignKeys.keys()]).toEqual(['Task'])
    expect(foreignKeys.get('Task')).toHaveLength(1)
  })
})

describe('createOwnershipExtension without readable foreign keys', () => {
  const extend = (inlineSchema: string | undefined) => {
    const client = {
      _runtimeDataModel: {
        models: {
          Project: {
            fields: [
              {
                name: 'tasks',
                kind: 'object',
                type: 'Task',
                relationName: 'ProjectToTask',
              },
            ],
          },
          Task: {
            fields: [
              {
                name: 'project',
                kind: 'object',
                type: 'Project',
                relationName: 'ProjectToTask',
              },
            ],
          },
        },
      },
      _engineConfig: { inlineSchema },
      $extends: (extension: unknown) => extension,
    }
    const extension = createOwnershipExtension<{
      project: unknown
      task: unknown
    }>({
      models: {},
      unscoped: ['project', 'task'],
    })

    // Prisma types an extension by the client it's for, and this is a stand-in
    return () => (extension as unknown as (c: typeof client) => unknown)(client)
  }

  it('refuses to start when a foreign key is not found', () => {
    expect(
      extend(`
        model Project {
          tasks Task[]
        }
        model Task {
          project Project
        }
      `),
    ).toThrow('could not find the foreign key of "Task.project"')
  })

  it('refuses to start when a model is not found', () => {
    expect(extend('model Project {}')).toThrow(
      'could not find the model "Task"',
    )
    expect(extend('model Project {}\nview Task {}')).not.toThrow()
  })

  it('refuses to start without a schema', () => {
    expect(extend(undefined)).toThrow('could not find the Prisma schema')
  })
})

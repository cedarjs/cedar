import fs from 'node:fs'
import path from 'node:path'

import { PGlite } from '@electric-sql/pglite'
import { expect, test } from 'vitest'

test('live queries notify on writes to tables with and without an id', async () => {
  const migration = fs.readFileSync(
    path.resolve(import.meta.dirname, '../templates/migration.sql.template'),
    'utf8',
  )
  const db = new PGlite()
  try {
    await db.exec(
      'CREATE TABLE "_PostToTag" ("A" int, "B" int, PRIMARY KEY ("A", "B"))',
    )
    await db.exec(migration)
    await db.exec('CREATE TABLE "Post" (id int PRIMARY KEY)')

    const notifications: unknown[] = []
    await db.listen('table_change', (payload) => {
      notifications.push(JSON.parse(payload))
    })

    await db.exec(`
      INSERT INTO "_PostToTag" VALUES (1, 2);
      UPDATE "_PostToTag" SET "B" = 3;
      DELETE FROM "_PostToTag";
      INSERT INTO "Post" VALUES (1);
      UPDATE "Post" SET id = 2;
      DELETE FROM "Post";
    `)

    expect(notifications).toEqual([
      { table: '_PostToTag', operation: 'INSERT', recordId: null },
      { table: '_PostToTag', operation: 'UPDATE', recordId: null },
      { table: '_PostToTag', operation: 'DELETE', recordId: null },
      { table: 'Post', operation: 'INSERT', recordId: '1' },
      { table: 'Post', operation: 'UPDATE', recordId: '2' },
      { table: 'Post', operation: 'DELETE', recordId: '2' },
    ])
  } finally {
    await db.close()
  }
})

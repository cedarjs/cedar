/**
 * Example tests for importing the database inside a test. Each scenario starts
 * with an empty database, just like when it's imported at the top of the file.
 *
 * Note that scenario tests need a matching [name].scenarios.ts file.
 */

describe('contacts with a late database import', () => {
  scenario('has the contacts of the scenario', async () => {
    const { db } = await import('src/lib/db')

    expect(await db.contact.count()).toEqual(2)
  })

  scenario('has no contacts left from the previous test', async () => {
    const { db } = await import('src/lib/db')

    expect(await db.contact.count()).toEqual(2)
  })
})

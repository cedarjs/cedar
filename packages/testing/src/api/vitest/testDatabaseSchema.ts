import { getPrismaSchemas } from '@cedarjs/project-config'

export interface TestDatabaseSchema {
  /** The Prisma datasource provider, e.g. `postgresql`, `mysql` or `sqlite` */
  provider: string
  /** The database's name for each model's table */
  tables: string[]
}

/**
 * Reads what the api test setup needs to know about the Prisma schema to empty
 * the test database.
 *
 * Loading `@prisma/internals` and parsing the schema takes longer than most
 * tests do, so the global setup calls this once and hands the result to the
 * test files.
 */
export async function readTestDatabaseSchema(): Promise<TestDatabaseSchema> {
  const mod = await import('@prisma/internals')
  // `mod.default || mod` handles ESM vs CJS interop, see `getPrismaSchemas()`
  const { getConfig, getDMMF } = mod.default || mod

  const { schemas } = await getPrismaSchemas()
  const config = await getConfig({ datamodel: schemas })
  const dmmf = await getDMMF({ datamodel: schemas })

  return {
    provider: config.datasources[0].activeProvider,
    tables: dmmf.datamodel.models.map((model) => model.dbName || model.name),
  }
}

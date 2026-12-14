import fs from 'node:fs'
import path from 'node:path'

import execa from 'execa'
import { Listr } from 'listr2'

import { colors as c } from '@cedarjs/cli-helpers/colors'
import {
  getPaths,
  getSchemaPath,
  getDataMigrationsPath,
} from '@cedarjs/project-config'

export async function handler() {
  const cedarProjectPaths = getPaths()
  const prismaConfigPath = cedarProjectPaths.api.prismaConfig
  const dataMigrationsPath = await getDataMigrationsPath(prismaConfigPath)

  const tasks = new Listr(
    [
      {
        title: 'Creating the dataMigrations directory...',
        task() {
          fs.mkdirSync(dataMigrationsPath, { recursive: true })
          fs.writeFileSync(path.join(dataMigrationsPath, '.keep'), '')
        },
      },
      {
        title: 'Adding the RW_DataMigration model to schema.prisma...',
        async task() {
          const dbSchemaFilePath = await getSchemaPath(prismaConfigPath)
          const dbSchemaFileContent = fs.readFileSync(dbSchemaFilePath, 'utf-8')

          fs.writeFileSync(
            dbSchemaFilePath,
            [dbSchemaFileContent.trim(), '', RW_DATA_MIGRATION_MODEL, ''].join(
              '\n',
            ),
          )
        },
      },
      {
        title: 'Creating the database migration...',
        task() {
          return execa.command(createDatabaseMigrationCommand, {
            cwd: cedarProjectPaths.base,
          }).stdout
        },
      },
    ],
    // Not sure why, but the renderer here really matters to Jest, and 'verbose'
    // is the only one I've found to work. So we set it just during testing.
    {
      renderer: process.env.NODE_ENV === 'test' ? 'verbose' : 'default',
    },
  )

  try {
    await tasks.run()
    console.log(notes)
  } catch (e) {
    process.exitCode = 1
    console.error(c.error(e instanceof Error ? e.message : String(e)))
  }
}

export const RW_DATA_MIGRATION_MODEL = `\
model RW_DataMigration {
  version    String   @id
  name       String
  startedAt  DateTime
  finishedAt DateTime
}`

export const createDatabaseMigrationCommand =
  'yarn cedar prisma migrate dev --name create_data_migrations --create-only'

export const notes = [
  '',
  c.warning("Don't forget to apply the migration when you're ready:"),
  '',
  `  ${c.bold('yarn cedar prisma migrate dev')}`,
  '',
].join('\n')

import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

import { Listr } from 'listr2'

import { registerApiSideBabelHook } from '@cedarjs/babel-config'
import { colors as c } from '@cedarjs/cli-helpers'
import { getPaths, getDataMigrationsPath } from '@cedarjs/project-config'

import type { DataMigrateUpOptions, DataMigration } from '../types.js'

// `require()` isn't a global in ESM, so we need our own via `createRequire`.
// We need real `require()` (not `import()`) here because
// `registerApiSideBabelHook()` patches Node's CJS module loader
// (`Module.prototype._compile`) to transpile on the fly, and that patch only
// intercepts `require()`, not dynamic `import()`.
const require = createRequire(import.meta.url)

/**
 * The subset of a Prisma client that the dataMigrate up handler requires.
 *
 * Using a structural interface rather than importing PrismaClient keeps this
 * package decoupled from wherever the generated Prisma client lives (v6
 * node_modules default or a v7 custom output path). A real PrismaClient
 * instance always satisfies this interface.
 */
interface DataMigrateDb {
  rW_DataMigration: {
    findMany(args?: {
      orderBy?: Record<string, 'asc' | 'desc'>
    }): Promise<DataMigration[]>
    create(args: { data: Record<string, unknown> }): Promise<unknown>
  }
  $disconnect(): Promise<void>
}

export async function handler({
  importDbClientFromDist,
  distPath,
}: DataMigrateUpOptions) {
  let db: any
  let requireHookRegistered = false

  if (importDbClientFromDist) {
    if (!fs.existsSync(distPath)) {
      console.warn(
        `Can't find api dist at ${distPath}. You may need to build first: ` +
          'yarn cedar build api',
      )
      process.exitCode = 1
      return
    }

    const distLibPath = path.join(distPath, 'lib')
    const distLibDbPath = path.join(distLibPath, 'db.js')

    if (!fs.existsSync(distLibDbPath)) {
      console.error(
        `Can't find db.js at ${distLibDbPath}. CedarJS expects the db.js ` +
          `file to be in the ${distLibPath} directory`,
      )
      process.exitCode = 1
      return
    }

    db = (await import(distLibDbPath)).db
  } else {
    registerApiSideBabelHook({ stripJsExtensions: true })
    requireHookRegistered = true

    db = require(path.join(getPaths().api.lib, 'db')).db
  }

  const pendingDataMigrations = await getPendingDataMigrations(db)

  if (!pendingDataMigrations.length) {
    console.info(c.success(`\n${NO_PENDING_MIGRATIONS_MESSAGE}\n`))
    process.exitCode = 0
    return
  }

  const counters = { run: 0, skipped: 0, error: 0 }

  const dataMigrationTasks = pendingDataMigrations.map((dataMigration) => {
    const dataMigrationName = path.basename(dataMigration.path, '.js')

    return {
      title: dataMigrationName,
      skip() {
        if (counters.error > 0) {
          counters.skipped++
          return true
        } else {
          return false
        }
      },
      async task() {
        if (!requireHookRegistered) {
          registerApiSideBabelHook({ stripJsExtensions: true })
        }

        try {
          const { startedAt, finishedAt } = await runDataMigration(
            db,
            dataMigration.path,
          )
          counters.run++
          await recordDataMigration(db, {
            version: dataMigration.version,
            name: dataMigrationName,
            startedAt,
            finishedAt,
          })
        } catch (e) {
          counters.error++
          console.error(
            c.error(`Error in data migration: ${(e as Error).message}`),
          )
        }
      },
    }
  })

  const tasks = new Listr(dataMigrationTasks, {
    renderer: 'verbose',
  })

  try {
    await tasks.run()
    await db.$disconnect()

    console.log()
    reportDataMigrations(counters)
    console.log()

    if (counters.error) {
      process.exitCode = 1
    }
  } catch {
    process.exitCode = 1
    await db.$disconnect()

    console.log()
    reportDataMigrations(counters)
    console.log()
  }
}

/**
 * Return the list of migrations that haven't run against the database yet
 */
async function getPendingDataMigrations(db: DataMigrateDb) {
  const dataMigrationsPath = await getDataMigrationsPath(
    getPaths().api.prismaConfig,
  )

  if (!fs.existsSync(dataMigrationsPath)) {
    return []
  }

  const dataMigrations = fs
    .readdirSync(dataMigrationsPath)
    // There may be a `.keep` file in the data migrations directory.
    .filter((dataMigrationFileName) =>
      ['js', '.ts'].some((extension) =>
        dataMigrationFileName.endsWith(extension),
      ),
    )
    .map((dataMigrationFileName) => {
      const [version] = dataMigrationFileName.split('-')

      return {
        version,
        path: path.join(dataMigrationsPath, dataMigrationFileName),
      }
    })

  const ranDataMigrations: DataMigration[] = await db.rW_DataMigration.findMany(
    {
      orderBy: { version: 'asc' },
    },
  )
  const ranDataMigrationVersions = ranDataMigrations.map((dataMigration) =>
    dataMigration.version.toString(),
  )

  const pendingDataMigrations = dataMigrations
    .filter(({ version }) => {
      return !ranDataMigrationVersions.includes(version)
    })
    .sort(sortDataMigrationsByVersion)

  return pendingDataMigrations
}

/**
 * Sorts migrations by date, oldest first
 */
function sortDataMigrationsByVersion(
  dataMigrationA: { version: string },
  dataMigrationB: { version: string },
) {
  const aVersion = parseInt(dataMigrationA.version)
  const bVersion = parseInt(dataMigrationB.version)

  if (aVersion > bVersion) {
    return 1
  }
  if (aVersion < bVersion) {
    return -1
  }
  return 0
}

async function runDataMigration(db: DataMigrateDb, dataMigrationPath: string) {
  const dataMigration = require(dataMigrationPath)

  const startedAt = new Date()
  await dataMigration.default({ db })
  const finishedAt = new Date()

  return { startedAt, finishedAt }
}

export const NO_PENDING_MIGRATIONS_MESSAGE =
  'No pending data migrations run, already up-to-date.'

/**
 * Adds data for completed migrations to the DB
 */
async function recordDataMigration(
  db: DataMigrateDb,
  { version, name, startedAt, finishedAt }: DataMigration,
) {
  await db.rW_DataMigration.create({
    data: { version, name, startedAt, finishedAt },
  })
}

/**
 * Output run status to the console
 */
function reportDataMigrations(counters: {
  run: number
  skipped: number
  error: number
}) {
  if (counters.run) {
    console.info(
      c.success(`${counters.run} data migration(s) completed successfully.`),
    )
  }
  if (counters.error) {
    console.error(
      c.error(`${counters.error} data migration(s) exited with errors.`),
    )
  }
  if (counters.skipped) {
    console.warn(
      c.warning(
        `${counters.skipped} data migration(s) skipped due to previous error.`,
      ),
    )
  }
}

import { once } from 'node:events'
import { Worker } from 'node:worker_threads'

import { defineConfig } from 'prisma/config'

// Hosts with connection pooling, like Neon, have a separate address for direct
// connections, which migrations need. Commands like `prisma generate` also work
// when neither variable is set. The ones that use the database stop with an error
const databaseUrl = process.env.DIRECT_DATABASE_URL || process.env.DATABASE_URL

// PGlite is the database on your own computer. Any other address is for a
// PostgreSQL server, which Prisma connects to directly
const usesPglite = ['localhost', '127.0.0.1', '[::1]'].includes(
  URL.parse(databaseUrl ?? '')?.hostname ?? '',
)

/** The Prisma command, without any options that come before it */
function getPrismaCommand() {
  const args = process.argv.slice(2)

  while (args[0]?.startsWith('-')) {
    // These options are followed by a path
    const hasValue = ['--config', '--schema'].includes(args[0])
    args.splice(0, hasValue ? 2 : 1)
  }

  return args
}

/**
 * This config is also loaded by Cedar, and by Prisma commands like `generate`,
 * that don't use the database. `prisma db seed` runs the seed script, where
 * `api/src/lib/db.ts` starts its own server.
 */
function commandNeedsDatabase() {
  const [command, subcommand] = getPrismaCommand()

  return (
    command === 'migrate' ||
    command === 'studio' ||
    (command === 'db' && subcommand !== 'seed')
  )
}

/** Starts PGlite in a worker thread. Returns the host and port it listens on */
async function startPgliteWorker(workerData: {
  databaseUrl: string
  inMemory?: boolean
}): Promise<string> {
  const worker = new Worker(
    new URL('./db/pglite-server.mjs', import.meta.url),
    {
      workerData,
    },
  )

  const [address] = await once(worker, 'message')

  // Lets the process exit when Prisma is done, even though PGlite is still
  // running
  worker.unref()

  return address
}

/**
 * Prisma applies all migrations to an empty "shadow" database to find out what
 * a new migration should contain. PGlite only has one database, so the shadow
 * database needs a PGlite of its own. It's kept in memory, on any free port.
 */
async function startShadowDatabase() {
  const address = await startPgliteWorker({
    databaseUrl: 'postgresql://127.0.0.1:0/shadow',
    inMemory: true,
  })

  return `postgresql://postgres:postgres@${address}/shadow`
}

function commandNeedsShadowDatabase() {
  const [command, subcommand] = getPrismaCommand()

  return (
    command === 'migrate' && (subcommand === 'dev' || subcommand === 'diff')
  )
}

async function startPglite(databaseUrl: string) {
  try {
    await startPgliteWorker({ databaseUrl })
  } catch (error) {
    // Prisma would connect to the program that uses the port, which could be
    // another app's database
    if (
      error instanceof Error &&
      'code' in error &&
      error.code === 'EADDRINUSE'
    ) {
      throw error
    }

    console.error('Failed to start PGlite server:', error)
  }
}

if (databaseUrl && usesPglite && commandNeedsDatabase()) {
  await startPglite(databaseUrl)
}

export default defineConfig({
  schema: 'db/schema.prisma',
  migrations: {
    path: 'db/migrations',
    seed: 'yarn cedar exec seed',
  },
  datasource: {
    url: databaseUrl,
    shadowDatabaseUrl:
      usesPglite && commandNeedsShadowDatabase()
        ? await startShadowDatabase()
        : undefined,
  },
})

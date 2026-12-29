import { once } from 'node:events'
import net from 'node:net'
import path from 'node:path'
import { Worker } from 'node:worker_threads'

import { defineConfig, env } from 'prisma/config'

async function isPortInUse(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer()

    server.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        resolve(true)
      } else {
        // Don't block on unexpected errors
        resolve(false)
      }
    })

    server.once('listening', () => {
      server.close(() => resolve(false))
    })

    server.listen(port, host)
  })
}

/**
 * This config is also loaded by Cedar, and by Prisma commands like `generate`,
 * that don't use the database. `prisma db seed` runs the seed script, where
 * `api/src/lib/db.ts` starts its own server.
 */
function commandNeedsDatabase() {
  const [command, subcommand] = process.argv.slice(2)

  return (
    command === 'migrate' ||
    command === 'studio' ||
    (command === 'db' && subcommand !== 'seed')
  )
}

async function startPglite(databaseUrl: string | undefined) {
  if (!databaseUrl) {
    console.error('DATABASE_URL environment variable is not set')
    return
  }

  try {
    const url = new URL(databaseUrl)
    const port = parseInt(url.port, 10)

    if (await isPortInUse(port, url.hostname)) {
      // Port is in use, skip PGlite server start as it's most likely already
      // running
      return
    }

    const worker = new Worker(new URL('./pglite-server.mjs', import.meta.url), {
      workerData: {
        dataDir: path.join(import.meta.dirname, 'db', 'pglite-data'),
        port,
        host: url.hostname,
      },
    })

    await once(worker, 'message')

    // Lets the process exit when Prisma is done, even though PGlite is still
    // running
    worker.unref()
  } catch (error) {
    console.error('Failed to start PGlite server:', error)
  }
}

const config = defineConfig({
  schema: 'db/schema.prisma',
  migrations: {
    path: 'db/migrations',
    seed: 'yarn cedar exec seed',
  },
  datasource: {
    url: env('DATABASE_URL'),
  },
})

if (commandNeedsDatabase()) {
  await startPglite(config.datasource?.url)
}

export default config

// Runs PGlite, and a server that lets Prisma connect to it, in the worker thread
// that `prisma.config.mts` and `src/lib/db.ts` start. It's in `api/db` because
// that directory is included when the app is deployed

import fs from 'node:fs'
import path from 'node:path'
import { URL } from 'node:url'
import { parentPort, workerData } from 'node:worker_threads'

import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'

const url = new URL(workerData.databaseUrl)
const databaseName = url.pathname.slice(1)

// PGlite only has one database, so each database name gets a PGlite of its own.
// That keeps the test database separate from the development database
const dataDir = workerData.inMemory
  ? undefined
  : path.join(import.meta.dirname, 'pglite-data', databaseName)

if (dataDir) {
  fs.mkdirSync(dataDir, { recursive: true })
}

const pglite = await PGlite.create(dataDir)
const pgliteServer = new PGLiteSocketServer({
  db: pglite,
  port: parseInt(url.port, 10),
  host: url.hostname,
  // The default is 1, but Prisma opens several connections. 100 is also
  // PostgreSQL's default
  maxConnections: 100,
})

await pgliteServer.start()

parentPort.postMessage(pgliteServer.getServerConn())

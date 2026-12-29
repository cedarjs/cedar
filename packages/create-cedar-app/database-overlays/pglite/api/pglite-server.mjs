// Runs PGlite, and a server that lets Prisma connect to it, in the worker thread
// that `prisma.config.mts` and `src/lib/db.ts` start

import { parentPort, workerData } from 'node:worker_threads'

import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'

// Without a `dataDir` the database is kept in memory
const pglite = await PGlite.create(workerData.dataDir)
const pgliteServer = new PGLiteSocketServer({
  db: pglite,
  port: workerData.port,
  host: workerData.host,
  // The default is 1, but Prisma opens several connections. 100 is also
  // PostgreSQL's default
  maxConnections: 100,
})

await pgliteServer.start()

parentPort.postMessage(pgliteServer.getServerConn())

// Runs PGlite, and a server that lets Prisma connect to it, in the worker thread
// that `prisma.config.mts` and `src/lib/db.ts` start. It's in `api/db` because
// that directory is included when the app is deployed

import fs from 'node:fs'
import net from 'node:net'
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

/** Starts the server. Returns the host and port it listens on */
async function startServer() {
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

  return pgliteServer.getServerConn()
}

/**
 * @param {number} port
 * @param {string} host
 * @returns {Promise<boolean>}
 */
function isPortInUse(port, host) {
  return new Promise((resolve) => {
    const server = net.createServer()

    // Only report the port as in use when it is. Other errors are reported when
    // the server is started
    server.once('error', (error) => resolve(error.code === 'EADDRINUSE'))
    server.once('listening', () => server.close(() => resolve(false)))
    server.listen(port, host)
  })
}

// If the port is in use, it's most likely by another process that already runs
// this server, like the dev server. That one is used then, because two PGlite
// instances can't use the same data directory at the same time
const address = (await isPortInUse(parseInt(url.port, 10), url.hostname))
  ? url.host
  : await startServer()

parentPort.postMessage(address)

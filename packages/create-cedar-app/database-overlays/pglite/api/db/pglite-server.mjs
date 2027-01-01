// Runs PGlite, and a server that lets Prisma connect to it, in the worker thread
// that `prisma.config.mts` and `src/lib/db.ts` start. It's in `api/db` because
// that directory is included when the app is deployed

import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import process from 'node:process'
import { URL } from 'node:url'
import { parentPort, workerData } from 'node:worker_threads'

import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'

const url = new URL(workerData.databaseUrl)
const port = parseInt(url.port, 10)
// IPv6 addresses have brackets around them in URLs, but not when listening
const host = url.hostname.replace(/^\[(.*)\]$/, '$1')
const databaseName = url.pathname.slice(1)

// PGlite only has one database, so each database name gets a PGlite of its own.
// That keeps the test database separate from the development database
const dataDir = workerData.inMemory
  ? undefined
  : path.join(import.meta.dirname, 'pglite-data', databaseName)

// Has the id of the process that runs the server for this database
const pidFile = `${dataDir}-${port}.pid`

/** Starts the server. Returns the host and port it listens on */
async function startServer() {
  if (dataDir) {
    fs.mkdirSync(dataDir, { recursive: true })
  }

  const pglite = await PGlite.create(dataDir)
  const pgliteServer = new PGLiteSocketServer({
    db: pglite,
    port,
    host,
    // The default is 1, but Prisma opens several connections. 100 is also
    // PostgreSQL's default
    maxConnections: 100,
  })

  await pgliteServer.start()

  if (dataDir) {
    fs.writeFileSync(pidFile, String(process.pid))
  }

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

/** Whether the process that last ran the server for this database still runs */
function isServerRunning() {
  try {
    // Signal 0 only checks that the process exists
    return process.kill(parseInt(fs.readFileSync(pidFile, 'utf8'), 10), 0)
  } catch {
    return false
  }
}

/** Returns the host and port of the server to use */
async function getServerAddress() {
  if (!(await isPortInUse(port, host))) {
    return startServer()
  }

  // Another process, like the dev server, already runs this server. That one is
  // used then, because two PGlite instances can't use the same data directory
  // at the same time
  if (isServerRunning()) {
    return url.host
  }

  // Using the port anyway could read and change another app's data
  const error = new Error(
    `Can't start PGlite, because another program uses port ${port}. Set ` +
      `another port for the "${databaseName}" database in your .env file`,
  )
  error.code = 'EADDRINUSE'
  throw error
}

parentPort.postMessage(await getServerAddress())

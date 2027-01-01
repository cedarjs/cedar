import { once } from 'node:events'
import path from 'node:path'
import { Worker } from 'node:worker_threads'

import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from 'api/db/generated/prisma/client.mts'

import { emitLogLevels, handlePrismaLogging } from '@cedarjs/api/logger'
import { getPaths } from '@cedarjs/project-config'

import { logger } from './logger.js'

export * from 'api/db/generated/prisma/client.mts'

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is not set. See .env.example')
}

const connectionString = process.env.DATABASE_URL
const databaseHost = URL.parse(connectionString)?.hostname ?? ''

// PGlite is the database on your own computer. Any other address is for a
// PostgreSQL server, which Prisma connects to directly
if (['localhost', '127.0.0.1', '[::1]'].includes(databaseHost)) {
  const workerPath = path.join(getPaths().api.base, 'db', 'pglite-server.mjs')
  const pgliteWorker = new Worker(workerPath, {
    workerData: { databaseUrl: connectionString },
  })

  await once(pgliteWorker, 'message')

  // Lets scripts exit when they're done, even though PGlite is still running
  pgliteWorker.unref()
}

const adapter = new PrismaPg({ connectionString })
const prismaClient = new PrismaClient({
  log: emitLogLevels(['info', 'warn', 'error']),
  adapter,
})

handlePrismaLogging({
  db: prismaClient,
  logger,
  logLevels: ['info', 'warn', 'error'],
})

/**
 * Global Prisma client extensions should be added here, as $extend
 * returns a new instance.
 * export const db = prismaClient.$extend(...)
 * Add any .$on hooks before using $extend
 */
export const db = prismaClient

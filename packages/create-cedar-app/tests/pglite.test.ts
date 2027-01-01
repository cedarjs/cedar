import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { parseEnv } from 'node:util'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const OVERLAY_DIR = path.join(
  import.meta.dirname,
  '../database-overlays/pglite',
)

const LOCAL_URL = 'postgresql://postgres:postgres@localhost:5433/pglite_dev'
const REMOTE_URL = 'postgresql://user:pass@db-pooler.example.com/app'
const SAME_HOST_URL = 'postgresql://user:pass@localhost:5432/app'
const DIRECT_URL = 'postgresql://user:pass@db.example.com/app'

/** The databases PGlite was started for */
const startedDatabases = vi.hoisted((): string[] => [])

vi.mock('node:worker_threads', () => ({
  Worker: class extends EventEmitter {
    constructor(
      _file: URL,
      { workerData }: { workerData: { databaseUrl: string } },
    ) {
      super()
      startedDatabases.push(workerData.databaseUrl)
      setImmediate(() => this.emit('message', '127.0.0.1:12345'))
    }

    unref() {}
  },
}))

const originalArgv = process.argv

beforeEach(() => {
  vi.resetModules()
  startedDatabases.length = 0
  vi.stubEnv('DATABASE_URL', undefined)
  vi.stubEnv('DIRECT_DATABASE_URL', undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
  process.argv = originalArgv
})

/** Loads the Prisma config like `prisma <command>` does */
async function loadDatasource(command: string) {
  process.argv = ['node', 'prisma', ...command.split(' ')]

  const { default: config } =
    await import('../database-overlays/pglite/api/prisma.config.mts')

  return config.datasource
}

describe('prisma.config.mts', () => {
  it('starts PGlite for a database with a name that starts with pglite_', async () => {
    vi.stubEnv('DATABASE_URL', LOCAL_URL)

    const datasource = await loadDatasource('migrate deploy')

    expect(datasource?.url).toEqual(LOCAL_URL)
    expect(startedDatabases).toEqual([LOCAL_URL])
  })

  it('starts a shadow database for `migrate dev` with PGlite', async () => {
    vi.stubEnv('DATABASE_URL', LOCAL_URL)

    const datasource = await loadDatasource('migrate dev')

    expect(datasource?.shadowDatabaseUrl).toContain('127.0.0.1:12345')
    expect(startedDatabases).toHaveLength(2)
  })

  it.each([
    { command: 'migrate deploy', url: REMOTE_URL },
    { command: 'migrate dev', url: REMOTE_URL },
    // PostgreSQL on the same server as the app
    { command: 'migrate deploy', url: SAME_HOST_URL },
    { command: 'migrate dev', url: SAME_HOST_URL },
  ])('connects `$command` directly to $url', async ({ command, url }) => {
    vi.stubEnv('DATABASE_URL', url)

    const datasource = await loadDatasource(command)

    expect(datasource?.url).toEqual(url)
    expect(datasource?.shadowDatabaseUrl).toBeUndefined()
    expect(startedDatabases).toEqual([])
  })

  it('uses DIRECT_DATABASE_URL when it is set', async () => {
    vi.stubEnv('DATABASE_URL', REMOTE_URL)
    vi.stubEnv('DIRECT_DATABASE_URL', DIRECT_URL)

    const datasource = await loadDatasource('migrate deploy')

    expect(datasource?.url).toEqual(DIRECT_URL)
    expect(startedDatabases).toEqual([])
  })

  it('has no database when no variable is set', async () => {
    const datasource = await loadDatasource('migrate deploy')

    expect(datasource?.url).toBeUndefined()
    expect(startedDatabases).toEqual([])
  })
})

// .env.defaults is part of a deployed app, so an address in it would make the
// app use PGlite when DATABASE_URL is missing on the host
it('only has the address of the development database in .env and .env.example', () => {
  const readEnv = (file: string) =>
    parseEnv(fs.readFileSync(path.join(OVERLAY_DIR, file), 'utf-8'))

  expect(readEnv('.env.defaults')).not.toHaveProperty('DATABASE_URL')
  expect(readEnv('.env').DATABASE_URL).toEqual(LOCAL_URL)
  expect(readEnv('.env.example').DATABASE_URL).toEqual(LOCAL_URL)
})

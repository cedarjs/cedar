import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import chokidar from 'chokidar'
import type { FSWatcher } from 'chokidar'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { importStatementPath } from '@cedarjs/project-config'

import {
  getIgnoreFunction,
  getPrismaClientDirs,
  pathsToWatch,
} from '../watchPaths.js'

describe('watchPaths', () => {
  let tmpDir: string
  const originalCedarCwd = process.env.CEDAR_CWD

  beforeAll(async () => {
    // Create an isolated temp project directory
    tmpDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'cedar-workspace-packages-test-'),
    )

    // Ensure we are recognized as a Cedar project
    await fs.promises.writeFile(path.join(tmpDir, 'cedar.toml'), '# cedar test')

    // Root package.json with workspace globs
    const rootPackageJson = {
      name: 'workspace-test',
      private: true,
      workspaces: ['api', 'packages/*'],
    }
    await fs.promises.writeFile(
      path.join(tmpDir, 'package.json'),
      JSON.stringify(rootPackageJson, null, 2),
    )

    // Create a workspace package with a `src` and a `dist` directory. Only the
    // `dist` directory should be watched
    const fooSrcDir = path.join(tmpDir, 'packages', 'foo', 'src')
    const fooDistDir = path.join(tmpDir, 'packages', 'foo', 'dist')
    await fs.promises.mkdir(fooSrcDir, { recursive: true })
    await fs.promises.mkdir(fooDistDir, { recursive: true })
    const fooIndexSrcPath = path.join(fooSrcDir, 'index.ts')
    await fs.promises.writeFile(fooIndexSrcPath, 'export const foo = 1')
    const fooIndexDistPath = path.join(fooDistDir, 'index.js')
    await fs.promises.writeFile(fooIndexDistPath, 'export const foo = 1')

    // Create the `package.json` for the workspace package so
    // workspacePackages() will detect it as a workspace dependency from the
    // `api` package.
    await fs.promises.writeFile(
      path.join(tmpDir, 'packages', 'foo', 'package.json'),
      JSON.stringify({ name: 'foo', version: '1.0.0' }, null, 2),
    )

    // Create an `api` package that depends on the workspace package via
    // `workspace:*`
    const apiDir = path.join(tmpDir, 'api')
    await fs.promises.mkdir(apiDir, { recursive: true })
    const apiPackageJson = {
      name: 'api',
      version: '1.0.0',
      dependencies: {
        foo: 'workspace:*',
      },
    }
    await fs.promises.writeFile(
      path.join(apiDir, 'package.json'),
      JSON.stringify(apiPackageJson, null, 2),
    )

    // Create a minimal Prisma config so `getIgnoreFunction()` can load it
    // and determine the database directory without throwing.
    await fs.promises.writeFile(
      path.join(apiDir, 'prisma.config.cjs'),
      "module.exports = { schema: 'db/schema.prisma' }",
    )
    await fs.promises.mkdir(path.join(apiDir, 'db'), { recursive: true })
    await fs.promises.writeFile(
      path.join(apiDir, 'db', 'schema.prisma'),
      `
        datasource db {
          provider = "sqlite"
        }

        generator client {
          provider = "prisma-client"
          output   = "./generated/prisma"
        }
      `,
    )

    // Create an `api/src` directory so chokidar will watch an existing path.
    const apiSrcDir = path.join(apiDir, 'src')
    await fs.promises.mkdir(apiSrcDir, { recursive: true })
    await fs.promises.writeFile(
      path.join(apiSrcDir, 'index.ts'),
      "export const api = 'api'",
    )

    // Tell project-config to treat our temp dir as the project root
    process.env.CEDAR_CWD = tmpDir
  })

  afterAll(async () => {
    // Restore environment and cleanup
    if (originalCedarCwd === undefined) {
      delete process.env.CEDAR_CWD
    } else {
      process.env.CEDAR_CWD = originalCedarCwd
    }

    try {
      await fs.promises.rm(tmpDir, { recursive: true, force: true })
    } catch {
      // ignore cleanup errors
    }
  })

  it('can be used to set up chokidar with the expected watch paths', async () => {
    const patterns = await pathsToWatch([])

    const fooPkgPath = path.join(tmpDir, 'packages', 'foo')
    const fooDistFile = path.join(fooPkgPath, 'dist', 'index.js')
    const nmFile = path.join(fooPkgPath, 'node_modules', 'pkg', 'index.ts')
    const srcFile = path.join(fooPkgPath, 'src', 'index.ts')

    // Minimal chokidar integration check: ensure expected paths are watched and
    // paths that should be ignored are not present in the watched map.
    const watcher = chokidar.watch(patterns, {
      persistent: true,
      ignoreInitial: true,
    })

    watcher.on('error', (error) => {
      console.error('chokidar watcher error:', error)
      // Always fail the test if an error occurs
      expect(true).toBe(false)
    })

    try {
      await new Promise((resolve) => watcher.on('ready', resolve))

      const watched = watcher.getWatched()

      // Ensure API src is present in the watched map and package dist is
      // still watched.
      expect(isPathWatched(watched, path.join(tmpDir, 'api', 'src'))).toBe(true)
      expect(isPathWatched(watched, path.dirname(fooDistFile))).toBe(true)

      // Expect packages/foo/src and node_modules to not be watched
      expect(isPathWatched(watched, path.dirname(srcFile))).toBe(false)
      expect(isPathWatched(watched, path.dirname(nmFile))).toBe(false)
    } finally {
      await watcher.close()
    }
  })

  it('returns patterns that works with chokidar', async () => {
    const patterns = await pathsToWatch([])

    // Ensure we've normalized separators (no backslashes) so the test failure
    // is explicit if normalization doesn't happen.
    for (const p of patterns) {
      expect(p.includes('\\')).toBe(false)
    }

    const watcher = chokidar.watch(patterns, {
      persistent: true,
      ignoreInitial: true,
    })

    try {
      await waitForReady(watcher)

      const targetFile = path.join(
        tmpDir,
        'packages',
        'foo',
        'dist',
        'index.js',
      )

      const { eventName } = await waitForFileEvent(watcher, {
        pathSuffix: '/packages/foo/dist/index.js',
        trigger: () => fs.promises.appendFile(targetFile, '\n// update\n'),
      })

      // chokidar could report either `add` (in some races) or `change` for the edit
      expect(['add', 'change']).toContain(eventName)
    } finally {
      await watcher.close()
    }
  }, 30_000)

  it('chokidar triggers on new files added', async () => {
    const patterns = await pathsToWatch([])

    const watcher = chokidar.watch(patterns, {
      persistent: true,
      ignoreInitial: true,
    })

    try {
      await waitForReady(watcher)

      const newFile = path.join(
        tmpDir,
        'packages',
        'foo',
        'dist',
        'new-file.js',
      )

      const result = await waitForFileEvent(watcher, {
        pathSuffix: '/packages/foo/dist/new-file.js',
        trigger: () => fs.promises.writeFile(newFile, '\n// update\n'),
      })

      expect(result.eventName).toEqual('add')
      expect(importStatementPath(result.filePath)).toMatch(
        /packages\/foo\/dist\/new-file\.js$/,
      )
    } finally {
      await watcher.close()
    }
  }, 30_000)

  // This test is too slow to always run. Enable it when needed.
  it.skip('ignores edits inside packages/foo/node_modules', async () => {
    const patterns = await pathsToWatch([])
    const ignoreFn = await getIgnoreFunction([])

    const watcher = chokidar.watch(patterns, {
      persistent: true,
      ignoreInitial: true,
      ignored: ignoreFn,
    })

    watcher.on('error', (error) => {
      console.error('chokidar watcher error:', error)
      // Always fail the test if an error occurs
      expect(true).toBe(false)
    })

    try {
      // Wait until the watcher is ready
      await new Promise<void>((resolve) => watcher.on('ready', resolve))

      const nmFile = path.join(
        tmpDir,
        'packages',
        'foo',
        'node_modules',
        'pkg',
        'index.ts',
      )
      await fs.promises.mkdir(path.dirname(nmFile), { recursive: true })
      await fs.promises.writeFile(nmFile, 'export const x = 1')

      const eventPromise = new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          watcher.off('all', onAll)
          resolve()
        }, 2_000)

        const onAll = (_eventName: string, filePath: string) => {
          const normalized = importStatementPath(filePath)

          if (normalized.includes('/packages/foo/node_modules/')) {
            clearTimeout(timeout)
            watcher.off('all', onAll)
            reject(
              new Error(
                'node_modules edit triggered watcher event: ' + normalized,
              ),
            )
          }
        }

        watcher.on('all', onAll)
      })

      await fs.promises.appendFile(nmFile, '\n// update\n')
      await eventPromise
    } finally {
      await watcher.close()
    }
  })

  // This test is too slow to always run. Enable it when needed.
  it.skip('ignores edits inside packages/foo/src', async () => {
    const patterns = await pathsToWatch([])
    const ignoreFn = await getIgnoreFunction([])

    const watcher = chokidar.watch(patterns, {
      persistent: true,
      ignoreInitial: true,
      ignored: ignoreFn,
    })

    watcher.on('error', (error) => {
      console.error('chokidar watcher error:', error)
      // Always fail the test if an error occurs
      expect(true).toBe(false)
    })

    try {
      // Wait until the watcher is ready
      await new Promise<void>((resolve) => watcher.on('ready', resolve))

      const srcFile = path.join(tmpDir, 'packages', 'foo', 'src', 'index.ts')
      await fs.promises.mkdir(path.dirname(srcFile), { recursive: true })
      await fs.promises.writeFile(srcFile, 'export const y = 1')

      const eventPromise = new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          watcher.off('all', onAll)
          resolve()
        }, 2_000)

        const onAll = (_eventName: string, filePath: string) => {
          const normalized = importStatementPath(filePath)

          if (normalized.includes('/packages/foo/src/')) {
            clearTimeout(timeout)
            watcher.off('all', onAll)
            reject(new Error('src edit triggered watcher event: ' + normalized))
          }
        }

        watcher.on('all', onAll)
      })

      await fs.promises.appendFile(srcFile, '\n// update\n')
      await eventPromise
    } finally {
      await watcher.close()
    }
  })

  it('reports a generated Prisma client, but nothing else in the db directory', async () => {
    const prismaClientDirs = await getPrismaClientDirs()
    const dbDir = path.join(tmpDir, 'api', 'db')
    const clientDir = path.join(dbDir, 'generated', 'prisma')

    expect(prismaClientDirs).toEqual([importStatementPath(clientDir)])

    await fs.promises.mkdir(clientDir, { recursive: true })

    const watcher = chokidar.watch(await pathsToWatch(prismaClientDirs), {
      persistent: true,
      ignoreInitial: true,
      ignored: await getIgnoreFunction(prismaClientDirs),
    })
    const reportedPaths: string[] = []
    watcher.on('all', (_eventName, filePath) => {
      reportedPaths.push(importStatementPath(filePath))
    })

    try {
      await waitForReady(watcher)

      await waitForFileEvent(watcher, {
        pathSuffix: '/api/db/generated/prisma/client.ts',
        trigger: async () => {
          // Written first, so that events for them would arrive first
          await fs.promises.appendFile(path.join(dbDir, 'dev.db'), 'data')
          await fs.promises.appendFile(path.join(dbDir, 'schema.prisma'), '\n')
          await fs.promises.appendFile(path.join(clientDir, 'client.ts'), '\n')
        },
      })

      expect(
        reportedPaths.filter(
          (reportedPath) =>
            reportedPath.includes('/api/db/') &&
            !reportedPath.includes('/api/db/generated/prisma'),
        ),
      ).toEqual([])
    } finally {
      await watcher.close()
    }
  }, 30_000)

  describe('getIgnoreFunction', () => {
    it('ignores the db directory, except for the Prisma client', async () => {
      const dbDir = importStatementPath(path.join(tmpDir, 'api', 'db'))
      const clientDir = dbDir + '/generated/prisma'
      const ignoreFn = await getIgnoreFunction([clientDir])

      expect(ignoreFn(clientDir)).toBe(false)
      expect(ignoreFn(clientDir + '/client.ts')).toBe(false)
      expect(ignoreFn(clientDir + '/models/Quest.ts')).toBe(false)

      expect(ignoreFn(dbDir)).toBe(true)
      expect(ignoreFn(dbDir + '/schema.prisma')).toBe(true)
      expect(ignoreFn(dbDir + '/migrations/1_init/migration.sql')).toBe(true)
      expect(ignoreFn(dbDir + '/generated/prisma-zod/index.ts')).toBe(true)
    })

    it('does not ignore a Prisma client in node_modules', async () => {
      const nodeModules = importStatementPath(path.join(tmpDir, 'node_modules'))
      const clientDir = nodeModules + '/.prisma/client'
      const ignoreFn = await getIgnoreFunction([clientDir])

      expect(ignoreFn(clientDir)).toBe(false)
      expect(ignoreFn(clientDir + '/index.js')).toBe(false)

      expect(ignoreFn(nodeModules + '/@prisma/client/index.js')).toBe(true)
    })

    it('handles various paths correctly', async () => {
      const ignoreFn = await getIgnoreFunction([])

      const fooPkgPath = path.join(tmpDir, 'packages', 'foo')

      const nmFile = path.join(fooPkgPath, 'node_modules', 'pkg', 'index.ts')
      await fs.promises.mkdir(path.dirname(nmFile), { recursive: true })
      await fs.promises.writeFile(nmFile, 'export const x = 1')

      const srcFile = path.join(fooPkgPath, 'src', 'index.ts')
      await fs.promises.mkdir(path.dirname(srcFile), { recursive: true })
      await fs.promises.writeFile(srcFile, 'export const y = 1')

      const apiDistFile = path.join(tmpDir, 'api', 'dist', 'main.js')
      await fs.promises.mkdir(path.dirname(apiDistFile), { recursive: true })
      await fs.promises.writeFile(apiDistFile, '// api dist')

      const fooDistFile = path.join(fooPkgPath, 'dist', 'index.js')
      const apiSrcFile = path.join(tmpDir, 'api', 'src', 'index.ts')

      const normalizedNm = importStatementPath(nmFile)
      const normalizedFooSrc = importStatementPath(srcFile)
      const normalizedApiDist = importStatementPath(apiDistFile)
      const normalizedFooDist = importStatementPath(fooDistFile)
      const normalizedApiSrc = importStatementPath(apiSrcFile)

      expect(ignoreFn(normalizedNm)).toBe(true)
      expect(ignoreFn(normalizedFooSrc)).toBe(true)
      expect(ignoreFn(normalizedApiDist)).toBe(true)

      expect(ignoreFn(normalizedFooDist)).toBe(false)
      expect(ignoreFn(normalizedApiSrc)).toBe(false)
    })
  })
})

function isPathWatched(
  watchedMap: Record<string, string[]>,
  targetPath: string,
) {
  const normalizedTarget = importStatementPath(targetPath)
  const dir = importStatementPath(path.dirname(targetPath))
  const base = path.basename(targetPath)

  for (const [dirKey, entries] of Object.entries(watchedMap)) {
    const normalizedDirKey = importStatementPath(dirKey)

    if (normalizedDirKey === normalizedTarget) {
      return true
    }

    if (normalizedDirKey === dir) {
      if (entries.includes(base)) {
        return true
      }
    }
  }

  return false
}

function waitForReady(watcher: FSWatcher) {
  return new Promise<void>((resolve, reject) => {
    watcher.once('ready', resolve)
    watcher.once('error', reject)
  })
}

/**
 * Resolves with the first event chokidar reports for a path ending in
 * `pathSuffix`. Events for any other path are ignored, because chokidar can
 * report unrelated events (e.g. an `addDir` for a directory created earlier in
 * the test run) before the one the test is waiting for.
 *
 * `trigger` is called straight away, and again every `retriggerMs` until the
 * event arrives. On a heavily loaded machine the file system event for a write
 * made right after `ready` can arrive late or not at all, and writing again
 * gives chokidar another chance to see the file. Rejects with a descriptive
 * error after `timeoutMs`, which is kept shorter than the test timeout so that
 * this error, not a generic test timeout, is what gets reported.
 */
function waitForFileEvent(
  watcher: FSWatcher,
  {
    pathSuffix,
    trigger,
    retriggerMs = 2_000,
    timeoutMs = 20_000,
  }: {
    pathSuffix: string
    trigger: () => Promise<void>
    retriggerMs?: number
    timeoutMs?: number
  },
) {
  return new Promise<{ eventName: string; filePath: string }>(
    (resolve, reject) => {
      const seenEvents: string[] = []
      const cleanup = () => {
        clearTimeout(timeout)
        clearInterval(retriggerInterval)
        watcher.off('all', onAll)
        watcher.off('error', onError)
      }

      const timeout = setTimeout(() => {
        cleanup()
        reject(
          new Error(
            `Timed out after ${timeoutMs}ms waiting for a chokidar event for ` +
              `a path ending in "${pathSuffix}". Events seen: ` +
              (seenEvents.length > 0 ? seenEvents.join(', ') : 'none'),
          ),
        )
      }, timeoutMs)

      const onAll = (eventName: string, filePath: string) => {
        // Normalize the reported path so this works across OSes
        const normalized = filePath.replace(/\\/g, '/')
        seenEvents.push(`${eventName} ${normalized}`)

        if (normalized.endsWith(pathSuffix)) {
          cleanup()
          resolve({ eventName, filePath })
        }
      }

      const onError = (error: unknown) => {
        cleanup()
        reject(error)
      }

      const runTrigger = () => {
        trigger().catch(onError)
      }

      watcher.on('all', onAll)
      watcher.on('error', onError)

      runTrigger()
      const retriggerInterval = setInterval(runTrigger, retriggerMs)
    },
  )
}

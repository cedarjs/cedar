import fs from 'node:fs'
import path from 'node:path'

/**
 * Copies a fixture project, for tests that need to add or change files in it.
 * Test files run at the same time and share the fixtures, so a change made
 * directly in a fixture can end up in another test.
 *
 * `.cedar` is left out. It only holds generated files, and other tests add and
 * remove files in it. A directory that's removed while it's being copied makes
 * `fs.cpSync()` throw, or crashes the whole test worker.
 */
export function copyFixture(fixturePath: string, destination: string) {
  const generatedDir = path.join(fixturePath, '.cedar')

  fs.cpSync(fixturePath, destination, {
    recursive: true,
    filter: (source) => source !== generatedDir,
  })
}

import fs from 'node:fs'
import path from 'node:path'

import { getPaths } from '@cedarjs/project-config'

/**
 * The stamp records the fingerprint the test database was last reset to. A
 * reset is skipped while the current fingerprint equals the stamp.
 */
function getStampPath() {
  return path.join(getPaths().generated.base, 'testDatabaseFingerprint')
}

export function readTestDatabaseStamp() {
  try {
    return fs.readFileSync(getStampPath(), 'utf-8').trim()
  } catch {
    return undefined
  }
}

/**
 * Failing to write the stamp only costs a reset on the next run, so it never
 * fails the current one.
 */
export function writeTestDatabaseStamp(fingerprint: string) {
  try {
    fs.mkdirSync(path.dirname(getStampPath()), { recursive: true })
    fs.writeFileSync(getStampPath(), fingerprint)
  } catch {
    // The next run resets the test database
  }
}

/**
 * Makes the next run (or watch mode rerun) reset the test database.
 */
export function removeTestDatabaseStamp() {
  fs.rmSync(getStampPath(), { force: true })
}

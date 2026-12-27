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

function getInUseMarkerPath() {
  return path.join(getPaths().generated.base, 'testDatabaseInUse')
}

/**
 * Records that a test file has opened the test database and may have written
 * rows to it. The marker stays until those rows are known to be gone, so a
 * file or run that ends before its cleanup leaves it behind.
 *
 * Failing to write it is not worth failing a test over.
 */
export function markTestDatabaseInUse() {
  try {
    fs.mkdirSync(path.dirname(getInUseMarkerPath()), { recursive: true })
    fs.writeFileSync(getInUseMarkerPath(), '')
  } catch {
    // The rows this file leaves behind are emptied by the next file that
    // imports the database before its tests run
  }
}

/**
 * Whether a test file opened the test database without its rows being
 * emptied afterwards.
 */
export function isTestDatabaseMarkedInUse() {
  return fs.existsSync(getInUseMarkerPath())
}

export function removeTestDatabaseInUseMarker() {
  fs.rmSync(getInUseMarkerPath(), { force: true })
}

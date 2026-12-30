import fs from 'node:fs'
import path from 'path'

import ansis from 'ansis'
import boxen from 'boxen'
import latestVersion from 'latest-version'
import { isGreaterThan, isValid } from 'verkit'

import { formatCedarCommand } from '@cedarjs/cli-helpers/packageManager/display'
import { getNodeRunnerArgs } from '@cedarjs/cli-helpers/packageManager/exec'
import { getConfig } from '@cedarjs/project-config'

import { spawnBackgroundProcess } from './background.js'
import { isLockSet, setLock, unsetLock } from './locking.js'

import { getPaths } from './index.js'

interface UpdateData {
  localVersion: string
  remoteVersions: Map<string, string>
  checkedAt: number
  shownAt: number
}

/**
 * @const The number of milliseconds between update checks (24 hours)
 */
const CHECK_PERIOD = 24 * 60 * 60_000

/**
 * The number of milliseconds between showing a user an update notification (24
 * hours)
 */
const SHOW_PERIOD = 24 * 60 * 60_000

/**
 * The default datetime for shownAt and checkedAt in milliseconds, corresponds
 * to 2000-01-01T00:00:00.000Z
 */
export const DEFAULT_DATETIME_MS = 946684800000

/** The identifier used for the lock within the check function */
export const CHECK_LOCK_IDENTIFIER = 'UPDATE_CHECK'

/** The identifier used for the lock when showing an update message */
export const SHOW_LOCK_IDENTIFIER = 'UPDATE_CHECK_SHOW'

/** The name of commands which should NOT execute the update checker */
export const EXCLUDED_COMMANDS = ['upgrade']

/**
 * Filepath of the file which persists update check data within the .cedar
 * directory
 */
let persistenceDirectory: string | undefined

function getPersistenceDirectory() {
  if (persistenceDirectory) {
    return persistenceDirectory
  }

  persistenceDirectory = path.join(getPaths().generated.base, 'updateCheck')

  return persistenceDirectory
}

/**
 * Reads the @cedarjs/core version from the project's package.json. Cedar
 * projects pin an exact version, so anything that isn't a plain
 * "1.2.3"-style semver version (ranges, `file:` tarballs, `workspace:*`,
 * etc.) returns undefined — there's nothing meaningful to compare against.
 */
function getLocalVersion(): string | undefined {
  let version: unknown

  try {
    const packageJson = JSON.parse(
      fs.readFileSync(path.join(getPaths().base, 'package.json'), 'utf-8'),
    )
    version = packageJson.devDependencies?.['@cedarjs/core']
  } catch {
    return undefined
  }

  if (typeof version === 'string' && isValid(version)) {
    return version
  }

  return undefined
}

/**
 * Performs an update check to detect if a newer version of Cedar is available
 * and records the result to a file within .cedar for persistence
 */
export async function check() {
  try {
    console.time('Update Check')

    const localVersion = getLocalVersion()

    if (!localVersion) {
      console.log(
        'Skipping update check: no pinned @cedarjs/core version found',
      )
      // Record the check so it isn't re-run on every command, and clear any
      // previously stored versions so a stale notification can't show
      updateUpdateDataFile({
        localVersion: '0.0.0',
        remoteVersions: new Map(),
        checkedAt: new Date().getTime(),
      })
      return
    }

    console.log(`Detected the current version of Cedar: '${localVersion}'`)

    const remoteVersions = new Map()
    for (const tag of getConfig().notifications.versionUpdates) {
      console.log(`Checking for new versions for npm tag: '${tag}'`)
      try {
        remoteVersions.set(
          tag,
          await latestVersion('@cedarjs/core', { version: tag }),
        )
      } catch (error) {
        // This error may result as the ability of the user to specify arbitrary tags within their config file
        console.error(`Couldn't find a version for tag: '${tag}'`)
        console.error(error)
      }
    }
    console.log(`Detected the latest versions of Cedar as:`)
    console.log(JSON.stringify([...remoteVersions.entries()], undefined, 2))

    // Save the latest update information
    console.log('Saving updated version information for future checks...')
    updateUpdateDataFile({
      localVersion,
      remoteVersions,
      checkedAt: new Date().getTime(),
    })
  } finally {
    unsetLock(CHECK_LOCK_IDENTIFIER)
    console.timeEnd('Update Check')
  }
}

/**
 * Determines if background checks are enabled. Checks are enabled within the
 * cedar.toml (or redwood.toml) notifications config.
 */
export function isEnabled() {
  return getConfig().notifications.versionUpdates.length > 0
}

/**
 * Determines if an update check is due based on if enough time has elapsed since the last check
 * @return `true` if an update check is overdue
 * @see {@link CHECK_PERIOD} for the time between notifications
 */
export function shouldCheck() {
  // We don't want to check if a different process is already checking
  if (isLockSet(CHECK_LOCK_IDENTIFIER)) {
    return false
  }

  const data = readUpdateDataFile()

  // The project's version can change (e.g. an upgrade) while the cached data
  // is still fresh, so force a new check whenever they disagree
  const localVersion = getLocalVersion()
  if (localVersion && localVersion !== data.localVersion) {
    return true
  }

  // Check if we haven't checked recently
  return data.checkedAt < new Date().getTime() - CHECK_PERIOD
}

/**
 * Determines if the user should see an update notification based on if a new version is available and enough time has elapsed since the last notification
 * @return `true` if the user should see an update notification
 * @see {@link SHOW_PERIOD} for the time between notifications
 */
export function shouldShow() {
  // We don't want to show if a different process is already about to
  if (isLockSet(SHOW_LOCK_IDENTIFIER)) {
    return false
  }

  // Only projects with a pinned version get update notifications. Comparing
  // against the current version (rather than the stored one) also means
  // cached data that predates a version change can't produce a notification
  // the project has already acted on.
  const localVersion = getLocalVersion()

  if (!localVersion) {
    return false
  }

  // Check there is a new version and we haven't shown the user recently
  const data = readUpdateDataFile()

  let newerVersion = false
  data.remoteVersions.forEach((version) => {
    newerVersion ||= isGreaterThan(version, localVersion)
  })
  return data.shownAt < new Date().getTime() - SHOW_PERIOD && newerVersion
}

/**
 * Prints the update notification message to the console and updates the stored shownAt property
 * @see {@link getUpdateMessage} for the definition of the string which is printed
 */
export function showUpdateMessage() {
  console.log(getUpdateMessage())
  updateUpdateDataFile({ shownAt: new Date().getTime() })
}

/**
 * Returns a nicely formatted string containing an update notification
 * @return A specifically formatted update notification message
 */
function getUpdateMessage() {
  const data = readUpdateDataFile()

  // Whatever tag the user is currently on or 'latest'
  const localTag = extractTagFromVersion(data.localVersion) || 'latest'

  let updateCount = 0
  let message = ` New updates to Cedar are available via \`${formatCedarCommand(['upgrade#REPLACEME#'])}\` `
  data.remoteVersions.forEach((version, tag) => {
    if (isGreaterThan(version, data.localVersion)) {
      updateCount += 1

      if (tag === localTag) {
        message += `\n\n ❖  ${ansis.underline.bold(tag)}:\n     v${
          data.localVersion
        } -> v${version} `
      } else {
        message += `\n\n ❖  ${tag}:\n     v${version} `
      }
    }
  })
  message +=
    '\n\n See release notes at: https://github.com/cedarjs/cedar/releases '
  message = message.replace('#REPLACEME#', updateCount > 1 ? ' -t [tag]' : '')

  return boxen(message, {
    padding: 0,
    margin: 1,
    title: `Cedar Update${updateCount > 1 ? 's ' : ' '}available 🎉`,
    borderColor: '#0b8379', // The RedwoodJS colour
    borderStyle: 'round',
  })
}

function isErrorWithCode(error: unknown, code: string) {
  return (
    !!error && error instanceof Object && 'code' in error && error.code === code
  )
}

/**
 * Reads update data from a file within .cedar
 * @return {UpdateData} The update data object containing the localVersion, remoteVersion, checkedAt and shownAt properties
 */
export function readUpdateDataFile(): UpdateData {
  try {
    if (!fs.existsSync(getPersistenceDirectory())) {
      fs.mkdirSync(getPersistenceDirectory(), { recursive: true })
    }
    const persistedData = JSON.parse(
      fs.readFileSync(
        path.join(getPersistenceDirectory(), 'data.json'),
        'utf-8',
      ),
    )
    // Reconstruct the map
    persistedData.remoteVersions = new Map(
      Object.entries(persistedData.remoteVersions),
    )
    return persistedData
  } catch (error) {
    // Return the default if there is no update file, or if it can't be parsed.
    // The background check writes the file while other commands can read it, so
    // it can be empty or cut off. The next check writes it again.
    if (isErrorWithCode(error, 'ENOENT') || error instanceof SyntaxError) {
      return {
        localVersion: '0.0.0',
        remoteVersions: new Map(),
        checkedAt: DEFAULT_DATETIME_MS,
        shownAt: DEFAULT_DATETIME_MS,
      }
    }

    throw error
  }
}

/**
 * Writes update data to a file within .cedar for persistence
 * @param {UpdateData} updateData The data to persist.
 */
function updateUpdateDataFile({
  localVersion,
  remoteVersions,
  checkedAt,
  shownAt,
}: Partial<UpdateData> = {}) {
  const existingData = readUpdateDataFile()

  const updatedData: UpdateData = {
    localVersion: localVersion ?? existingData.localVersion,
    remoteVersions: remoteVersions ?? existingData.remoteVersions,
    checkedAt: checkedAt ?? existingData.checkedAt,
    shownAt: shownAt ?? existingData.shownAt,
  }

  // Need to convert the map to an object for JSON stringify
  const dataToWrite = {
    ...updatedData,
    remoteVersions: Object.fromEntries(updatedData.remoteVersions),
  }

  fs.writeFileSync(
    path.join(getPersistenceDirectory(), 'data.json'),
    JSON.stringify(dataToWrite, null, 2),
  )
}

function extractTagFromVersion(version: string) {
  const tagIndex = version.indexOf('-')
  if (tagIndex === -1) {
    return ''
  }
  const tag = version.substring(tagIndex + 1).trim()
  return tag.includes('.') ? tag.split('.')[0] : tag
}

/**
 * Yargs middleware which will automatically check and show update messages.
 * @param argv arguments
 */
export function updateCheckMiddleware(argv: { _: (string | number)[] }) {
  if (EXCLUDED_COMMANDS.includes(argv._[0] as string)) {
    return
  }

  // Always prefer refreshing cached version data first. This avoids showing a
  // notification based on stale local/remote versions in the same run.
  if (shouldCheck()) {
    setLock(CHECK_LOCK_IDENTIFIER)
    const [bgCmd, bgCmdArgs] = getNodeRunnerArgs(
      path.join(import.meta.dirname, 'updateCheckExecute.js'),
    )
    spawnBackgroundProcess('updateCheck', bgCmd, bgCmdArgs)
  } else if (shouldShow()) {
    setLock(SHOW_LOCK_IDENTIFIER)
    process.on('exit', () => {
      showUpdateMessage()
      unsetLock(SHOW_LOCK_IDENTIFIER)
    })
  }
}

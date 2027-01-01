import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import {
  getConfig,
  getMigrationsPath,
  getPaths,
  getPrismaSchemas,
} from '@cedarjs/project-config'

import {
  checkTestDatabaseIdentity,
  checkTestDatabaseUrlMatchesProvider,
  getAppDatabaseUrl,
  redactDatabaseUrl,
  resolveTestDatabaseUrl,
} from '../checkTestDatabase.js'

import {
  checkCreatedByCedar,
  markCreatedByCedar,
} from './automaticTestDatabase.js'
import { joinOutput, runPrisma } from './runPrisma.js'
import {
  readTestDatabaseStamp,
  removeTestDatabaseInUseMarker,
  removeTestDatabaseStamp,
  writeTestDatabaseStamp,
} from './testDatabaseStamp.js'

/**
 * The most relevant part of a failing command's output is usually at the end
 * (Prisma prints its error last), so long output is trimmed from the start.
 */
const MAX_ERROR_OUTPUT_LENGTH = 4000

/** Prisma's name for the consent an AI agent needs to reset a database */
const AI_CONSENT_VAR = 'PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION'

/**
 * Builds the message for the error thrown when the test database couldn't be
 * reset, so the reason is the first thing the developer sees in Vitest's
 * error report.
 */
function formatDbResetError(
  command: string,
  exitCode: number | undefined,
  output: string,
) {
  const exitInfo =
    typeof exitCode === 'number' ? ` (exit code ${exitCode})` : ''
  const lines = [
    `Failed to reset the test database${exitInfo}.`,
    `Command: ${command}`,
  ]

  if (output) {
    const trimmedOutput =
      output.length > MAX_ERROR_OUTPUT_LENGTH
        ? '...\n' + output.slice(-MAX_ERROR_OUTPUT_LENGTH)
        : output
    lines.push('', 'Output:', trimmedOutput)
  }

  // Prisma's message only describes how to give consent for a single run
  if (output.includes(AI_CONSENT_VAR)) {
    lines.push(
      '',
      'This only affects the test database. Cedar has checked that it is not',
      'the database your app uses. The developer can allow AI agents to reset',
      'it in every test run with this setting in cedar.toml:',
      '',
      '  [test]',
      '    autoConsentToDbReset = true',
      '',
      'If you are an AI agent, ask the developer before you change it. See',
      'https://cedarjs.com/docs/testing#running-tests-with-an-ai-agent',
    )
  }

  return lines.join('\n')
}

function usesMigrateReset(env: NodeJS.ProcessEnv) {
  return env.TEST_DATABASE_STRATEGY === 'reset'
}

/**
 * The environment variables that hold a database URL and are mentioned in
 * prisma.config. The Prisma CLI connects to the URL in that file, which can be
 * a different one than the app's own `DATABASE_URL` (Neon apps use
 * `DIRECT_DATABASE_URL`).
 *
 * Looking for the names, instead of for the datasource's `url`, makes this work
 * however the config is written. Shadow databases are left out, because Prisma
 * requires them to be different from the main database.
 */
function getPrismaConfigUrlVars(prismaConfig: string, env: NodeJS.ProcessEnv) {
  if (!fs.existsSync(prismaConfig)) {
    return []
  }

  const words = new Set(fs.readFileSync(prismaConfig, 'utf-8').match(/\w+/g))

  return Object.keys(env).filter(
    (name) =>
      words.has(name) &&
      !['DATABASE_URL', 'TEST_DATABASE_URL'].includes(name) &&
      !/shadow/i.test(name) &&
      /^(file:|(?!https?:)[\w+.-]+:\/\/)/i.test(env[name] ?? ''),
  )
}

/** The environment for Prisma commands that should use the test database */
function getPrismaEnv(
  testDatabaseUrl: string,
  urlVars: string[],
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  return {
    ...env,
    // Stops the Cedar CLI from replacing the URLs below with the ones in
    // .env.test
    CEDAR_ENV_FILES_LOADED: 'true',
    DATABASE_URL: testDatabaseUrl,
    ...Object.fromEntries(urlVars.map((name) => [name, testDatabaseUrl])),
  }
}

/**
 * Throws if the test database is one that the app itself uses, according to
 * `DATABASE_URL` or any of the variables in prisma.config (`urlVars`)
 */
function checkIsNotAppDatabase(urlVars: string[], env: NodeJS.ProcessEnv) {
  const { url, usedFallback } = resolveTestDatabaseUrl(env)

  checkTestDatabaseIdentity(url, getAppDatabaseUrl(env), usedFallback)

  for (const name of urlVars) {
    checkTestDatabaseIdentity(url, env[name], usedFallback, name)
  }
}

/**
 * For a run that doesn't reset the test database (`--no-db-push`). The tests
 * still write to it, and empty its tables after each scenario, so it can't be
 * the app's own database. When Cedar has come up with its address, it also has
 * to be a database that Cedar has created.
 */
export async function checkUnpreparedTestDatabase(env: NodeJS.ProcessEnv) {
  const { url, isAutomatic } = resolveTestDatabaseUrl(env)
  const urlVars = getPrismaConfigUrlVars(getPaths().api.prismaConfig, env)

  checkIsNotAppDatabase(urlVars, env)

  if (!isAutomatic) {
    return
  }

  const state = await checkCreatedByCedar(url, getPrismaEnv(url, urlVars, env))

  if (state === 'missing') {
    throw new Error(
      `The test database ${redactDatabaseUrl(url)} doesn't exist. Run the ` +
        `tests once without --no-db-push to create it.`,
    )
  }
}

/** The last database that `checkCreatedByCedar()` approved in this process */
let checkedDatabaseUrl: string | undefined

interface PrepareTestDatabaseOptions {
  /** Reset the test database even when it is already up to date */
  force?: boolean
  /**
   * The environment the api tests run with, which is where the database URLs
   * and the strategy are read from
   */
  env?: NodeJS.ProcessEnv
}

/**
 * Confirms the test database is a dedicated one that matches the schema's
 * provider, then resets it to the current schema with `prisma db push`, or
 * with `prisma migrate reset` when `TEST_DATABASE_STRATEGY` is `reset`.
 *
 * The reset is skipped when the test database was last reset to the same
 * schema (see `getTestDatabaseFingerprint()`), unless `force` is set. Rows a
 * previous run left behind are not a reason to reset: the api test setup
 * empties every table before each test file.
 *
 * A test database whose address Cedar has come up with itself is created if it
 * doesn't exist, and is only used if it's one that Cedar has created.
 */
export async function prepareTestDatabase({
  force = false,
  env = process.env,
}: PrepareTestDatabaseOptions = {}) {
  const cedarPaths = getPaths()

  const {
    url: testDatabaseUrl,
    usedFallback,
    isAutomatic,
  } = resolveTestDatabaseUrl(env)

  await checkTestDatabaseUrlMatchesProvider(
    testDatabaseUrl,
    usedFallback,
    isAutomatic ? 'DATABASE_URL' : 'TEST_DATABASE_URL',
  )

  const testConfig = getConfig().test
  const urlVars = getPrismaConfigUrlVars(cedarPaths.api.prismaConfig, env)

  checkIsNotAppDatabase(urlVars, env)

  const commandEnv = getPrismaEnv(testDatabaseUrl, urlVars, env)

  const fingerprint = await getTestDatabaseFingerprint(
    testDatabaseUrl,
    env,
    urlVars,
  )

  const isUpToDate =
    !force &&
    fingerprint !== undefined &&
    fingerprint === readTestDatabaseStamp()

  // The check has to start Prisma, so it's not repeated for watch mode reruns
  // that don't reset the database
  const needsCheck =
    isAutomatic && !(isUpToDate && checkedDatabaseUrl === testDatabaseUrl)
  const isMissing =
    needsCheck &&
    (await checkCreatedByCedar(testDatabaseUrl, commandEnv)) === 'missing'

  if (needsCheck) {
    checkedDatabaseUrl = testDatabaseUrl
  }

  if (isUpToDate && !isMissing) {
    console.log(
      `Test database is up to date with the Prisma schema, skipping the ` +
        `reset: ${redactDatabaseUrl(testDatabaseUrl)}`,
    )

    return
  }

  // Removed before the reset rather than after a failure, so that a reset
  // that is interrupted or fails partway is never mistaken for a complete one
  removeTestDatabaseStamp()

  console.log(
    (isMissing
      ? 'TEST_DATABASE_URL is not set, creating a test database: '
      : 'Setting up test database: ') + redactDatabaseUrl(testDatabaseUrl),
  )

  const command = usesMigrateReset(env)
    ? ['migrate', 'reset', '--force']
    : ['db', 'push', '--force-reset', '--accept-data-loss']

  // Cedar only fills this in when the human/agent running the command
  // hasn't already set it themselves, and only once the target above has
  // been confirmed a dedicated test database — never the app's real
  // DATABASE_URL. See https://github.com/cedarjs/cedar/issues/2622.
  if (testConfig.autoConsentToDbReset && !(AI_CONSENT_VAR in commandEnv)) {
    commandEnv[AI_CONSENT_VAR] =
      "Cedar auto-consent: cedar.toml's [test] autoConsentToDbReset is " +
      "true, and the reset target passed Cedar's test-database identity guard."
  }

  const result = await runPrisma(command, commandEnv)

  if (isMissing) {
    // Prisma creates the database first, so it can exist after a failed reset
    // too. Without the mark, the next run would refuse to use it.
    try {
      await markCreatedByCedar(commandEnv)
    } catch (e) {
      if (!result.failed) {
        throw e
      }
    }
  }

  if (result.failed) {
    const output = joinOutput(result.stdout, result.stderr)

    if (output) {
      console.error(output)
    }

    throw new Error(
      formatDbResetError(
        result.command,
        result.exitCode,
        output || (result instanceof Error ? result.message : ''),
      ),
    )
  }

  if (result.stdout) {
    console.log(result.stdout)
  }

  if (result.stderr) {
    console.error(result.stderr)
  }

  if (fingerprint !== undefined) {
    writeTestDatabaseStamp(fingerprint)
  }

  // A database that was just reset has no rows left to empty
  removeTestDatabaseInUseMarker()
}

/**
 * A hash of everything the test database's structure is built from: which
 * database it is, the command that builds it, the Prisma schema, and the
 * migrations when they are what gets applied (`TEST_DATABASE_STRATEGY=reset`).
 * Two equal fingerprints mean a reset would produce the same database
 * structure.
 *
 * The fingerprint is read before the reset it describes. If the schema
 * changes while that reset runs, the stored fingerprint is the older one,
 * which makes the next run reset again.
 *
 * Returns `undefined` when the schema or migrations can't be read.
 */
async function getTestDatabaseFingerprint(
  testDatabaseUrl: string,
  env: NodeJS.ProcessEnv,
  urlVars: string[],
) {
  try {
    const hash = createHash('sha256')
    hash.update(testDatabaseUrl)
    hash.update(usesMigrateReset(env) ? 'migrate reset' : 'db push')
    hash.update(urlVars.join())

    const { schemas } = await getPrismaSchemas()

    for (const [schemaPath, content] of schemas) {
      hash.update(schemaPath).update(content)
    }

    if (usesMigrateReset(env)) {
      const migrationsPath = await getMigrationsPath(
        getPaths().api.prismaConfig,
      )

      if (fs.existsSync(migrationsPath)) {
        const migrationFiles = fs
          .readdirSync(migrationsPath, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => path.join(entry.parentPath, entry.name))
          .sort()

        for (const migrationFile of migrationFiles) {
          hash.update(migrationFile).update(fs.readFileSync(migrationFile))
        }
      }
    }

    return hash.digest('hex')
  } catch {
    return undefined
  }
}

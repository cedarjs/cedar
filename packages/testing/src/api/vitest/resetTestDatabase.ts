import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import execa from 'execa'

import {
  getConfig,
  getMigrationsPath,
  getPaths,
  getPrismaSchemas,
} from '@cedarjs/project-config'
import {
  findLocalBin,
  getPackageManager,
} from '@cedarjs/project-config/packageManager'

import {
  checkTestDatabaseIdentity,
  checkTestDatabaseUrlMatchesProvider,
  redactDatabaseUrl,
  resolveTestDatabaseUrl,
} from '../checkTestDatabase.js'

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

function joinOutput(stdout: string | undefined, stderr: string | undefined) {
  return [stdout, stderr]
    .map((stream) => stream?.trim())
    .filter((stream): stream is string => Boolean(stream))
    .join('\n')
}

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
 */
export async function prepareTestDatabase({
  force = false,
  env = process.env,
}: PrepareTestDatabaseOptions = {}) {
  const cedarPaths = getPaths()

  // The app's real DATABASE_URL. `cedar test` (testHandler.ts) overwrites
  // DATABASE_URL with the test database's URL for the Vitest process it
  // starts, so it forwards the original value separately as
  // CEDAR_APP_DATABASE_URL — always, even as '' when there wasn't one — so
  // its presence marks "this ran through `cedar test`" and its value can be
  // trusted exclusively. Without that distinction, a run through `cedar
  // test` with no DATABASE_URL of its own would fall back here to the
  // already-overwritten DATABASE_URL (i.e. the test database itself), which
  // would then look identical to itself and trip the same-database check
  // below. A run that bypasses `cedar test` entirely (e.g. `vitest` invoked
  // directly) never sets CEDAR_APP_DATABASE_URL, and its DATABASE_URL is the
  // untouched real value, so that is safe to use.
  const mainDatabaseUrl =
    'CEDAR_APP_DATABASE_URL' in env
      ? env.CEDAR_APP_DATABASE_URL
      : env.DATABASE_URL

  const { url: testDatabaseUrl, usedFallback } = resolveTestDatabaseUrl(env)

  await checkTestDatabaseUrlMatchesProvider(testDatabaseUrl, usedFallback)

  const testConfig = getConfig().test
  checkTestDatabaseIdentity(testDatabaseUrl, mainDatabaseUrl, usedFallback)

  const urlVars = getPrismaConfigUrlVars(cedarPaths.api.prismaConfig, env)

  for (const name of urlVars) {
    checkTestDatabaseIdentity(testDatabaseUrl, env[name], usedFallback, name)
  }

  const fingerprint = await getTestDatabaseFingerprint(
    testDatabaseUrl,
    env,
    urlVars,
  )

  if (
    !force &&
    fingerprint !== undefined &&
    fingerprint === readTestDatabaseStamp()
  ) {
    console.log(
      `Test database is up to date with the Prisma schema, skipping the ` +
        `reset: ${redactDatabaseUrl(testDatabaseUrl)}`,
    )

    return
  }

  // Removed before the reset rather than after a failure, so that a reset
  // that is interrupted or fails partway is never mistaken for a complete one
  removeTestDatabaseStamp()

  console.log(`Setting up test database: ${redactDatabaseUrl(testDatabaseUrl)}`)

  const command = usesMigrateReset(env)
    ? ['prisma', 'migrate', 'reset', '--force']
    : ['prisma', 'db', 'push', '--force-reset', '--accept-data-loss']

  const pm = getPackageManager()
  // This kind of logic should not live here. We have it in cli-helpers, but
  // it also doesn't make sense to have the testing package depend on
  // cli-helpers I don't think. So I duplicate the logic here.
  // see `runTransitiveBinSync` in packages/cli-helpers/src/packageManager/exec.ts
  const localCedarBin =
    pm === 'pnpm' ? undefined : findLocalBin('cedar', cedarPaths.api.base)
  const [file, args] = localCedarBin
    ? [localCedarBin, command]
    : [pm === 'pnpm' ? pm : 'npx', ['cedar', ...command]]

  const commandEnv: NodeJS.ProcessEnv = {
    ...env,
    // Stops the Cedar CLI from replacing the URLs below with the ones in
    // .env.test
    CEDAR_ENV_FILES_LOADED: 'true',
    DATABASE_URL: testDatabaseUrl,
    ...Object.fromEntries(urlVars.map((name) => [name, testDatabaseUrl])),
  }
  // Cedar only fills this in when the human/agent running the command
  // hasn't already set it themselves, and only once the target above has
  // been confirmed a dedicated test database — never the app's real
  // DATABASE_URL. See https://github.com/cedarjs/cedar/issues/2622.
  if (testConfig.autoConsentToDbReset && !(AI_CONSENT_VAR in commandEnv)) {
    commandEnv[AI_CONSENT_VAR] =
      "Cedar auto-consent: cedar.toml's [test] autoConsentToDbReset is " +
      "true, and the reset target passed Cedar's test-database identity guard."
  }

  // Output is captured rather than inherited so that, on failure, it can be
  // included in the thrown error's message, which is what Vitest reports.
  const result = await execa(file, args, {
    cwd: cedarPaths.api.base,
    env: commandEnv,
    reject: false,
  })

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

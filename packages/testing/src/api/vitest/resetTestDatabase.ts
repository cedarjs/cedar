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
import { getPrismaDatasourceUrlEnvVar } from '@cedarjs/project-config/prismaDatasourceUrl'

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

  return lines.join('\n')
}

function usesMigrateReset(env: NodeJS.ProcessEnv) {
  return env.TEST_DATABASE_STRATEGY === 'reset'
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

  checkTestDatabaseIdentity(testDatabaseUrl, mainDatabaseUrl, usedFallback)

  // Neon uses a separate direct connection for Prisma CLI commands. Check
  // both app addresses even on a cache hit, before tests can empty tables.
  const datasourceVar = getPrismaDatasourceUrlEnvVar(
    cedarPaths.api.prismaConfig,
  )
  if (!datasourceVar) {
    throw new Error(
      'Cannot determine the test database reset target. Use a declarative Prisma ' +
        "config with datasource.url set to env('DATABASE_URL') or a direct " +
        'reference such as process.env.DIRECT_DATABASE_URL. Custom setup ' +
        'code must isolate the test database from the app database.',
    )
  }
  if (
    datasourceVar !== 'DATABASE_URL' &&
    datasourceVar !== 'TEST_DATABASE_URL'
  ) {
    checkTestDatabaseIdentity(
      testDatabaseUrl,
      env[datasourceVar],
      usedFallback,
      datasourceVar,
    )
  }

  await checkTestDatabaseUrlMatchesProvider(testDatabaseUrl, usedFallback)

  const testConfig = getConfig().test
  const fingerprint = await getTestDatabaseFingerprint(
    testDatabaseUrl,
    datasourceVar,
    env,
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

  // `cedar prisma` injects the application's --config. Run Prisma with
  // the test config so it checks the resolved URL in the reset process.
  const command = usesMigrateReset(env)
    ? ['migrate', 'reset', '--force']
    : ['db', 'push', '--force-reset', '--accept-data-loss']
  command.push(
    '--config',
    path.join(import.meta.dirname, 'testDatabaseConfig.js'),
  )
  const pm = getPackageManager()
  // Match runTransitiveBinSync in cli-helpers without depending on the CLI.
  const localPrisma =
    pm === 'pnpm' ? undefined : findLocalBin('prisma', cedarPaths.base)
  const [file, args] = localPrisma
    ? [localPrisma, command]
    : pm === 'pnpm'
      ? ['pnpm', ['exec', 'prisma', ...command]]
      : ['npx', ['prisma', ...command]]

  const commandEnv: NodeJS.ProcessEnv = {
    ...env,
    DATABASE_URL: testDatabaseUrl,
    [datasourceVar]: testDatabaseUrl,
    CEDAR_TEST_PRISMA_CONFIG: cedarPaths.api.prismaConfig,
  }
  // Cedar only fills this in when the human/agent running the command
  // hasn't already set it themselves, and only once the target above has
  // been confirmed a dedicated test database — never the app's real
  // DATABASE_URL. See https://github.com/cedarjs/cedar/issues/2622.
  if (
    testConfig.autoConsentToDbReset &&
    !('PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION' in commandEnv)
  ) {
    commandEnv.PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION =
      "Cedar auto-consent: cedar.toml's [test] autoConsentToDbReset is " +
      "true, and the reset target passed Cedar's test-database identity guard."
  }

  // Output is captured rather than inherited so that, on failure, it can be
  // included in the thrown error's message, which is what Vitest reports.
  const result = await execa(file, args, {
    cwd: cedarPaths.base,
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
  datasourceVar: string,
  env: NodeJS.ProcessEnv,
) {
  try {
    const hash = createHash('sha256')
    // Only reuse a stamp for a reset that verified the resolved datasource.
    hash.update('verified datasource:').update(datasourceVar).update('\0')
    hash.update(testDatabaseUrl)
    hash.update(usesMigrateReset(env) ? 'migrate reset' : 'db push')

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

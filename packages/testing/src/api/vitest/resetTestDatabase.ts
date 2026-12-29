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

// Prisma CLI uses the datasource URL in prisma.config, which can differ
// from the app's pooled DATABASE_URL (e.g. Neon's DIRECT_DATABASE_URL).
async function getDatasourceUrlEnvVar(prismaConfig: string) {
  if (!fs.existsSync(prismaConfig)) {
    return 'DATABASE_URL'
  }

  const contents = await fs.promises.readFile(prismaConfig, 'utf-8')
  // Skip comments and keep template substitutions out of the object match.
  const source = contents.replace(
    /'[^'\n]*'|"[^"\n]*"|`[^`]*`|\/\*[\s\S]*?\*\/|\/\/.*/g,
    (match) => {
      if (match.startsWith('/')) {
        return ' '
      }

      return match.startsWith('`') ? '``' : match
    },
  )
  const config =
    source.match(
      /(?:module\.exports\s*=|export\s+default)\s*defineConfig\s*\(\s*\{[\s\S]*/,
    )?.[0] ?? source
  const datasource = config.match(
    /(?:^|[{,])\s*(?:['"]?datasource['"]?\s*:\s*(?:\{([^{}]*)\}|([\w$]+)\s*[,}])|(datasource)\s*[,}])/,
  )
  const reference = datasource?.[2] ?? datasource?.[3]
  const objects = source.matchAll(/\bconst\s+([\w$]+)\s*=\s*\{([^{}]*)\}/g)
  const body =
    datasource?.[1] ?? [...objects].find((match) => match[1] === reference)?.[2]
  const url = body?.match(/(?:^|,)\s*['"]?url['"]?\s*:\s*([^,]+)/)?.[1].trim()
  const name = url?.match(
    /^(?:process\.env\.(\w+)|env\(\s*['"](\w+)['"]\s*\))!?(?:\s*\?\?\s*(?:''|""))?$/,
  )

  return name?.[1] ?? name?.[2] ?? 'DATABASE_URL'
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

  const datasourceVar = await getDatasourceUrlEnvVar(
    cedarPaths.api.prismaConfig,
  )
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

  const fingerprint = await getTestDatabaseFingerprint(
    testDatabaseUrl,
    env,
    datasourceVar,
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
    // Keep the CLI from overriding the checked URLs with .env.test.
    CEDAR_ENV_FILES_LOADED: 'true',
    DATABASE_URL: testDatabaseUrl,
    [datasourceVar]: testDatabaseUrl,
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
  datasourceVar: string,
) {
  try {
    const hash = createHash('sha256')
    hash.update(testDatabaseUrl)
    hash.update(usesMigrateReset(env) ? 'migrate reset' : 'db push')
    if (datasourceVar !== 'DATABASE_URL') {
      hash.update(`datasource:${datasourceVar}`)
    }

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

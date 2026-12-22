import { runBin } from '@cedarjs/cli-helpers/packageManager/exec'
import { recordTelemetryAttributes } from '@cedarjs/cli-helpers/telemetry'
import { ensurePosixPath } from '@cedarjs/project-config'
import { errorTelemetry, timedTelemetry } from '@cedarjs/telemetry'

import { getPaths } from '../../lib/index.js'
import * as project from '../../lib/project.js'

import { warnIfNonStandardDatasourceUrl } from './datasourceWarning.js'
import { assertSingleViteVersion } from './viteVersionCheck.js'

type TestEsmHandlerArgs = Record<string, unknown> & {
  filter?: string[]
  dbPush?: boolean
  force?: boolean
}

function hasStringMessage(value: unknown): value is { message: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'message' in value &&
    value.message === 'string'
  )
}

function getExitCode(value: unknown) {
  if (
    !value ||
    typeof value !== 'object' ||
    !('exitCode' in value) ||
    typeof value.exitCode !== 'number'
  ) {
    return undefined
  }

  return value.exitCode
}

export const handler = async ({
  filter: filterParams = [],
  dbPush,
  force = false,
  ...others
}: TestEsmHandlerArgs) => {
  recordTelemetryAttributes({
    command: 'test',
    dbPush: dbPush !== false,
  })

  let watch = true
  const rwjsPaths = getPaths()

  const forwardVitestFlags = Object.keys(others).flatMap((flagName) => {
    if (['db-push', 'force', 'loadEnvFiles', '$0', '_'].includes(flagName)) {
      // filter out flags meant for the rw test command only
      return []
    }

    // and forward on the other flags
    const flag = flagName.length > 1 ? `--${flagName}` : `-${flagName}`
    const flagValue = others[flagName]

    if (flagName === 'watch') {
      watch = flagValue === true
    } else if (flagName === 'run' && flagValue) {
      watch = false
    }

    if (Array.isArray(flagValue)) {
      // vitest does not collapse flags e.g. --coverageReporters=html --coverageReporters=text
      // so we pass it on. Yargs collapses these flags into an array of values
      return flagValue.flatMap((val) => [flag, val])
    }

    return [flag, flagValue]
  })

  // Only the side params
  const sides = filterParams.filter((filterString) =>
    project.workspaces().includes(filterString),
  )

  // All the other params, apart from sides
  const vitestFilterArgs = [
    ...filterParams.filter(
      (filterString) => !project.workspaces().includes(filterString),
    ),
  ]

  const vitestArgs = [
    ...vitestFilterArgs,
    ...forwardVitestFlags,
    '--passWithNoTests',
  ].filter((flagOrValue) => flagOrValue !== null) // Filter out nulls, not booleans because user may have passed a --something false flag

  if (process.env.CI) {
    // Force run mode in CI
    vitestArgs.push('--run')
  }

  // When a custom --config is provided the config manages its own project
  // setup, so adding --project flags would fail with "No projects matched".
  if (!others['config']) {
    // Sides named on the command line filter the run. With none named we
    // pass no --project flag at all, so every project in the root config
    // runs — including `packages/*` workspaces, which aren't sides and so
    // could never be named here.
    sides.forEach((side) => vitestArgs.push('--project', side))

    if (!sides.length) {
      // The database handling below keys off `sides`, and an unfiltered run
      // covers every side
      project.workspaces().forEach((side: string) => sides.push(side))
    }
  }

  try {
    const cacheDirDb = `file:${ensurePosixPath(
      rwjsPaths.generated.base,
    )}/test.db`
    // Captured before it's overwritten below, so CedarApiVitestEnv can tell
    // the test database apart from the app's real one.
    const mainDatabaseUrl = process.env.DATABASE_URL
    const DATABASE_URL = process.env.TEST_DATABASE_URL || cacheDirDb

    // `--db-push` has three states. Left out, the api project resets the
    // test database only when the Prisma schema changed since the last
    // reset. `--db-push` always resets it, and `--no-db-push` never does.
    // Only the api project reads these variables, so they're set whichever
    // sides run. That covers a custom --config, where the sides aren't known
    // here. An explicit flag wins over the opposite variable inherited from
    // the shell or a `.env` file. It's set to '0' rather than deleted,
    // because the api project loads `.env` itself and would bring a deleted
    // variable back.
    if (dbPush === false) {
      process.env.CEDAR_SKIP_DB_PUSH = '1'
      process.env.CEDAR_FORCE_DB_PUSH = '0'
    } else if (dbPush === true) {
      process.env.CEDAR_FORCE_DB_PUSH = '1'
      process.env.CEDAR_SKIP_DB_PUSH = '0'
    }

    if (sides.includes('api')) {
      await warnIfNonStandardDatasourceUrl({ force })
    }

    if (sides.includes('web')) {
      assertSingleViteVersion()
    }

    // TODO: Run vitest programmatically. See https://vitest.dev/advanced/api/
    const runCommand = async () => {
      await runBin('vitest', vitestArgs, {
        cwd: rwjsPaths.base,
        stdio: 'inherit',
        env: {
          ...process.env,
          DATABASE_URL,
          // Always set, even to '', so CedarApiVitestEnv can tell "there's
          // no real DATABASE_URL to compare against" apart from "this isn't
          // running through `cedar test` at all" (e.g. a direct `vitest`
          // invocation, whose own DATABASE_URL hasn't been touched yet).
          CEDAR_APP_DATABASE_URL: mainDatabaseUrl ?? '',
        },
      })
    }

    if (watch) {
      await runCommand()
    } else {
      await timedTelemetry(process.argv, { type: 'test' }, async () => {
        await runCommand()
      })
    }
  } catch (error: unknown) {
    // Errors already shown from execa inherited stderr
    const message = hasStringMessage(error)
      ? error.message
      : 'Test command failed'
    errorTelemetry(process.argv, message)
    process.exit(getExitCode(error) ?? 1)
  }
}

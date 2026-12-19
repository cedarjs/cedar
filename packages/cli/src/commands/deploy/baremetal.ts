import { terminalLink } from 'termi-link'
import type { Argv } from 'yargs'

import { recordTelemetryAttributes } from '@cedarjs/cli-helpers/telemetry'
import { getPackageManager } from '@cedarjs/project-config/packageManager'

export const command = 'baremetal [environment]'
export const description = 'Deploy to baremetal server(s)'

export const builder = (yargs: Argv) => {
  // TODO: Allow option to pass --sides and only deploy select sides instead of
  // always deploying all sides
  return yargs
    .positional('environment', {
      describe: 'The environment to deploy to',
      type: 'string',
    })
    .option('first-run', {
      describe:
        'Set this flag the first time you deploy: starts server processes from ' +
        'scratch',
      default: false,
      type: 'boolean',
    })
    .option('df', {
      describe: 'Check available disk space',
      default: true,
      type: 'boolean',
    })
    .option('update', {
      describe: 'Update code to latest revision',
      default: true,
      type: 'boolean',
    })
    .option('install', {
      describe: `Run \`${getPackageManager()} install\``,
      default: true,
      type: 'boolean',
    })
    .option('migrate', {
      describe: 'Run database migration tasks',
      default: true,
      type: 'boolean',
    })
    .option('build', {
      describe: 'Run build process for the deployed `sides`',
      default: true,
      type: 'boolean',
    })
    .option('restart', {
      describe: 'Restart server processes',
      default: true,
      type: 'boolean',
    })
    .option('cleanup', {
      describe: 'Remove old deploy directories',
      default: true,
      type: 'boolean',
    })
    .option('keep-assets', {
      describe:
        "Hardlink previous releases' hashed web assets into the new release so " +
        'open browser tabs keep working after the deploy',
      default: true,
      type: 'boolean',
    })
    .option('releaseDir', {
      describe:
        'Directory to create for the latest release, defaults to timestamp',
      default: new Date()
        .toISOString()
        .replace(/[:\-TZ]/g, '')
        .replace(/\.\d+$/, ''),
      type: 'string',
    })
    .option('branch', {
      describe: 'The branch to deploy',
      type: 'string',
    })
    .option('maintenance', {
      describe: 'Add/remove the maintenance page',
      choices: ['up', 'down'],
      help:
        'Put up a maintenance page by replacing the content of ' +
        'web/dist/index.html with the content of web/src/maintenance.html',
    })
    .option('rollback', {
      describe: 'Add/remove the maintenance page',
      help: 'Rollback [count] number of releases',
    })
    .option('verbose', {
      describe: 'Verbose mode, for debugging purposes',
      default: false,
      type: 'boolean',
    })
    .option('git-check', {
      describe:
        'Check that HEAD has no commits missing from the deploy branch before deploying',
      default: true,
      type: 'boolean',
    })
    .option('yes', {
      alias: 'y',
      describe:
        'Deploy despite commits missing from the deploy branch, without prompting',
      default: false,
      type: 'boolean',
    })
    .epilogue(
      `Also see the ${terminalLink(
        'Cedar Baremetal Deploy Reference',
        'https://cedarjs.com/docs/cli-commands#deploy',
      )}\n`,
    )
}

interface BaremetalArgs {
  firstRun: boolean
  df: boolean
  update: boolean
  install: boolean
  migrate: boolean
  build: boolean
  restart: boolean
  cleanup: boolean
  keepAssets: boolean
  environment?: string
  maintenance?: string
  rollback?: unknown
  verbose: boolean
  gitCheck: boolean
  yes: boolean
  releaseDir: string
  branch?: string
}

export async function handler(yargs: BaremetalArgs) {
  recordTelemetryAttributes({
    command: 'deploy baremetal',
    firstRun: yargs.firstRun,
    df: yargs.df,
    update: yargs.update,
    install: yargs.install,
    migrate: yargs.migrate,
    build: yargs.build,
    restart: yargs.restart,
    cleanup: yargs.cleanup,
    keepAssets: yargs.keepAssets,
    maintenance: yargs.maintenance,
    // `--rollback` has no declared type, so yargs passes on whatever it
    // parsed from the command line
    rollback:
      typeof yargs.rollback === 'number' ||
      typeof yargs.rollback === 'string' ||
      typeof yargs.rollback === 'boolean'
        ? yargs.rollback
        : undefined,
    verbose: yargs.verbose,
    gitCheck: yargs.gitCheck,
    yes: yargs.yes,
  })

  const { handler: baremetalHandler } =
    await import('./baremetal/baremetalHandler.js')

  return baremetalHandler(yargs)
}

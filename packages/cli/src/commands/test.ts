import { terminalLink } from 'termi-link'
import type { Argv } from 'yargs'

import { colors as c } from '@cedarjs/cli-helpers/colors'

import { workspaces } from '../lib/project.js'

export const command = 'test [filter..]'
export const description = 'Run Vitest tests. Defaults to watch mode'
export const builder = (yargs: Argv) => {
  const cliDocsLink = terminalLink(
    'CedarJS CLI Reference',
    'https://cedarjs.com/docs/cli-commands#test',
  )
  const vitestTip = c.tip('yarn vitest --help')

  return yargs
    .strict(false) // so that we can forward arguments to vitest
    .positional('filter', {
      default: workspaces(),
      description:
        'Which side(s) to test, and/or a regular expression to match against ' +
        'your test files to filter by',
      type: 'string',
      array: true,
    })
    .option('db-push', {
      describe:
        'Syncs the test database with your Prisma schema without requiring a ' +
        "migration. It creates a test database if it doesn't already exist. " +
        'By default this only happens when your schema changed since the ' +
        'last sync. Pass --db-push to always sync, or --no-db-push to never ' +
        'sync.',
      type: 'boolean',
    })
    .option('force', {
      describe:
        'Skip any confirmation prompts and run tests without interruption. ' +
        'Useful in CI or scripted environments.',
      type: 'boolean',
      default: false,
    })
    .epilogue(
      `For all available flags, run vitest cli directly ${vitestTip}\n\n` +
        `Also see the ${cliDocsLink}\n`,
    )
}

export const handler = async (options: Record<string, unknown>) => {
  const { handler } = await import('./test/testHandler.js')
  return handler(options)
}

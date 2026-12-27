import { terminalLink } from 'termi-link'
import type { Argv } from 'yargs'

export const command = 'record <command>'
export const description =
  'Setup RedwoodRecord for your project. Caches a JSON version of your data model and adds api/src/models/index.js with some config.'

export const builder = (yargs: Argv) =>
  yargs
    .command(command, description, () => {}, initHandler)
    .demandCommand()
    .epilogue(
      `Also see the ${terminalLink(
        'RedwoodRecord Docs',
        'https://cedarjs.com/docs/redwoodrecord',
      )}\n`,
    )

async function initHandler(argv: Record<string, unknown>) {
  const recordInit = await import('./record/init.js')

  return recordInit.handler(argv)
}

// The yargs types require every command module to export a handler. The
// subcommand registered in `builder` does the work, so this handler does
// nothing.
export const handler = () => {}

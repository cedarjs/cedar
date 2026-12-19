import fs from 'node:fs'
import path from 'path'

import { terminalLink } from 'termi-link'
import type { Argv } from 'yargs'

import { recordTelemetryAttributes } from '@cedarjs/cli-helpers/telemetry'
export const command = 'generator <name>'
export const description =
  'Copies generator templates locally for customization'

const EXCLUDE_GENERATORS = ['dataMigration', 'dbAuth', 'generator', 'secret']

// This could be built using createYargsForComponentGeneration;
// however, functions wouldn't have a `stories` option. createYargs...
// should be reversed to provide `getYargsDefaults` as the default configuration
// and accept a configuration such as its CURRENT default to append onto a command.
export const builder = (yargs: Argv) => {
  const availableGenerators = fs
    .readdirSync(path.join(import.meta.dirname, '../../generate'), {
      withFileTypes: true,
    })
    .filter((dir) => dir.isDirectory() && !dir.name.match(/__/))
    .map((dir) => dir.name)

  return yargs
    .positional('name', {
      description: 'Name of the generator to copy templates from',
      choices: availableGenerators.filter(
        (dir) => !EXCLUDE_GENERATORS.includes(dir),
      ),
      // `<name>` in `command` already makes yargs require this positional.
      // `demandOption` tells the yargs types about it
      demandOption: true,
    })
    .option('force', {
      alias: 'f',
      default: false,
      description: 'Overwrite existing files',
      type: 'boolean',
    })
    .epilogue(
      `Also see the ${terminalLink(
        'CedarJS CLI Reference',
        'https://cedarjs.com/docs/cli-commands#setup-generator',
      )}`,
    )
}

export const handler = async (options: { name: string; force: boolean }) => {
  recordTelemetryAttributes({
    command: 'setup generator',
    name: options.name,
    force: options.force,
  })

  const { handler } = await import('./generatorHandler.js')
  return handler(options)
}

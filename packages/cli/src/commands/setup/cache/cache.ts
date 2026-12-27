import { terminalLink } from 'termi-link'
import type { Argv } from 'yargs'

import { recordTelemetryAttributes } from '@cedarjs/cli-helpers/telemetry'
export const command = 'cache <client>'

export const description = 'Sets up an init file for service caching'

export const builder = (yargs: Argv) => {
  return yargs
    .positional('client', {
      choices: ['memcached', 'redis'],
      description: 'Cache client',
      type: 'string',
      // `<client>` in `command` already makes yargs require this positional.
      // `demandOption` tells the yargs types about it
      demandOption: true,
    })
    .option('force', {
      alias: 'f',
      default: false,
      description: 'Overwrite existing cache.js file',
      type: 'boolean',
    })
    .epilogue(
      `Also see the ${terminalLink(
        'CedarJS CLI Reference',
        'https://cedarjs.com/docs/cli-commands#setup-cache',
      )}`,
    )
}

export const handler = async (options: { client: string; force: boolean }) => {
  recordTelemetryAttributes({
    command: 'setup cache',
    client: options.client,
    force: options.force,
  })
  const { handler } = await import('./cacheHandler.js')
  return handler(options)
}

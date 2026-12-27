import type { Argv } from 'yargs'

import { recordTelemetryAttributes } from '@cedarjs/cli-helpers/telemetry'
export const command = 'docker'

export const description = 'Setup the default Cedar Dockerfile'

export function builder(yargs: Argv) {
  return yargs.option('force', {
    alias: 'f',
    default: false,
    description: 'Overwrite existing configuration',
    type: 'boolean',
  })
}

export async function handler(options: { force: boolean; verbose?: boolean }) {
  recordTelemetryAttributes({
    command: 'setup docker',
    force: options.force,
    verbose: options.verbose,
  })

  const { handler } = await import('./dockerHandler.js')
  return handler(options)
}

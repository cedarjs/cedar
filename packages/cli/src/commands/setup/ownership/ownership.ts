import type { Argv } from 'yargs'

import { recordTelemetryAttributes } from '@cedarjs/cli-helpers/telemetry'

export const command = 'ownership'

export const description =
  'Set up user-owned data: database queries that only reach the current user’s rows'

export const builder = (yargs: Argv) => yargs

export const handler = async () => {
  recordTelemetryAttributes({ command: 'setup ownership' })

  const { handler } = await import('./ownershipHandler.js')
  return handler()
}

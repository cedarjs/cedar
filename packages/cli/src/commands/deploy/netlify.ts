import type { Argv } from 'yargs'

import { recordTelemetryAttributes } from '@cedarjs/cli-helpers/telemetry'

import { deployBuilder } from './helpers/deployBuilder.js'

export const command = 'netlify [...commands]'
export const description = 'Build command for Netlify deploy'

export const builder = (yargs: Argv) => deployBuilder(yargs)

export async function handler(yargs: {
  build: boolean
  prisma: boolean
  dataMigrate: boolean
  dm?: boolean
}): Promise<void> {
  recordTelemetryAttributes({
    command: 'deploy netlify',
    build: yargs.build,
    prisma: yargs.prisma,
    dataMigrate: yargs.dataMigrate,
  })

  const { deployHandler } = await import('./helpers/deployHandler.js')

  await deployHandler(yargs)
}

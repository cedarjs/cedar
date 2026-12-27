import type { Argv } from 'yargs'

import { standardAuthBuilder } from '@cedarjs/cli-helpers/auth/setupHelpers'
export const command = 'supertokens'
export const description = 'Set up auth for for SuperTokens'

export async function builder(yargs: Argv) {
  return standardAuthBuilder(yargs)
}

export interface Args {
  force: boolean
  verbose?: boolean
}

export async function handler(options: Args) {
  const { handler } = await import('./setupHandler.js')
  return handler(options)
}

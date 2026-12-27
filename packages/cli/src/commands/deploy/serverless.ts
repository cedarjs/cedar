import { terminalLink } from 'termi-link'
import type { Argv } from 'yargs'

import type { ServerlessArgs } from './serverlessHandler.js'

export const command = 'serverless'
export const aliases = ['aws serverless', 'sls']
export const description = 'Deploy to AWS via the serverless framework'

export const builder = (yargs: Argv) => {
  return yargs
    .option('stage', {
      describe:
        'serverless stage pass through param: https://www.serverless.com/blog/stages-and-environments',
      default: 'production',
      type: 'string',
    })
    .option('sides', {
      describe: 'which Side(s) to deploy',
      choices: ['api', 'web'],
      default: ['api', 'web'],
      alias: 'side',
      type: 'array',
    })
    .option('verbose', {
      describe: 'verbosity of logs',
      default: true,
      type: 'boolean',
    })
    .option('pack-only', {
      describe: 'Only build and pack, and dont push code up using serverless',
      default: false,
      type: 'boolean',
    })
    .option('first-run', {
      describe:
        'Set this flag the first time you deploy, to configure your API URL on the webside',
      default: false,
      type: 'boolean',
    })
    .epilogue(
      `Also see the ${terminalLink(
        'CedarJS CLI Reference',
        'https://cedarjs.com/docs/cli-commands#deploy',
      )}\n`,
    )
}

export async function handler(yargs: ServerlessArgs) {
  const { handler: importedHandler } = await import('./serverlessHandler.js')

  return importedHandler(yargs)
}

import { terminalLink } from 'termi-link'
import type { Argv } from 'yargs'

import type { OAuthArg } from './oauth.setupData.js'

export const command = 'dbAuth'
export const description = 'Set up auth for for dbAuth'

export function builder(yargs: Argv) {
  yargs
    .option('force', {
      alias: 'f',
      default: false,
      description: 'Overwrite existing configuration',
      type: 'boolean',
    })
    .option('verbose', {
      alias: 'v',
      default: false,
      description: 'Log setup output',
      type: 'boolean',
    })
    .option('passkeys', {
      alias: ['webauthn', 'w'],
      default: null,
      description: 'Let users log in with passkeys (TouchID/FaceID)',
      type: 'boolean',
    })
    .option('oauth', {
      alias: 'o',
      default: null,
      description:
        'Include OAuth support for the given comma-separated providers ' +
        '(google, github), e.g. --oauth google,github',
      // yargs falls back to the default for a bare `--oauth`, which would
      // silently set up dbAuth without OAuth
      requiresArg: true,
      type: 'string',
    })
    .option('email-links', {
      default: null,
      description: 'Let users log in and sign up with a link in an email',
      type: 'boolean',
    })
    .option('createUserModel', {
      alias: 'u',
      default: null,
      description: 'Create a User database model',
      type: 'boolean',
    })
    .option('generateAuthPages', {
      alias: 'g',
      default: null,
      description: 'Generate auth pages (login, signup, etc.)',
      type: 'boolean',
    })
    .epilogue(
      `Also see the ${terminalLink(
        'CedarJS CLI Reference',
        'https://cedarjs.com/docs/cli-commands#setup-auth',
      )}`,
    )
}

export interface Args {
  /** From `--passkeys`. yargs sets the aliases of an option too */
  webauthn: boolean | null
  oauth?: OAuthArg
  emailLinks?: boolean | null
  createUserModel: boolean | null
  generateAuthPages: boolean | null
  force: boolean
  verbose?: boolean
}

export const handler = async (options: Args) => {
  const { handler } = await import('./setupHandler.js')
  return handler(options)
}

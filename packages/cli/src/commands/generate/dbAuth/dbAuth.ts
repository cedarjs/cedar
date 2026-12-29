import { terminalLink } from 'termi-link'
import type { Argv } from 'yargs'

import { getYargsDefaults, createHandler } from '../yargsCommandHelpers.js'

export const command = 'dbAuth'
export const description =
  'Generate Login, Signup, Forgot Password, Reset Password, Change Password, Email Link, Devices and Passkeys pages for dbAuth'
export const builder = (yargs: Argv) => {
  yargs
    .option('skip-change', {
      description: 'Skip generating the Change Password page',
      type: 'boolean',
      default: false,
    })
    .option('skip-devices', {
      description:
        'Skip generating the Devices page, which is only generated if your app saves sessions',
      type: 'boolean',
      default: false,
    })
    .option('skip-email-link', {
      description:
        'Skip generating the Email Link page, which is only generated if your app uses email links',
      type: 'boolean',
      default: false,
    })
    .option('skip-forgot', {
      description: 'Skip generating the Forgot Password page',
      type: 'boolean',
      default: false,
    })
    .option('skip-login', {
      description: 'Skip generating the login page',
      type: 'boolean',
      default: false,
    })
    .option('skip-passkeys', {
      description:
        'Skip generating the Passkeys page, which is only generated if your app uses passkeys',
      type: 'boolean',
      default: false,
    })
    .option('skip-reset', {
      description: 'Skip generating the Reset Password page',
      type: 'boolean',
      default: false,
    })
    .option('skip-signup', {
      description: 'Skip generating the signup page',
      type: 'boolean',
      default: false,
    })
    .option('passkeys', {
      alias: ['webauthn', 'w'],
      default: null,
      description: 'Let users log in with passkeys (TouchID/FaceID)',
      type: 'boolean',
    })
    .option('username-label', {
      default: null,
      description: 'Override default form label for username field',
      type: 'string',
    })
    .option('password-label', {
      default: null,
      description: 'Override default form label for password field',
      type: 'string',
    })
    .option('rollback', {
      description: 'Revert all generator actions if an error occurs',
      type: 'boolean',
      default: true,
    })
    .epilogue(
      `Also see the ${terminalLink(
        'CedarJS dbAuth Reference',
        'https://cedarjs.com/docs/auth/dbauth',
      )}`,
    )

  // Merge generator defaults in
  Object.entries(getYargsDefaults()).forEach(([option, config]) => {
    yargs.option(option, config)
  })

  return yargs
}
export const handler = createHandler('dbAuth')

import fs from 'node:fs'
import path from 'node:path'

import { ListrEnquirerPromptAdapter } from '@listr2/prompt-adapter-enquirer'
import { camelCase } from 'camel-case'
import type Enquirer from 'enquirer'
import { Listr } from 'listr2'
import { titleCase } from 'title-case'

import { colors as c } from '@cedarjs/cli-helpers/colors'
import { formatCedarCommand } from '@cedarjs/cli-helpers/packageManager/display'
import { runBinSync } from '@cedarjs/cli-helpers/packageManager/exec'
import { recordTelemetryAttributes } from '@cedarjs/cli-helpers/telemetry'

import {
  addRoutesToRouterTask,
  addScaffoldImport,
  generateTemplate,
  getPaths,
  transformTSToJS,
  writeFilesTask,
} from '../../../lib/index.js'
import { prepareForRollback } from '../../../lib/rollback.js'
import { shouldUseTailwindCSS } from '../scaffold/scaffoldHandler.js'
import {
  templateForComponentFile,
  templateForFile,
} from '../yargsHandlerHelpers.js'

/**
 * The routes for the pages that are generated. A skipped page doesn't get a
 * route, since a route to a page that doesn't exist breaks the build
 */
function routesFor({
  emailLinks,
  skipChange,
  skipDevices,
  skipEmailLink,
  skipForgot,
  skipLogin,
  skipPasskeys,
  skipReset,
  skipSignup,
  webauthn,
}: Pick<
  DbAuthFilesOptions,
  | 'emailLinks'
  | 'skipChange'
  | 'skipDevices'
  | 'skipEmailLink'
  | 'skipForgot'
  | 'skipLogin'
  | 'skipPasskeys'
  | 'skipReset'
  | 'skipSignup'
  | 'webauthn'
>) {
  return [
    !skipLogin && `<Route path="/login" page={LoginPage} name="login" />`,
    !skipSignup && `<Route path="/signup" page={SignupPage} name="signup" />`,
    !skipForgot &&
      `<Route path="/forgot-password" page={ForgotPasswordPage} name="forgotPassword" />`,
    !skipReset &&
      `<Route path="/reset-password" page={ResetPasswordPage} name="resetPassword" />`,
    !skipChange &&
      `<Route path="/change-password" page={ChangePasswordPage} name="changePassword" />`,
    emailLinks &&
      !skipEmailLink &&
      `<Route path="/email-link" page={EmailLinkPage} name="emailLink" />`,
    shouldAddDevicesPage(skipDevices) &&
      `<Route path="/devices" page={DevicesPage} name="devices" />`,
    webauthn &&
      !skipPasskeys &&
      `<Route path="/passkeys" page={PasskeysPage} name="passkeys" />`,
  ].filter((route): route is string => typeof route === 'string')
}

function pascalCase(str: string) {
  const camelCased = camelCase(str)

  return camelCased.charAt(0).toUpperCase() + camelCased.slice(1)
}

/**
 * Matches labels that mean "email" and nothing else, like "Email", "E-mail" and
 * "Email address". Browsers don't submit an `<EmailField>` that isn't a valid
 * email address, so a label like "Username or email" must not match
 */
function isEmailLabel(label: string) {
  const letters = label.toLowerCase().replace(/[^a-z]/g, '')

  return letters === 'email' || letters === 'emailaddress'
}

export interface DbAuthFilesOptions {
  typescript?: boolean
  skipChange?: boolean
  /** The Devices page is only generated when the app saves sessions */
  skipDevices?: boolean
  /** The Email Link page is only generated when `emailLinks` is `true` */
  skipEmailLink?: boolean
  skipForgot?: boolean
  skipLogin?: boolean
  /** The Passkeys page is only generated when `webauthn` is `true` */
  skipPasskeys?: boolean
  skipReset?: boolean
  skipSignup?: boolean
  webauthn?: boolean | null
  oauth?: boolean
  /** Whether users can log in and sign up with a link in an email */
  emailLinks?: boolean
  /** Whether users can log in with a password. Defaults to `true` */
  passwords?: boolean
  usernameLabel?: string
  passwordLabel?: string
}

interface DbAuthTasksOptions extends DbAuthFilesOptions {
  enquirer?: Enquirer
  listr2?: { silentRendererCondition?: boolean }
  force?: boolean
}

interface DbAuthCtx {
  enquirer?: Enquirer
  hasPasskeysPage?: boolean
}

function getPostInstallMessage({
  isDbAuthSetup,
  hasDevicesPage,
  hasEmailLinkPage,
  hasPasskeysPage,
  hasPasswords,
}: {
  isDbAuthSetup: boolean
  hasDevicesPage: boolean
  hasEmailLinkPage: boolean
  hasPasskeysPage: boolean
  hasPasswords: boolean
}) {
  return [
    `   ${c.warning("Pages created! But you're not done yet:")}\n`,
    hasPasswords
      ? "   You'll need to tell your pages where to redirect after a user has logged in,\n" +
        '   signed up, or reset their password. Look in LoginPage, SignupPage,\n' +
        '   ForgotPasswordPage and ResetPasswordPage for these lines: \n'
      : "   You'll need to tell your pages where to redirect after a user has logged in\n" +
        '   or signed up. Look in LoginPage and SignupPage for these lines: \n',
    '     if (isAuthenticated) {',
    '       return <Redirect to={routes.home()} options={{ replace: true }} />',
    '     }\n',
    '   and change the route to where you want them to go if the user is already',
    hasPasswords
      ? '   logged in. Also take a look in the onSubmit() functions in ForgotPasswordPage,\n' +
        '   ResetPasswordPage and ChangePasswordPage to change where the user redirects\n' +
        '   to after submitting those forms.\n\n' +
        '   ChangePasswordPage is for users who are already logged in. Link to it from\n' +
        '   wherever your app lets users manage their account.\n'
      : '   logged in.\n',
    hasEmailLinkPage &&
      '   EmailLinkPage is where users end up when they open a login link. Change\n' +
        '   routes.home() there too. The link is sent by emailLinkOptions.handler() in\n' +
        '   your auth function.\n',
    hasDevicesPage &&
      '   DevicesPage is where logged in users see where they are logged in, and log\n' +
        '   out their other devices. Link to it too.\n',
    hasPasskeysPage &&
      '   PasskeysPage is where logged in users add and delete their passkeys. Link to\n' +
        '   it too, so that users who already have an account can get a passkey.\n',
    !isDbAuthSetup &&
      "   Oh, and if you haven't already, add the necessary dbAuth functions and\n" +
        '   app setup by running:\n\n' +
        `     ${formatCedarCommand(['setup', 'auth', 'dbAuth'])}\n`,
    '   Happy authenticating!',
  ]
    .filter(Boolean)
    .join('\n')
}

export const files = async ({
  typescript,
  skipChange,
  skipDevices,
  skipEmailLink,
  skipForgot,
  skipLogin,
  skipPasskeys,
  skipReset,
  skipSignup,
  webauthn,
  oauth,
  emailLinks = false,
  passwords = true,
  usernameLabel,
  passwordLabel,
}: DbAuthFilesOptions): Promise<Record<string, string>> => {
  const filesList: [string, string][] = []

  usernameLabel = usernameLabel || 'username'
  passwordLabel = passwordLabel || 'password'

  const oauthEnabled = oauth ?? isOAuthEnabled()

  if (
    !passwords &&
    !webauthn &&
    !oauthEnabled &&
    !emailLinks &&
    !(skipLogin && skipSignup)
  ) {
    throw new Error(
      'Passwords are turned off in your auth function, and your app has no other ' +
        'way to log in. Set up passkeys, OAuth or email links first. See ' +
        'https://cedarjs.com/docs/auth/dbauth#passwordsenabled',
    )
  }

  const templateVars = {
    webauthn,
    oauth: oauthEnabled,
    emailLinks,
    passwords,
    usernameLowerCase: usernameLabel.toLowerCase(),
    usernameCamelCase: camelCase(usernameLabel),
    usernameTitleCase: titleCase(usernameLabel),
    // Email links are sent to the username
    usernameFieldComponent:
      emailLinks || isEmailLabel(usernameLabel) ? 'EmailField' : 'TextField',
    passwordLowerCase: passwordLabel.toLowerCase(),
    passwordCamelCase: camelCase(passwordLabel),
    passwordTitleCase: titleCase(passwordLabel),
    passwordPascalCase: pascalCase(passwordLabel),
  }

  if (!skipForgot) {
    filesList.push(
      await templateForComponentFile({
        name: 'ForgotPassword',
        suffix: 'Page',
        extension: typescript ? '.tsx' : '.jsx',
        webPathSection: 'pages',
        generator: 'dbAuth',
        templatePath: 'forgotPassword.tsx.template',
        templateVars,
      }),
    )
  }

  if (!skipLogin) {
    filesList.push(
      await templateForComponentFile({
        name: 'Login',
        suffix: 'Page',
        extension: typescript ? '.tsx' : '.jsx',
        webPathSection: 'pages',
        generator: 'dbAuth',
        templatePath: 'login.tsx.template',
        templateVars,
      }),
    )
  }

  if (!skipReset) {
    filesList.push(
      await templateForComponentFile({
        name: 'ResetPassword',
        suffix: 'Page',
        extension: typescript ? '.tsx' : '.jsx',
        webPathSection: 'pages',
        generator: 'dbAuth',
        templatePath: 'resetPassword.tsx.template',
        templateVars,
      }),
    )
  }

  if (!skipChange) {
    filesList.push(
      await templateForComponentFile({
        name: 'ChangePassword',
        suffix: 'Page',
        extension: typescript ? '.tsx' : '.jsx',
        webPathSection: 'pages',
        generator: 'dbAuth',
        templatePath: 'changePassword.tsx.template',
        templateVars,
      }),
    )
  }

  if (shouldAddDevicesPage(skipDevices)) {
    const extension = typescript ? '.ts' : '.js'

    filesList.push(
      await templateForComponentFile({
        name: 'Devices',
        suffix: 'Page',
        extension: extension + 'x',
        webPathSection: 'pages',
        generator: 'dbAuth',
        templatePath: 'devices.tsx.template',
        templateVars,
      }),
      await templateForFile({
        name: 'userSessions',
        side: 'api',
        sidePathSection: 'graphql',
        generator: 'dbAuth',
        outputPath: 'userSessions.sdl' + extension,
        templatePath: 'userSessions.sdl.ts.template',
      }),
      await templateForComponentFile({
        name: 'userSessions',
        extension,
        apiPathSection: 'services',
        generator: 'dbAuth',
        templatePath: 'userSessions.ts.template',
      }),
    )
  }

  if (emailLinks && !skipEmailLink) {
    filesList.push(
      await templateForComponentFile({
        name: 'EmailLink',
        suffix: 'Page',
        extension: typescript ? '.tsx' : '.jsx',
        webPathSection: 'pages',
        generator: 'dbAuth',
        templatePath: 'emailLink.tsx.template',
        templateVars,
      }),
    )
  }

  if (webauthn && !skipPasskeys) {
    filesList.push(
      await templateForComponentFile({
        name: 'Passkeys',
        suffix: 'Page',
        extension: typescript ? '.tsx' : '.jsx',
        webPathSection: 'pages',
        generator: 'dbAuth',
        templatePath: 'passkeys.tsx.template',
        templateVars,
      }),
    )
  }

  if (!skipSignup) {
    filesList.push(
      await templateForComponentFile({
        name: 'Signup',
        suffix: 'Page',
        extension: typescript ? '.tsx' : '.jsx',
        webPathSection: 'pages',
        generator: 'dbAuth',
        templatePath: 'signup.tsx.template',
        // With email links, users choose a password or add a passkey on the page
        // that the link goes to
        templateVars: emailLinks
          ? { ...templateVars, passwords: false, webauthn: false }
          : templateVars,
      }),
    )
  }

  if (filesList.length === 0) {
    console.info(c.error('\nNo files to generate.\n'))
    process.exit(0)
  }

  // add scaffold CSS file if it doesn't exist already
  const scaffoldOutputPath = path.join(getPaths().web.src, 'scaffold.css')
  if (!fs.existsSync(scaffoldOutputPath)) {
    const scaffoldTemplate = await generateTemplate(
      path.join(
        import.meta.dirname,
        '../scaffold/templates/assets',
        shouldUseTailwindCSS(undefined)
          ? 'scaffold.tailwind.css.template'
          : 'scaffold.css.template',
      ),
      { name: 'scaffold' },
    )

    filesList.push([scaffoldOutputPath, scaffoldTemplate])
  }

  return filesList.reduce(
    async (
      accP: Promise<Record<string, string>>,
      [outputPath, content]: [string, string],
    ) => {
      const acc = await accP

      let template = content

      if (outputPath.match(/\.[jt]sx?/) && !typescript) {
        template = await transformTSToJS(outputPath, content)
      }

      return {
        [outputPath]: template,
        ...acc,
      }
    },
    Promise.resolve({}),
  )
}

const tasks = ({
  enquirer,
  listr2,
  force,
  typescript,
  skipChange,
  skipDevices,
  skipEmailLink,
  skipForgot,
  skipLogin,
  skipPasskeys,
  skipReset,
  skipSignup,
  webauthn,
  usernameLabel,
  passwordLabel,
}: DbAuthTasksOptions) => {
  const passwords = arePasswordsEnabled()
  const emailLinks = areEmailLinksEnabled()

  if (!passwords) {
    skipChange = true
    skipForgot = true
    skipReset = true
  }

  return new Listr<DbAuthCtx>(
    [
      {
        title: 'Determining UI labels...',
        skip: () => {
          return !!(usernameLabel && (passwordLabel || !passwords))
        },
        task: async (ctx, task) => {
          return task.newListr(
            [
              {
                title: 'Username label',
                task: async (subCtx, subtask) => {
                  if (usernameLabel) {
                    subtask.skip(
                      `Argument username-label is set, using: "${usernameLabel}"`,
                    )
                    return
                  }

                  const prompt = subtask.prompt(ListrEnquirerPromptAdapter)
                  usernameLabel = await prompt.run(
                    {
                      type: 'input',
                      name: 'username',
                      message: 'What would you like the username label to be:',
                      default: emailLinks ? 'Email' : 'Username',
                    },
                    { enquirer: subCtx.enquirer || ctx.enquirer },
                  )
                  subtask.title = `Username label: "${usernameLabel}"`
                },
              },
              {
                title: 'Password label',
                enabled: passwords,
                task: async (subCtx, subtask) => {
                  if (passwordLabel) {
                    subtask.skip(
                      `Argument password-label passed, using: "${passwordLabel}"`,
                    )
                    return
                  }

                  const prompt = subtask.prompt(ListrEnquirerPromptAdapter)
                  passwordLabel = await prompt.run(
                    {
                      type: 'input',
                      name: 'password',
                      message: 'What would you like the password label to be:',
                      default: 'Password',
                    },
                    { enquirer: subCtx.enquirer || ctx.enquirer },
                  )
                  subtask.title = `Password label: "${passwordLabel}"`
                },
              },
            ],
            { ctx: { enquirer } },
          )
        },
      },
      {
        title: 'Querying passkeys addition...',
        task: async (ctx, task) => {
          if (webauthn != null) {
            // We enter here if the user passed the `--passkeys` flag. The flag
            // always takes precedence.
            task.skip(
              `Querying passkeys addition: argument passkeys passed, passkeys${
                webauthn ? '' : ' not'
              } included`,
            )
            return
          }

          if (isDbAuthSetup()) {
            if (isWebAuthnEnabled()) {
              webauthn = true

              task.skip(
                'Querying passkeys addition: passkeys setup detected - ' +
                  'support will be included in pages',
              )
            } else {
              webauthn = false

              task.skip(
                'Querying passkeys addition: No passkeys setup detected - ' +
                  'support will not be included in pages',
              )
            }

            return
          }

          const prompt = task.prompt(ListrEnquirerPromptAdapter)
          const response = await prompt.run(
            {
              type: 'confirm',
              name: 'answer',
              message:
                'Let users log in with passkeys (TouchID/FaceID)? See ' +
                'https://cedarjs.com/docs/auth/dbauth#passkeys',
              default: false,
            },
            { enquirer: ctx.enquirer },
          )

          webauthn = response

          task.title = `Querying passkeys addition: passkeys${
            webauthn ? '' : ' not'
          } included`
        },
      },
      {
        title: 'Creating pages...',
        task: async (ctx) => {
          ctx.hasPasskeysPage = Boolean(webauthn && !skipPasskeys)

          const filesObj = await files({
            typescript,
            skipChange,
            skipDevices,
            skipEmailLink,
            skipForgot,
            skipLogin,
            skipPasskeys,
            skipReset,
            skipSignup,
            webauthn,
            emailLinks,
            passwords,
            usernameLabel,
            passwordLabel,
          })

          return writeFilesTask(filesObj, {
            overwriteExisting: force,
          })
        },
      },
      {
        title: 'Adding routes...',
        task: async () => {
          addRoutesToRouterTask(
            routesFor({
              emailLinks,
              skipChange,
              skipDevices,
              skipEmailLink,
              skipForgot,
              skipLogin,
              skipPasskeys,
              skipReset,
              skipSignup,
              webauthn,
            }),
          )
        },
      },
      {
        title: 'Adding scaffold import...',
        task: () => addScaffoldImport(),
      },
      {
        title: 'Generate types...',
        task: () => {
          runBinSync('cedar', ['g', 'types'])
        },
      },
      {
        title: 'One more thing...',
        task: () => {
          // This doesn't preserve formatting, so it's been moved to regular
          // console.log()s after the tasks have all finished running
          // task.title = POST_INSTALL
        },
      },
    ],
    {
      silentRendererCondition: () => listr2?.silentRendererCondition ?? false,
      rendererOptions: { collapseSubtasks: false },
      ctx: { enquirer },
      exitOnError: true,
    },
  )
}

export const handler = async (
  yargs: DbAuthTasksOptions & { rollback?: boolean },
) => {
  recordTelemetryAttributes({
    command: 'generate dbAuth',
    skipChange: yargs.skipChange,
    skipDevices: yargs.skipDevices,
    skipEmailLink: yargs.skipEmailLink,
    skipForgot: yargs.skipForgot,
    skipLogin: yargs.skipLogin,
    skipPasskeys: yargs.skipPasskeys,
    skipReset: yargs.skipReset,
    skipSignup: yargs.skipSignup,
    webauthn: yargs.webauthn ?? undefined,
    force: yargs.force,
    rollback: yargs.rollback,
  })
  const t = tasks({ ...yargs })

  try {
    if (yargs.rollback && !yargs.force) {
      prepareForRollback(t)
    }
    await t.run()

    console.log('')
    console.log(
      getPostInstallMessage({
        isDbAuthSetup: isDbAuthSetup(),
        hasDevicesPage: shouldAddDevicesPage(yargs.skipDevices),
        hasEmailLinkPage: areEmailLinksEnabled() && !yargs.skipEmailLink,
        hasPasskeysPage: Boolean(t.ctx?.hasPasskeysPage),
        hasPasswords: arePasswordsEnabled(),
      }),
    )
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e)
    console.log(c.error(msg))
  }
}

function isDbAuthSetup() {
  const extensions = ['ts', 'js', 'tsx', 'jsx']
  const webAuthExtension = extensions.find((ext) =>
    fs.existsSync(path.join(getPaths().web.src, 'auth.' + ext)),
  )

  // If no `auth.ext` file was found auth is not set up
  if (webAuthExtension) {
    const webAuthPath = path.join(
      getPaths().web.src,
      'auth.' + webAuthExtension,
    )

    return /^import (.*) from ['"]@cedarjs\/auth-dbauth-web['"]/m.test(
      fs.readFileSync(webAuthPath, 'utf-8'),
    )
  }

  return false
}

/**
 * The Devices page needs the `sessions` that `cedar setup auth dbAuth` adds to
 * `api/src/lib/auth`. Existing apps might not have it
 */
function shouldAddDevicesPage(skipDevices?: boolean) {
  if (skipDevices) {
    return false
  }

  return ['auth.ts', 'auth.js']
    .map((file) => path.join(getPaths().api.lib, file))
    .some(
      (file) =>
        fs.existsSync(file) &&
        /^export const sessions\b/m.test(fs.readFileSync(file, 'utf-8')),
    )
}

/**
 * Apps that only use passkeys or OAuth have `passwords: { enabled: false }` in the
 * options for `DbAuthHandler`
 */
function arePasswordsEnabled() {
  return !authFunctionMatches(
    /^\s*(const\s+)?passwords\s*[:=]\s*\{\s*enabled:\s*false\b/m,
  )
}

/** Apps that use email links have an `emailLink` option for `DbAuthHandler` */
function areEmailLinksEnabled() {
  return authFunctionMatches(
    /^\s*emailLink\s*[:,](?!\s*\{\s*enabled:\s*false\b)/m,
  )
}

function authFunctionMatches(pattern: RegExp) {
  return ['auth.ts', 'auth.js']
    .map((file) => path.join(getPaths().api.functions, file))
    .some(
      (file) =>
        fs.existsSync(file) && pattern.test(fs.readFileSync(file, 'utf-8')),
    )
}

function isWebAuthnEnabled() {
  const webPackageJson = fs.readFileSync(
    path.join(getPaths().web.base, 'package.json'),
    'utf-8',
  )

  return webPackageJson.includes('"@simplewebauthn/browser": ')
}

/**
 * `cedar setup auth dbAuth --oauth <provider,...>` adds
 * `@cedarjs/auth-dbauth-oauth` as an api-side dependency, so its presence in
 * the api package.json is what tells the page generator to include OAuth
 * provider buttons.
 */
function isOAuthEnabled() {
  const apiPackageJsonPath = path.join(getPaths().base, 'api', 'package.json')

  if (!fs.existsSync(apiPackageJsonPath)) {
    return false
  }

  const apiPackageJson = fs.readFileSync(apiPackageJsonPath, 'utf-8')

  return apiPackageJson.includes('"@cedarjs/auth-dbauth-oauth": ')
}

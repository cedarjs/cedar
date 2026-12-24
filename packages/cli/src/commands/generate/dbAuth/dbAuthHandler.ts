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
import { templateForComponentFile } from '../yargsHandlerHelpers.js'

/**
 * The routes for the pages that are generated. A skipped page doesn't get a
 * route, since a route to a page that doesn't exist breaks the build
 */
function routesFor({
  skipChange,
  skipForgot,
  skipLogin,
  skipReset,
  skipSignup,
}: Pick<
  DbAuthFilesOptions,
  'skipChange' | 'skipForgot' | 'skipLogin' | 'skipReset' | 'skipSignup'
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
  skipForgot?: boolean
  skipLogin?: boolean
  skipReset?: boolean
  skipSignup?: boolean
  webauthn?: boolean | null
  oauth?: boolean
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
  webauthn?: boolean
}

function getPostInstallMessage(isDbAuthSetup: boolean) {
  return [
    `   ${c.warning("Pages created! But you're not done yet:")}\n`,
    "   You'll need to tell your pages where to redirect after a user has logged in,",
    '   signed up, or reset their password. Look in LoginPage, SignupPage,',
    '   ForgotPasswordPage and ResetPasswordPage for these lines: \n',
    '     if (isAuthenticated) {',
    '       return <Redirect to={routes.home()} options={{ replace: true }} />',
    '     }\n',
    '   and change the route to where you want them to go if the user is already',
    '   logged in. Also take a look in the onSubmit() functions in ForgotPasswordPage,',
    '   ResetPasswordPage and ChangePasswordPage to change where the user redirects',
    '   to after submitting those forms.\n',
    '   ChangePasswordPage is for users who are already logged in. Link to it from',
    '   wherever your app lets users manage their account.\n',
    !isDbAuthSetup &&
      "   Oh, and if you haven't already, add the necessary dbAuth functions and\n" +
        '   app setup by running:\n\n' +
        `     ${formatCedarCommand(['setup', 'auth', 'dbAuth'])}\n`,
    '   Happy authenticating!',
  ]
    .filter(Boolean)
    .join('\n')
}

function getPostInstallWebauthnMessage(isDbAuthSetup: boolean) {
  return [
    `   ${c.warning("Pages created! But you're not done yet:")}\n`,
    "   You'll need to tell your pages where to redirect after a user has logged in,",
    '   signed up, or reset their password. In LoginPage, look for the `REDIRECT`',
    "   constant and change the route if it's something other than home().",
    '   In SignupPage, ForgotPasswordPage and ResetPasswordPage look for these lines:\n',
    '     if (isAuthenticated) {',
    '       return <Redirect to={routes.home()} options={{ replace: true }} />',
    '     }\n',
    '   and change the route to where you want them to go if the user is already',
    '   logged in. Also take a look in the onSubmit() functions in ForgotPasswordPage,',
    '   ResetPasswordPage and ChangePasswordPage to change where the user redirects',
    '   to after submitting those forms.\n',
    '   ChangePasswordPage is for users who are already logged in. Link to it from',
    '   wherever your app lets users manage their account.\n',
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
  skipForgot,
  skipLogin,
  skipReset,
  skipSignup,
  webauthn,
  oauth,
  usernameLabel,
  passwordLabel,
}: DbAuthFilesOptions): Promise<Record<string, string>> => {
  const filesList: [string, string][] = []

  usernameLabel = usernameLabel || 'username'
  passwordLabel = passwordLabel || 'password'

  const oauthEnabled = oauth ?? isOAuthEnabled()

  const templateVars = {
    usernameLowerCase: usernameLabel.toLowerCase(),
    usernameCamelCase: camelCase(usernameLabel),
    usernameTitleCase: titleCase(usernameLabel),
    usernameFieldComponent: isEmailLabel(usernameLabel)
      ? 'EmailField'
      : 'TextField',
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
        templatePath: loginTemplatePath(webauthn, oauthEnabled),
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

  if (!skipSignup) {
    filesList.push(
      await templateForComponentFile({
        name: 'Signup',
        suffix: 'Page',
        extension: typescript ? '.tsx' : '.jsx',
        webPathSection: 'pages',
        generator: 'dbAuth',
        templatePath: signupTemplatePath(webauthn, oauthEnabled),
        templateVars,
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
        '../scaffold/templates/assets/scaffold.css.template',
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
  skipForgot,
  skipLogin,
  skipReset,
  skipSignup,
  webauthn,
  usernameLabel,
  passwordLabel,
}: DbAuthTasksOptions) => {
  return new Listr<DbAuthCtx>(
    [
      {
        title: 'Determining UI labels...',
        skip: () => {
          return !!(usernameLabel && passwordLabel)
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
                      default: 'Username',
                    },
                    { enquirer: subCtx.enquirer || ctx.enquirer },
                  )
                  subtask.title = `Username label: "${usernameLabel}"`
                },
              },
              {
                title: 'Password label',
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
        title: 'Querying WebAuthn addition...',
        task: async (ctx, task) => {
          if (webauthn != null) {
            // We enter here if the user passed the `--webauthn` flag. The flag
            // always takes precedence.

            ctx.webauthn = webauthn

            task.skip(
              `Querying WebAuthn addition: argument webauthn passed, WebAuthn${
                webauthn ? '' : ' not'
              } included`,
            )
            return
          }

          if (isDbAuthSetup()) {
            if (isWebAuthnEnabled()) {
              ctx.webauthn = webauthn = true

              task.skip(
                'Querying WebAuthn addition: WebAuthn setup detected - ' +
                  'support will be included in pages',
              )
            } else {
              ctx.webauthn = webauthn = false

              task.skip(
                'Querying WebAuthn addition: No WebAuthn setup detected - ' +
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
                'Enable WebAuthn support (TouchID/FaceID) on LoginPage? See ' +
                'https://cedarjs.com/docs/auth/dbAuth#webAuthn',
              default: false,
            },
            { enquirer: ctx.enquirer },
          )

          ctx.webauthn = webauthn = response

          task.title = `Querying WebAuthn addition: WebAuthn addition${
            webauthn ? '' : ' not'
          } included`
        },
      },
      {
        title: 'Creating pages...',
        task: async () => {
          const filesObj = await files({
            typescript,
            skipChange,
            skipForgot,
            skipLogin,
            skipReset,
            skipSignup,
            webauthn,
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
              skipChange,
              skipForgot,
              skipLogin,
              skipReset,
              skipSignup,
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
          // task.title = webauthn ? WEBAUTHN_POST_INSTALL : POST_INSTALL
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
    skipForgot: yargs.skipForgot,
    skipLogin: yargs.skipLogin,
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
      yargs.webauthn || t.ctx?.webauthn
        ? getPostInstallWebauthnMessage(isDbAuthSetup())
        : getPostInstallMessage(isDbAuthSetup()),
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

/**
 * Picks the LoginPage template variant. WebAuthn's login variant replaces
 * the password form with fingerprint/face/PIN prompts, so it takes
 * precedence over the OAuth-only variant when both are enabled: each
 * variant is a standalone template, and only one renders at a time.
 */
function loginTemplatePath(webauthn?: boolean | null, oauth?: boolean) {
  if (webauthn) {
    return 'login.webAuthn.tsx.template'
  }

  if (oauth) {
    return 'login.oauth.tsx.template'
  }

  return 'login.tsx.template'
}

function signupTemplatePath(webauthn?: boolean | null, oauth?: boolean) {
  if (webauthn) {
    return oauth
      ? 'signup.webAuthn.oauth.tsx.template'
      : 'signup.webAuthn.tsx.template'
  }

  return oauth ? 'signup.oauth.tsx.template' : 'signup.tsx.template'
}

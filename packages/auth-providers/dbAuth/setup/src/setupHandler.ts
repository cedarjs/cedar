import fs from 'node:fs'
import path from 'node:path'

import prompts from 'prompts'

import { standardAuthHandler } from '@cedarjs/cli-helpers/auth/setupHelpers'
import { getGraphqlPath } from '@cedarjs/cli-helpers/project'
import { requireTTYOrExit } from '@cedarjs/cli-helpers/tty'

import { createEmailLinkModelTask } from './emailLinks.setupData.js'
import {
  apiPackages as oauthApiPackages,
  configureOAuthProvidersTask,
  createUserModelTask as oauthCreateUserModelTask,
  envVarNotes as oauthEnvVarNotes,
  noteGenerate as oauthNoteGenerate,
  notes as oauthNotes,
  parseOAuthProviders,
  webAuthnCreateUserModelTask as webAuthnOauthCreateUserModelTask,
  webAuthnOauthNotes,
} from './oauth.setupData.js'
import {
  libAuthExportsSessions,
  requireAuthDirectiveTask,
} from './sessions.setupData.js'
import type { Args } from './setup.js'
import {
  notes,
  noteGenerate,
  notesCreatedUserModel,
  notePrivateSet,
  noteSiteUrl,
  extraTask,
  createUserModelTask,
} from './setupData.js'
import {
  generateAuthPagesTask,
  getModelNames,
  getUserIdType,
  hasAuthPages,
  hasModel,
} from './shared.js'
import {
  notes as webAuthnNotes,
  noteGenerate as webAuthnNoteGenerate,
  extraTask as webAuthnExtraTask,
  webPackages as webAuthnWebPackages,
  apiPackages as webAuthnApiPackages,
  createUserModelTask as webAuthnCreateUserModelTask,
} from './webAuthn.setupData.js'

export async function handler({
  webauthn,
  oauth,
  emailLinks: emailLinksArg,
  createUserModel,
  generateAuthPages,
  force: forceArg,
  verbose,
}: Args) {
  const { version } = JSON.parse(
    fs.readFileSync(
      path.resolve(import.meta.dirname, '../package.json'),
      'utf-8',
    ),
  )

  const webAuthn = await shouldIncludeWebAuthn(webauthn)
  const oauthProviders = parseOAuthProviders(oauth)
  const includeOAuth = oauthProviders.length > 0
  const emailLinks = await shouldIncludeEmailLinks(emailLinksArg)
  const createDbUserModel = await shouldCreateUserModel(createUserModel)
  const generateDbAuthPages = await shouldGenerateDbAuthPages(generateAuthPages)

  const oneMoreThing: string[] = []

  if (webAuthn && includeOAuth) {
    if (createDbUserModel) {
      oneMoreThing.push(...notesCreatedUserModel)
    } else {
      oneMoreThing.push(...webAuthnOauthNotes())
    }
    oneMoreThing.push(...oauthEnvVarNotes(oauthProviders))

    if (!generateDbAuthPages) {
      oneMoreThing.push(...webAuthnNoteGenerate)
    }
  } else if (webAuthn) {
    if (createDbUserModel) {
      oneMoreThing.push(...notesCreatedUserModel)
    } else {
      oneMoreThing.push(...webAuthnNotes)
    }

    if (!generateDbAuthPages) {
      oneMoreThing.push(...webAuthnNoteGenerate)
    }
  } else if (includeOAuth) {
    if (createDbUserModel) {
      oneMoreThing.push(...notesCreatedUserModel)
    } else {
      oneMoreThing.push(...oauthNotes())
    }
    oneMoreThing.push(...oauthEnvVarNotes(oauthProviders))

    if (!generateDbAuthPages) {
      oneMoreThing.push(...oauthNoteGenerate)
    }
  } else {
    if (createDbUserModel) {
      oneMoreThing.push(...notesCreatedUserModel)
    } else {
      oneMoreThing.push(...notes)
    }

    if (!generateDbAuthPages) {
      oneMoreThing.push(...noteGenerate)
    }
  }

  oneMoreThing.push(...noteSiteUrl)
  oneMoreThing.push(...notePrivateSet)

  let createDbUserModelTask: typeof createUserModelTask | undefined = undefined

  if (createDbUserModel) {
    if (webAuthn && includeOAuth) {
      createDbUserModelTask = webAuthnOauthCreateUserModelTask
    } else if (webAuthn) {
      createDbUserModelTask = webAuthnCreateUserModelTask
    } else if (includeOAuth) {
      createDbUserModelTask = oauthCreateUserModelTask
    } else {
      createDbUserModelTask = createUserModelTask
    }
  }

  await standardAuthHandler({
    basedir: import.meta.dirname,
    forceArg,
    verbose,
    provider: 'dbAuth',
    authDecoderImport:
      "import { createAuthDecoder } from '@cedarjs/auth-dbauth-api'",
    webAuthn,
    oauth: includeOAuth,
    emailLinks,
    userIdType: await getUserIdType(),
    webPackages: [
      `@cedarjs/auth-dbauth-web@${version}`,
      ...(webAuthn ? webAuthnWebPackages : []),
    ],
    apiPackages: [
      `@cedarjs/auth-dbauth-api@${version}`,
      ...(webAuthn ? webAuthnApiPackages : []),
      ...(includeOAuth
        ? [`@cedarjs/auth-dbauth-oauth@${version}`, ...oauthApiPackages]
        : []),
    ],
    extraTasks: [
      webAuthn ? webAuthnExtraTask : extraTask,
      createDbUserModelTask,
      emailLinks ? createEmailLinkModelTask(oneMoreThing) : undefined,
      createAuthDecoderFunction,
      requireAuthDirectiveTask,
      // `false` is `--no-oauth`
      includeOAuth || oauth === false
        ? configureOAuthProvidersTask(oauthProviders, oneMoreThing)
        : undefined,
      generateDbAuthPages
        ? generateAuthPagesTask(createDbUserModel)
        : undefined,
    ],
    notes: oneMoreThing,
  })
}

/**
 * Prompt the user (unless already specified on the command line) if they want
 * passkeys
 */
async function shouldIncludeWebAuthn(webauthn: boolean | null) {
  if (webauthn === null) {
    requireTTYOrExit('--passkeys or --passkeys=false')

    const webAuthnResponse = await prompts({
      type: 'confirm',
      name: 'answer',
      message:
        'Let users log in with passkeys (TouchID/FaceID)? See https://cedarjs.com/docs/auth/dbauth#passkeys',
      initial: false,
    })

    return webAuthnResponse.answer
  }

  return webauthn
}

/**
 * Prompt the user (unless already specified on the command line) if they want
 * email links. The answer is no when there's nobody to ask, so that scripts only
 * have to pass the option if they want them
 */
async function shouldIncludeEmailLinks(emailLinks: boolean | null | undefined) {
  if (emailLinks === null && process.stdin.isTTY) {
    const emailLinksResponse = await prompts({
      type: 'confirm',
      name: 'answer',
      message:
        'Let users log in and sign up with a link in an email? Your app has to ' +
        'be able to send emails. See https://cedarjs.com/docs/auth/dbauth#email-links',
      initial: false,
    })

    return Boolean(emailLinksResponse.answer)
  }

  return Boolean(emailLinks)
}

/**
 * Prompt the user (unless already specified on the command line) if they want
 * to create a User model in their Prisma schema
 */
async function shouldCreateUserModel(createUserModel: boolean | null) {
  const hasUserModel = await hasModel('User')

  const modelNames = await getModelNames()
  const isNewProject =
    modelNames.length === 1 && modelNames[0] === 'UserExample'

  if (isNewProject) {
    return true
  }

  if (createUserModel === null && !hasUserModel) {
    requireTTYOrExit('--createUserModel or --createUserModel=false')

    const createModelResponse = await prompts({
      type: 'confirm',
      name: 'answer',
      message: 'Create User model?',
      initial: false,
    })

    return createModelResponse.answer
  }

  return createUserModel
}

/**
 * Prompt the user (unless already specified on the command line) if they want
 * to generate auth pages. Also checks to make sure auth pages don't already
 * exist before prompting.
 */
async function shouldGenerateDbAuthPages(generateAuthPages: boolean | null) {
  if (generateAuthPages === null && !hasAuthPages()) {
    requireTTYOrExit('--generateAuthPages or --generateAuthPages=false')

    const generateAuthPagesResponse = await prompts({
      type: 'confirm',
      name: 'answer',
      message: 'Generate auth pages (login, signup, forgotten password, etc)?',
      initial: false,
    })

    return generateAuthPagesResponse.answer
  }

  return generateAuthPages
}

export const createAuthDecoderFunction = {
  title: 'Create auth decoder function',
  task: () => {
    const graphqlPath = getGraphqlPath()

    if (!graphqlPath) {
      throw new Error('Could not find your graphql file path')
    }

    // The project can have a `lib/auth` file that the user chose to keep, with no
    // `sessions` in it
    const useSessions = libAuthExportsSessions()
    const authDecoderCreation = useSessions
      ? 'const authDecoder = createAuthDecoder(cookieName, { sessions })'
      : 'const authDecoder = createAuthDecoder(cookieName)'
    const existingAuthDecoderCreation =
      /^const authDecoder = createAuthDecoder\(\s*cookieName\b/m

    const content = fs.readFileSync(graphqlPath, 'utf-8')

    // Keeps everything else that's imported from the file
    let newContent = content.replace(
      /import \{([^}]*)\}(?= from ['"]src\/lib\/auth(?:\.js)?['"])/,
      (_, specifiers: string) => {
        const names = specifiers
          .split(',')
          .map((name) => name.trim())
          .filter(Boolean)

        if (!names.includes('cookieName')) {
          names.unshift('cookieName')
        }

        if (useSessions && !names.includes('sessions')) {
          names.push('sessions')
        }

        return `import { ${names.join(', ')} }`
      },
    )

    if (existingAuthDecoderCreation.test(newContent)) {
      newContent = newContent.replace(
        'const authDecoder = createAuthDecoder(cookieName)',
        authDecoderCreation,
      )
    } else {
      newContent = newContent.replace(
        'export const handler = createGraphQLHandler({',
        authDecoderCreation +
          '\n\n' +
          'export const handler = createGraphQLHandler({',
      )
    }

    if (!/import \{[^}]*\bcookieName\b/.test(newContent)) {
      throw new Error('Failed to import cookieName')
    }

    fs.writeFileSync(graphqlPath, newContent)
  },
}

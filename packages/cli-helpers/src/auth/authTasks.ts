import fs from 'node:fs'
import path from 'path'

import { ListrEnquirerPromptAdapter } from '@listr2/prompt-adapter-enquirer'
import type { ListrRenderer, ListrTask, ListrTaskWrapper } from 'listr2'

import { getConfig, resolveFile } from '@cedarjs/project-config'

import { colors } from '../lib/colors.js'
import type { ExistingFiles } from '../lib/index.js'
import { transformTSToJS, writeFilesTask } from '../lib/index.js'
import { getPaths } from '../lib/paths.js'
import {
  getGraphqlPath,
  graphFunctionDoesExist,
  isTypeScriptProject,
} from '../lib/project.js'

import { apiSideFiles, generateUniqueFileNames } from './authFiles.js'

const AUTH_PROVIDER_HOOK_IMPORT = `import { AuthProvider, useAuth } from './auth.js'`
const AUTH_HOOK_IMPORT = `import { useAuth } from './auth.js'`

// `CedarApolloProvider` is checked first since it's what current templates
// use. `RedwoodApolloProvider` is still checked as a fallback so this keeps
// working for apps that haven't migrated off the deprecated name.
const APOLLO_PROVIDER_COMPONENT_NAMES = [
  'CedarApolloProvider',
  'RedwoodApolloProvider',
]

export const getWebAppPath = () => getPaths().web.app

/**
 * This function looks for the createGraphQLHandler function call and adds
 * `authDecoder` to its arguments if it's not already there. Almost always it
 * will not be there, but if the user already has an auth provider set up and
 * wants to add another one it's probably there, and in that case we don't
 * want to add another one
 *
 * @param content - The contents of api/src/functions/graphql.ts
 * @returns content with `authDecoder` added unless it was already there
 */
function addAuthDecoderToCreateGraphQLHandler(content: string) {
  // Have to use a funky looking Regex here to prevent a "Polynomial regular
  // expression used on uncontrolled data" warning/error. A.k.a "Catastrophic
  // Backtracking". The usual fix is to use an atomic group, but the JS
  // regex engine doesn't support that, so we use a lookaround group to
  // emulate an atomic group.
  if (
    !new RegExp('(?=(^.*?createGraphQLHandler))\\1.*\\bauthDecoder', 's').test(
      content,
    )
  ) {
    return content.replace(
      /^(?<indentation>\s*)(loggerConfig:)(.*)$/m,
      `$<indentation>authDecoder,\n$<indentation>$2$3`,
    )
  }

  return content
}

/**
 * Replace the existing `import { authDecoder } from 'x'` with a new one
 *
 * @param content - The contents of api/src/functions/graphql.ts
 * @param decoderImport - Something like
 *   `import { authDecoder } from '@cedarjs/auth-clerk-api'`
 * @returns content with the authDecoder import replaced with the new import
 */
function replaceAuthDecoderImport(content: string, decoderImport: string) {
  return content.replace(/^import { authDecoder .*} from .+/, decoderImport)
}

/**
 * Replace the existing `  authDecoder: myAuthDecoder,` with a standard
 * `  authDecoder,`
 *
 * @param content - The contents of api/src/functions/graphql.ts
 * @returns content with standard authDecoder arg to createGraphQLHandler
 */
function replaceAuthDecoderArg(content: string) {
  return content.replace(/^(\s+)authDecoder\b.+/m, '$1authDecoder,')
}

// Exporting this to make it easier to test
export const addApiConfig = ({
  replaceExistingImport,
  authDecoderImport,
}: {
  replaceExistingImport: boolean
  authDecoderImport?: string
}) => {
  const graphqlPath = getGraphqlPath()

  if (!graphqlPath) {
    throw new Error('Could not find your graphql file path')
  }

  const content = fs.readFileSync(graphqlPath).toString()
  let newContent = content

  if (authDecoderImport) {
    if (replaceExistingImport) {
      newContent = replaceAuthDecoderImport(newContent, authDecoderImport)
      newContent = replaceAuthDecoderArg(newContent)
    }

    const didReplace = newContent.includes(authDecoderImport)

    // If we asked to replace existing code, but didn't actually replace
    // anything we should just add it. That's why we do `|| !didReplace` here
    if (!replaceExistingImport || !didReplace) {
      newContent = authDecoderImport + '\n' + newContent
      newContent = addAuthDecoderToCreateGraphQLHandler(newContent)
    }
  }

  const hasCurrentUserImport =
    /(^import {.*?getCurrentUser(?!getCurrentUser).*?} from ['"]src\/lib\/auth(?:\.js)?['"])/s.test(
      newContent,
    )

  if (!hasCurrentUserImport) {
    // add import statement
    newContent = newContent.replace(
      /^(import { db } from ['"]src\/lib\/db(?:\.js)?['"])$/m,
      `import { getCurrentUser } from 'src/lib/auth'\n$1`,
    )

    // add object to handler
    newContent = newContent.replace(
      /^(\s*)(loggerConfig:)(.*)$/m,
      `$1getCurrentUser,\n$1$2$3`,
    )
  }

  if (newContent !== content) {
    fs.writeFileSync(graphqlPath, newContent)
  }
}

const apiSrcDoesExist = () => {
  return fs.existsSync(path.join(getPaths().api.src))
}

const addAuthImportToApp = (content: string) => {
  const contentLines = content.split('\n')
  // Find the last import line that's not a .css or .scss import
  const importIndex = contentLines.findLastIndex((line: string) =>
    /^\s*import (?!.*(?:.css['"]|.scss['"]))/.test(line),
  )

  // After the import found above, insert a blank line followed by the
  // AuthProvider and useAuth import
  contentLines.splice(importIndex + 1, 0, '', AUTH_PROVIDER_HOOK_IMPORT)

  return contentLines.join('\n')
}

const addAuthImportToRoutes = (content: string) => {
  const contentLines = content.split('\n')
  // Find the last import line that's not a .css or .scss import
  const importIndex = contentLines.findLastIndex((line: string) =>
    /^\s*import (?!.*(?:.css['"]|.scss['"]))/.test(line),
  )

  // After the import found above, insert a blank line followed by the
  // useAuth import
  contentLines.splice(importIndex + 1, 0, '', AUTH_HOOK_IMPORT)

  return contentLines.join('\n')
}

// The import can have other names in it too, like `PreBuiltUI` for SuperTokens
const hasUseAuthImport = (content: string) => {
  return /import \{[^}]*\buseAuth\b[^}]*\} from ['"]\.\/auth(\.js)?['"]/.test(
    content,
  )
}

// exported for testing
export const hasAuthProvider = (content: string) => {
  return /\s*<AuthProvider([\s>]|$)/.test(content)
}

/**
 * Removes <AuthProvider ...> and </AuthProvider> if they exist, and un-indents
 * the content.
 *
 * Exported for testing
 */
export const removeAuthProvider = (content: string) => {
  let remove = false
  let end = ''
  let unindent = false

  return content
    .split('\n')
    .reduce<string[]>((acc, line) => {
      let keep = !remove
      // Find where <AuthProvider begins and remove until it ends (to handle
      // multi-line auth providers)
      if (hasAuthProvider(line)) {
        remove = true
        keep = false
        unindent = true
        // Assume the end line is indented to the same level as the start,
        // and contains just a single '>'
        end = line.replace(/^(\s*)<Auth.*/s, '$1') + '>'
      }

      // Single-line AuthProvider, or end of multi-line
      // .trimEnd() to handle CRLF
      if (
        (hasAuthProvider(line) && line.trimEnd().at(-1) === '>') ||
        line.trimEnd() === end
      ) {
        remove = false
      }

      if (/\s*<\/AuthProvider>/.test(line)) {
        keep = false
        unindent = false
      }

      if (keep) {
        if (unindent) {
          acc.push(line.replace('  ', ''))
        } else {
          acc.push(line)
        }
      }

      return acc
    }, [])
    .join('\n')
}

/** returns the content of App.{jsx,tsx} with <AuthProvider> added */
const addAuthProviderToApp = (content: string, setupMode: AuthSetupMode) => {
  if (setupMode === 'FORCE' || setupMode === 'REPLACE') {
    content = removeAuthProvider(content)
  }

  // Older projects (created before CedarProvider replaced the deprecated
  // RedwoodProvider) may still have <RedwoodProvider> in App.{jsx,tsx}, so
  // both names are matched here.
  const match = content.match(
    /(\s+)(<(?:Cedar|Redwood)Provider.*?>)(.*)(<\/(?:Cedar|Redwood)Provider>)/s,
  )

  if (!match) {
    throw new Error('Could not find <CedarProvider> in App.{jsx,tsx}')
  }

  // If Auth.tsx already contains exactly what we're trying to add there's no
  // need to add it (important that this check is performed after the FORCE ||
  // REPLACE check is made above)
  if (/\s+<AuthProvider>/.test(content)) {
    return content
  }

  const [
    _,
    newlineAndIndent,
    cedarProviderOpen,
    cedarProviderChildren,
    cedarProviderClose,
  ] = match

  const cedarProviderChildrenLines = cedarProviderChildren
    .split('\n')
    .map((line, index) => {
      return `${index === 0 ? '' : '  '}` + line
    })

  const renderContent =
    newlineAndIndent +
    cedarProviderOpen +
    newlineAndIndent +
    '  ' +
    `<AuthProvider>` +
    cedarProviderChildrenLines.join('\n') +
    `</AuthProvider>` +
    newlineAndIndent +
    cedarProviderClose

  return content.replace(
    /\s+<(?:Cedar|Redwood)Provider.*?>.*<\/(?:Cedar|Redwood)Provider>/s,
    renderContent,
  )
}

const hasUseAuthHook = (componentName: string, content: string) => {
  return new RegExp(
    `<${componentName}.*useAuth={.*?}.*?>.*<\/${componentName}>`,
    's',
  ).test(content)
}

const addUseAuthHook = (componentName: string, content: string) => {
  return content.replace(
    `<${componentName}`,
    `<${componentName} useAuth={useAuth}`,
  )
}

/**
 * Actually inserts the required config lines into App.{jsx,tsx}
 * Exported for testing
 */
export const addConfigToWebApp = <
  Renderer extends typeof ListrRenderer,
>(): ListrTask<AuthGeneratorCtx, Renderer> => {
  return {
    title: 'Updating web/src/App.{jsx,tsx}',
    task: (ctx, task) => {
      const webAppPath = getWebAppPath()

      if (!fs.existsSync(webAppPath)) {
        const ext = isTypeScriptProject() ? 'tsx' : 'jsx'
        throw new Error(`Could not find root App.${ext}`)
      }

      let content = fs.readFileSync(webAppPath, 'utf-8')

      if (!content.includes(AUTH_PROVIDER_HOOK_IMPORT)) {
        content = addAuthImportToApp(content)
      }

      if (ctx.setupMode === 'REPLACE' || ctx.setupMode === 'FORCE') {
        // Remove legacy AuthProvider import
        content = content.replace(
          "import { AuthProvider } from '@cedarjs/auth'\n",
          '',
        )
      }

      content = addAuthProviderToApp(content, ctx.setupMode)

      const apolloProviderComponentName = APOLLO_PROVIDER_COMPONENT_NAMES.find(
        (componentName) => new RegExp(`\\s*<${componentName}`).test(content),
      )

      if (apolloProviderComponentName) {
        if (!hasUseAuthHook(apolloProviderComponentName, content)) {
          content = addUseAuthHook(apolloProviderComponentName, content)
        }
      } else {
        task.output = colors.warning(
          'Could not find <CedarApolloProvider>.\nIf you are using a custom ' +
            'GraphQL Client you will have to make sure it gets access to your ' +
            '`useAuth`, if it needs it.',
        )
      }

      fs.writeFileSync(webAppPath, content)
    },
  }
}

export const createWebAuth = (basedir: string, webAuthn: boolean) => {
  const templatesBaseDir = path.join(basedir, 'templates', 'web')
  const templates = fs.readdirSync(templatesBaseDir)

  const rscEnabled = getConfig().experimental?.rsc?.enabled

  const templateStart =
    'auth' + (webAuthn ? '.webAuthn' : '') + (rscEnabled ? '.rsc' : '') + '.ts'

  const templateFileName = templates.find((template) => {
    return template.startsWith(templateStart)
  })

  if (!templateFileName) {
    throw new Error(
      'Could not find the auth.ts(x) template, looking for filename starting with ' +
        templateStart,
    )
  }

  const templateExtension = templateFileName.split('.').at(-2)

  const isTSProject = isTypeScriptProject()

  // ext will be tsx, ts or jsx, js
  let ext = templateExtension
  if (!isTypeScriptProject()) {
    ext = ext?.replace('ts', 'js')
  }

  return {
    title: `Creating web/src/auth.${ext}`,
    task: async (ctx: AuthGeneratorCtx) => {
      // @MARK - finding unused file name here,
      // We should only use an unused filename, if the user is CHOOSING not to replace the existing provider

      // Find an unused filename
      // Start with web/src/auth.{ts,tsx}
      // Then web/src/providerAuth.{ts,tsx}
      // Then web/src/providerAuth2.{ts,tsx}
      // Then web/src/providerAuth3.{ts,tsx}
      // etc

      let authFileName = path.join(getPaths().web.src, 'auth')

      // Generate a unique name, when you are trying to combine providers
      if (ctx.setupMode === 'COMBINE') {
        let i = 1
        while (resolveFile(authFileName)) {
          const count = i > 1 ? i : ''

          authFileName = path.join(
            getPaths().web.src,
            ctx.provider + 'Auth' + count,
          )

          i++
        }
      }

      authFileName = authFileName + '.' + ext

      let template: string | undefined = fs.readFileSync(
        path.join(templatesBaseDir, templateFileName),
        'utf-8',
      )

      template = isTSProject
        ? template
        : await transformTSToJS(authFileName, template)

      fs.writeFileSync(authFileName, template)
    },
  }
}

export const addConfigToRoutes = () => {
  return {
    title: 'Updating Routes file...',
    task: () => {
      const webRoutesPath = getPaths().web.routes

      let content = fs.readFileSync(webRoutesPath).toString()

      if (!hasUseAuthImport(content)) {
        content = addAuthImportToRoutes(content)
      }

      if (!hasUseAuthHook('Router', content)) {
        content = addUseAuthHook('Router', content)
      }

      fs.writeFileSync(webRoutesPath, content)
    },
  }
}

/**
 * Will find the templates inside `${basedir}/templates/api`,
 * and write these files to disk with unique names if they are clashing.
 *
 * @returns Listr task
 */
export const generateAuthApiFiles = <Renderer extends typeof ListrRenderer>(
  basedir: string,
  webAuthn: boolean,
  oauth = false,
  emailLinks = false,
): ListrTask<AuthGeneratorCtx, Renderer> => {
  return {
    title: 'Generating auth api side files...',
    task: async (ctx, task) => {
      if (!apiSrcDoesExist()) {
        return new Error(
          'Could not find api/src directory. Cannot continue setup!',
        )
      }

      // The keys in `filesRecord` are the full paths to where the file contents,
      // which is the values in `filesRecord`, will be written.
      let filesRecord = await apiSideFiles({
        basedir,
        webAuthn,
        oauth,
        emailLinks,
      })

      // Always overwrite files in force mode, no need to prompt
      let existingFiles: ExistingFiles = 'FAIL'

      if (ctx.setupMode === 'FORCE') {
        existingFiles = 'OVERWRITE'
      } else if (ctx.setupMode === 'REPLACE') {
        // Confirm that we're about to overwrite some files
        const filesToOverwrite = findExistingFiles(filesRecord)

        const prompt = task.prompt(ListrEnquirerPromptAdapter)
        const overwrite = await prompt.run<boolean>({
          type: 'confirm',
          message: `Overwrite existing ${filesToOverwrite.join(', ')}?`,
          initial: false,
        })

        existingFiles = overwrite ? 'OVERWRITE' : 'SKIP'
      } else if (ctx.setupMode === 'COMBINE') {
        const uniqueFilesRecord = generateUniqueFileNames(
          filesRecord,
          ctx.provider,
        )

        filesRecord = uniqueFilesRecord

        // Shouldn't happen because we've just generated unique file names
        existingFiles = 'FAIL'
      }

      ctx.apiAuthLibWritten = writesApiAuthLib(filesRecord, existingFiles)

      return writeFilesTask(filesRecord, {
        existingFiles,
      })
    },
  }
}

/**
 * Exported for testing
 *
 * @returns `true` if writing `filesRecord` with the given `existingFiles`
 *   strategy writes `api/src/lib/auth.{ts,js}`, which is where the auth
 *   provider's `requireAuth` function lives
 */
export function writesApiAuthLib(
  filesRecord: Record<string, string>,
  existingFiles: ExistingFiles,
) {
  const authLibPaths = ['ts', 'js'].map((ext) =>
    path.join(getPaths().api.src, 'lib', `auth.${ext}`),
  )

  return Object.keys(filesRecord).some(
    (filePath) =>
      authLibPaths.includes(filePath) &&
      (existingFiles === 'OVERWRITE' || !fs.existsSync(filePath)),
  )
}

/** Returns a map of file names (not full paths) that already exist */
function findExistingFiles(filesMap: Record<string, string>) {
  return Object.keys(filesMap)
    .filter((filePath) => fs.existsSync(filePath))
    .map((filePath) => filePath.replace(getPaths().base, ''))
}

export const addAuthConfigToGqlApi = <
  Renderer extends typeof ListrRenderer,
  FallbackRenderer extends typeof ListrRenderer,
>(
  authDecoderImport?: string,
) => ({
  title: 'Adding auth config to GraphQL API...',
  task: (
    ctx: AuthGeneratorCtx,
    _task: ListrTaskWrapper<AuthGeneratorCtx, Renderer, FallbackRenderer>,
  ) => {
    if (graphFunctionDoesExist()) {
      addApiConfig({
        authDecoderImport,
        replaceExistingImport:
          ctx.setupMode === 'REPLACE' || ctx.setupMode === 'FORCE',
      })
    } else {
      throw new Error(
        'GraphQL function not found. You will need to pass the decoder to the createGraphQLHandler function.',
      )
    }
  },
})

export type AuthSetupMode =
  | 'FORCE' // user passed the --force flag, this is essentially replace without prompts
  | 'REPLACE' // replace existing auth provider, with the one being setup
  | 'COMBINE' // add the new auth provider along side the existing one(s)
  | 'UNKNOWN' // we will prompt the user to select a mode

export interface AuthGeneratorCtx {
  setupMode: AuthSetupMode
  provider: string
  force: boolean
  /**
   * Set by `generateAuthApiFiles`. `true` when setup writes the auth
   * provider's `api/src/lib/auth.{ts,js}` file, replacing any existing
   * `requireAuth` implementation
   */
  apiAuthLibWritten?: boolean
}

export const setAuthSetupMode = <
  Renderer extends typeof ListrRenderer,
  FallbackRenderer extends typeof ListrRenderer,
>(
  force: boolean,
) => {
  return {
    title: 'Checking project for existing auth...',
    task: async (
      ctx: AuthGeneratorCtx,
      task: ListrTaskWrapper<AuthGeneratorCtx, Renderer, FallbackRenderer>,
    ) => {
      if (force) {
        ctx.setupMode = 'FORCE'

        return
      }

      const webAppContents = fs.readFileSync(getWebAppPath(), 'utf-8')

      // If we don't know whether the user wants to replace or combine,
      // we prompt them to select a mode.
      if (hasAuthProvider(webAppContents) && ctx.setupMode === 'UNKNOWN') {
        // const setupMode = await task.prompt<AuthSetupMode>({
        //   type: 'select',
        //   message: `Looks like you have an auth provider already setup. How would you like to proceed?`,
        //   choices: [
        //     {
        //       message: `Replace existing auth with ${ctx.provider}`,
        //       value: 'REPLACE', // this is the value
        //     },
        //     {
        //       message: `Generate files, setup manually. [ADVANCED]`,
        //       value: 'COMBINE', // this is the value
        //       disabled: true,
        //     },
        //   ],
        // })
        // TODO: Enable code above, and remove this hardcoded value when we
        // have COMBINE working
        const setupMode = 'REPLACE'

        // User has selected the setup mode, so we set it on the context
        // This is used in the tasks downstream
        ctx.setupMode = setupMode

        return
      } else {
        ctx.setupMode = 'FORCE'
        task.skip('Setting up Auth from scratch')
      }
    },
  }
}

/**
 * The test case that new Cedar apps ship with for the `requireAuth` directive.
 * It asserts the behavior of the stub `requireAuth` function in
 * `api/src/lib/auth.{ts,js}`, which lets every request through.
 */
const STUB_REQUIRE_AUTH_TEST_CASE = `  it('requireAuth has stub implementation. Should not throw when current user', () => {
    // If you want to set values in context, pass it through e.g.
    // mockRedwoodDirective(requireAuth, { context: { currentUser: { id: 1, name: 'Lebron McGretzky' } }})
    const mockExecution = mockRedwoodDirective(requireAuth, { context: {} })

    expect(mockExecution).not.toThrowError()
  })`

export type UserIdType = 'string' | 'number'

/**
 * Test cases matching the `requireAuth` function that every auth provider's
 * setup generates. It throws when there is no current user.
 */
const requireAuthTestCases = (
  userIdType: UserIdType,
) => `  it('throws when there is no current user', () => {
    const mockExecution = mockRedwoodDirective(requireAuth, { context: {} })

    expect(mockExecution).toThrowError("You don't have permission to do that.")
  })

  it('does not throw when there is a current user', () => {
    // The mocked user should have the same shape as what getCurrentUser()
    // in api/src/lib/auth returns
    const mockExecution = mockRedwoodDirective(requireAuth, {
      context: { currentUser: { id: ${userIdType === 'number' ? '1' : "'1'"} } },
    })

    expect(mockExecution).not.toThrowError()
  })`

/**
 * Exported for testing
 *
 * @param content - The contents of requireAuth.test.{ts,js}
 * @param userIdType - The type of the mocked user's `id`
 * @returns The content with the stub test case replaced, or `undefined` if
 *   the unmodified stub test case isn't part of the content
 */
export const replaceStubRequireAuthTestCase = (
  content: string,
  userIdType: UserIdType = 'string',
) => {
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  const normalizedContent = content.replaceAll('\r\n', '\n')

  if (!normalizedContent.includes(STUB_REQUIRE_AUTH_TEST_CASE)) {
    return undefined
  }

  return normalizedContent
    .replace(STUB_REQUIRE_AUTH_TEST_CASE, requireAuthTestCases(userIdType))
    .replaceAll('\n', eol)
}

/**
 * New Cedar apps ship with a test for the `requireAuth` directive that
 * asserts the behavior of the stub `requireAuth` function. Setting up auth
 * replaces that stub, so this task replaces the stub test case with test
 * cases matching the real implementation. The test is only updated when
 * setup writes `api/src/lib/auth.{ts,js}` (for example, not when the user
 * declines overwriting existing files). Test files that don't contain the
 * unmodified stub test case are left as they are.
 *
 * @param userIdType - The type of `id` on the user that `getCurrentUser()`
 *   returns. The mocked user has to match it for the test to type-check
 */
export const updateRequireAuthTest = <
  Renderer extends typeof ListrRenderer,
  FallbackRenderer extends typeof ListrRenderer,
>(
  userIdType?: UserIdType,
) => ({
  title: 'Updating requireAuth directive test...',
  task: (
    ctx: AuthGeneratorCtx,
    task: ListrTaskWrapper<AuthGeneratorCtx, Renderer, FallbackRenderer>,
  ) => {
    if (!ctx.apiAuthLibWritten) {
      task.skip(
        'Keeping the requireAuth directive test as is, because the existing ' +
          'requireAuth implementation is kept',
      )
      return
    }

    const testFilePath = ['ts', 'js']
      .map((ext) =>
        path.join(
          getPaths().api.directives,
          'requireAuth',
          `requireAuth.test.${ext}`,
        ),
      )
      .find((filePath) => fs.existsSync(filePath))

    if (!testFilePath) {
      task.skip('No requireAuth directive test found')
      return
    }

    const content = fs.readFileSync(testFilePath, 'utf-8')
    const newContent = replaceStubRequireAuthTestCase(content, userIdType)

    if (newContent === undefined) {
      task.skip('Keeping the customized requireAuth directive test as is')
      return
    }

    fs.writeFileSync(testFilePath, newContent)
  },
})

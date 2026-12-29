import fs from 'node:fs'
import path from 'path'

import { standardAuthHandler } from '@cedarjs/cli-helpers/auth/setupHelpers'
import { getPaths } from '@cedarjs/cli-helpers/paths'

import type { Args } from './setup.js'

export async function handler({ force: forceArg, verbose }: Args) {
  const { version } = JSON.parse(
    fs.readFileSync(
      path.resolve(import.meta.dirname, '../package.json'),
      'utf-8',
    ),
  )

  standardAuthHandler({
    basedir: import.meta.dirname,
    forceArg,
    verbose,
    provider: 'supertokens',
    authDecoderImport:
      "import { authDecoder } from '@cedarjs/auth-supertokens-api'",
    apiPackages: [
      `@cedarjs/auth-supertokens-api@${version}`,
      'supertokens-node@^15',
    ],
    webPackages: [
      `@cedarjs/auth-supertokens-web@${version}`,
      'supertokens-auth-react@~0.34.0',
      'supertokens-web-js@~0.7.0',
    ],
    extraTasks: [addRoutingLogic],
    notes: [
      "We've implemented SuperToken's EmailPassword with Social / Enterprise (OAuth 2.0, SAML) login recipe,",
      'but feel free to switch to something that better fits your needs. See https://supertokens.com/docs/guides.',
      '',
      "To get things working, you'll need to add quite a few env vars to your .env file.",
      'See https://cedarjs.com/docs/auth/supertokens for a full walkthrough.',
    ],
  })
}

// Exported for testing.
export const addRoutingLogic = {
  title: `Adding SuperTokens routing logic to Routes.{jsx,tsx}...`,
  task: () => {
    const routesPath = getPaths().web.routes

    let content = fs.readFileSync(routesPath, 'utf-8')

    // Remove the old setup if it's there.
    content = content
      .replace("import SuperTokens from 'supertokens-auth-react'\n", '')
      .replace(/[ \t]*if \(SuperTokens.canHandleRoute\(\)\) {[^}]+}\n/, '')

    if (!/\s*if\s*\(canHandleRoute\(PreBuiltUI\)\)\s*\{/.test(content)) {
      let hasImportedSuperTokensFunctions = false

      content = content
        .split('\n')
        .reduce<string[]>((acc, line) => {
          // Add the SuperTokens import before the first import from a RedwoodJS package.
          if (
            !hasImportedSuperTokensFunctions &&
            line.includes('import') &&
            line.includes('@cedarjs')
          ) {
            acc.push(
              "import { canHandleRoute, getRoutingComponent } from 'supertokens-auth-react/ui'",
            )
            acc.push('')

            hasImportedSuperTokensFunctions = true
          }

          acc.push(line)

          return acc
        }, [])
        .join('\n')
      content = content.replace(
        /import \{ useAuth \} from '(\.\/auth(?:\.js)?)'/,
        "import { useAuth, PreBuiltUI } from '$1'",
      )

      content = content.replace(
        /const Routes = \(\) => \{\n/,
        'const Routes = () => {\n' +
          '  if (canHandleRoute(PreBuiltUI)) {\n' +
          '    return getRoutingComponent(PreBuiltUI)\n' +
          '  }\n',
      )

      fs.writeFileSync(routesPath, content)
    }
  },
}

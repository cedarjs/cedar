import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

import execa from 'execa'
import { Listr } from 'listr2'

import { prettify, colors as c } from '@cedarjs/cli-helpers'
import { install } from '@cedarjs/cli-helpers/packageManager'
import { getConfig, getConfigPath } from '@cedarjs/project-config'
import { getPackageManager } from '@cedarjs/project-config/packageManager'
import { errorTelemetry } from '@cedarjs/telemetry'

import { getPaths, transformTSToJS, writeFile } from '../../lib/index.js'
import { isTypeScriptProject } from '../../lib/project.js'

import { command, description, EXPERIMENTAL_TOPIC_ID } from './setupRsc.js'
import { printTaskEpilogue } from './util.js'

/**
 * Returns the react-server-dom-webpack version that the project's installed
 * `@cedarjs/vite` package expects, read from its peer dependencies (or its
 * dependencies, for `@cedarjs/vite` versions that list it there).
 */
function getRsdwVersion(webBase: string): string {
  const require = createRequire(path.join(webBase, 'package.json'))
  const vitePackageJsonPath = require.resolve('@cedarjs/vite/package.json')
  const vitePackageJson: unknown = JSON.parse(
    fs.readFileSync(vitePackageJsonPath, 'utf-8'),
  )

  const version =
    getRsdwVersionFromField(vitePackageJson, 'peerDependencies') ??
    getRsdwVersionFromField(vitePackageJson, 'dependencies')

  if (!version) {
    throw new Error(
      'Could not determine which version of react-server-dom-webpack to ' +
        `install from ${vitePackageJsonPath}`,
    )
  }

  return version
}

function getRsdwVersionFromField(
  packageJson: unknown,
  field: string,
): string | undefined {
  if (typeof packageJson !== 'object' || packageJson === null) {
    return undefined
  }

  const deps: unknown = Reflect.get(packageJson, field)

  if (typeof deps !== 'object' || deps === null) {
    return undefined
  }

  const version: unknown = Reflect.get(deps, 'react-server-dom-webpack')

  return typeof version === 'string' ? version : undefined
}

export const handler = async ({
  force,
  verbose,
}: {
  force: boolean
  verbose: boolean
}) => {
  const rwPaths = getPaths()
  const configTomlPath = getConfigPath()
  const configContent = fs.readFileSync(configTomlPath, 'utf-8')
  const ext = path.extname(rwPaths.web.entryClient || '')

  const tasks = new Listr(
    [
      {
        title: 'Check prerequisites',
        task: () => {
          if (!rwPaths.web.entryClient || !rwPaths.web.viteConfig) {
            throw new Error('Vite needs to be setup before you can enable RSCs')
          }

          if (!getConfig().experimental?.streamingSsr?.enabled) {
            throw new Error(
              'The Streaming SSR experimental feature must be enabled before you can enable RSCs',
            )
          }

          if (!isTypeScriptProject()) {
            throw new Error(
              'RSCs are only supported in TypeScript projects at this time',
            )
          }
        },
      },
      {
        title: 'Adding config to cedar.toml...',
        task: (
          _ctx: unknown,
          task: { skip: (msg: string) => void; output: string },
        ) => {
          if (!configContent.includes('[experimental.rsc]')) {
            writeFile(
              configTomlPath,
              configContent.concat('\n[experimental.rsc]\n  enabled = true\n'),
              {
                overwriteExisting: true, // cedar.toml always exists
              },
            )
          } else {
            if (force) {
              task.output = 'Overwriting config in cedar.toml'

              writeFile(
                configTomlPath,
                configContent.replace(
                  // Enable if it's currently disabled
                  '\n[experimental.rsc]\n  enabled = false\n',
                  '\n[experimental.rsc]\n  enabled = true\n',
                ),
                {
                  overwriteExisting: true, // cedar.toml always exists
                },
              )
            } else {
              task.skip(
                'The [experimental.rsc] config block already exists in your ' +
                  'cedar.toml file.',
              )
            }
          }
        },
        rendererOptions: { persistentOutput: true },
      },
      {
        title: `Overwriting entry.client${ext}...`,
        task: async () => {
          const entryClientTemplate = fs.readFileSync(
            path.resolve(
              import.meta.dirname,
              'templates',
              'rsc',
              'entry.client.tsx.template',
            ),
            'utf-8',
          )
          // entryClient is guaranteed non-null by the 'Check prerequisites' task
          const entryClient = rwPaths.web.entryClient ?? ''
          const entryClientContent = isTypeScriptProject()
            ? entryClientTemplate
            : await transformTSToJS(entryClient, entryClientTemplate)

          writeFile(entryClient, entryClientContent, {
            overwriteExisting: true,
          })
        },
      },
      {
        title: `Overwriting entry.server${ext}...`,
        task: async () => {
          const entryServerTemplate = fs.readFileSync(
            path.resolve(
              import.meta.dirname,
              'templates',
              'rsc',
              'entry.server.tsx.template',
            ),
            'utf-8',
          )
          // Can't use rwPaths.web.entryServer because it might not be not created yet
          const entryServerPath = path.join(
            rwPaths.web.src,
            `entry.server${ext}`,
          )
          const entryServerContent = isTypeScriptProject()
            ? entryServerTemplate
            : await transformTSToJS(entryServerPath, entryServerTemplate)

          writeFile(entryServerPath, entryServerContent, {
            overwriteExisting: true,
          })
        },
      },
      {
        title: `Overwriting Document${ext}...`,
        task: async () => {
          const documentTemplate = fs.readFileSync(
            path.resolve(
              import.meta.dirname,
              'templates',
              'rsc',
              'Document.tsx.template',
            ),
            'utf-8',
          )
          const documentPath = path.join(rwPaths.web.src, `Document${ext}`)
          const documentContent = isTypeScriptProject()
            ? documentTemplate
            : await transformTSToJS(documentPath, documentTemplate)

          writeFile(documentPath, documentContent, {
            overwriteExisting: true,
          })
        },
      },
      {
        title: 'Adding Pages...',
        task: async () => {
          const homePageTemplate = fs.readFileSync(
            path.resolve(
              import.meta.dirname,
              'templates',
              'rsc',
              'HomePage.tsx.template',
            ),
            'utf-8',
          )
          const homePagePath = path.join(
            rwPaths.web.pages,
            'HomePage',
            'HomePage.tsx',
          )

          writeFile(homePagePath, homePageTemplate, {
            overwriteExisting: force,
          })

          const aboutPageTemplate = fs.readFileSync(
            path.resolve(
              import.meta.dirname,
              'templates',
              'rsc',
              'AboutPage.tsx.template',
            ),
            'utf-8',
          )
          const aboutPagePath = path.join(
            rwPaths.web.pages,
            'AboutPage',
            'AboutPage.tsx',
          )

          writeFile(aboutPagePath, aboutPageTemplate, {
            overwriteExisting: force,
          })
        },
      },
      {
        title: 'Adding Counter.tsx...',
        task: async () => {
          const counterTemplate = fs.readFileSync(
            path.resolve(
              import.meta.dirname,
              'templates',
              'rsc',
              'Counter.tsx.template',
            ),
            'utf-8',
          )
          const counterPath = path.join(
            rwPaths.web.components,
            'Counter',
            'Counter.tsx',
          )

          writeFile(counterPath, counterTemplate, {
            overwriteExisting: force,
          })
        },
      },
      {
        title: 'Adding AboutCounter.tsx...',
        task: async () => {
          const counterTemplate = fs.readFileSync(
            path.resolve(
              import.meta.dirname,
              'templates',
              'rsc',
              'AboutCounter.tsx.template',
            ),
            'utf-8',
          )
          const counterPath = path.join(
            rwPaths.web.components,
            'Counter',
            'AboutCounter.tsx',
          )

          writeFile(counterPath, counterTemplate, {
            overwriteExisting: force,
          })
        },
      },
      {
        title: 'Adding CSS files...',
        task: async () => {
          const cssFiles = [
            {
              template: 'Counter.css.template',
              path: ['components', 'Counter', 'Counter.css'],
            },
            {
              template: 'Counter.module.css.template',
              path: ['components', 'Counter', 'Counter.module.css'],
            },
            {
              template: 'HomePage.css.template',
              path: ['pages', 'HomePage', 'HomePage.css'],
            },
            {
              template: 'HomePage.module.css.template',
              path: ['pages', 'HomePage', 'HomePage.module.css'],
            },
            {
              template: 'AboutPage.css.template',
              path: ['pages', 'AboutPage', 'AboutPage.css'],
            },
          ]

          cssFiles.forEach((file) => {
            const template = fs.readFileSync(
              path.resolve(
                import.meta.dirname,
                'templates',
                'rsc',
                file.template,
              ),
              'utf-8',
            )
            const filePath = path.join(rwPaths.web.src, ...file.path)

            writeFile(filePath, template, {
              overwriteExisting: force,
            })
          })
        },
      },
      {
        title: 'Adding Layout...',
        task: async () => {
          const layoutTemplate = fs.readFileSync(
            path.resolve(
              import.meta.dirname,
              'templates',
              'rsc',
              'NavigationLayout.tsx.template',
            ),
            'utf-8',
          )
          const layoutPath = path.join(
            rwPaths.web.layouts,
            'NavigationLayout',
            'NavigationLayout.tsx',
          )

          writeFile(layoutPath, layoutTemplate, { overwriteExisting: force })

          const cssTemplate = fs.readFileSync(
            path.resolve(
              import.meta.dirname,
              'templates',
              'rsc',
              'NavigationLayout.css.template',
            ),
            'utf-8',
          )
          const cssPath = path.join(
            rwPaths.web.layouts,
            'NavigationLayout',
            'NavigationLayout.css',
          )

          writeFile(cssPath, cssTemplate, { overwriteExisting: force })
        },
      },
      {
        title: 'Overwriting index.css...',
        task: async () => {
          const template = fs.readFileSync(
            path.resolve(
              import.meta.dirname,
              'templates',
              'rsc',
              'index.css.template',
            ),
            'utf-8',
          )
          const filePath = path.join(rwPaths.web.src, 'index.css')

          writeFile(filePath, template, {
            overwriteExisting: true,
          })
        },
      },
      {
        title: 'Add React experimental types...',
        task: async () => {
          const tsconfigPath = path.join(rwPaths.web.base, 'tsconfig.json')
          const tsconfig = JSON.parse(fs.readFileSync(tsconfigPath, 'utf-8'))

          if (tsconfig.compilerOptions.types.includes('react/experimental')) {
            return
          }

          tsconfig.compilerOptions.types.push('react/experimental')

          writeFile(
            tsconfigPath,
            await prettify('tsconfig.json', JSON.stringify(tsconfig, null, 2)),
            {
              overwriteExisting: true,
            },
          )
        },
      },
      {
        title: 'Overwriting routes...',
        task: async () => {
          const routesTemplate = fs.readFileSync(
            path.resolve(
              import.meta.dirname,
              'templates',
              'rsc',
              'Routes.tsx.template',
            ),
            'utf-8',
          )

          writeFile(rwPaths.web.routes, routesTemplate, {
            overwriteExisting: true,
          })
        },
      },
      {
        title: 'Updating React version and adding react-server-dom-webpack...',
        task: async () => {
          // Fetch the web package.json from the main branch
          const canaryWebPackageJsonUrl =
            'https://raw.githubusercontent.com/cedarjs/cedar/main/packages/create-cedar-app/templates/ts/web/package.json'
          const response = await fetch(canaryWebPackageJsonUrl)
          const canaryPackageJson = await response.json()

          // Read current package.json files
          const currentRootPackageJsonPath = path.join(
            rwPaths.base,
            'package.json',
          )
          const currentRootPackageJson = JSON.parse(
            fs.readFileSync(currentRootPackageJsonPath, 'utf-8'),
          )
          const currentWebPackageJsonPath = path.join(
            rwPaths.web.base,
            'package.json',
          )
          const currentWebPackageJson = JSON.parse(
            fs.readFileSync(currentWebPackageJsonPath, 'utf-8'),
          )

          // Update the versions to match
          const packagesToUpdate = ['react', 'react-dom']
          for (const packageName of packagesToUpdate) {
            currentRootPackageJson.resolutions ||= {}
            currentRootPackageJson.resolutions[packageName] =
              canaryPackageJson.dependencies[packageName]
            currentWebPackageJson.dependencies[packageName] =
              canaryPackageJson.dependencies[packageName]
          }

          // react-server-dom-webpack is an optional peer dependency of
          // @cedarjs/router and @cedarjs/vite, so RSC apps install it
          // themselves
          currentWebPackageJson.dependencies['react-server-dom-webpack'] =
            getRsdwVersion(rwPaths.web.base)

          writeFile(
            currentWebPackageJsonPath,
            JSON.stringify(currentWebPackageJson, null, 2),
            {
              overwriteExisting: true,
            },
          )

          // Run the package manager's install command to apply the changes
          const pm = getPackageManager()
          await execa(pm, [install()], { cwd: getPaths().web.base })
        },
      },
      {
        task: () => {
          printTaskEpilogue(command, description, EXPERIMENTAL_TOPIC_ID)
        },
      },
    ],
    {
      rendererOptions: { collapseSubtasks: false, persistentOutput: true },
      renderer: verbose ? 'verbose' : 'default',
    },
  )

  try {
    await tasks.run()
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e)
    const exitCode =
      e instanceof Error && 'exitCode' in e && typeof e.exitCode === 'number'
        ? e.exitCode
        : 1
    errorTelemetry(process.argv, message)
    console.error(c.error(message))
    process.exit(exitCode)
  }
}

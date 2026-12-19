import fs from 'node:fs'
import path from 'node:path'

import { Listr } from 'listr2'
import { format } from 'prettier'

import { colors } from '@cedarjs/cli-helpers/colors'
import { getPrettierOptions } from '@cedarjs/cli-helpers/fileHelpers'
import { runBinSync } from '@cedarjs/cli-helpers/packageManager/exec'
import { setTomlSetting } from '@cedarjs/cli-helpers/project'
import { getConfig, getPaths } from '@cedarjs/project-config'

import { runTransform } from '../../../../../lib/runTransform.js'

import type { Args } from './fragments.js'

export const command = 'fragments'
export const description = 'Set up Fragments for GraphQL'

export async function handler({ force }: Args) {
  const tasks = new Listr(
    [
      {
        title:
          'Update Redwood Project Configuration to enable GraphQL Fragments',
        skip: () => {
          if (force) {
            // Never skip when --force is used
            return false
          }

          const config = getConfig()
          if (config.graphql.fragments) {
            return 'GraphQL Fragments are already enabled.'
          }

          return false
        },
        task: () => {
          setTomlSetting('graphql', 'fragments', true)
        },
      },
      {
        title: 'Generate possibleTypes.ts',
        task: () => {
          runBinSync('cedar', ['generate', 'types'], { stdio: 'ignore' })
        },
      },
      {
        title: 'Import possibleTypes in App.tsx',
        task: () => {
          return runTransform({
            transformPath: path.join(
              import.meta.dirname,
              'appImportTransform.js',
            ),
            targetPaths: [getPaths().web.app],
          })
        },
      },
      {
        title: 'Add possibleTypes to the GraphQL cache config',
        task: async () => {
          const transformResult = await runTransform({
            transformPath: path.join(
              import.meta.dirname,
              'appGqlConfigTransform.js',
            ),
            targetPaths: [getPaths().web.app],
          })

          if (transformResult.error) {
            throw new Error(transformResult.error)
          }

          const appPath = getPaths().web.app
          const source = fs.readFileSync(appPath, 'utf-8')

          const prettierOptions = await getPrettierOptions()

          const prettifiedApp = await format(source, {
            ...prettierOptions,
            parser: 'babel-ts',
          })

          fs.writeFileSync(getPaths().web.app, prettifiedApp, 'utf-8')
        },
      },
    ],
    { rendererOptions: { collapseSubtasks: false } },
  )

  try {
    await tasks.run()
  } catch (e) {
    console.error(colors.error(e instanceof Error ? e.message : String(e)))
    const exitCode =
      typeof e === 'object' &&
      e !== null &&
      'exitCode' in e &&
      typeof e.exitCode === 'number'
        ? e.exitCode
        : 0
    process.exit(exitCode || 1)
  }
}

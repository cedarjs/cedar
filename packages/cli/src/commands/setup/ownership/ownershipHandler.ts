import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { Listr } from 'listr2'
import { format } from 'prettier'
import { terminalLink } from 'termi-link'

import { colors as c } from '@cedarjs/cli-helpers/colors'
import { getPrettierOptions } from '@cedarjs/cli-helpers/fileHelpers'
import { addApiPackages } from '@cedarjs/cli-helpers/installHelpers'
import { formatCedarCommand } from '@cedarjs/cli-helpers/packageManager/display'
import { runBinSync } from '@cedarjs/cli-helpers/packageManager/exec'
import { errorTelemetry } from '@cedarjs/telemetry'

import { getPaths } from '../../../lib/index.js'
import { isTypeScriptProject } from '../../../lib/project.js'
import { runTransform } from '../../../lib/runTransform.js'
import { getSchemaDefinitions } from '../../../lib/schemaHelpers.js'

import { findOwners } from './findOwners.js'
import type { Owners } from './findOwners.js'

const DOCS_URL = 'https://cedarjs.com/docs/ownership'

const CODEMOD_ERRORS: Record<string, string> = {
  CEDAR_CODEMOD_ERR_TENANCY:
    'This app uses @cedarjs/tenancy, which already scopes its queries to an ' +
    'organization. The two can’t be combined.',
  CEDAR_CODEMOD_ERR_OLD_FORMAT:
    'It looks like your api/src/lib/db file is using the old format. Please ' +
    'update it as per the v8 upgrade guide, then run ' +
    `\`${formatCedarCommand(['setup', 'ownership'])}\` again.`,
}

export const handler = async () => {
  const paths = getPaths()
  const { datamodel } = await getSchemaDefinitions()
  const userId = datamodel.models
    .find(({ name }) => name === 'User')
    ?.fields.find(({ isId }) => isId)

  // Checked before anything is written
  if (userId?.type !== 'String') {
    console.error(
      c.error(
        userId
          ? '`User` has to have a string id, such as ' +
              '`id String @id @default(uuid(7))`. See ' +
              'https://cedarjs.com/docs/tenancy#string-user-ids for how to ' +
              'change it.'
          : 'There is no `User` model with an id in your Prisma schema. Set ' +
              'up auth first, for example with ' +
              `\`${formatCedarCommand(['setup', 'auth', 'dbAuth'])}\`.`,
      ),
    )
    process.exit(1)
  }

  const owners = findOwners(datamodel.models)
  const dbPath = path.join(
    paths.api.lib,
    `db.${isTypeScriptProject() ? 'ts' : 'js'}`,
  )
  const packageJson = await import(
    pathToFileURL(path.join(paths.base, 'package.json')).href,
    { with: { type: 'json' } }
  )
  const cedarVersion =
    packageJson.default.devDependencies['@cedarjs/core'] ?? 'latest'

  let isAlreadySetUp = false

  const tasks = new Listr(
    [
      // First, because it's the step that can refuse
      {
        title: 'Adding the ownership extension to api/src/lib/db...',
        task: async (_ctx, task) => {
          const original = fs.readFileSync(dbPath, 'utf-8')
          const { error, ok, nochange } = await runTransform({
            transformPath: path.join(import.meta.dirname, 'dbCodemod.js'),
            targetPaths: [dbPath],
            options: { owners },
          })

          // A file that can't be parsed gives no message, and is counted as
          // neither changed nor unchanged
          if (error || ok + nochange === 0) {
            throw new Error(
              CODEMOD_ERRORS[error ?? ''] ??
                'Could not update api/src/lib/db. See ' +
                  `${DOCS_URL} for how to add the extension by hand.`,
            )
          }

          const source = fs.readFileSync(dbPath, 'utf-8')
          if (source === original) {
            isAlreadySetUp = true
            task.skip('api/src/lib/db already has the ownership extension')
            return
          }

          const options = await getPrettierOptions()
          fs.writeFileSync(
            dbPath,
            await format(source, { ...options, filepath: dbPath }),
          )
        },
      },
      {
        ...addApiPackages([`@cedarjs/ownership@${cedarVersion}`]),
        title: 'Adding @cedarjs/ownership to your api side...',
      },
      {
        title: 'Linting api/src/lib/db...',
        skip: () => isAlreadySetUp,
        task: (_ctx, task) => {
          // Sorts the imports the way the app's lint rules want them
          try {
            runBinSync('eslint', ['--fix', dbPath], { cwd: paths.base })
          } catch {
            task.skip(
              'api/src/lib/db still has lint errors. Run ' +
                `${formatCedarCommand(['lint'])} to see them.`,
            )
          }
        },
      },
      {
        title: 'Next steps...',
        // `owners` is only right for a db file that didn't have them yet
        skip: () => isAlreadySetUp,
        task: (_ctx, task) => {
          task.title = getNextSteps(owners)
        },
      },
    ],
    { rendererOptions: { collapseSubtasks: false } },
  )

  try {
    await tasks.run()
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    errorTelemetry(process.argv, message)
    console.error(c.error(message))
    process.exit(1)
  }
}

export function getNextSteps({ models, undecided }: Owners) {
  const owned = Object.entries(models).map(([model, owner]) =>
    typeof owner === 'string'
      ? `            ${model}: by its ${owner}`
      : `            ${model}: through its ${owner.through}`,
  )
  const lines = ['Next steps...', '']

  if (owned.length > 0) {
    lines.push(
      '          Queries on these models now only reach the current user’s rows.',
      '          Check that it’s right in api/src/lib/db:',
      '',
      ...owned,
      '',
    )
  }
  if (undecided.length > 0) {
    lines.push(
      c.warning(
        `          Your app won’t start until you say who owns: ${undecided.join(', ')}`,
      ),
      '          Add each one to `models` or `unscoped` in api/src/lib/db.',
      '',
    )
  }

  lines.push(
    '          Code that runs without a signed-in user, such as jobs, seeds and',
    '          scripts, has to use db.$forUser(userId) or db.$forAllUsers().',
    '',
    `          ${terminalLink('', DOCS_URL)}`,
  )

  return lines.join('\n')
}

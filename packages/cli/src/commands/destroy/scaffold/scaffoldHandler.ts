import { parse } from '@babel/parser'
import { Listr } from 'listr2'

import { colors as c } from '@cedarjs/cli-helpers/colors'
import { recordTelemetryAttributes } from '@cedarjs/cli-helpers/telemetry'

import {
  deleteFilesTask,
  getPaths,
  readFile,
  removeRoutesFromRoutesContent,
  writeFile,
} from '../../../lib/index.js'
import { verifyModelName } from '../../../lib/schemaHelpers.js'
import {
  files,
  getScaffoldLayoutNames,
  routes as scaffoldRoutes,
  splitPathAndModel,
} from '../../generate/scaffold/scaffoldHandler.js'

interface ScaffoldTaskArgs {
  model: string
  path?: string
  tests?: boolean
  nestScaffoldByModel?: boolean
}

/**
 * Removes `name` from the imports of `source` in `code`. The file is parsed to
 * find the exact text to remove, and everything else, including formatting
 * and comments, is kept as it is. An import that only has `name` is removed
 * completely
 */
const removeNamedImport = (code: string, source: string, name: string) => {
  const program = parse(code, {
    sourceType: 'module',
    plugins: ['jsx', 'typescript'],
  }).program

  for (const statement of program.body) {
    if (
      statement.type !== 'ImportDeclaration' ||
      statement.source.value !== source
    ) {
      continue
    }

    const specifiers = statement.specifiers
    // Aliased imports (`Set as RouteSet`) are left alone, since the code
    // still uses the alias
    const index = specifiers.findIndex(
      (specifier) =>
        specifier.type === 'ImportSpecifier' &&
        specifier.imported.type === 'Identifier' &&
        specifier.imported.name === name &&
        specifier.local.name === name,
    )

    if (index === -1) {
      continue
    }

    const specifier = specifiers[index]
    let start: number
    let end: number

    if (specifiers.length === 1) {
      // The whole import, and the line break after it
      start = statement.start ?? 0
      end = statement.end ?? 0
      if (code[end] === '\n') {
        end++
      }
    } else if (index === specifiers.length - 1) {
      // The last name, and the comma before it
      start = specifiers[index - 1].end ?? 0
      end = specifier.end ?? 0
    } else {
      // Any other name, up to the next one
      start = specifier.start ?? 0
      end = specifiers[index + 1].start ?? 0
    }

    return code.slice(0, start) + code.slice(end)
  }

  return code
}

const removeSetImport = (routesContent: string) => {
  // The scaffold generator adds `Set`, and `PrivateSet` in apps with auth.
  // Each is removed from the router import once nothing renders it
  const unusedNames = ['Set', 'PrivateSet'].filter(
    (name) => !new RegExp(`<${name}\\b`).test(routesContent),
  )

  try {
    return unusedNames.reduce(
      (content, name) => removeNamedImport(content, '@cedarjs/router', name),
      routesContent,
    )
  } catch {
    // The imports are kept when the file can't be parsed
    return routesContent
  }
}

const removeLayoutImport = (
  routesContent: string,
  model: string,
  scaffoldPath = '',
) => {
  const { importName, importPath } = getScaffoldLayoutNames(model, scaffoldPath)

  // Matches the import with either quote style and an optional semicolon
  const importLayout = new RegExp(
    `(\\s*)import ${importName} from (['"])${importPath}\\2;?(\\s*)`,
  )

  // The import can be the first or the last one in its group. Keeping the
  // longest space around it keeps the empty line between the groups
  return routesContent.replace(
    importLayout,
    (_match, before: string, _quote, after: string) =>
      before.length > after.length ? before : after,
  )
}

/**
 * Removes the routes, and the Set and layout imports, from the routes file.
 *
 * All of it goes into a single write. Vite's file watcher ignores changes to a
 * file for 50 ms after it has reported one. So if a dev server is running, and
 * the file is written again within that time, Vite can read the file before the
 * last write, and keep serving what it read until the file changes again.
 *
 * The routes are looked up before the file is read, so that nothing is awaited
 * between the read and the write. Edits saved during the lookup are kept.
 */
const removeScaffoldRoutes = async ({
  model,
  path,
  nestScaffoldByModel,
}: ScaffoldTaskArgs) => {
  const routes = await scaffoldRoutes({
    model,
    path,
    nestScaffoldByModel,
    createPage: true,
  })
  const routesPath = getPaths().web.routes
  const routesContent = readFile(routesPath)

  let newRoutesContent = removeRoutesFromRoutesContent(
    routesContent,
    routes.map(extractRouteName),
    getScaffoldLayoutNames(model, path).importName,
  )
  newRoutesContent = removeSetImport(newRoutesContent)
  newRoutesContent = removeLayoutImport(newRoutesContent, model, path)

  if (newRoutesContent !== routesContent) {
    writeFile(routesPath, newRoutesContent, { overwriteExisting: true })
  }
}

export const tasks = ({
  model,
  path,
  tests,
  nestScaffoldByModel,
}: ScaffoldTaskArgs) =>
  new Listr(
    [
      {
        title: 'Destroying scaffold files...',
        task: async () => {
          const f = await files({
            model,
            path,
            tests,
            nestScaffoldByModel,
            // The scaffold has this page if the model's records could be
            // created through GraphQL when it was generated
            createPage: true,
          })

          return deleteFilesTask(f)
        },
      },
      {
        title: 'Cleaning up scaffold routes...',
        task: async () =>
          removeScaffoldRoutes({ model, path, nestScaffoldByModel }),
      },
    ],
    { rendererOptions: { collapseSubtasks: false }, exitOnError: true },
  )

export const handler = async ({ model: modelArg }: { model: string }) => {
  recordTelemetryAttributes({
    command: 'destory scaffold',
  })
  const { model, path } = splitPathAndModel(modelArg)
  try {
    const { name } = await verifyModelName({ name: model, isDestroyer: true })
    await tasks({ model: name, path }).run()
  } catch (e) {
    console.log(c.error(e instanceof Error ? e.message : String(e)))
  }
}

const extractRouteName = (route: string): string => {
  const match = route.match(/.*name="?(?<routeName>\w+)"?/)
  if (!match?.groups?.routeName) {
    throw new Error(`Could not extract route name from route: ${route}`)
  }
  return match.groups.routeName
}

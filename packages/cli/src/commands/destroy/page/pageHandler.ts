import camelcase from 'camelcase'
import { Listr } from 'listr2'
import pascalcase from 'pascalcase'

import { colors as c } from '@cedarjs/cli-helpers/colors'
import { recordTelemetryAttributes } from '@cedarjs/cli-helpers/telemetry'

import { deleteFilesTask, removePageRouteTask } from '../../../lib/index.js'
import { pathName } from '../../generate/helpers.js'
import {
  files as pageFiles,
  paramVariants as templateVars,
} from '../../generate/page/pageHandler.js'

interface PageHandlerArgs {
  name: string
  path?: string
}

export const tasks = ({ name, path }: PageHandlerArgs) =>
  new Listr(
    [
      {
        title: 'Destroying page files...',
        task: async () => {
          const p = pathName(path, name)
          const f = await pageFiles({
            name,
            path: p,
            stories: true,
            tests: true,
            ...templateVars(p),
          })
          return deleteFilesTask(f)
        },
      },
      {
        title: 'Cleaning up routes file...',
        task: async () =>
          removePageRouteTask(camelcase(name), `${pascalcase(name)}Page`),
      },
    ],
    { rendererOptions: { collapseSubtasks: false }, exitOnError: true },
  )

export const handler = async ({ name, path }: PageHandlerArgs) => {
  recordTelemetryAttributes({
    command: 'destroy page',
  })
  const t = tasks({ name, path })
  try {
    await t.run()
  } catch (e) {
    console.log(c.error(e instanceof Error ? e.message : String(e)))
  }
}

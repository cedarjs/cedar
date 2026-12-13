import fs from 'node:fs'
import path from 'node:path'

import { Listr } from 'listr2'
import prompts from 'prompts'

import { recordTelemetryAttributes, colors as c } from '@cedarjs/cli-helpers'
import { projectRootIsEsm } from '@cedarjs/project-config'
import { errorTelemetry } from '@cedarjs/telemetry'

import {
  addPackagesTask,
  getPaths,
  printSetupNotes,
} from '../../../../lib/index.js'
// @ts-expect-error - No types for JS file
import { addFilesTask } from '../helpers/index.js'
import { DEPLOY, ECOSYSTEM, MAINTENANCE } from '../templates/baremetal.js'

export const configFilename = 'deploy.toml'

/**
 * The pm2 ecosystem config uses `module.exports`. An ESM project's root
 * package.json has `"type": "module"`, which makes Node load a `.js` file as
 * an ES module, so ESM projects get a `.cjs` file instead.
 */
export const ecosystemConfigFilename = () =>
  projectRootIsEsm() ? 'ecosystem.config.cjs' : 'ecosystem.config.js'

const setupFiles = () => [
  {
    path: path.join(getPaths().base, configFilename),
    content: DEPLOY,
  },
  {
    path: path.join(getPaths().base, ecosystemConfigFilename()),
    content: ECOSYSTEM,
  },
  {
    path: path.join(getPaths().web.src, 'maintenance.html'),
    content: MAINTENANCE,
  },
]

const notes = [
  'You are almost ready to go BAREMETAL!',
  '',
  'See https://cedarjs.com/docs/deploy/baremetal for the remaining',
  'config and setup required before you can perform your first deploy.',
]

export const handler = async ({ force }: { force: boolean }) => {
  recordTelemetryAttributes({
    command: 'setup deploy baremetal',
    force,
  })

  // Warn users on Yarn PnP that the generated PM2 config most likely won't work
  // out of the box
  if (fs.existsSync(path.join(getPaths().base, '.pnp.cjs'))) {
    console.warn(
      c.warning(
        "Your project uses Yarn PnP (Plug'n'Play), which is not officially " +
          'supported for Baremetal deployments. The generated ' +
          `${ecosystemConfigFilename()} file uses node_modules/.bin/cedar as the PM2 ` +
          'script path, which will most likely not work under PnP.\n\n' +
          'You will need to manually configure the server. See also the ' +
          'packageManagerCommand field in deploy.toml.',
      ),
    )
    console.log()

    const { confirmed } = await prompts({
      type: 'confirm',
      name: 'confirmed',
      message: 'Generate the default config anyway? (You can edit it later)',
    })

    if (!confirmed) {
      console.log('Aborting baremetal setup.')
      return
    }

    console.log()
  }

  const tasks = new Listr(
    [
      await addPackagesTask({
        packages: ['node-ssh'],
        devDependency: true,
      }),
      addFilesTask({
        files: setupFiles(),
        force,
      }),
      printSetupNotes(notes),
    ],
    { rendererOptions: { collapseSubtasks: false } },
  )
  try {
    await tasks.run()
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    errorTelemetry(process.argv, message)
    console.error(c.error(message))
    const exitCode =
      e instanceof Error && 'exitCode' in e && typeof e.exitCode === 'number'
        ? e.exitCode
        : 1
    process.exit(exitCode)
  }
}

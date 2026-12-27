import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import type { ExecaError } from 'execa'
import execa from 'execa'
import { isGreaterThanOrEqual, isLessThan, tryParse } from 'verkit'

import { colors as c } from '@cedarjs/cli-helpers/colors'
import { transformTSToJS } from '@cedarjs/cli-helpers/fileHelpers'
import { isTypeScriptProject } from '@cedarjs/cli-helpers/project'
import { getPaths } from '@cedarjs/project-config'
import { errorTelemetry } from '@cedarjs/telemetry'

import type { StorybookYargsOptions } from '../types.js'

const readFile = (target: fs.PathOrFileDescriptor) =>
  fs.readFileSync(target, { encoding: 'utf8' })

const writeFile = (target: string, contents: any) => {
  const { base } = getPaths()
  if (fs.existsSync(target)) {
    throw new Error(`${target} already exists.`)
  }

  const filename = path.basename(target)
  const targetDir = target.replace(filename, '')
  fs.mkdirSync(targetDir, { recursive: true })
  fs.writeFileSync(target, contents)
  console.log(`Successfully wrote file \`./${path.relative(base, target)}\``)
}

export async function handler({
  build,
  buildDirectory,
  ci,
  open,
  port,
  smokeTest,
}: StorybookYargsOptions) {
  console.log(
    c.bold(
      `\nPlease find documentation and links to provide feedback for this new command at:\n -> https://community.redwoodjs.com/t/7212\n\n`,
    ),
  )

  // We add a stub file to type generation because users don't have Storybook
  // installed when they first start a project. We need to remove the file once
  // they install Storybook so that the real types come through.
  fs.rmSync(
    path.join(getPaths().generated.types.includes, 'web-storybook.d.ts'),
    { force: true },
  )

  // Check for conflicting options
  if (build && smokeTest) {
    throw new Error('Can not provide both "--build" and "--smoke-test"')
  }

  if (build && open) {
    console.warn(
      c.warning(
        'Warning: --open option has no effect when running Storybook build',
      ),
    )
  }

  const cwd = getPaths().web.base
  const staticAssetsFolder = path.join(cwd, 'public')
  const execaOptions: Partial<execa.Options> = {
    stdio: 'inherit',
    shell: true,
    cwd,
  }

  // Create the `MockServiceWorker.js` file. See https://mswjs.io/docs/cli/init
  await execa.command(
    `yarn msw init "${staticAssetsFolder}" --no-save`,
    execaOptions,
  )

  const usingTS = isTypeScriptProject()
  const mainFileName = usingTS ? 'main.ts' : 'main.js'

  const cedarProjectPaths = getPaths()
  const storybookConfigPath = path.dirname(
    `${cedarProjectPaths.web.storybook}/${mainFileName}`,
  )

  const storybookMainFilePath = path.join(storybookConfigPath, mainFileName)
  const storybookPreviewBodyFilePath = path.join(
    storybookConfigPath,
    'preview-body.html',
  )

  // Check if the config files exists yet. If they don't, create 'em!
  // Because this path is dependent on whether the project is TS or JS, we
  // check for the appropriate file extension. This means that if a user
  // is using JS and switches to TS, we won't detect it and will create a new
  // `main.ts` file.
  if (!fs.existsSync(storybookMainFilePath)) {
    const isTSProject = isTypeScriptProject()
    console.log(`Storybook's ${mainFileName} not found. Creating it now...`)
    const mainConfigTemplatePath = path.join(
      import.meta.dirname,
      'templates/main.ts.template', // The template is TS, and we'll convert it to JS if needed
    )
    const mainConfigContentTS = readFile(mainConfigTemplatePath)
    if (isTSProject) {
      writeFile(storybookMainFilePath, mainConfigContentTS)
    } else {
      const mainConfigContentJS = await transformTSToJS(
        storybookMainFilePath,
        mainConfigContentTS,
      )
      writeFile(storybookMainFilePath, mainConfigContentJS)
    }
    console.log(`${mainFileName} created!`)
  }

  if (!fs.existsSync(storybookPreviewBodyFilePath)) {
    console.log("Storybook's preview-body.html not found. Creating it now...")
    const previewBodyTemplatePath = path.join(
      import.meta.dirname,
      'templates/preview-body.html.template',
    )
    const previewBodyConfigContent = readFile(previewBodyTemplatePath)
    writeFile(storybookPreviewBodyFilePath, previewBodyConfigContent)
    console.log('preview-body.html created!')
  }

  let command = ''
  const flags = [`--config-dir "${storybookConfigPath}"`]

  if (build) {
    // Yarn runs the `storybook` bin of `@cedarjs/web`, which changes the working
    // directory to the root of the project. A relative path would be resolved
    // from there, and not from `web/`
    const outputDir = path.resolve(cwd, buildDirectory)

    command = `yarn storybook build ${[...flags, `--output-dir "${outputDir}"`]
      .filter(Boolean)
      .join(' ')}`
  } else if (smokeTest) {
    command = `yarn storybook dev ${[
      ...flags,
      `--port ${port}`,
      `--smoke-test`,
      `--ci`,
      `--no-version-updates`,
    ]
      .filter(Boolean)
      .join(' ')}`
  } else {
    command = `yarn storybook dev ${[
      ...flags,
      `--port ${port}`,
      `--no-version-updates`,
      ci && '--ci',
      !open && `--no-open`,
    ]
      .filter(Boolean)
      .join(' ')}`
  }

  const env: Record<string, string> = {}

  if (
    tryParse(process.version) !== null &&
    isLessThan(process.version, '22.0.0') &&
    isGreaterThanOrEqual(process.version, '20.19.0')
  ) {
    env.NODE_OPTIONS = '--no-experimental-require-module'
  }

  try {
    await execa.command(command, { ...execaOptions, env })
  } catch (e) {
    if ((e as ExecaError).signal !== 'SIGINT') {
      const message = e instanceof Error ? e.message : String(e)
      console.log(c.error(message))
      errorTelemetry(process.argv, message)
    }
    process.exit((e as ExecaError).exitCode ?? 1)
  }
}

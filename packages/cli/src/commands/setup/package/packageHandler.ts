import enq from 'enquirer'
import { isGreaterThanOrEqual, isLessThan, tryParse } from 'verkit'

import { dlx } from '@cedarjs/cli-helpers/packageManager/exec'
import { getCompatibilityData } from '@cedarjs/cli-helpers/version'
import { getPaths } from '@cedarjs/project-config'

export async function handler({
  npmPackage,
  force,
  _: _args,
}: {
  npmPackage: string
  force: boolean
  _: (string | number)[]
}) {
  // Extract package name and version which the user provided
  const isScoped = npmPackage.startsWith('@')
  const packageName =
    (isScoped ? '@' : '') + npmPackage.split('@')[isScoped ? 1 : 0]
  const packageVersion = npmPackage.split('@')[isScoped ? 2 : 1] ?? 'latest'

  // Extract any additional arguments that came after a '--'
  // See: https://github.com/yargs/yargs/blob/main/docs/tricks.md#stop-parsing
  // yargs parses numeric arguments after `--` as numbers
  const additionalOptionsToForward = _args.slice(2).map(String)

  // If we're using force don't attempt anything fancy, just run the package after some messaging
  if (force) {
    console.log(
      'No compatibility check will be performed because you used the --force flag.',
    )
    if (
      tryParse(packageVersion) !== null &&
      isLessThan(packageVersion, '1.0.0')
    ) {
      console.log(
        'Be aware that this package is under version 1.0.0 and so should be considered experimental.',
      )
    }
    await runPackage(packageName, packageVersion, additionalOptionsToForward)
    return
  }

  console.log('Checking compatibility...')
  let compatibilityData
  try {
    compatibilityData = await getCompatibilityData(packageName, packageVersion)
  } catch (e: unknown) {
    console.log('The following error occurred while checking compatibility:')
    const errorMessage = e instanceof Error ? e.message : String(e)
    console.log(errorMessage)

    // Exit without a chance to continue if it makes sense to do so
    if (
      errorMessage.includes('does not have a tag') ||
      errorMessage.includes('does not have a version')
    ) {
      process.exit(1)
    }

    const decision = await promptWithChoices('What would you like to do?', [
      {
        name: 'cancel',
        message: 'Cancel',
      },
      {
        name: 'continue',
        message: 'Continue regardless of potential incompatibility',
      },
    ])
    if (decision === 'continue') {
      await runPackage(packageName, packageVersion, additionalOptionsToForward)
    }
    return
  }

  const { preferred, compatible } = compatibilityData
  const preferredVersionIsCompatible = preferred.version === compatible.version

  if (preferredVersionIsCompatible) {
    await showExperimentalWarning(preferred.version)
    await runPackage(packageName, preferred.version, additionalOptionsToForward)
    return
  }

  const preferredVersionText = `${preferred.version}${
    preferred.tag ? ` (${preferred.tag})` : ''
  }`
  const latestCompatibleVersionText = `${compatible.version}${
    compatible.tag ? ` (${compatible.tag})` : ''
  }`
  console.log(
    `The version ${preferredVersionText} of '${packageName}' is not compatible with your RedwoodJS project version.\nThe latest version compatible with your project is ${latestCompatibleVersionText}.`,
  )

  const decision = await promptWithChoices('What would you like to do?', [
    {
      name: 'useLatestCompatibleVersion',
      message: `Use the latest compatible version: ${latestCompatibleVersionText}`,
    },
    {
      name: 'usePreferredVersion',
      message: `Continue anyway with version: ${preferredVersionText}`,
    },
    {
      name: 'cancel',
      message: 'Cancel',
    },
  ])
  if (decision === 'cancel') {
    process.exitCode = 1
    return
  }

  const versionToUse =
    decision === 'useLatestCompatibleVersion'
      ? compatible.version
      : preferred.version
  await showExperimentalWarning(versionToUse)
  await runPackage(packageName, versionToUse, additionalOptionsToForward)
}

async function showExperimentalWarning(version: string | undefined) {
  if (
    version === undefined ||
    tryParse(version) === null ||
    isGreaterThanOrEqual(version, '1.0.0')
  ) {
    return
  }

  const decision = await promptWithChoices(
    'This package is under version 1.0.0 and so should be considered experimental. Would you like to continue?',
    [
      {
        name: 'yes',
        message: 'Yes',
      },
      {
        name: 'no',
        message: 'No',
      },
    ],
  )
  if (decision === 'no') {
    process.exit()
  }
}

async function runPackage(
  packageName: string,
  version: string | undefined,
  options: string[] = [],
) {
  const versionString = version === undefined ? '' : `@${version}`
  console.log(`Running ${packageName}${versionString}...`)
  try {
    await dlx(`${packageName}${versionString}`, options, {
      stdio: 'inherit',
      cwd: getPaths().base,
    })
  } catch (e: unknown) {
    // The dlx process should have already printed any errors
    process.exitCode =
      e instanceof Error && 'exitCode' in e && typeof e.exitCode === 'number'
        ? e.exitCode
        : 1
  }
}

interface Choice {
  name: string
  message: string
}

// enquirer's type declarations don't include `Select`, but the module exports
// it at runtime. See the same workaround in `lib/plugin.ts`
const { Select } = enq as unknown as {
  Select: new (options: {
    name: string
    message: string
    choices: Choice[]
  }) => { run(): Promise<string> }
}

async function promptWithChoices(
  message: string,
  choices: Choice[],
): Promise<string | null> {
  try {
    const prompt = new Select({
      name: message.substring(0, 8).toLowerCase(),
      message,
      choices,
    })
    return await prompt.run()
  } catch (e: unknown) {
    // SIGINT seems to throw a "" error so we'll attempt to ignore that
    if (e) {
      throw e
    }
  }
  return null
}

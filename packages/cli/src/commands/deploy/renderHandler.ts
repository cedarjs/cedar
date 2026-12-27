import fs from 'node:fs'
import path from 'path'

import { formatAddRootPackagesCommand } from '@cedarjs/cli-helpers/packageManager/display'
import {
  runBinSync,
  runTransitiveBinSync,
  runWithNode,
} from '@cedarjs/cli-helpers/packageManager/exec'
import { installPackages } from '@cedarjs/cli-helpers/packageManager/packages'
import { recordTelemetryAttributes } from '@cedarjs/cli-helpers/telemetry'
import { getPaths } from '@cedarjs/project-config'

export interface RenderHandlerArgs {
  side?: 'api' | 'web'
  prisma: boolean
  dataMigrate: boolean
}

export const handler = async ({
  side,
  prisma,
  dataMigrate,
}: RenderHandlerArgs) => {
  recordTelemetryAttributes({
    command: 'deploy render',
    side,
    prisma,
    dataMigrate,
  })

  const cedarPaths = getPaths()

  const execaConfig = {
    cwd: cedarPaths.base,
    shell: true,
    stdio: 'inherit' as const,
  }

  async function runApiCommands() {
    if (prisma) {
      console.log('Running database migrations...')
      // Executing prisma directly to avoid spinning up the entire Cedar CLI
      // See https://github.com/redwoodjs/graphql/pull/4278
      runTransitiveBinSync(
        'prisma',
        ['migrate', 'deploy', '--config', cedarPaths.api.prismaConfig],
        execaConfig,
      )
    }

    if (dataMigrate) {
      console.log('Running data migrations...')
      const packageJson: { devDependencies?: Record<string, string> } =
        JSON.parse(
          fs.readFileSync(path.join(cedarPaths.base, 'package.json'), 'utf-8'),
        )
      const hasDataMigratePackage =
        !!packageJson.devDependencies?.['@cedarjs/cli-data-migrate']

      if (!hasDataMigratePackage) {
        console.error(
          [
            "Skipping data migrations; your project doesn't have the `@cedarjs/cli-data-migrate` package as a dev dependency.",
            "Without it installed, you're likely to run into memory issues during deploy.",
            "If you want to run data migrations, add the package to your project's root package.json and deploy again:",
            '',
            '```',
            formatAddRootPackagesCommand(['@cedarjs/cli-data-migrate'], true),
            '```',
          ].join('\n'),
        )
      } else {
        runBinSync('cedar', ['dataMigrate', 'up'], execaConfig)
      }
    }

    const serverFilePath = path.join(cedarPaths.api.dist, 'server.js')
    const hasServerFile = fs.existsSync(serverFilePath)

    if (hasServerFile) {
      runWithNode(serverFilePath, execaConfig)
    } else {
      const { handler: apiHandler }: { handler: () => void } =
        await import('@cedarjs/api-server/apiCliConfigHandler')
      apiHandler()
    }
  }

  async function runWebCommands() {
    await installPackages(execaConfig)
    runBinSync('cedar', ['build', 'web', '--verbose'], execaConfig)
  }

  if (side === 'api') {
    runApiCommands()
  } else if (side === 'web') {
    runWebCommands()
  }
}

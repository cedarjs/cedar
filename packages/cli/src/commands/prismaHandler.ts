import fs from 'node:fs'

import boxen from 'boxen'

import { colors as c } from '@cedarjs/cli-helpers/colors'
import {
  formatCedarCommand,
  formatRunBinCommand,
  formatRunTransitiveBinCommand,
} from '@cedarjs/cli-helpers/packageManager/display'
import { runTransitiveBinSync } from '@cedarjs/cli-helpers/packageManager/exec'
import { recordTelemetryAttributes } from '@cedarjs/cli-helpers/telemetry'
import { errorTelemetry } from '@cedarjs/telemetry'

import { generatePrismaClient } from '../lib/generatePrismaClient.js'
import { getPaths } from '../lib/index.js'

type PrismaHandlerArgs = Record<string, unknown> & {
  _?: unknown[]
  $0?: string
  commands?: unknown[]
}

const getErrorMessage = (error: unknown): string => {
  return error instanceof Error ? error.message : String(error)
}

function getExitCode(value: unknown) {
  if (
    !value ||
    typeof value !== 'object' ||
    !('exitCode' in value) ||
    typeof value.exitCode !== 'number'
  ) {
    return undefined
  }

  return value.exitCode
}

/**
 * Reports whether a successful run of the command makes the database match
 * schema.prisma, so that the Prisma client should match it too.
 */
function syncsDatabaseWithSchema(
  args: string[],
  options: Record<string, unknown>,
) {
  const [command, subcommand] = args

  if (command === 'migrate' && subcommand === 'dev') {
    return !options['create-only']
  }

  return command === 'db' && subcommand === 'push'
}

export const handler = async ({
  _: _positionals,
  $0: _binName,
  commands = [],
  ...options
}: PrismaHandlerArgs) => {
  recordTelemetryAttributes({
    command: 'prisma',
  })

  const cedarPaths = getPaths()
  const args = [...(Array.isArray(commands) ? commands : [])].filter(
    (value): value is string => typeof value === 'string',
  )

  // Prisma only supports '--help', but Cedar's CLI supports `prisma <command> help`
  const helpIndex = args.indexOf('help')
  if (helpIndex !== -1) {
    options.help = true
    args.splice(helpIndex, 1)
  }

  // Automatically inject options for some commands.
  const hasHelpOption = options.help || options.h
  if (!hasHelpOption) {
    if (!fs.existsSync(cedarPaths.api.prismaConfig)) {
      console.error()
      console.error(c.error('No Prisma config file found.'))
      console.error(`Cedar searched here '${cedarPaths.api.prismaConfig}'`)
      console.error()
      process.exit(1)
    }

    options.config = `${cedarPaths.api.prismaConfig}`
  }

  const shouldGenerateClient =
    !hasHelpOption && syncsDatabaseWithSchema(args, options)

  // Convert command and options into the args array that's run via execa
  for (const [name, value] of Object.entries(options)) {
    // Allow both long and short form commands, e.g. --name and -n
    args.push(name.length > 1 ? `--${name}` : `-${name}`)
    if (typeof value === 'string') {
      // The args are passed to execa as an array without a shell, so each
      // value is already a single argv entry. Wrapping values in quotes here
      // would make the quotes part of the value itself, breaking e.g.
      // `--config` paths that contain spaces.
      args.push(value)
    } else if (typeof value === 'number') {
      args.push(String(value))
    }
  }

  console.log()
  console.log(c.note('Running Prisma CLI...'))
  console.log(c.underline(`$ ${formatRunTransitiveBinCommand('prisma', args)}`))
  console.log()

  try {
    // In an interactive local TTY (and not in a CI environment), stdin is
    // inherited so interactive Prisma prompts (e.g. naming a migration,
    // confirming a destructive change) work normally. In CI, scripts,
    // backgrounded, or piped contexts, stdin is piped with no input, so
    // Prisma sees immediate EOF and exits with its non-interactive error
    // instead of hanging on an unanswerable prompt.
    runTransitiveBinSync('prisma', args, {
      cwd: cedarPaths.base,
      stdio: [
        process.stdin.isTTY && !process.env.CI ? 'inherit' : 'pipe',
        'inherit',
        'inherit',
      ],
    })

    if (hasHelpOption || args.length === 0) {
      printWrapInfo()
    }

    // Prisma doesn't generate the client when it runs these commands. Without
    // a new client, the app can't use what was just added to the database.
    if (shouldGenerateClient) {
      const isGenerated = await generatePrismaClient({
        verbose: false,
        force: true,
      })

      if (!isGenerated) {
        throw new Error('Could not generate the Prisma client')
      }
    }
  } catch (error: unknown) {
    errorTelemetry(
      process.argv,
      `Error generating prisma client: ${getErrorMessage(error)}`,
    )
    process.exit(getExitCode(error) ?? 1)
  }
}

const printWrapInfo = () => {
  const message = [
    c.bold('Cedar CLI wraps Prisma CLI'),
    '',
    `Use \`${formatCedarCommand(['prisma'])}\` to automatically pass \`--config\` and \`--preview-feature\` options.`,
    `Use \`${formatRunBinCommand('prisma')}\` to skip Cedar's automatic CLI options.`,
    '',
    'Find more information in our docs:',
    c.underline('https://cedarjs.com/docs/cli-commands#prisma'),
  ]

  console.log(
    boxen(message.join('\n'), {
      padding: { top: 0, bottom: 0, right: 1, left: 1 },
      margin: 1,
      borderColor: 'gray',
    }),
  )
}

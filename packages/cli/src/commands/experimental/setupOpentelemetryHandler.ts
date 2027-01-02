import fs from 'node:fs'
import path from 'node:path'

import { ListrEnquirerPromptAdapter } from '@listr2/prompt-adapter-enquirer'
import { Listr } from 'listr2'

import { colors as c } from '@cedarjs/cli-helpers/colors'
import { addApiPackages } from '@cedarjs/cli-helpers/installHelpers'
import { getConfigPath, resolveFile } from '@cedarjs/project-config'
import { errorTelemetry } from '@cedarjs/telemetry'

import { getPaths, transformTSToJS, writeFile } from '../../lib/index.js'
import { isTypeScriptProject } from '../../lib/project.js'

import {
  command,
  description,
  EXPERIMENTAL_TOPIC_ID,
} from './setupOpentelemetry.js'
import { printTaskEpilogue } from './util.js'

// The setup file is written for these versions. OpenTelemetry's 0.x packages can
// have breaking changes in every minor release, which `^0.x.y` leaves out
export const opentelemetryPackages = [
  '@fastify/otel@^1.0.3',
  // The SDK only supports a single minor version of the API
  '@opentelemetry/api@~1.10.0',
  '@opentelemetry/exporter-trace-otlp-http@^0.303.0',
  '@opentelemetry/instrumentation-http@^0.303.0',
  '@opentelemetry/sdk-node@^0.303.0',
  '@opentelemetry/sdk-trace@^3.2.0',
  '@opentelemetry/semantic-conventions@^1.45.0',
  '@prisma/instrumentation@^7.10.1',
]

/**
 * The service name to use when `OTEL_SERVICE_NAME` isn't set: the name in the
 * project's root package.json, or the name of the project's directory
 */
export function getDefaultServiceName(projectRoot: string) {
  const packageJson: { name?: string } = JSON.parse(
    fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf-8'),
  )

  const name = packageJson.name || path.basename(projectRoot)

  // The name ends up inside a string literal in the setup file
  return name.replace(/[^\w@/.-]/g, '-')
}

export const handler = async ({
  force,
  verbose,
}: {
  force: boolean
  verbose: boolean
}) => {
  const ts = isTypeScriptProject()
  const configTomlPath = getConfigPath()
  const configFileName = path.basename(configTomlPath)
  const configContent = fs.readFileSync(configTomlPath, 'utf-8')

  // Used in multiple tasks
  const opentelemetryScriptPath = `${getPaths().api.src}/opentelemetry.${
    ts ? 'ts' : 'js'
  }`

  const opentelemetryTasks = [
    {
      title: `Adding OpenTelemetry setup files...`,
      task: async () => {
        const setupTemplateContent = fs
          .readFileSync(
            path.resolve(
              import.meta.dirname,
              'templates',
              'opentelemetry.ts.template',
            ),
            'utf-8',
          )
          .replace('__SERVICE_NAME__', getDefaultServiceName(getPaths().base))
        const setupScriptContent = ts
          ? setupTemplateContent
          : await transformTSToJS(opentelemetryScriptPath, setupTemplateContent)

        return [
          writeFile(opentelemetryScriptPath, setupScriptContent, {
            overwriteExisting: force,
          }),
        ]
      },
    },
    {
      title: `Adding config to ${configFileName}...`,
      task: (_ctx: unknown, task: { skip: (msg: string) => void }) => {
        if (!configContent.includes('[experimental.opentelemetry]')) {
          // Use string replace to preserve comments and formatting
          writeFile(
            configTomlPath,
            configContent.concat(
              `\n[experimental.opentelemetry]\n\tenabled = true\n\twrapApi = true`,
            ),
            {
              overwriteExisting: true, // cedar.toml or redwood.toml always exists
            },
          )
        } else {
          task.skip(
            'The [experimental.opentelemetry] config block already exists in ' +
              `your ${configFileName} file.`,
          )
        }
      },
    },
    {
      title: 'Notice: GraphQL function update...',
      enabled: () => {
        const graphqlFunction = resolveFile(
          path.join(getPaths().api.functions, 'graphql'),
        )

        return graphqlFunction !== null && fs.existsSync(graphqlFunction)
      },
      task: (_ctx: unknown, task: { output: string }) => {
        task.output = [
          "Please add the following to your 'createGraphQLHandler' function options to enable OTel for your graphql",
          'openTelemetryOptions: {',
          '  resolvers: true,',
          '}',
          '',
          `Which can be found at ${c.info(
            path.join(getPaths().api.functions, 'graphql'),
          )}`,
        ].join('\n')
      },
      rendererOptions: { persistentOutput: true },
    },
    {
      title: 'Notice: GraphQL function update (server file)...',
      enabled: () => {
        const serverFile = resolveFile(path.join(getPaths().api.src, 'server'))

        return serverFile !== null && fs.existsSync(serverFile)
      },
      task: (_ctx: unknown, task: { output: string }) => {
        task.output = [
          "Please add the following to your 'cedarFastifyGraphQLServer' plugin options to enable OTel for your graphql",
          'openTelemetryOptions: {',
          '  resolvers: true,',
          '}',
          '',
          `Which can be found at ${c.info(
            path.join(getPaths().api.src, 'server'),
          )}`,
        ].join('\n')
      },
      rendererOptions: { persistentOutput: true },
    },
    addApiPackages(opentelemetryPackages),
    {
      title: 'Notice: where traces are sent...',
      task: (_ctx: unknown, task: { output: string }) => {
        task.output = [
          'In development, traces are sent to Cedar Studio.',
          'Everywhere else, set the standard OpenTelemetry environment variables:',
          '',
          c.info(
            'OTEL_EXPORTER_OTLP_ENDPOINT=https://your-collector.example.com',
          ),
          c.info('OTEL_SERVICE_NAME=your-app'),
        ].join('\n')
      },
      rendererOptions: { persistentOutput: true },
    },
    {
      title: 'Notice: running under your own process manager...',
      task: (_ctx: unknown, task: { output: string }) => {
        task.output = [
          'The setup file is loaded automatically by `cedar dev`, `cedar serve`, `cedarjs-server` and the job workers.',
          'If you run the API server under your own process manager, load it yourself:',
          '',
          c.info(
            'node --import ./api/dist/opentelemetry.js path/to/your/server.js',
          ),
          '',
          '(or set the same flag in NODE_OPTIONS)',
        ].join('\n')
      },
      rendererOptions: { persistentOutput: true },
    },
  ]

  const tasks = new Listr(
    [
      {
        title: 'Confirmation',
        task: async (_ctx, task) => {
          const prompt = task.prompt(ListrEnquirerPromptAdapter)
          const confirmation = await prompt.run<boolean>({
            type: 'Confirm',
            message: 'OpenTelemetry support is experimental. Continue?',
          })

          if (!confirmation) {
            throw new Error('User aborted')
          }
        },
      },
      ...opentelemetryTasks,
      {
        task: () => {
          printTaskEpilogue(command, description, EXPERIMENTAL_TOPIC_ID)
        },
      },
    ],
    {
      rendererOptions: { collapseSubtasks: false },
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

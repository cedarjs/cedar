import { parseArgs } from 'util'

import type {
  FastifyListenOptions,
  FastifyServerOptions,
  FastifyInstance,
} from 'fastify'

import { coerceRootPath } from '@cedarjs/fastify-web/dist/helpers.js'
import { serializeRequest } from '@cedarjs/fastify-web/dist/serializeRequest.js'

import { getAPIHost, getAPIPort, getAPIRootPath } from './cliHelpers.js'

export type StartOptions = Omit<FastifyListenOptions, 'port' | 'host'>

export interface Server extends FastifyInstance {
  start: (options?: StartOptions) => Promise<string>
}

export interface CreateServerOptions {
  /** The prefix for all routes. Defaults to `/` */
  apiRootPath?: string

  // TODO: This should probably be split, to match Fastify's way of doing things
  /** Logger instance or options */
  logger?:
    FastifyServerOptions['logger'] | FastifyServerOptions['loggerInstance']

  /**
   * Options for the fastify server instance.
   * Omitting logger here because we move it up.
   */
  fastifyServerOptions?: Omit<FastifyServerOptions, 'logger'>

  /**
   * Override the glob used to discover functions.
   * Defaults to: "dist/functions/**\/*.{ts,js}"
   */
  discoverFunctionsGlob?: string | string[]

  /**
   * Configure the root fastify instance *before* the api functions and
   * GraphQL plugins are registered. Use this to register Fastify plugins
   * that need to run before any routes exist — most notably plugins with a
   * "global" mode that works by hooking `onRoute` (e.g. `@fastify/compress`),
   * which only affects routes registered *after* the plugin itself. Simple
   * request-lifecycle hooks (`onRequest`, `onSend`, etc.) don't have this
   * restriction and can also be added to the returned server after
   * `createServer()` resolves.
   */
  configureServer?: (server: FastifyInstance) => void | Promise<void>

  /** Customise the API functions fastify plugin before it is registered */
  configureApiServer?: (server: FastifyInstance) => void | Promise<void>

  /** Customise the GraphQL fastify plugin before it is registered */
  configureGraphQLServer?: (server: FastifyInstance) => void | Promise<void>

  /** Whether to parse args or not. Defaults to `true` */
  parseArgs?: boolean

  /** The port to listen on. Defaults to what's configured in cedar.toml */
  apiPort?: number

  /** The host to bind to. Defaults to what's configured in cedar.toml */
  apiHost?: string
}

type DefaultCreateServerOptions = Required<
  Omit<CreateServerOptions, 'fastifyServerOptions'> & {
    fastifyServerOptions: FastifyServerOptions
  }
>

// This is a function instead of just a constant so that we don't execute
// getAPIHost and getAPIPort just by importing this file.
export const getDefaultCreateServerOptions: () => DefaultCreateServerOptions =
  () => ({
    apiRootPath: getAPIRootPath(),
    logger: {
      level:
        process.env.LOG_LEVEL ??
        (process.env.NODE_ENV === 'development' ? 'debug' : 'warn'),
      serializers: { req: serializeRequest },
    },
    fastifyServerOptions: {
      requestTimeout: 15_000,
      bodyLimit: 1024 * 1024 * 100, // 100MB
    },
    discoverFunctionsGlob: 'dist/functions/**/*.{ts,js}',
    configureServer: () => {},
    configureApiServer: () => {},
    configureGraphQLServer: () => {},
    parseArgs: true,
    // `createServer()`'s only callers are `cedarjs-server api` and custom
    // `api/src/server.ts` files — both only ever run with the api side
    // serving public traffic on its own, so they get to use the host's
    // `HOST`/`PORT` env vars.
    apiHost: getAPIHost({ isPublicSide: true }),
    apiPort: getAPIPort({ isPublicSide: true }),
  })

type ResolvedOptions = Required<
  Omit<CreateServerOptions, 'logger' | 'fastifyServerOptions' | 'parseArgs'> & {
    fastifyServerOptions: FastifyServerOptions
  }
>

function isCustomLoggerInstance(
  logger:
    FastifyServerOptions['logger'] | FastifyServerOptions['loggerInstance'],
): logger is FastifyServerOptions['loggerInstance'] {
  return !!logger && typeof logger === 'object' && 'info' in logger
}

export function resolveOptions(
  options: CreateServerOptions = {},
  args?: string[],
) {
  options.parseArgs ??= true

  const defaults = getDefaultCreateServerOptions()
  const logger = options.logger ?? defaults.logger

  // Set defaults.
  const resolvedOptions: ResolvedOptions = {
    apiRootPath: options.apiRootPath ?? defaults.apiRootPath,

    fastifyServerOptions: options.fastifyServerOptions ?? {
      requestTimeout: defaults.fastifyServerOptions.requestTimeout,
      bodyLimit: defaults.fastifyServerOptions.bodyLimit,
    },
    discoverFunctionsGlob:
      options.discoverFunctionsGlob ?? defaults.discoverFunctionsGlob,
    configureServer: options.configureServer ?? defaults.configureServer,
    configureApiServer:
      options.configureApiServer ?? defaults.configureApiServer,
    configureGraphQLServer:
      options.configureGraphQLServer ?? defaults.configureGraphQLServer,
    apiHost: options.apiHost ?? defaults.apiHost,
    apiPort: options.apiPort ?? defaults.apiPort,
  }

  // Merge fastifyServerOptions.

  resolvedOptions.fastifyServerOptions.requestTimeout ??=
    defaults.fastifyServerOptions.requestTimeout

  if (isCustomLoggerInstance(logger)) {
    resolvedOptions.fastifyServerOptions.loggerInstance = logger
  } else {
    resolvedOptions.fastifyServerOptions.logger = logger
  }

  if (options.parseArgs) {
    const { values } = parseArgs({
      options: {
        apiHost: {
          type: 'string',
        },
        apiPort: {
          type: 'string',
          short: 'p',
        },
        apiRootPath: {
          type: 'string',
        },
      },
      strict: false,
      ...(args && { args }),
    })

    if (values.apiHost && typeof values.apiHost !== 'string') {
      throw new Error('`apiHost` must be a string')
    }
    if (values.apiHost) {
      resolvedOptions.apiHost = values.apiHost
    }

    if (values.apiPort) {
      resolvedOptions.apiPort = +values.apiPort

      if (isNaN(resolvedOptions.apiPort)) {
        throw new Error('`apiPort` must be an integer')
      }
    }

    if (values.apiRootPath && typeof values.apiRootPath !== 'string') {
      throw new Error('`apiRootPath` must be a string')
    }
    if (values.apiRootPath) {
      resolvedOptions.apiRootPath = values.apiRootPath
    }
  }

  resolvedOptions.apiRootPath = coerceRootPath(resolvedOptions.apiRootPath)

  return resolvedOptions
}

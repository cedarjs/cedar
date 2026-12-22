import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import ansis from 'ansis'
import { config } from 'dotenv-defaults'
import fg from 'fast-glob'
import fastify from 'fastify'

import type { GlobalContext } from '@cedarjs/context'
import { getAsyncStoreInstance } from '@cedarjs/context/dist/store'
import {
  getConfig,
  getPaths,
  writeApiProcessMeta,
} from '@cedarjs/project-config'

import { resolveOptions } from './createServerHelpers.js'
import type {
  CreateServerOptions,
  Server,
  StartOptions,
} from './createServerHelpers.js'
import { cedarFastifyAPI } from './plugins/api.js'

// Load .env files if they haven't already been loaded. This makes importing this file effectful:
//
// ```js
// # Loads dotenv...
// import { createServer } from '@cedarjs/api-server'
// ```
//
// We do it here and not in the function below so that users can access env vars
// before calling `createServer`
if (!process.env.CEDAR_ENV_FILES_LOADED) {
  config({
    path: path.join(getPaths().base, '.env'),
    defaults: path.join(getPaths().base, '.env.defaults'),
    multiline: true,
  })

  process.env.CEDAR_ENV_FILES_LOADED = 'true'
}

/**
 * Creates a server for api functions:
 *
 * ```js
 * import { createServer } from '@cedarjs/api-server'
 *
 * import { logger } from 'src/lib/logger'
 *
  async function main() {
 *   const server = await createServer({
 *     logger,
 *     apiRootPath: 'api'
 *     configureServer: (server) => {
 *       // Runs before the api functions and GraphQL plugins are
 *       // registered, i.e. before any routes exist. This is the right
 *       // place for plugins with a "global" mode that hooks `onRoute`
 *       // (e.g. `@fastify/compress`), since those only affect routes
 *       // registered *after* the plugin itself — registering them here
 *       // applies them to *both* api functions and the GraphQL endpoint:
 *       server.register(compress, { global: true })
 *     },
 *     configureApiServer: (server) => {
 *       // Configure just the api functions' fastify instance, e.g. add
 *       // content type parsers. Doesn't apply to the GraphQL endpoint.
 *     },
 *     configureGraphQLServer: (server) => {
 *       // Configure just the GraphQL fastify instance. Doesn't apply to
 *       // api function routes.
 *     },
 *   })
 *
 *   // Plain request-lifecycle hooks (onRequest, onSend, etc.) don't depend
 *   // on registration order, so they can also be added to the returned
 *   // instance after the fact and will still apply to both:
 *   server.addHook('onRequest', myHook)
 *
 *   // When ready, start the server:
 *   await server.start()
 * }
 *
 * main()
 * ```
 */
export async function createServer(options: CreateServerOptions = {}) {
  const {
    apiRootPath,
    fastifyServerOptions,
    discoverFunctionsGlob,
    configureServer,
    configureApiServer,
    configureGraphQLServer,
    apiPort,
    apiHost,
  } = resolveOptions(options)

  // Warn about `api/server.config.js`
  const serverConfigPath = path.join(
    getPaths().base,
    getConfig().api.serverConfig,
  )

  if (fs.existsSync(serverConfigPath)) {
    console.warn(
      ansis.yellow(
        [
          '',
          `Ignoring \`config\` and \`configureServer\` in api/server.config.js.`,
          `Migrate them to api/src/server.{ts,js}:`,
          '',
          `\`\`\`js title="api/src/server.{ts,js}"`,
          '// Pass your config to `createServer`',
          'const server = createServer({',
          '  fastifyServerOptions: myFastifyConfig',
          '})',
          '',
          '// Then inline your `configureFastify` logic:',
          'server.register(myFastifyPlugin)',
          '```',
          '',
        ].join('\n'),
      ),
    )
  }

  // Initialize the fastify instance
  const server: Server = Object.assign(fastify(fastifyServerOptions), {
    // `start` will get replaced further down in this file
    start: async () => {
      throw new Error('Not implemented yet')
    },
  })

  server.addHook('onRequest', (_req, _reply, done) => {
    getAsyncStoreInstance().run(new Map<string, GlobalContext>(), done)
  })

  // Run the user's `configureServer` *before* the api functions and GraphQL
  // plugins are registered below, i.e. before any routes exist. This matters
  // for plugins with a "global" mode that works by hooking Fastify's
  // `onRoute` (e.g. `@fastify/compress`) — those only affect routes
  // registered *after* the plugin itself, so registering them any later
  // (including directly on the returned `server` once `createServer()`
  // resolves) would silently fail to compress api-function/GraphQL
  // responses. See https://github.com/cedarjs/cedar/issues/2304.
  if (configureServer) {
    await configureServer(server)
  }

  // `cedarFastifyAPI` and `cedarFastifyGraphQLServer` are registered below as
  // sibling plugins, each getting its own Fastify encapsulation context.
  // `configureApiServer`/`configureGraphQLServer` are run *inside* their
  // respective plugin's context, so they're scoped to that plugin's routes
  // only and don't leak into the other. Plain request-lifecycle hooks
  // (onRequest, onSend, etc.) don't depend on registration order and can
  // still be added directly to the `server` instance returned by
  // `createServer()` — see the example above.
  await server.register(cedarFastifyAPI, {
    cedar: {
      apiRootPath,
      fastGlobOptions: {
        ignore: ['**/dist/functions/graphql.js'],
      },
      discoverFunctionsGlob,
      configureServer: configureApiServer,
    },
  })

  // If we can find `api/dist/functions/graphql.js`, register the GraphQL plugin
  const [graphqlFunctionPath] = await fg('dist/functions/graphql.{ts,js}', {
    cwd: getPaths().api.base,
    absolute: true,
  })

  if (graphqlFunctionPath) {
    const { cedarFastifyGraphQLServer } = await import('./plugins/graphql.js')
    // This comes from a babel plugin that's applied to
    // api/dist/functions/graphql.{ts,js} in user projects
    const { __cedar_graphqlOptions } = await import(
      pathToFileURL(graphqlFunctionPath).href
    )

    await server.register(cedarFastifyGraphQLServer, {
      cedar: {
        apiRootPath,
        graphql: __cedar_graphqlOptions,
        configureServer: configureGraphQLServer,
      },
    })
  }

  // For baremetal and pm2. See https://github.com/redwoodjs/redwood/pull/4744
  server.addHook('onReady', (done) => {
    process.send?.('ready')
    done()
  })

  server.addHook('onListen', (done) => {
    console.log(
      `Server listening at ${ansis.magenta(
        `${server.listeningOrigin}${apiRootPath}`,
      )}`,
    )

    // The baremetal deploy's health check reads this file on the server to
    // find the api, whose port can come from `--apiPort`, `CEDAR_API_PORT` or
    // `PORT` rather than cedar.toml
    const address = server.addresses()[0]

    // The address is a string when listening on a Unix socket or named pipe,
    // so there's no port to record
    if (address && typeof address !== 'string') {
      try {
        writeApiProcessMeta({
          port: address.port,
          host: address.address,
          rootPath: apiRootPath,
        })
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e)
        server.log.warn(`Could not write the api process meta file: ${message}`)
      }
    }

    done()
  })

  /**
   * A wrapper around `fastify.listen` that handles `--apiPort`, `CEDAR_API_PORT`, `PORT`, and [api].port in cedar.toml (and redwood.toml) (same for host)
   *
   * The order of precedence is:
   * - `--apiPort`
   * - `CEDAR_API_PORT`
   * - `PORT` (the api side is always the one taking public traffic here)
   * - [api].port in cedar.toml (and redwood.toml)
   */
  server.start = (options: StartOptions = {}) => {
    return server.listen({
      ...options,
      port: apiPort,
      host: apiHost,
    })
  }

  return server
}

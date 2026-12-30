import { glob } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import ansis from 'ansis'
import type { Handler } from 'aws-lambda'
import type { SourceMap } from 'magic-string'
import { normalizePath } from 'vite'
import type { ModuleNode, Plugin, ViteDevServer } from 'vite'
import { gqlPlugin as gqlTagPlugin } from 'vite-plugin-graphql-tag'
import tsPathsMod from 'vite-tsconfig-paths'

// vite-tsconfig-paths is ESM-only. CJS builds double-wrap its default
// export: tsconfigPaths.default is the module object, and
// tsconfigPaths.default.default is the actual function. ESM gets the
// function directly. The `||` chain resolves correctly for both.
const tsconfigPaths =
  // @ts-expect-error – .default only exists at runtime in CJS double-wrap
  // interop
  tsPathsMod.default?.default || tsPathsMod.default || tsPathsMod

import { createLogger, redactQueryString } from '@cedarjs/api/logger'
import {
  buildCedarContext,
  catchHandlerErrors,
  logRequest,
  wrapLegacyHandler,
} from '@cedarjs/api/runtime'
import type { CedarHandler, LegacyHandler } from '@cedarjs/api/runtime'
import {
  getApiSideBabelConfigPath,
  getApiSideBabelPluginsForVite,
  transformWithBabel,
} from '@cedarjs/babel-config'
import { getAsyncStoreInstance } from '@cedarjs/context/dist/store'
import { createGraphQLServer } from '@cedarjs/graphql-server'
import type { CedarGraphQLServer } from '@cedarjs/graphql-server'
import type { GraphQLYogaOptions } from '@cedarjs/graphql-server/types'
import { applyGqlormInject } from '@cedarjs/internal/dist/build/api-graphql-transforms.js'
import {
  createPrismaClientFileMatcher,
  getConfig,
  getPaths,
  resolveImportPath,
} from '@cedarjs/project-config'

import { describeThrown } from './lib/describeThrown.js'
import { generateDiffSourceMap } from './lib/generateDiffSourceMap.js'
import { applyLazyGraphqlHandler } from './lib/lazyGraphqlHandler.js'
import { getWorkspacePackageAliases } from './lib/workspacePackageAliases.js'
import { cedarAutoImportsPlugin } from './plugins/vite-plugin-cedar-auto-import.js'
import { cedarDirectoryNamedImportPlugin } from './plugins/vite-plugin-cedar-directory-named-import.js'
import { applyGraphqlOptionsExtract } from './plugins/vite-plugin-cedar-graphql-options-extract.js'
import { cedarImportDirPlugin } from './plugins/vite-plugin-cedar-import-dir.js'
import {
  cedarApiLogFormatterDevPlugin,
  createFormattingDestination,
} from './plugins/vite-plugin-cedar-log-formatter-dev.js'
import { applyOtelWrapping } from './plugins/vite-plugin-cedar-otel-wrapping.js'
import { cedarjsJobPathInjectorPlugin } from './plugins/vite-plugin-cedarjs-job-path-injector.js'

const LAMBDA_FUNCTIONS: Record<string, CedarHandler> = {}

// The Yoga instance together with the `buildRequestContext` that belongs to
// it. The context it builds carries auth state resolved with this exact
// instance's options, so a reload (HMR) replaces both at once and the handler
// reads them as one value
let loadedGraphqlServer: CedarGraphQLServer | null = null

// Why there is no `loadedGraphqlServer`, if that's because of an error in the
// app's code. Requests to the GraphQL endpoint get this message
let graphqlLoadError: string | null = null

// Generating the Prisma client changes many files at once. The client is only
// loaded when no file has changed for this long, so that all files are written
const PRISMA_CLIENT_RELOAD_DELAY_MS = 500

let loadApiFunctionsInFlight: Promise<void> | null = null
let needsReloadAfterInFlight = false

type ApiModuleLoader = Pick<ViteDevServer, 'ssrFixStacktrace' | 'ssrLoadModule'>

export async function loadApiFunctions(viteServer: ApiModuleLoader) {
  if (loadApiFunctionsInFlight) {
    needsReloadAfterInFlight = true
    return
  }

  do {
    needsReloadAfterInFlight = false
    loadApiFunctionsInFlight = internalLoadApiFunctions(viteServer)
    try {
      await loadApiFunctionsInFlight
    } finally {
      loadApiFunctionsInFlight = null
    }
  } while (needsReloadAfterInFlight)
}

function getApiUrlPrefix() {
  return getConfig().web.apiUrl.replace(/\/$/, '')
}

async function internalLoadApiFunctions(viteServer: ApiModuleLoader) {
  const cedarPaths = getPaths()

  for (const key of Object.keys(LAMBDA_FUNCTIONS)) {
    delete LAMBDA_FUNCTIONS[key]
  }

  let srcFunctions: string[] = []

  try {
    srcFunctions = await Array.fromAsync(
      glob('**/*.{ts,tsx,js,jsx}', {
        cwd: cedarPaths.api.functions,
        exclude: [
          '**/*.test.{ts,tsx,js,jsx}',
          '**/*.scenarios.{ts,tsx,js,jsx}',
          '**/*.fixtures.{ts,tsx,js,jsx}',
          '**/*.d.ts',
        ],
      }),
      (entry) => path.join(cedarPaths.api.functions, entry),
    )
  } catch {
    srcFunctions = []
  }

  console.log(ansis.dim.italic('Importing Server Functions... '))
  const tsImport = Date.now()

  let extractedGraphqlOptions: GraphQLYogaOptions | null = null
  let newGraphqlServer: CedarGraphQLServer | null = null
  let newGraphqlLoadError: string | null = null

  const imports = srcFunctions.map(async (fnPath) => {
    const ts = Date.now()
    const routeName = path.basename(fnPath).replace(/\.(ts|tsx|js|jsx)$/, '')

    try {
      const mod = await viteServer.ssrLoadModule(pathToFileURL(fnPath).href)

      const cedarHandler: CedarHandler | undefined = (() => {
        // Prefer the new Fetch-native handleRequest shape.
        if ('handleRequest' in mod) {
          return mod.handleRequest as CedarHandler
        }

        if ('default' in mod && mod.default && 'handleRequest' in mod.default) {
          return mod.default.handleRequest as CedarHandler
        }

        // Fall back to the legacy Lambda-shaped handler and wrap it.
        let legacyHandler: Handler | undefined

        if ('handler' in mod) {
          legacyHandler = mod.handler as Handler
        } else if (
          'default' in mod &&
          mod.default &&
          'handler' in mod.default
        ) {
          legacyHandler = mod.default.handler as Handler
        }

        if (legacyHandler) {
          return wrapLegacyHandler(legacyHandler as LegacyHandler, {
            pathPrefix: getApiUrlPrefix(),
          })
        }

        return undefined
      })()

      if (cedarHandler) {
        LAMBDA_FUNCTIONS[routeName] = cedarHandler
        console.log(
          ansis.magenta('/' + routeName),
          ansis.dim.italic(Date.now() - ts + ' ms'),
        )
      } else {
        console.warn(
          `[apiDevMiddleware] No handler or handleRequest export found in function: ${fnPath}`,
        )
      }

      if (routeName === 'graphql' && '__cedar_graphqlOptions' in mod) {
        extractedGraphqlOptions =
          mod.__cedar_graphqlOptions as GraphQLYogaOptions
      }
    } catch (err) {
      if (err instanceof Error) {
        try {
          viteServer.ssrFixStacktrace(err)
        } catch {
          // Vite throws when it can't map a position in the stack trace, like
          // the first line of an SDL file, where `gql` syntax errors come from.
          // The error is logged with the stack trace it has
        }
      }
      console.error(
        `[apiDevMiddleware] Failed to load function "${routeName}" from ${fnPath}:`,
        err,
      )

      if (routeName === 'graphql') {
        newGraphqlLoadError = err instanceof Error ? err.message : String(err)
      }
    }
  })

  await Promise.all(imports)

  if (extractedGraphqlOptions) {
    try {
      newGraphqlServer = await createGraphQLServer({
        ...(extractedGraphqlOptions as GraphQLYogaOptions),
        exitOnSchemaError: false,
      })
    } catch (err) {
      newGraphqlLoadError = err instanceof Error ? err.message : String(err)
      console.error(
        ansis.red(
          `[apiDevMiddleware] GraphQL won't work until this is fixed: ${newGraphqlLoadError}`,
        ),
      )
    }
  }

  // Without a new server, for example because graphql.ts is deleted or has an
  // error, the one from the previous load must not keep serving requests
  loadedGraphqlServer = newGraphqlServer
  graphqlLoadError = newGraphqlLoadError

  console.log(
    ansis.dim.italic('...Done importing in ' + (Date.now() - tsImport) + ' ms'),
  )
}

export async function createApiViteServer(): Promise<ViteDevServer> {
  const cedarPaths = getPaths()
  const cedarConfig = getConfig()
  const normalizedBase = normalizePath(cedarPaths.base)
  const prismaClientFiles = createPrismaClientFileMatcher()

  // The Babel pass is only needed to apply a user's custom
  // api/babel.config.js: getApiSideBabelPluginsForVite() is empty (all of
  // Cedar's api-side Babel transforms are handled by dedicated Vite plugins
  // in this pipeline) and Vite strips TypeScript itself. Skip Babel entirely
  // when the project has no such config file.
  const babelPlugins = getApiSideBabelConfigPath()
    ? getApiSideBabelPluginsForVite()
    : null

  const workspacePkgSourceMap = Object.fromEntries(
    Object.entries(getWorkspacePackageAliases(cedarPaths, cedarConfig)).map(
      ([name, sourceFile]) => [name, normalizePath(sourceFile)],
    ),
  )

  const { createServer: createViteServer } = await import('vite')

  return createViteServer({
    configFile: false,
    root: cedarPaths.api.base,
    appType: 'custom',
    clearScreen: false,
    logLevel: 'warn',
    server: {
      middlewareMode: true,
    },
    resolve: {
      alias: workspacePkgSourceMap,
    },
    plugins: [
      // tsconfigPaths resolves user-defined tsconfig.json `paths` aliases; it
      // replaces the Babel module-resolver's tsconfig-paths handling for dev.
      tsconfigPaths(),
      cedarApiLogFormatterDevPlugin(),
      {
        name: 'cedar-api-src-redirect',
        enforce: 'pre',
        resolveId(id: string, importer: string | undefined) {
          // Normalize both sides: on Windows, cedarPaths.api.src can contain
          // backslashes while Vite supplies forward-slash importer ids, so a
          // raw startsWith would never match. The trailing separator guards
          // against matching an adjacent directory (e.g. `api/src-extra`).
          const normalizedImporter = importer && normalizePath(importer)
          const normalizedApiSrc = normalizePath(cedarPaths.api.src)

          if (!normalizedImporter?.startsWith(`${normalizedApiSrc}/`)) {
            return null
          }

          if (id.startsWith('src/')) {
            const importPath = path.join(cedarPaths.api.src, id.slice(4))
            return resolveImportPath(importPath) ?? importPath
          }

          return null
        },
      },
      cedarImportDirPlugin(),
      cedarDirectoryNamedImportPlugin(),
      cedarAutoImportsPlugin(),
      cedarjsJobPathInjectorPlugin(),
      (() => {
        const p = gqlTagPlugin() as Plugin
        p.enforce = 'post'
        return p
      })(),
      {
        name: 'cedar-api-babel-transform',
        enforce: 'pre',
        async buildStart() {
          await prismaClientFiles.load()
        },
        async transform(code, id) {
          if (!/\.(ts|tsx|js|jsx)$/.test(id)) {
            return null
          }

          if (id.includes('node_modules')) {
            return null
          }

          if (!id.startsWith(normalizedBase)) {
            return null
          }

          // Cedar's source transforms are no-ops on a Prisma client generated
          // into api/src, and its model files can be tens of megabytes, which
          // makes running them slow.
          if (await prismaClientFiles.matches(id)) {
            return null
          }

          // Apply graphql-specific transforms BEFORE Babel CJS compilation
          // (and before the tolerant try/catch below). These transforms use
          // AST patterns that match ESM syntax; running them first ensures
          // they always work regardless of the project's module format.
          let sourceCode = code
          // Exact sourcemap for the string transforms applied so far. Only
          // the graphql options extract produces one; if a later transform
          // changes the code again the map no longer matches and is cleared.
          let sourceMap: SourceMap | null = null
          if (
            normalizePath(id).endsWith('/graphql.ts') ||
            normalizePath(id).endsWith('/graphql.js')
          ) {
            // Deliberately outside the try/catch below: a graphql.ts Cedar
            // can't statically read means the app has no working GraphQL
            // server. That's a hard failure that should abort startup, not
            // something to warn-and-continue past like a Babel hiccup —
            // continuing here previously left the dev server starting
            // successfully with GraphQL silently uninitialized.
            const extracted = applyGraphqlOptionsExtract(sourceCode)
            if (extracted) {
              sourceCode = extracted.code
              sourceMap = extracted.map
            }

            const injected = applyGqlormInject(sourceCode, id)
            if (injected) {
              sourceCode = injected
              sourceMap = null
            }

            const lazy = applyLazyGraphqlHandler(sourceCode)
            if (lazy) {
              sourceCode = lazy
              sourceMap = null
            }
          }

          try {
            if (
              cedarConfig.experimental?.opentelemetry?.enabled &&
              cedarConfig.experimental?.opentelemetry?.wrapApi
            ) {
              const relativePath = normalizePath(id).slice(
                normalizedBase.length + '/api/src/'.length,
              )
              const apiFolder = relativePath.split('/')[0] ?? '?'
              const wrapped = applyOtelWrapping(sourceCode, id, apiFolder)
              if (wrapped) {
                sourceCode = wrapped
                sourceMap = null
              }
            }

            // Without a user Babel config there is nothing left for Babel to
            // do — Vite's own pipeline strips TypeScript — so only return the
            // string-transformed code (if it changed at all). When no exact
            // map is available (another transform than the options extract
            // changed the code), derive one by diffing input and output so that line
            // insertions still map every unchanged line — and therefore
            // ssrFixStacktrace positions — correctly.
            if (!babelPlugins) {
              if (sourceCode === code) {
                return null
              }

              return {
                code: sourceCode,
                map: sourceMap ?? generateDiffSourceMap(code, sourceCode),
              }
            }

            // Babel maps its output back to `sourceCode`, but Vite needs a
            // map back to `code` (this transform hook's input). Feed the
            // string transforms' map (exact when available, diff-derived
            // otherwise) as inputSourceMap so Babel emits the composed map.
            const inputSourceMap =
              sourceCode === code
                ? null
                : (sourceMap ?? generateDiffSourceMap(code, sourceCode))

            // Babel can only compose the input map when its `sources` names
            // the module — magic-string maps default to an empty source name,
            // which makes the merged map's positions resolve to nothing.
            if (inputSourceMap) {
              inputSourceMap.sources = [id]
            }

            // Use the code Vite already loaded instead of reading from disk, so
            // Vite's originalCode matches the Babel input. This ensures the SSR
            // transform's sourcesContent is consistent with the map.
            const result = await transformWithBabel(
              sourceCode,
              id,
              babelPlugins,
              true,
              true,
              inputSourceMap ?? undefined,
            )

            if (!result?.code) {
              return null
            }

            return {
              code: result.code,
              map: result.map ?? null,
            }
          } catch (err) {
            this.warn(
              `[cedar-api-babel-transform] Failed to transform ${id}: ${String(err)}`,
            )

            if (sourceCode === code) {
              return null
            }

            // Keep the transforms that worked. Without them, graphql.ts would
            // create a GraphQL server that exits the process on schema errors
            return {
              code: sourceCode,
              map: sourceMap ?? generateDiffSourceMap(code, sourceCode),
            }
          }
        },
      },
    ],
  })
}

type HmrViteServer = ApiModuleLoader &
  Pick<ViteDevServer, 'moduleGraph' | 'watcher'>

function invalidateModulesWithImporters(
  viteServer: HmrViteServer,
  modules: Iterable<ModuleNode>,
): void {
  const invalidated = new Set<string>()

  const invalidateWithImporters = (mod: ModuleNode) => {
    if (!mod || invalidated.has(mod.id ?? mod.url)) {
      return
    }
    invalidated.add(mod.id ?? mod.url)
    viteServer.moduleGraph.invalidateModule(mod)
    for (const importer of mod.importers) {
      invalidateWithImporters(importer)
    }
  }

  for (const mod of modules) {
    invalidateWithImporters(mod)
  }
}

function invalidateApiModules(
  viteServer: HmrViteServer,
  normalizedApiSrc: string,
): void {
  const apiModules = [...viteServer.moduleGraph.idToModuleMap.values()].filter(
    (mod) => mod.id?.startsWith(normalizedApiSrc),
  )

  invalidateModulesWithImporters(viteServer, apiModules)
}

/**
 * Reloads the API functions when API source files or the Prisma client change.
 *
 * The promise resolves when the Prisma client directories have been looked up.
 * The handlers work before that too.
 */
export async function setupHmrHandlers(
  viteServer: HmrViteServer,
): Promise<void> {
  const cedarPaths = getPaths()
  const normalizedApiSrc = normalizePath(cedarPaths.api.src)
  const normalizedApiBase = normalizePath(cedarPaths.api.base)
  const prismaClientFiles = createPrismaClientFileMatcher()
  let prismaClientReloadTimer: NodeJS.Timeout | undefined

  const reloadPrismaClient = async () => {
    console.log(ansis.dim('[change] Prisma client'))

    const prismaClientModules: ModuleNode[] = []

    for (const mod of viteServer.moduleGraph.idToModuleMap.values()) {
      if (mod.file && (await prismaClientFiles.matches(mod.file))) {
        prismaClientModules.push(mod)
      }
    }

    invalidateModulesWithImporters(viteServer, prismaClientModules)
    await loadApiFunctions(viteServer)
  }

  // Returns false for files that aren't part of the generated Prisma client
  const handlePrismaClientFile = async (filePath: string) => {
    if (!(await prismaClientFiles.matches(filePath))) {
      return false
    }

    clearTimeout(prismaClientReloadTimer)
    prismaClientReloadTimer = setTimeout(
      reloadPrismaClient,
      PRISMA_CLIENT_RELOAD_DELAY_MS,
    )

    return true
  }

  viteServer.watcher.on('change', async (filePath) => {
    if (await handlePrismaClientFile(filePath)) {
      return
    }

    const normalizedFilePath = normalizePath(filePath)

    if (!normalizedFilePath.startsWith(normalizedApiSrc)) {
      return
    }

    const displayPath = path.relative(normalizedApiBase, normalizedFilePath)
    console.log(ansis.dim(`[change] ${displayPath}`))

    const fileUrl = pathToFileURL(normalizedFilePath).href
    const mod =
      viteServer.moduleGraph.getModuleById(normalizedFilePath) ??
      viteServer.moduleGraph.getModuleById(fileUrl)

    if (mod) {
      invalidateModulesWithImporters(viteServer, [mod])
    }

    await loadApiFunctions(viteServer)
  })

  viteServer.watcher.on('add', async (filePath) => {
    if (await handlePrismaClientFile(filePath)) {
      return
    }

    const normalizedFilePath = normalizePath(filePath)

    if (!normalizedFilePath.startsWith(normalizedApiSrc)) {
      return
    }

    console.log(
      ansis.dim(
        `[add] ${path.relative(normalizedApiBase, normalizedFilePath)}`,
      ),
    )

    invalidateApiModules(viteServer, normalizedApiSrc)
    await loadApiFunctions(viteServer)
  })

  viteServer.watcher.on('unlink', async (filePath) => {
    if (await handlePrismaClientFile(filePath)) {
      return
    }

    const normalizedFilePath = normalizePath(filePath)

    if (!normalizedFilePath.startsWith(normalizedApiSrc)) {
      return
    }

    console.log(
      ansis.dim(
        `[unlink] ${path.relative(normalizedApiBase, normalizedFilePath)}`,
      ),
    )

    invalidateApiModules(viteServer, normalizedApiSrc)
    await loadApiFunctions(viteServer)
  })

  // The lookup fails while the schema has a syntax error, and its result is
  // kept. Doing it now, instead of on the first file event, keeps a half-typed
  // schema change from being the one that's read.
  await prismaClientFiles.load()
}

/**
 * Creates a fetch-native handler for API requests.
 * Routes GraphQL to Yoga and Lambda functions to their handlers.
 *
 * Every request is logged with `logRequest`, and an error nothing else catches
 * goes through `catchHandlerErrors`, like in a `--ud` build. Development shows
 * the same `request completed` lines.
 */
export function createApiFetchHandler() {
  const apiUrlPrefix = getApiUrlPrefix()

  // Writes through the same formatter plain `cedar dev` pipes the api's
  // output through
  const logger = createLogger({ destination: createFormattingDestination() })

  return (request: Request): Promise<Response> => {
    return logRequest(logger, request, () =>
      catchHandlerErrors(logger, request, () => handleApiRequest(request)),
    )
  }

  async function handleApiRequest(request: Request): Promise<Response> {
    const url = new URL(request.url)
    let pathname = url.pathname

    // Strip the configured apiUrl prefix so that route matching works
    // regardless of whether the request came through the proxy or directly.
    if (pathname.startsWith(apiUrlPrefix + '/')) {
      pathname = pathname.slice(apiUrlPrefix.length)
    } else if (pathname === apiUrlPrefix) {
      pathname = '/'
    }

    // GraphQL routes
    if (pathname === '/graphql' || pathname.startsWith('/graphql/')) {
      // Read once. A reload can replace this while the request is in flight,
      // and the Yoga instance and the `buildRequestContext` used to build the
      // context for it have to come from the same load.
      const graphqlServer = loadedGraphqlServer

      if (!graphqlServer) {
        const message = graphqlLoadError
          ? `The GraphQL server could not start: ${graphqlLoadError}`
          : 'There is no GraphQL server. Is there an api/src/functions/graphql file?'

        // With this content type, GraphQL clients read the errors in the body
        // even though the status isn't 200
        return new Response(JSON.stringify({ errors: [{ message }] }), {
          status: 503,
          headers: { 'Content-Type': 'application/graphql-response+json' },
        })
      }

      return getAsyncStoreInstance().run(new Map(), async () => {
        try {
          // `buildRequestContext` resolves auth state, and the auth payload
          // carries a Lambda-style event built by reading the request body.
          // This has to happen before Yoga consumes it, otherwise
          // `buildRequestContext` would try to build the event from a
          // `Request` that's already been consumed, which would throw.
          const cedarContext = await graphqlServer.buildRequestContext(request)

          return await graphqlServer.yoga.handle(request, {
            request,
            cedarContext,
          })
        } catch (e) {
          if (
            !!e &&
            typeof e === 'object' &&
            'code' in e &&
            e.code === 'ERR_STREAM_PREMATURE_CLOSE'
          ) {
            // Client disconnected while the request was being processed
            // (e.g., page navigation, tab close). Return a 499 so the
            // dev server doesn't log this as a 500.
            return new Response(null, { status: 499 })
          }

          throw e
        }
      })
    }

    // Extract route name from /:routeName or /:routeName/*
    const match = pathname.match(/^\/([^/]+)(?:\/.*)?$/)
    if (!match) {
      return new Response('Not Found', { status: 404 })
    }

    const routeName = match[1]
    const handler = LAMBDA_FUNCTIONS[routeName]

    if (!handler) {
      return new Response(
        JSON.stringify({
          error: `Function "${routeName}" was not found.`,
          availableFunctions: Object.keys(LAMBDA_FUNCTIONS),
        }),
        { status: 404, headers: { 'Content-Type': 'application/json' } },
      )
    }

    try {
      const ctx = await buildCedarContext(request, {
        params: { routeName },
      })

      // LAMBDA_FUNCTIONS stores CedarHandlers directly (either native
      // handleRequest or already-wrapped legacy handlers).
      return await handler(request, ctx)
    } catch (err) {
      // Logged in the same shape as Fastify's error line in plain `cedar dev`,
      // so the formatter shows its method, status, URL and stack
      logger.error(
        {
          err,
          req: {
            method: request.method,
            url: redactQueryString(url.pathname + url.search),
          },
          res: { statusCode: 500 },
        },
        describeThrown(err, routeName),
      )
      return new Response(
        JSON.stringify({
          error: err instanceof Error ? err.message : 'Internal Server Error',
        }),
        { status: 500, headers: { 'Content-Type': 'application/json' } },
      )
    }
  }
}

export async function startApiDevMiddleware(): Promise<{
  viteServer: ViteDevServer
  close: () => Promise<void>
  handler: (request: Request) => Promise<Response>
}> {
  const viteServer = await createApiViteServer()

  console.log(ansis.dim.italic('Starting API dev server...'))
  await loadApiFunctions(viteServer)
  void setupHmrHandlers(viteServer)

  const close = async () => {
    await viteServer.close()
  }

  const handler = createApiFetchHandler()

  return { viteServer, close, handler }
}

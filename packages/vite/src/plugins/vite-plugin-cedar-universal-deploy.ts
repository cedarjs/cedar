import fs from 'node:fs'
import path from 'node:path'

import { addEntry } from '@universal-deploy/store'
import type { EntryMeta } from '@universal-deploy/store'
import type { BuildOptions } from 'esbuild'
import type { Plugin } from 'vite'

import type { Logger } from '@cedarjs/api/logger'
import type * as apiRuntime from '@cedarjs/api/runtime'
import type {
  CedarHandler,
  CedarRouteRecord,
  LegacyHandler,
} from '@cedarjs/api/runtime'
import type * as graphqlServerModule from '@cedarjs/graphql-server'
import type { CedarGraphQLServer } from '@cedarjs/graphql-server'
import type { GraphQLYogaOptions } from '@cedarjs/graphql-server/types'
import { findApiServerFunctions } from '@cedarjs/internal/dist/files.js'
import { getPaths } from '@cedarjs/project-config'

export interface CedarUniversalDeployPluginOptions {
  apiRootPath?: string
}

/**
 * Exposed as the plugin's `api` property so other plugins (e.g.
 * `cedarNetlifySkewProtectionPlugin`) can find the API routes this plugin
 * registers.
 */
export interface CedarUniversalDeployPluginApi {
  routes: CedarRouteRecord[]
}

export const CEDAR_UNIVERSAL_DEPLOY_PLUGIN_NAME = 'cedar-universal-deploy'

const VIRTUAL_CEDAR_FN_PREFIX = 'virtual:cedar-api:fn:'
const RESOLVED_CEDAR_FN_PREFIX = '\0virtual:cedar-api:fn:'

/**
 * The entry that answers page loads. It matches every path the API routes
 * don't.
 */
export const VIRTUAL_CEDAR_SPA_FALLBACK_ID = 'virtual:cedar-web:spa-fallback'
const RESOLVED_CEDAR_SPA_FALLBACK_ID = '\0' + VIRTUAL_CEDAR_SPA_FALLBACK_ID

const GRAPHQL_METHODS = ['GET', 'POST', 'QUERY', 'OPTIONS'] as const

/**
 * Normalise apiRootPath: strip leading/trailing slashes, then prepend
 * exactly one `/` if the result is non-empty. For `/` (root) the prefix
 * is empty since routes already start with `/`.
 */
function normaliseApiPrefix(apiPrefix: string): string {
  apiPrefix = apiPrefix.trim()

  while (apiPrefix.startsWith('/')) {
    apiPrefix = apiPrefix.slice(1)
  }

  while (apiPrefix.endsWith('/')) {
    apiPrefix = apiPrefix.slice(0, -1)
  }

  return apiPrefix ? '/' + apiPrefix : ''
}

/**
 * Discovers Cedar API function source files and derives the production route
 * manifest from them. The manifest is the single source of truth for both
 * Cedar's backend routing and UD store registration.
 */
function discoverCedarRoutes(apiPrefix: string): CedarRouteRecord[] {
  const srcFunctions = getPaths().api.functions
  const distFunctions = path.join(getPaths().api.base, 'dist', 'functions')

  const sourceFiles = findApiServerFunctions(srcFunctions)

  const routes: CedarRouteRecord[] = []

  for (const sourcePath of sourceFiles) {
    const relative = path.relative(srcFunctions, sourcePath)
    const { dir, name, ext: _ext } = path.parse(relative)

    let routeName: string
    if (dir === name) {
      routeName = dir
    } else if (dir === '') {
      routeName = name
    } else if (dir.length && name === 'index') {
      routeName = dir
    } else {
      // Not a recognised function shape; skip.
      continue
    }

    const routePath =
      routeName === 'graphql'
        ? `${apiPrefix}/graphql`
        : `${apiPrefix}/${routeName}`
    const methods = routeName === 'graphql' ? [...GRAPHQL_METHODS] : []
    const type: CedarRouteRecord['type'] =
      routeName === 'graphql'
        ? 'graphql'
        : routeName === 'health'
          ? 'health'
          : routeName.toLowerCase().includes('auth')
            ? 'auth'
            : 'function'

    const distPath = path.join(distFunctions, dir, name + '.js')

    routes.push({
      id: routePath,
      path: routePath,
      methods,
      type,
      entry: distPath,
    })
  }

  // Ensure GraphQL is first for consistent ordering.
  const gqlIndex = routes.findIndex((r) => r.type === 'graphql')
  if (gqlIndex > 0) {
    const [gqlRoute] = routes.splice(gqlIndex, 1)
    routes.unshift(gqlRoute)
  }

  return routes
}

/**
 * Converts a Cedar route record into the `EntryMeta` shape expected by UD's
 * store. Route patterns include both the exact path and a `/**` wildcard so
 * that sub-paths (e.g. `/graphql/health`) are correctly matched.
 */
function toEntryMeta(route: CedarRouteRecord): EntryMeta {
  const routePatterns =
    route.path === '/**' ? ['/**'] : [route.path, `${route.path}/**`]

  return {
    id: `${VIRTUAL_CEDAR_FN_PREFIX}${route.id}`,
    route: routePatterns,
    ...(route.methods.length > 0 && {
      // UD's `HttpMethod` type doesn't have `QUERY`, but UD passes the values
      // on to its router, which matches any string
      method: route.methods as EntryMeta['method'],
    }),
  }
}

export function cedarUniversalDeployPlugin(
  options: CedarUniversalDeployPluginOptions = {},
): Plugin {
  // CEDAR_API_ROOT_PATH is set by buildHandler when the --apiRootPath CLI flag
  // is passed. It takes precedence over the option value in the user's Vite
  // config so CI/deploy can override without editing tracked files
  const effectiveApiRootPath =
    process.env.CEDAR_API_ROOT_PATH ?? options.apiRootPath
  const apiPrefix = normaliseApiPrefix(effectiveApiRootPath ?? '/')
  const routes = discoverCedarRoutes(apiPrefix)

  const api: CedarUniversalDeployPluginApi = { routes }

  return {
    name: CEDAR_UNIVERSAL_DEPLOY_PLUGIN_NAME,
    apply: 'build',
    api,

    config: {
      order: 'pre',
      handler() {
        // Register per-route API entries so UD adapters can split on
        // individual functions. Entries are registered unconditionally so
        // that they are available in the UD store before provider plugins
        // (e.g. vite-plugin-vercel) read them during their configEnvironment
        // hooks. The virtual module hooks below gate resolution to server
        // environments only.
        for (const route of routes) {
          addEntry(toEntryMeta(route))
        }

        // Hosts like Netlify and Vercel send every request that doesn't match
        // a static file to the registered entries. That includes loading or
        // reloading a page that isn't prerendered, so there has to be an entry
        // that answers with the SPA shell. Without an API prefix, API routes
        // and pages share the same paths, and there's no way to tell a page
        // from a mistyped function name. That's how the API server behind a
        // reverse proxy is built, and there the proxy serves the pages.
        if (apiPrefix) {
          addEntry({ id: VIRTUAL_CEDAR_SPA_FALLBACK_ID, route: '/**' })
        }
      },
    },

    buildStart() {
      // Only run during the 'ssr' build. This is a single-pass model
      // where buildCedarApp({ ud: true }) declares an ssr environment
      // alongside client and api. Provider environments (vercel_edge,
      // vercel_node, Netlify equivalents) get per-function bundles from the
      // resolveId/load hooks below, not from chunk emission here.
      if (this.environment.name !== 'ssr') {
        return
      }

      // Emit each per-function virtual module as a chunk with a fixed output
      // path. This guarantees import.meta.url resolves from a predictable
      // location regardless of whether @universal-deploy/vite's catchAll()
      // uses static or dynamic imports.
      for (const route of routes) {
        const resolvedId = RESOLVED_CEDAR_FN_PREFIX + route.id
        const safeName = route.id
          .replace(/[/\\?%*:|"<>]/g, '_')
          .replace(/^_+/, '')
        this.emitFile({
          type: 'chunk',
          id: resolvedId,
          // Emit the functions into a sub-dir to "hide" them from Netlify
          fileName: 'chunks/' + safeName + '-handler.js',
        })
      }
    },

    resolveId(id) {
      const viteEnv = this.environment

      // Skip during client builds. The virtual modules reference Node.js
      // APIs and paths that only make sense for server builds.
      // Also skip for the 'api' environment, because raw 'api' builds should
      // not see the virtual modules
      if (viteEnv.config.consumer === 'client' || viteEnv.name === 'api') {
        return undefined
      }

      // Match the null-byte-prefixed form that Rollup uses for already-resolved
      // virtual modules (e.g. when UD's catchAll generates dynamic imports).
      if (id.startsWith(RESOLVED_CEDAR_FN_PREFIX)) {
        return id
      }

      if (id.startsWith(VIRTUAL_CEDAR_FN_PREFIX)) {
        return '\0' + id
      }

      if (
        id === VIRTUAL_CEDAR_SPA_FALLBACK_ID ||
        id === RESOLVED_CEDAR_SPA_FALLBACK_ID
      ) {
        return RESOLVED_CEDAR_SPA_FALLBACK_ID
      }

      return undefined
    },

    async load(id) {
      const viteEnv = this.environment

      // Only load virtual modules for environments that consume UD entries.
      if (viteEnv.config.consumer === 'client' || viteEnv.name === 'api') {
        return undefined
      }

      // Per-function virtual modules
      if (id.startsWith(RESOLVED_CEDAR_FN_PREFIX)) {
        const routeId = id.slice(RESOLVED_CEDAR_FN_PREFIX.length)
        const route = routes.find((r) => r.id === routeId)

        if (!route) {
          return undefined
        }

        if (route.type === 'graphql') {
          return generateGraphQLModule(route.entry)
        }

        return generateFunctionModule(route.entry, apiPrefix)
      }

      if (id === RESOLVED_CEDAR_SPA_FALLBACK_ID) {
        return generateSpaFallbackModule(apiPrefix)
      }

      return undefined
    },
  }
}

/**
 * Bundle a compiled api/dist/functions file into a self-contained ESM string
 * using esbuild. All relative/local imports are inlined; node_modules remain
 * external (nft handles those at deploy time).
 *
 * The trailing `export { ... }` block that esbuild appends is stripped so the
 * output can be safely embedded as a fragment inside a larger virtual module
 * without polluting that module's own exports. After stripping, all exported
 * names become plain `var`/`function` declarations that the surrounding wrapper
 * code can reference directly.
 *
 * Keeping node_modules external means the bundle stays small and avoids
 * duplicating large deps (graphql-server, yoga, etc.) that are already present
 * in the Lambda's node_modules.
 */
interface Opts {
  /** Exclusive list of named exports to bundle */
  include?: string[]
}

async function bundleDistFile(distPath: string, options: Opts = {}) {
  // esbuild is lazily imported because it is only needed during server function
  // bundling. Keeping it dynamic avoids loading esbuild's native binaries in
  // Vite contexts where this plugin is loaded but bundleDistFile is unused
  // (e.g. web dev server, client builds).
  const { build } = await import('esbuild')

  const buildOptions: BuildOptions = {
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    target: 'node24',
    plugins: [
      {
        name: 'ud-external',
        setup(build) {
          build.onResolve({ filter: /^[^.]/ }, (args) => {
            // Let esbuild resolve absolute paths normally
            if (path.isAbsolute(args.path)) {
              return
            }

            // Inline api/ workspace imports (e.g.
            // api/db/generated/prisma/client.mts) so they don't rely on
            // yarn workspace symlinks at runtime on the deployed platform.
            if (args.path.startsWith('api/')) {
              return
            }

            // Externalize all other bare specifiers (node: builtins and npm
            // packages).
            return { external: true }
          })
        },
      },
    ],
    logLevel: 'silent',
  }

  if (options.include && options.include.length > 0) {
    // Bundle only the requested named exports. This lets esbuild tree-shake
    // everything else, including dead top-level calls like createGraphQLHandler
    const resolveDir = path.dirname(distPath)
    const relativeDistPath = './' + path.basename(distPath)
    const exportList = options.include.join(', ')
    buildOptions.stdin = {
      // Use stdin to define a synthetic entry point that exports only the
      // requested named exports
      contents: `export { ${exportList} } from ${JSON.stringify(relativeDistPath)}`,
      resolveDir,
      loader: 'js',
    }
  } else {
    buildOptions.entryPoints = [distPath]
  }

  const result = await build(buildOptions)

  if (!result.outputFiles || result.outputFiles.length === 0) {
    throw new Error('esbuild bundle produced no output files')
  }

  // Process the trailing `export { name1, name2, X as default };` block that
  // esbuild appends for ESM format. We embed the output as an inline fragment,
  // so most exported bindings become plain local variables. However, we
  // preserve the `default` export by transforming `X as default` into a local
  // `const __cedar_default = X` declaration so wrapper code can detect a
  // plain default-exported function.
  let text = result.outputFiles[0].text

  const exportBlock = text.match(/\nexport\s*\{([^}]*)\};\s*$/)
  if (exportBlock) {
    const defaultExportMatch = exportBlock[1].match(
      /(?:^|,)\s*(\w+)\s+as\s+default\s*(?:,|$)/,
    )
    if (defaultExportMatch) {
      const defaultBinding = defaultExportMatch[1]
      text =
        text.replace(/\nexport\s*\{[^}]*\};\s*$/, '') +
        `\nconst __cedar_default = ${defaultBinding};`
    } else {
      text = text.replace(/\nexport\s*\{[^}]*\};\s*$/, '')
    }
  }

  return text
}

async function generateGraphQLModule(distPath: string): Promise<string> {
  // Bundle the compiled graphql function file so that all relative imports
  // (sdls, services, directives, etc.) are inlined. node_modules dependencies
  // (yoga, graphql-server, prisma, etc.) stay external — Netlify's nft traces
  // those normally from the deployed node_modules.
  //
  // This approach avoids every cross-file import problem:
  //   - No import.meta.url relative paths that break when nft inlines modules
  //   - No dynamic import() strings that nft can't trace
  //   - No build-time Rollup resolution of files that don't exist yet
  //
  // The __cedar_graphqlOptions export from the bundled code is used directly
  // by createGraphQLServer, so we can initialise yoga synchronously from the
  // inline bundle rather than going through a separate file import.
  //
  // Bundle only the graphql options export. The UD wrapper uses
  // createGraphQLServer directly, so the legacy createGraphQLHandler call and
  // its handler export are unnecessary and would trigger wasteful eager Yoga
  // initialization (plus the Prisma client import) on module load. By only
  // requesting __cedar_graphqlOptions, esbuild tree-shakes the rest away.
  const bundledCode = await bundleDistFile(distPath, {
    include: ['__cedar_graphqlOptions'],
  })

  return `
    import {
      buildCedarContext as __cedar_buildCedarContext,
      catchHandlerErrors as __cedar_catchHandlerErrors,
      logRequest as __cedar_logRequest,
      requestToLegacyEvent as __cedar_requestToLegacyEvent,
    } from '@cedarjs/api/runtime';
    import { createLogger as __cedar_createLogger } from '@cedarjs/api/logger';
    import { createGraphQLServer as __cedar_createGraphQLServer } from '@cedarjs/graphql-server';

    const __cedar_logger = __cedar_createLogger({});

    // Inlined bundle of ${path.basename(distPath)} (node_modules kept external)
    ${bundledCode}

    ${__cedar_createGraphQLFetch.toString()}

    export default { fetch: __cedar_createGraphQLFetch(__cedar_graphqlOptions) };
  `
}

async function generateFunctionModule(
  distPath: string,
  apiPrefix: string,
): Promise<string> {
  // Bundle the compiled function file so all relative imports are inlined.
  // See generateGraphQLModule for a full explanation.
  const bundledCode = await bundleDistFile(distPath)

  const notFoundMsg = JSON.stringify(
    `Handler not found in ${path.basename(distPath)}. Expected ` +
      '`export async function handleRequest(request, ctx)`, ' +
      '`export default async (request, ctx) => Response`, ' +
      '`export default { handleRequest }`, ' +
      'or a legacy Lambda-shaped `handler`.',
  )

  return `
    import {
      buildCedarContext as __cedar_buildCedarContext,
      catchHandlerErrors as __cedar_catchHandlerErrors,
      logRequest as __cedar_logRequest,
      wrapLegacyHandler as __cedar_wrapLegacyHandler,
    } from '@cedarjs/api/runtime';
    import { createLogger as __cedar_createLogger } from '@cedarjs/api/logger';

    const __cedar_logger = __cedar_createLogger({});

    // Inlined bundle of ${path.basename(distPath)} (node_modules kept external)
    ${bundledCode}

    ${__cedar_resolveNativeHandler.toString()}

    ${__cedar_resolveLegacyHandler.toString()}

    ${__cedar_resolveCedarHandler.toString()}

    ${__cedar_createFunctionFetch.toString()}

    export default {
      fetch: __cedar_createFunctionFetch(
        __cedar_resolveCedarHandler(${notFoundMsg}, ${JSON.stringify(apiPrefix)})
      ),
    };
  `
}

function generateSpaFallbackModule(apiPrefix: string): string {
  // Prerendering runs last in a full build, so index.html is the app's empty
  // HTML shell here. When only the api side is rebuilt, index.html can be the
  // prerendered home page, and 200.html is the shell. Neither file exists when
  // the web side hasn't been built.
  const htmlPath = ['200.html', 'index.html']
    .map((file) => path.join(getPaths().web.dist, file))
    .find((file) => fs.existsSync(file))
  const html = htmlPath ? fs.readFileSync(htmlPath, 'utf-8') : null

  return `
    ${__cedar_createSpaFallbackFetch.toString()}

    export default {
      fetch: __cedar_createSpaFallbackFetch(
        ${JSON.stringify(html)},
        ${JSON.stringify(apiPrefix)},
      ),
    };
  `
}

// Everything below runs inside the generated virtual modules, not in this
// process. The functions are stringified with `.toString()` and inlined by the
// generate*Module functions above, so they may only
// reference each other and the bindings declared in this section. They must
// never reference this file's own imports or module scope.
//
// The inlined bundle of the user's code shares the generated module's top
// level scope. Every binding Cedar adds there (imports and inlined functions)
// starts with `__cedar_` so it can't clash with a top-level name in the
// user's code.

// At runtime these are provided by the `import` statements the generated
// modules start with. Declaring them ambiently keeps the functions below type
// checked without pulling the api and graphql-server runtimes into the Vite
// config process.
declare const __cedar_buildCedarContext: typeof apiRuntime.buildCedarContext
declare const __cedar_requestToLegacyEvent: typeof apiRuntime.requestToLegacyEvent
declare const __cedar_wrapLegacyHandler: typeof apiRuntime.wrapLegacyHandler
declare const __cedar_catchHandlerErrors: typeof apiRuntime.catchHandlerErrors
declare const __cedar_logRequest: typeof apiRuntime.logRequest
// The logger `__cedar_logRequest` and `__cedar_catchHandlerErrors` log with.
// The generated modules create it with `createLogger` from
// `@cedarjs/api/logger`, so in `--ud` dev it goes through the same
// pretty-printing as the app's logger
declare const __cedar_logger: Logger
declare const __cedar_createGraphQLServer: typeof graphqlServerModule.createGraphQLServer

/**
 * The default export of a compiled Cedar api function, as seen from the
 * inlined bundle. `bundleDistFile` rewrites esbuild's `X as default` export
 * into a plain local `__cedar_default` binding.
 */
type CedarDefaultExport =
  | CedarHandler
  | {
      handleRequest?: CedarHandler
      handler?: LegacyHandler
    }

// Provided at runtime by the inlined bundle of the compiled function file.
// Which of these actually exist depends on how the user wrote their function,
// hence the `typeof x !== 'undefined'` guards at every use site. An unguarded
// reference to a missing binding would be a ReferenceError.
declare const handleRequest: CedarHandler | undefined
declare const handler: LegacyHandler | undefined
declare const __cedar_default: CedarDefaultExport | undefined

function __cedar_resolveNativeHandler(): CedarHandler | undefined {
  // Prefer the named handleRequest export
  if (typeof handleRequest !== 'undefined') {
    return handleRequest
  }

  if (typeof __cedar_default === 'undefined' || !__cedar_default) {
    return undefined
  }

  // Handle export default { handleRequest } pattern
  if (
    typeof __cedar_default === 'object' &&
    typeof __cedar_default.handleRequest === 'function'
  ) {
    return __cedar_default.handleRequest
  }

  // Handle plain default-exported async function:
  // export default async (req) => Response
  if (typeof __cedar_default === 'function') {
    return __cedar_default
  }

  return undefined
}

function __cedar_resolveLegacyHandler(): LegacyHandler | undefined {
  if (typeof handler !== 'undefined') {
    return handler
  }

  if (typeof __cedar_default === 'undefined' || !__cedar_default) {
    return undefined
  }

  if (
    typeof __cedar_default === 'object' &&
    typeof __cedar_default.handler === 'function'
  ) {
    return __cedar_default.handler
  }

  return undefined
}

/**
 * Picks the handler to serve a function route with, preferring a Fetch-native
 * one and falling back to a legacy Lambda-shaped one. Throws `notFoundMessage`
 * when the bundle exports neither. `pathPrefix` is left out of the paths in the
 * event a legacy handler gets.
 */
function __cedar_resolveCedarHandler(
  notFoundMessage: string,
  pathPrefix: string,
): CedarHandler {
  const nativeHandler = __cedar_resolveNativeHandler()

  if (nativeHandler) {
    return nativeHandler
  }

  const legacyFn = __cedar_resolveLegacyHandler()

  if (!legacyFn) {
    throw new Error(notFoundMessage)
  }

  return __cedar_wrapLegacyHandler(legacyFn, { pathPrefix })
}

/**
 * Answers page loads with the SPA shell, so that client-side routing can take
 * over. Everything else gets a 404:
 * - unknown API routes
 * - files under `/assets/`, which are build output that isn't part of this
 *   deploy. The browser expects a script or a stylesheet, not HTML
 * - requests that aren't GET or HEAD
 *
 * `cedar serve` has the same rule for `/assets/`, see `createSpaFallback` in
 * `@cedarjs/cli`.
 */
function __cedar_createSpaFallbackFetch(
  html: string | null,
  apiPrefix: string,
) {
  return function fetch(request: Request) {
    const { pathname } = new URL(request.url)
    const isPageLoad = request.method === 'GET' || request.method === 'HEAD'
    const isApiRoute =
      pathname === apiPrefix || pathname.startsWith(apiPrefix + '/')
    const isAsset =
      pathname.startsWith('/assets/') && /[^/]\.[^/]*$/.test(pathname)

    if (html === null || !isPageLoad || isApiRoute || isAsset) {
      return new Response('Not Found', { status: 404 })
    }

    return new Response(request.method === 'HEAD' ? null : html, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        // A new deploy has to be picked up on the next page load
        'cache-control': 'public, max-age=0, must-revalidate',
      },
    })
  }
}

function __cedar_createFunctionFetch(cedarHandler: CedarHandler) {
  return async function fetch(request: Request) {
    // Every request is logged. An error the handler doesn't catch is logged
    // too and becomes an empty 500, the same response on every host.
    return __cedar_logRequest(__cedar_logger, request, () =>
      __cedar_catchHandlerErrors(__cedar_logger, request, async () => {
        const ctx = await __cedar_buildCedarContext(request)

        // Wrap the handler in an AsyncLocalStorage run so the global
        // @cedarjs/context is available inside it (and isolated per request).
        // Mirrors __cedar_createGraphQLFetch below and the handlerAlsWrappingPlugin used
        // for non-UD builds.
        const { getAsyncStoreInstance } =
          await import('@cedarjs/context/dist/store')
        const store = getAsyncStoreInstance()

        return store.run(new Map(), () => cedarHandler(request, ctx))
      }),
    )
  }
}

function __cedar_createGraphQLFetch(graphqlOptions: GraphQLYogaOptions) {
  let graphqlServerPromise: Promise<CedarGraphQLServer> | null = null

  function getGraphQLServer() {
    if (!graphqlServerPromise) {
      graphqlServerPromise = __cedar_createGraphQLServer(graphqlOptions)
    }

    return graphqlServerPromise
  }

  return async function fetch(request: Request) {
    // Every request is logged. An error that isn't handled below is logged
    // too and becomes an empty 500, the same response on every host.
    return __cedar_logRequest(__cedar_logger, request, () =>
      __cedar_catchHandlerErrors(__cedar_logger, request, async () => {
        const graphqlServer = await getGraphQLServer()
        const cedarContext = await graphqlServer.buildRequestContext(request)
        const event = await __cedar_requestToLegacyEvent(request, cedarContext)

        // Wrap yoga.handle in an AsyncLocalStorage run so directive validators
        // can read from the global @cedarjs/context. Without this, the auth
        // plugin's setContext() call writes to a store that's only visible inside
        // the plugin's own callback — not during directive validation.
        const { getAsyncStoreInstance } =
          await import('@cedarjs/context/dist/store')
        const store = getAsyncStoreInstance()

        try {
          const response = await store.run(new Map(), () => {
            return graphqlServer.yoga.handle(request, {
              request,
              cedarContext,
              event,
              requestContext: undefined,
            })
          })

          // GraphQL Yoga returns a PonyfillResponse from @whatwg-node/fetch which
          // is not an instanceof the native Response class. Netlify's bootstrap
          // checks instanceof Response, so we wrap it.
          return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
          })
        } catch (e) {
          if (
            !!e &&
            typeof e === 'object' &&
            'code' in e &&
            e.code === 'ERR_STREAM_PREMATURE_CLOSE'
          ) {
            // Client disconnected while the request was being processed (e.g.,
            // page navigation, tab close). Return a 499 so the runtime doesn't
            // treat this as a 500.
            return new Response(null, { status: 499 })
          }

          throw e
        }
      }),
    )
  }
}

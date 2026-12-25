import fs from 'node:fs'
import path from 'path'

import fg from 'fast-glob'

import { getConfig } from './config.js'
import { getConfigPath } from './configPath.js'
import { getGeneratedDataDirPath } from './generatedDataDir.js'

export interface NodeTargetPaths {
  base: string
  directives: string
  prismaConfig: string
  src: string
  functions: string
  graphql: string
  lib: string
  services: string
  subscriptions: string
  config: string
  dist: string
  types: string
  models: string
  mail: string
  jobs: string
  distJobs: string
  jobsConfig: string | null
  distJobsConfig: string | null
  logger: string | null
}

export interface WebPaths {
  base: string
  src: string
  storybook: string
  app: string
  document: string
  html: string
  routes: string
  pages: string
  components: string
  layouts: string
  config: string
  viteConfig: string
  entryClient: string | null
  entryServer: string | null
  postcss: string
  storybookConfig: string
  storybookPreviewConfig: string | null
  storybookManagerConfig: string
  dist: string
  distBrowser: string
  distRsc: string
  distSsr: string
  distSsrDocument: string
  distSsrEntryServer: string
  distRouteHooks: string
  distRscEntries: string
  routeManifest: string
  types: string
  graphql: string
}

export interface Paths {
  base: string
  generated: {
    base: string
    schema: string
    types: {
      includes: string
      mirror: string
    }
    prebuild: string
  }
  web: WebPaths
  api: NodeTargetPaths
  scripts: string
  packages: string
  generatorTemplates: string
}

export interface PagesDependency {
  /** the variable to which the import is assigned */
  importName: string
  /** @alias importName */
  constName: string
  /** absolute path without extension */
  importPath: string
  /** absolute path with extension */
  path: string
  /** const ${importName} = { ...data structure for async imports... } */
  importStatement: string
}

/**
 * The Cedar config file is used as an anchor for the base directory of a
 * project.
 */
export const getBaseDir = (configPath: string = getConfigPath()): string => {
  return path.dirname(configPath)
}

export const getBaseDirFromFile = (file: string) => {
  return getBaseDir(getConfigPath(path.dirname(file)))
}

/**
 * Use this to resolve files when the path to the file is known,
 * but the extension is not.
 */
export const resolveFile = (
  filePath: string,
  extensions: string[] = ['.js', '.tsx', '.ts', '.jsx', '.mjs', '.mts', '.cjs'],
): string | null => {
  for (const extension of extensions) {
    const p = `${filePath}${extension}`
    if (fs.existsSync(p)) {
      return p
    }
  }
  return null
}

/**
 * Finds the module that a directory import refers to: the directory's index
 * file or, if it doesn't have one, the file with the same name as the
 * directory (`services/users` is `services/users/users.ts`).
 */
export function resolveDirectoryModule(dirPath: string): string | null {
  return (
    resolveFile(path.join(dirPath, 'index')) ??
    resolveFile(path.join(dirPath, path.basename(dirPath)))
  )
}

/**
 * Finds the file that an import refers to. `importPath` is the absolute path of
 * the import, and can be:
 *
 * - the path to a file
 * - a path without an extension
 * - a path with a JS extension for a TS file (`users.js` is `users.ts`)
 * - a directory, see `resolveDirectoryModule`
 */
export function resolveImportPath(importPath: string): string | null {
  // `statSync` throws for bundlers' virtual modules, which have a null byte in
  // their id. `existsSync` returns false for them.
  if (fs.existsSync(importPath) && fs.statSync(importPath).isFile()) {
    return importPath
  }

  // Only JS extensions are removed, because names can have dots in them.
  // `users.service` doesn't refer to `users.ts`.
  const withoutJsExtension = importPath.replace(/\.(?:[cm]?js|jsx)$/, '')

  for (const candidate of [importPath, withoutJsExtension]) {
    const filePath = resolveFile(candidate) ?? resolveDirectoryModule(candidate)

    if (filePath) {
      return filePath
    }
  }

  return null
}

/** Path constants that are relevant to a Cedar project */
const getPathsCache = new Map<string, Paths>()
export function getPaths(BASE_DIR: string = getBaseDir()) {
  if (getPathsCache.has(BASE_DIR)) {
    return getPathsCache.get(BASE_DIR) as Paths
  }

  const routes = resolveFile(path.join(BASE_DIR, 'web/src/Routes')) as string
  const { prismaConfig: prismaConfigFromConfig } = getConfig(
    getConfigPath(BASE_DIR),
  ).api
  // Remove extension from config path before resolving to find actual file
  const prismaConfigBase = path.join(
    BASE_DIR,
    prismaConfigFromConfig.replace(/\.[^.]+$/, ''),
  )
  const prismaConfig =
    resolveFile(prismaConfigBase) || path.join(BASE_DIR, prismaConfigFromConfig)

  const viteConfig = resolveFile(
    path.join(BASE_DIR, 'web/vite.config'),
  ) as string
  const generatedBase = getGeneratedDataDirPath(BASE_DIR)

  const paths: Paths = {
    base: BASE_DIR,

    generated: {
      base: generatedBase,
      schema: path.join(generatedBase, 'schema.graphql'),
      types: {
        includes: path.join(generatedBase, 'types/includes'),
        mirror: path.join(generatedBase, 'types/mirror'),
      },
      prebuild: path.join(generatedBase, 'prebuild'),
    },

    scripts: path.join(BASE_DIR, 'scripts'),
    packages: path.join(BASE_DIR, 'packages'),
    generatorTemplates: path.join(BASE_DIR, 'generatorTemplates'),

    api: {
      base: path.join(BASE_DIR, 'api'),
      prismaConfig,
      functions: path.join(BASE_DIR, 'api/src/functions'),
      graphql: path.join(BASE_DIR, 'api/src/graphql'),
      lib: path.join(BASE_DIR, 'api/src/lib'),
      config: path.join(BASE_DIR, 'api/src/config'),
      services: path.join(BASE_DIR, 'api/src/services'),
      directives: path.join(BASE_DIR, 'api/src/directives'),
      subscriptions: path.join(BASE_DIR, 'api/src/subscriptions'),
      src: path.join(BASE_DIR, 'api/src'),
      dist: path.join(BASE_DIR, 'api/dist'),
      types: path.join(BASE_DIR, 'api/types'),
      models: path.join(BASE_DIR, 'api/src/models'),
      mail: path.join(BASE_DIR, 'api/src', 'mail'),
      jobs: path.join(BASE_DIR, 'api/src/jobs'),
      distJobs: path.join(BASE_DIR, 'api/dist/jobs'),
      jobsConfig: resolveFile(path.join(BASE_DIR, 'api/src/lib', 'jobs')),
      distJobsConfig: resolveFile(
        path.join(BASE_DIR, 'api/dist', 'lib', 'jobs'),
      ),
      logger: resolveFile(path.join(BASE_DIR, 'api/src/lib', 'logger')),
    },

    web: {
      routes,
      base: path.join(BASE_DIR, 'web'),
      pages: path.join(BASE_DIR, 'web/src/pages/'),
      components: path.join(BASE_DIR, 'web/src/components'),
      layouts: path.join(BASE_DIR, 'web/src/layouts/'),
      src: path.join(BASE_DIR, 'web/src'),
      storybook: path.join(BASE_DIR, 'web/.storybook'),
      app: resolveFile(path.join(BASE_DIR, 'web/src/App')) as string,
      document: resolveFile(path.join(BASE_DIR, 'web/src/Document')) as string,
      html: path.join(BASE_DIR, 'web/index.html'),
      config: path.join(BASE_DIR, 'web/config'),
      viteConfig,
      postcss: path.join(BASE_DIR, 'web/config/postcss.config.cjs'),
      storybookConfig: path.join(BASE_DIR, 'web/.storybook/main.js'),
      storybookPreviewConfig: resolveFile(
        path.join(BASE_DIR, 'web/.storybook/preview'),
      ),
      storybookManagerConfig: path.join(BASE_DIR, 'web/.storybook/manager.js'),
      dist: path.join(BASE_DIR, 'web/dist'),
      distBrowser: path.join(BASE_DIR, 'web/dist/browser'),
      distRsc: path.join(BASE_DIR, 'web/dist/rsc'),
      distSsr: path.join(BASE_DIR, 'web/dist/ssr'),
      distSsrDocument: path.join(BASE_DIR, 'web/dist/ssr/Document'),
      distSsrEntryServer: path.join(BASE_DIR, 'web/dist/ssr/entry.server'),
      distRouteHooks: path.join(BASE_DIR, 'web/dist/ssr/routeHooks'),
      distRscEntries: path.join(BASE_DIR, 'web/dist/rsc/entries.mjs'),
      routeManifest: path.join(BASE_DIR, 'web/dist/ssr/route-manifest.json'),
      types: path.join(BASE_DIR, 'web/types'),
      entryClient: resolveFile(path.join(BASE_DIR, 'web/src/entry.client')), // new vite/stream entry point for client
      entryServer: resolveFile(path.join(BASE_DIR, 'web/src/entry.server')),
      graphql: path.join(BASE_DIR, 'web/src/graphql'),
    },
  }

  fs.mkdirSync(paths.generated.types.includes, { recursive: true })
  fs.mkdirSync(paths.generated.types.mirror, { recursive: true })

  getPathsCache.set(BASE_DIR, paths)

  return paths
}

/**
 * Returns the route hook for the supplied page path.
 * Note that the page name doesn't have to match
 *
 * @param pagePath
 * @returns string
 */
export const getRouteHookForPage = (pagePath: string | undefined | null) => {
  if (!pagePath) {
    return null
  }

  // We just use fg, so if they make typos in the routeHook file name,
  // it's all good, we'll still find it
  return (
    fg
      .sync('*.routeHooks.{js,ts,tsx,jsx}', {
        absolute: true,
        cwd: path.dirname(pagePath), // the page's folder
      })
      .at(0) || null
  )
}

/**
 * Use this function to find the app route hook.
 * If it is present, you get the path to the file - in prod, you get the built version in dist.
 * In dev, you get the source version.
 *
 * @param forProd
 * @returns string | null
 */
export const getAppRouteHook = (forProd = false) => {
  const rwPaths = getPaths()

  if (forProd) {
    const distAppRouteHook = path.join(
      rwPaths.web.distRouteHooks,
      'App.routeHooks.js',
    )

    try {
      // Stat sync throws if file doesn't exist
      fs.statSync(distAppRouteHook).isFile()
      return distAppRouteHook
    } catch {
      return null
    }
  }

  return resolveFile(path.join(rwPaths.web.src, 'App.routeHooks'))
}

/**
 * Gets the built server entry file path.
 * Throws an error if the file does not exist.
 */
export function getBuiltServerEntryFile(): string {
  const entryServer = getPaths().web.distSsrEntryServer
  const resolvedEntryServer = resolveFile(entryServer)

  if (!resolvedEntryServer) {
    throw new Error('Server entry file not found (' + entryServer + ')')
  }

  return resolvedEntryServer
}

/**
 * Gets the built Document file path.
 * Throws an error if the file does not exist.
 */
export function getBuiltDocumentFile(): string {
  const document = getPaths().web.distSsrDocument
  const resolvedDocument = resolveFile(document)

  if (!resolvedDocument) {
    throw new Error('Document file not found (' + document + ')')
  }

  return resolvedDocument
}

/**
 * Process the pages directory and return information useful for automated imports.
 *
 * Note: glob.sync returns posix style paths on Windows machines
 * @deprecated I will write a seperate method that use `getFiles` instead. This
 * is used by structure, babel auto-importer and the eslint plugin.
 */
export const processPagesDir = (
  webPagesDir: string = getPaths().web.pages,
): PagesDependency[] => {
  const pagePaths = fg.sync('**/*Page.{js,jsx,ts,tsx}', {
    cwd: webPagesDir,
    ignore: ['node_modules'],
  })
  return pagePaths.map((pagePath) => {
    const p = path.parse(pagePath)

    const importName = p.dir.replace(/\//g, '')
    const importPath = importStatementPath(
      path.join(webPagesDir, p.dir, p.name),
    )

    const importStatement = `const ${importName} = { name: '${importName}', loader: import('${importPath}') }`
    return {
      importName,
      constName: importName,
      importPath,
      path: path.join(webPagesDir, pagePath),
      importStatement,
    }
  })
}

/**
 * Converts Windows-style paths to Posix-style
 * C:\Users\Bob\dev\Cedar -> /c/Users/Bob/dev/Cedar
 *
 * The conversion only happens on Windows systems, and only for paths that are
 * not already Posix-style
 *
 * @param path Filesystem path
 */
export const ensurePosixPath = (path: string) => {
  let posixPath = path

  if (process.platform === 'win32') {
    if (/^[A-Z]:\\/.test(path)) {
      const drive = path[0].toLowerCase()
      posixPath = `/${drive}/${path.substring(3)}`
    }

    posixPath = posixPath.replace(/\\/g, '/')
  }

  return posixPath
}

/**
 * Switches backslash to regular slash on Windows so the path works in
 * import statements
 * C:\Users\Bob\dev\Cedar\UserPage\UserPage ->
 * C:/Users/Bob/dev/Cedar/UserPage/UserPage
 *
 * @param path Filesystem path
 */
export const importStatementPath = (path: string) => {
  let importPath = path

  if (process.platform === 'win32') {
    importPath = importPath.replaceAll('\\', '/')
  }

  return importPath
}

export const isTypeScriptProject = () => {
  const paths = getPaths()
  return (
    fs.existsSync(path.join(paths.web.base, 'tsconfig.json')) ||
    fs.existsSync(path.join(paths.api.base, 'tsconfig.json'))
  )
}

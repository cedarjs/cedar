import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import * as addPlugin from '@graphql-codegen/add'
import { loadCodegenConfig } from '@graphql-codegen/cli'
import { codegen } from '@graphql-codegen/core'
import type {
  Types as CodegenTypes,
  CodegenPlugin,
} from '@graphql-codegen/plugin-helpers'
import * as typescriptPlugin from '@graphql-codegen/typescript'
import * as typescriptOperations from '@graphql-codegen/typescript-operations'
import { CodeFileLoader } from '@graphql-tools/code-file-loader'
import { GraphQLFileLoader } from '@graphql-tools/graphql-file-loader'
import { loadDocuments, loadSchemaSync } from '@graphql-tools/load'
import type { LoadTypedefsOptions } from '@graphql-tools/load'
import execa from 'execa'
import { Kind } from 'graphql'
import type { DocumentNode } from 'graphql'

import {
  getPaths,
  getConfig,
  getParsedScalars,
  resolveGeneratedPrismaClient,
} from '@cedarjs/project-config'
import { getPackageManager } from '@cedarjs/project-config/packageManager'

import { unmaskSharedFragments } from '../fragmentCells.js'
import { getTsConfigs } from '../project.js'

import * as rwTypescriptResolvers from './plugins/rw-typescript-resolvers/index.js'
import { getServiceFieldResolvers } from './serviceFieldResolvers.js'
enum CodegenSide {
  API,
  WEB,
}

/**
 * Where web side types import `Prisma` from, for the `JSON` and `JSONObject`
 * scalar mappings
 */
export const WEB_PRISMA_IMPORT_SOURCE = '$api/src/lib/db'

type TypeDefResult = {
  typeDefFiles: string[]
  errors: { message: string; error: unknown }[]
}

export const generateTypeDefGraphQLApi = async (): Promise<TypeDefResult> => {
  const config = getConfig()
  const errors: { message: string; error: unknown }[] = []

  if (config.experimental.useSDLCodeGenForGraphQLTypes) {
    const paths = getPaths()
    const sdlCodegen = await import('@sdl-codegen/node')

    const dtsFiles: string[] = []

    try {
      const output = await sdlCodegen.runFullCodegen('redwood', { paths })
      dtsFiles.push(...output.paths)
    } catch (e: unknown) {
      if (e instanceof Error) {
        errors.push({ message: e.message, error: e })
      } else {
        throw e
      }
    }

    return {
      typeDefFiles: dtsFiles,
      errors,
    }
  }

  const filename = path.join(getPaths().api.types, 'graphql.d.ts')
  const prismaModels = await getPrismaModels()
  const prismaImports = Object.keys(prismaModels).map((key) => {
    return `${key} as Prisma${key}`
  })

  const prismaImportSource = 'src/lib/db'

  const extraPlugins: CombinedPluginConfig[] = [
    {
      name: 'add',
      options: {
        content: [
          `import { Prisma } from "${prismaImportSource}"`,
          "import { MergePrismaWithSdlTypes, MakeRelationsOptional } from '@cedarjs/api'",
          `import { ${prismaImports.join(', ')} } from '${prismaImportSource}'`,
        ],
        placement: 'prepend',
      },
      codegenPlugin: addPlugin,
    },
    {
      name: 'print-mapped-models',
      options: {},
      codegenPlugin: printMappedModelsPlugin,
    },
    {
      name: 'typescript-resolvers',
      options: {},
      codegenPlugin: rwTypescriptResolvers,
    },
  ]

  try {
    return {
      typeDefFiles: await runCodegenGraphQL(
        [],
        extraPlugins,
        filename,
        CodegenSide.API,
      ),
      errors,
    }
  } catch (e) {
    errors.push({
      message: 'Error: Could not generate GraphQL type definitions (api)',
      error: e,
    })

    return {
      typeDefFiles: [],
      errors,
    }
  }
}

export const generateTypeDefGraphQLWeb = async (): Promise<TypeDefResult> => {
  const filename = path.join(getPaths().web.types, 'graphql.d.ts')
  const options = getLoadDocumentsOptions(filename)
  const documentsGlob = './web/src/**/!(*.d).{ts,tsx,js,jsx}'

  let documents

  try {
    documents = await loadDocuments([documentsGlob], options)
  } catch {
    // No GraphQL documents present, no need to try to run codegen
    return {
      typeDefFiles: [],
      errors: [],
    }
  }

  const extraPlugins: CombinedPluginConfig[] = [
    {
      name: 'add',
      options: {
        content: [
          `import { Prisma } from "${WEB_PRISMA_IMPORT_SOURCE}"`,
          ...getApolloScalarDeclarations(),
        ],
        placement: 'prepend',
      },
      codegenPlugin: addPlugin,
    },
    {
      name: 'typescript-operations',
      options: {
        // The typescript plugin already writes the schema's input types and
        // enums to this file. Pointing `importSchemaTypesFrom` at the file
        // stops typescript-operations from writing them a second time, and
        // the empty `namespacedImportName` makes the operation types refer to
        // them by name, without an import
        importSchemaTypesFrom: filename,
        namespacedImportName: '',
        // Leaves the fields that only a child Cell's `FRAGMENT` lists out of
        // the parent's type. `unmaskSharedFragments` adds the `@unmask`
        // directive to the spreads whose fields should be included
        inlineFragmentTypes: 'mask',
        customDirectives: { apolloUnmask: true },
      },
      codegenPlugin: typescriptOperations,
    },
  ]

  const errors: { message: string; error: unknown }[] = []

  try {
    return {
      typeDefFiles: await runCodegenGraphQL(
        unmaskSharedFragments(documents),
        extraPlugins,
        filename,
        CodegenSide.WEB,
      ),
      errors,
    }
  } catch (e) {
    errors.push({
      message: 'Error: Could not generate GraphQL type definitions (web)',
      error: e,
    })

    return {
      typeDefFiles: [],
      errors,
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Merges an object option, like `scalars` or `avoidOptionals`, from a user's
 * codegen config into Cedar's, one key at a time, so that a key the user doesn't
 * list keeps Cedar's value. An unset option, which is `undefined` in a JavaScript
 * config and `null` for an empty key in YAML, leaves Cedar's value as it is. Any
 * other value that isn't a map, like `avoidOptionals: true`, is returned as is.
 * Codegen reports the ones that are invalid.
 */
function mergeOption(cedarValue: unknown, userValue: unknown): unknown {
  if (userValue === undefined || userValue === null) {
    return cedarValue
  }

  if (isRecord(cedarValue) && isRecord(userValue)) {
    return { ...cedarValue, ...userValue }
  }

  return userValue
}

/**
 * Loads the plugin `config` from the user's codegen config file, if there is
 * one
 */
async function loadUserPluginConfig(): Promise<CodegenTypes.PluginConfig> {
  const userCodegenConfig = await loadCodegenConfig({
    configFilePath: getPaths().base,
  })

  return userCodegenConfig?.config?.config ?? {}
}

/**
 * The scalar mappings for the web side: Cedar's built-in mappings, with the
 * `scalars` from the user's codegen config merged in. Some mappings refer to
 * `Prisma`, which has to be imported from `WEB_PRISMA_IMPORT_SOURCE`.
 */
export async function getWebScalars(): Promise<unknown> {
  const { scalars: userScalars } = await loadUserPluginConfig()

  return mergeOption(getCedarScalars(CodegenSide.WEB), userScalars)
}

/**
 * Tells Apollo Client which scalars its cache parses, and into what, for the
 * scalars in `graphql.parsedScalars`. Apollo Client only accepts a scalar in
 * the cache config, and in a field policy, when it's declared here. Declaring
 * a scalar also makes `InMemoryCache` require its `scalars` option.
 */
function getApolloScalarDeclarations() {
  const declarations: string[] = []

  if (getParsedScalars().DateTime === 'Date') {
    declarations.push(
      [
        "declare module '@apollo/client' {",
        '  namespace ApolloCache {',
        '    interface Scalars {',
        '      DateTime: { serialized: string; parsed: Date }',
        '    }',
        '  }',
        '}',
      ].join('\n'),
    )
  }

  return declarations
}

/**
 * This is the function used internally by generateTypeDefGraphQLApi and generateTypeDefGraphQLWeb
 * And contains the base configuration for generating gql types with codegen
 *
 * Named a little differently to make it easier to spot
 */
async function runCodegenGraphQL(
  documents: CodegenTypes.DocumentFile[],
  extraPlugins: CombinedPluginConfig[],
  filename: string,
  side: CodegenSide,
) {
  const userPluginConfig = await loadUserPluginConfig()

  const pluginConfig = await getPluginConfig(side)

  // Merge in user codegen config with the rw built-in one
  const mergedConfig: CodegenTypes.PluginConfig = {
    ...pluginConfig,
    ...userPluginConfig,
    scalars: mergeOption(pluginConfig.scalars, userPluginConfig.scalars),
    avoidOptionals: mergeOption(
      pluginConfig.avoidOptionals,
      userPluginConfig.avoidOptionals,
    ),
  }

  const options = getCodegenOptions(documents, mergedConfig, extraPlugins)
  const output = await codegen(options)

  fs.mkdirSync(path.dirname(filename), { recursive: true })
  fs.writeFileSync(filename, output)

  return [filename]
}

export function getLoadDocumentsOptions(filename: string) {
  const loadTypedefsConfig: LoadTypedefsOptions<{ cwd: string }> = {
    cwd: getPaths().base,
    ignore: [filename],
    loaders: [new CodeFileLoader()],
    sort: true,
  }

  return loadTypedefsConfig
}

/**
 * Thrown when the generated `models.<ext>` file is there but doesn't look the
 * way we expect. That's format drift, not a missing client, so regenerating
 * won't help and the error has to reach the user.
 */
class PrismaModelsFormatError extends Error {}

/**
 * Matches the re-export lines Prisma writes into `models.<ext>`:
 *
 *   export type * from './models/Post.mts'
 *
 * The barrel also re-exports `./commonInputTypes.<ext>`, which isn't a model —
 * requiring the `./models/` prefix leaves it out.
 */
const MODEL_REEXPORT_RE = /^export type \* from '\.\/models\/(\w+)\.\w+'/gm

/**
 * Reads the model names out of the generated `models.<ext>` barrel file that
 * sits next to the client entry point. A plain map of model names is all
 * codegen needs
 */
function readPrismaModelNames(clientPath: string): Record<string, string> {
  const ext = path.extname(clientPath)
  const modelsPath = path.join(path.dirname(clientPath), `models${ext}`)

  // Let a missing file throw: the caller treats that as "no client generated
  // yet" and regenerates.
  const source = fs.readFileSync(modelsPath, 'utf8')

  const modelNames: Record<string, string> = {}

  for (const match of source.matchAll(MODEL_REEXPORT_RE)) {
    modelNames[match[1]] = match[1]
  }

  if (Object.keys(modelNames).length === 0) {
    throw new PrismaModelsFormatError(
      `Could not read any Prisma model names from ${modelsPath}. Expected ` +
        "lines like `export type * from './models/Post.ts'`. This is most " +
        'likely a change in what Prisma generates. Please open an issue at ' +
        'https://github.com/cedarjs/cedar/issues.',
    )
  }

  return modelNames
}

/**
 * Reads `Prisma.ModelName` from the generated client.
 *
 * For a `.ts`, `.mts`, or `.cts` client (the `prisma-client` generator),
 * this reads the model names straight out of the `models.<ext>` barrel next
 * to it, which is fast and uses very little memory.
 *
 * Any other client has no `models.<ext>` barrel to read, so this falls back
 * to importing it directly — the legacy `prisma-client-js` generator emits a
 * single compiled `.js` client that's safe to import this way.
 */
async function readGeneratedPrismaModelNames(): Promise<
  Record<string, string>
> {
  const cacheBuster = `?t=${Date.now()}`
  const { clientPath, error } = await resolveGeneratedPrismaClient()

  if (!clientPath) {
    throw new Error(error)
  }

  if (/\.[mc]?ts$/.test(clientPath)) {
    return readPrismaModelNames(clientPath)
  }

  const fileUrl = pathToFileURL(clientPath).href + cacheBuster
  const freshPrisma = await import(fileUrl)
  const modelName = getModelName(freshPrisma)

  return modelName ?? {}
}

function isModelNameRecord(value: unknown): value is Record<string, string> {
  if (typeof value !== 'object' || value === null) {
    return false
  }

  return Object.values(value).every((entry) => typeof entry === 'string')
}

function getModelName(mod: unknown): Record<string, string> | null {
  if (typeof mod !== 'object' || mod === null || !('Prisma' in mod)) {
    return null
  }

  const prismaModule = mod.Prisma

  if (
    typeof prismaModule !== 'object' ||
    prismaModule === null ||
    !('ModelName' in prismaModule)
  ) {
    return null
  }

  const modelName = prismaModule.ModelName

  if (typeof modelName !== 'object' || modelName === null) {
    return null
  }

  if (isModelNameRecord(modelName)) {
    return modelName
  }

  return null
}

async function getPrismaClient(): Promise<{
  ModelName: Record<string, string>
}> {
  // Try reading the already-generated client's model names directly.
  try {
    const modelName = await readGeneratedPrismaModelNames()
    if (Object.keys(modelName).length > 0) {
      return { ModelName: modelName }
    }
  } catch (e) {
    if (e instanceof PrismaModelsFormatError) {
      throw e
    }

    // No generated client exists yet — fall through to generate one.
  }

  // TODO(PM): Abstract this like we do in @cedarjs/cli-helpers
  // Ideally all the PM stuff would be its own package. For now we're keeping it
  // simple.
  const pm = getPackageManager()
  const pmExec = pm === 'npm' ? 'npx' : pm
  execa.sync(pmExec, ['cedar', 'prisma', 'generate'])

  try {
    const modelName = await readGeneratedPrismaModelNames()
    if (Object.keys(modelName).length > 0) {
      return { ModelName: modelName }
    }
  } catch (e) {
    if (e instanceof PrismaModelsFormatError) {
      throw e
    }

    // Fall through to empty ModelName object below.
  }

  return { ModelName: {} }
}

async function getPrismaModels() {
  // Extract the models from the prisma client and use those to
  // set up internal redirects for the return values in resolvers.
  const localPrisma = await getPrismaClient()
  const prismaModels = localPrisma.ModelName

  // This isn't really something you'd put in the GraphQL API, so
  // we can skip the model.
  if (prismaModels.RW_DataMigration) {
    delete prismaModels.RW_DataMigration
  }

  return prismaModels
}

/**
 * The TypeScript types Cedar maps its built-in GraphQL scalars to
 */
function getCedarScalars(side: CodegenSide) {
  interface ScalarInputOutput {
    input: string
    output: string
  }

  type ScalarKeys =
    | 'BigInt'
    | 'DateTime'
    | 'Date'
    | 'JSON'
    | 'JSONObject'
    | 'Time'
    | 'Byte'
    | 'File'
  const scalars: Partial<Record<ScalarKeys, string | ScalarInputOutput>> = {
    // Without these mappings codegen types these scalars as `unknown`
    // On the api side resolvers can return a `bigint` (which is what Prisma
    // returns for BigInt columns) or a `number`. graphql-scalars'
    // BigIntResolver parses incoming values to a `number` when they fit in a
    // safe integer and `BigInt.prototype.toJSON` isn't patched, and to a
    // `bigint` otherwise, so inputs can be either.
    // JSON has no `bigint`, so the web side gets a `number` for safe integers
    // and a `string` for larger values. It can send either of them
    BigInt:
      side === CodegenSide.WEB
        ? 'number | string'
        : { input: 'bigint | number', output: 'bigint | number' },
    // @Note: DateTime fields can be valid Date-strings, or the Date object in the api side. They're strings on the web side, unless `graphql.parsedScalars.DateTime` is set. Then they are Date objects when the web side reads them, and Apollo Client accepts a Date or a string when they're sent.
    DateTime:
      side === CodegenSide.WEB
        ? getParsedScalars().DateTime === 'Date'
          ? { input: 'Date | string', output: 'Date' }
          : 'string'
        : 'Date | string',
    Date: side === CodegenSide.WEB ? 'string' : 'Date | string',
    // On the api side JSON inputs use Prisma's input types, so they can be
    // passed straight to Prisma. These don't include a top-level null; a
    // nullable JSON argument is typed as `InputMaybe<...>` instead
    JSON:
      side === CodegenSide.WEB
        ? 'Prisma.JsonValue'
        : { input: 'Prisma.InputJsonValue', output: 'Prisma.JsonValue' },
    JSONObject:
      side === CodegenSide.WEB
        ? 'Prisma.JsonObject'
        : { input: 'Prisma.InputJsonObject', output: 'Prisma.JsonObject' },
    Time: side === CodegenSide.WEB ? 'string' : 'Date | string',
    // Bytes are sent as base64 strings. On the api side Prisma only accepts
    // inputs that are typed as being backed by a plain `ArrayBuffer`
    Byte:
      side === CodegenSide.WEB
        ? 'string'
        : { input: 'Uint8Array<ArrayBuffer>', output: 'Uint8Array' },
  }

  const config = getConfig()
  if (config.graphql.includeScalars.File) {
    scalars.File = 'File'
  }

  return scalars
}

async function getPluginConfig(side: CodegenSide) {
  const scalars = getCedarScalars(side)
  const prismaModels: Record<string, string> = await getPrismaModels()
  // Resolver types are only used on the api side
  const fieldResolvers =
    side === CodegenSide.API ? getServiceFieldResolvers() : {}

  Object.keys(prismaModels).forEach((key) => {
    /** creates an object like this
     * {
     *  Post: MergePrismaWithSdlTypes<PrismaPost, MakeRelationsOptional<Post, AllMappedModels>, AllMappedModels>
     *  Organization: MergePrismaWithSdlTypes<PrismaOrganization, MakeRelationsOptional<Organization, AllMappedModels>, AllMappedModels, "smsSenderDefault">
     *  ...
     * }
     *
     * The last type argument lists the fields that the type's field resolvers
     * provide, so that resolvers returning the type don't have to
     */
    const resolvedFields = fieldResolvers[key] ?? []
    const resolvedFieldsArg = resolvedFields.length
      ? `, ${resolvedFields.map((field) => JSON.stringify(field)).join(' | ')}`
      : ''

    prismaModels[key] =
      `MergePrismaWithSdlTypes<Prisma${key}, MakeRelationsOptional<${key}, AllMappedModels>, AllMappedModels${resolvedFieldsArg}>`
  })

  const pluginConfig: CodegenTypes.PluginConfig &
    rwTypescriptResolvers.TypeScriptResolversPluginConfig = {
    makeResolverTypeCallable: true,
    namingConvention: 'keep', // to allow camelCased query names
    scalars,
    // prevent type names being PetQueryQuery, RW generators already append
    // Query/Mutation/etc
    omitOperationSuffix: true,
    showUnusedMappers: false,
    customResolverFn: getResolverFnType(),
    mappers: prismaModels,
    avoidOptionals: {
      // We do this, so that service tests can call resolvers without doing a null check
      // see https://github.com/redwoodjs/redwood/pull/6222#issuecomment-1230156868
      // Look at type or source https://shrtm.nu/2BA0 for possible config, not well documented
      resolvers: true,
      // `resolvers` doesn't cover the root types, so Query and Mutation
      // resolvers need their own flags for services to export non-optional
      // resolver functions
      query: true,
      mutation: true,
    },
    contextType: `@cedarjs/graphql-server/types#CedarGraphQLContext`,
  }

  return pluginConfig
}

export const getResolverFnType = () => {
  const tsConfig = getTsConfigs()

  if (tsConfig.api?.compilerOptions?.strict) {
    // In strict mode, bring a world of pain to the tests
    return `(
      args: TArgs,
      obj?: { root: TParent; context: TContext; info: GraphQLResolveInfo }
    ) => TResult | Promise<TResult>`
  } else {
    return `(
      args?: TArgs,
      obj?: { root: TParent; context: TContext; info: GraphQLResolveInfo }
    ) => TResult | Promise<TResult>`
  }
}

interface CombinedPluginConfig {
  name: string
  options: CodegenTypes.PluginConfig
  codegenPlugin: CodegenPlugin
}

/**
 * Codgen plugin that just lists all the SDL models that are also mapped Prisma models
 * We use a plugin, because its possible to have Prisma models that do not have an SDL model
 * so we can't just list all the Prisma models, even if they're included in the mappers object.
 *
 * Example:
 * type AllMappedModels = MaybeOrArrayOfMaybe<Post | User>
 *
 * Note that the types are SDL types, not Prisma types.
 * We do not include SDL-only types in this list.
 */
const printMappedModelsPlugin: CodegenPlugin = {
  plugin: (schema, _documents, config) => {
    // this way we can make sure relation types are not required
    const sdlTypesWhichAreMapped = Object.values(schema.getTypeMap())
      .filter((type) => {
        return type.astNode?.kind === Kind.OBJECT_TYPE_DEFINITION
      })
      .filter((objectDefType) => {
        const modelName = objectDefType.astNode?.name.value
        return (
          modelName && modelName in config.mappers // Only keep the mapped Prisma models
        )
      })
      .map((objectDefType) => objectDefType.astNode?.name.value)

    return `type MaybeOrArrayOfMaybe<T> = T | Maybe<T> | Maybe<T>[];\ntype AllMappedModels = MaybeOrArrayOfMaybe<${sdlTypesWhichAreMapped.join(
      ' | ',
    )}>`
  },
}

function getCodegenOptions(
  documents: CodegenTypes.DocumentFile[],
  config: CodegenTypes.PluginConfig,
  extraPlugins: CombinedPluginConfig[],
) {
  const plugins = [
    { typescript: { enumsAsTypes: true } },
    ...extraPlugins.map((plugin) => ({ [plugin.name]: plugin.options })),
  ]

  const pluginMap = {
    typescript: typescriptPlugin,
    ...extraPlugins.reduce(
      (acc, cur) => ({ ...acc, [cur.name]: cur.codegenPlugin }),
      {},
    ),
  }

  const options: CodegenTypes.GenerateOptions = {
    // The typescript plugin returns a string instead of writing to a file, so
    // `filename` is not used
    filename: '',
    // `schemaAst` is used instead of `schema` if `schemaAst` is defined, and
    // `schema` isn't. In the source for GenerateOptions they have this
    // comment:
    //   Remove schemaAst and change schema to GraphQLSchema in the next major
    //   version
    // When that happens we'll have have to remove our `schema` line, and
    // rename `schemaAst` to `schema`
    schema: undefined as unknown as DocumentNode,
    schemaAst: loadSchemaSync(getPaths().generated.schema, {
      loaders: [new GraphQLFileLoader()],
      sort: true,
    }),
    documents,
    config,
    plugins,
    pluginMap,
    pluginContext: {},
  }

  return options
}

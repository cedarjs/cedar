import fs from 'node:fs'
import path from 'node:path'

import type * as DMMF from '@prisma/dmmf'
import type * as PrismaInternals from '@prisma/internals'

import { getConfig, getPaths, getPrismaSchemas } from '@cedarjs/project-config'
import { pluralize } from '@cedarjs/utils/cedarPluralize'

// These are Cedar/Redwood internal migration models that should never be
// exposed
const INTERNAL_MODEL_NAMES = new Set([
  'RW_DataMigration',
  'Cedar_DataMigration',
])

// Cedar models that should not get generated GraphQL fields. They stay in the
// frontend model schema, so an app that writes its own SDL file for one of them
// can still query it with gqlorm. Job handlers and errors can contain data from
// any user.
const BACKEND_INTERNAL_MODEL_NAMES = new Set([
  ...INTERNAL_MODEL_NAMES,
  'BackgroundJob',
])

// Substrings that indicate a field likely contains sensitive data.
// Fields whose lowercased name contains any of these strings are auto-hidden
// unless the field has an explicit @gqlorm show directive.
const SENSITIVE_PATTERNS = [
  'password',
  'secret',
  'token',
  'hash',
  'salt',
  'apikey',
  'secretkey',
  'encryptionkey',
  'privatekey',
]

// ModelSchema type (same as @cedarjs/gqlorm's ModelSchema, re-declared here to
// avoid a cross-package dependency)
type ModelSchema = Record<string, string[]>

interface FrontendFieldInfo {
  name: string
  tsType: string
}

interface FrontendModelInfo {
  modelName: string
  camelName: string
  fields: FrontendFieldInfo[]
}

// ---------------------------------------------------------------------------
// Backend SDL generation types
// ---------------------------------------------------------------------------

export interface BackendFieldInfo {
  name: string
  graphqlType: string // e.g. "Int", "String", "DateTime", "Boolean"
  isRequired: boolean
  isId: boolean
  hasDefaultValue: boolean
  isUpdatedAt: boolean
}

export interface BackendModelInfo {
  modelName: string // PascalCase, e.g. "Todo"
  camelName: string // camelCase, e.g. "todo"
  pluralName: string // plural camelCase, e.g. "todos"
  fields: BackendFieldInfo[]
  // Fields that are left out of the GraphQL API. They're needed to scope models
  // where the user or organization field is hidden.
  hiddenFields: BackendFieldInfo[]
  idField: BackendFieldInfo | undefined
  // The model is marked with `/// @gqlorm public`
  isPublic: boolean
  // The model is marked with `/// @gqlorm mutations`
  allowMutations: boolean
}

export interface GqlormBackendConfig {
  membershipModel: string // PascalCase, e.g., "Membership"
  membershipModelCamel: string // camelCase, e.g., "membership"
  membershipUserField: string // e.g., "userId"
  membershipOrganizationField: string // e.g., "organizationId"
  membershipModelExists: boolean // whether the model exists in the project DMMF
}

const DEFAULT_GQLORM_BACKEND_CONFIG: GqlormBackendConfig = {
  membershipModel: 'Membership',
  membershipModelCamel: 'membership',
  membershipUserField: 'userId',
  membershipOrganizationField: 'organizationId',
  membershipModelExists: false,
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/**
 * Check whether a model or field documentation comment contains a specific
 * @gqlorm directive. The directive must appear at the start of a line (after
 * optional whitespace), which prevents false positives from narrative text.
 */
function hasDirective(
  doc: string | undefined,
  directive: 'hide' | 'show',
): boolean {
  if (!doc) {
    return false
  }
  return doc
    .split('\n')
    .some((line) => line.trimStart().startsWith(`@gqlorm ${directive}`))
}

/**
 * Check whether a model documentation comment contains a directive that opens up
 * access to the model. Unlike `hide` and `show`, these have to match as a whole
 * word.
 */
function hasAccessDirective(
  doc: string | undefined,
  directive: 'public' | 'mutations',
): boolean {
  const regex = new RegExp(`^@gqlorm ${directive}(\\s|$)`)

  return (doc ?? '').split('\n').some((line) => regex.test(line.trimStart()))
}

function isSensitiveField(fieldName: string): boolean {
  const lower = fieldName.toLowerCase()
  return SENSITIVE_PATTERNS.some((pattern) => lower.includes(pattern))
}

function emitSensitivityWarning(modelName: string, fieldName: string): void {
  console.warn(
    `[gqlorm] ${modelName}.${fieldName} was automatically hidden because its` +
      ` name appears sensitive. Add a directive to suppress this warning:\n\n` +
      `  /// @gqlorm hide – to confirm it should stay hidden\n` +
      `  /// @gqlorm show – to explicitly expose it\n`,
  )
}

// ---------------------------------------------------------------------------
// DMMF type → GraphQL SDL type mapping
// ---------------------------------------------------------------------------

const DMMF_TYPE_TO_GRAPHQL: Record<string, string> = {
  String: 'String',
  Int: 'Int',
  Float: 'Float',
  BigInt: 'BigInt',
  Boolean: 'Boolean',
  DateTime: 'DateTime',
  Json: 'JSON',
  Decimal: 'String',
  Bytes: 'String',
}

/**
 * Map a DMMF field type to its GraphQL SDL equivalent.
 *
 * Enum fields (kind === 'enum') are mapped to String. Unknown scalar types
 * fall back to String.
 */
export function mapDmmfTypeToGraphql(type: string, kind: string): string {
  if (kind === 'enum') {
    return 'String'
  }

  return DMMF_TYPE_TO_GRAPHQL[type] ?? 'String'
}

/**
 * Map a DMMF field type to its TypeScript equivalent for resolver arg typing.
 * Used to produce the correct `{ id }: { id: <type> }` annotation in
 * generated resolver functions.
 */
function graphqlTypeToTsType(graphqlType: string): string {
  switch (graphqlType) {
    case 'Int':
    case 'Float':
    case 'BigInt':
      return 'number'
    case 'Boolean':
      return 'boolean'
    default:
      return 'string'
  }
}

/**
 * Map a GraphQL SDL type to its TypeScript interface type for the GqlormDb
 * interface emitted in backend.ts.
 *
 * DateTime maps to Date (the type Prisma returns). All other non-numeric,
 * non-boolean types fall back to string.
 */
function graphqlTypeToTsInterfaceType(
  graphqlType: string,
  isRequired: boolean,
): string {
  let tsType: string
  switch (graphqlType) {
    case 'Int':
    case 'Float':
    case 'BigInt':
      tsType = 'number'
      break
    case 'Boolean':
      tsType = 'boolean'
      break
    case 'DateTime':
      tsType = 'Date'
      break
    default:
      tsType = 'string'
  }
  return isRequired ? tsType : `${tsType} | null`
}

// ---------------------------------------------------------------------------
// Frontend ModelSchema / type generation helpers
// ---------------------------------------------------------------------------

function dmmfTypeToFrontendTsType(
  type: string,
  kind: string,
  isRequired: boolean,
): string {
  let tsType: string

  if (kind === 'enum') {
    tsType = 'string'
  } else {
    switch (type) {
      case 'String':
        tsType = 'string'
        break
      case 'Int':
      case 'Float':
        tsType = 'number'
        break
      case 'BigInt':
        tsType = 'bigint'
        break
      case 'Boolean':
        tsType = 'boolean'
        break
      case 'DateTime':
        tsType = 'string'
        break
      case 'Json':
        tsType = 'unknown'
        break
      case 'Bytes':
      case 'Decimal':
        tsType = 'string'
        break
      default:
        tsType = 'unknown'
    }
  }

  if (isRequired) {
    return tsType
  }

  return `${tsType} | null`
}

export function buildFrontendModelInfo(
  dmmf: DMMF.Document,
): FrontendModelInfo[] {
  const models: FrontendModelInfo[] = []

  for (const model of dmmf.datamodel.models) {
    if (INTERNAL_MODEL_NAMES.has(model.name)) {
      continue
    }

    if (hasDirective(model.documentation, 'hide')) {
      continue
    }

    const fields: FrontendFieldInfo[] = []

    for (const field of model.fields) {
      if (field.kind !== 'scalar' && field.kind !== 'enum') {
        continue
      }

      if (hasDirective(field.documentation, 'hide')) {
        continue
      }

      const isShown = hasDirective(field.documentation, 'show')

      if (!isShown && isSensitiveField(field.name)) {
        continue
      }

      fields.push({
        name: field.name,
        tsType: dmmfTypeToFrontendTsType(
          field.type,
          field.kind,
          field.isRequired,
        ),
      })
    }

    if (fields.length > 0) {
      models.push({
        modelName: model.name,
        camelName: model.name.charAt(0).toLowerCase() + model.name.slice(1),
        fields,
      })
    }
  }

  return models
}

export function generateWebGqlormModelsContent(
  models: FrontendModelInfo[],
): string {
  if (models.length === 0) {
    return [
      '// Auto-generated by Cedar — do not edit',
      '// Regenerated on every codegen run. Source: api/db/schema.prisma',
      '',
      "declare module '@cedarjs/gqlorm/types/orm' {",
      '  interface GqlormTypeMap {}',
      '}',
      '',
    ].join('\n')
  }

  const lines: string[] = [
    '// Auto-generated by Cedar — do not edit',
    '// Regenerated on every codegen run. Source: api/db/schema.prisma',
    '',
    'declare namespace GqlormScalar {',
  ]

  for (const model of models) {
    lines.push(`  interface ${model.modelName} {`)
    for (const field of model.fields) {
      lines.push(`    ${field.name}: ${field.tsType}`)
    }
    lines.push('  }')
    lines.push('')
  }

  lines.push('}')
  lines.push('')
  lines.push("declare module '@cedarjs/gqlorm/types/orm' {")
  lines.push('  interface GqlormTypeMap {')
  lines.push('    models: {')
  for (const model of models) {
    lines.push(`      ${model.camelName}: GqlormScalar.${model.modelName}`)
  }
  lines.push('    }')
  lines.push('  }')
  lines.push('}')
  lines.push('')

  return lines.join('\n')
}

/**
 * Build a ModelSchema from a Prisma DMMF document.
 *
 * This is a pure function with no I/O — it can be called directly in tests
 * with a mock DMMF object.
 */
export function buildModelSchema(dmmf: DMMF.Document): ModelSchema {
  const schema: ModelSchema = {}

  for (const model of dmmf.datamodel.models) {
    if (INTERNAL_MODEL_NAMES.has(model.name)) {
      continue
    }

    if (hasDirective(model.documentation, 'hide')) {
      continue
    }

    const visibleFields: string[] = []

    for (const field of model.fields) {
      // Only include scalar and enum fields; relation (object) and unsupported
      // fields are excluded unconditionally.
      if (field.kind !== 'scalar' && field.kind !== 'enum') {
        continue
      }

      // Rule 1: explicit @gqlorm hide → exclude, no warning
      if (hasDirective(field.documentation, 'hide')) {
        continue
      }

      // Rule 2: explicit @gqlorm show → include, no warning
      if (hasDirective(field.documentation, 'show')) {
        visibleFields.push(field.name)
        continue
      }

      // Rule 3: sensitivity heuristic → exclude with warning
      if (isSensitiveField(field.name)) {
        emitSensitivityWarning(model.name, field.name)
        continue
      }

      // Rule 4: include by default
      visibleFields.push(field.name)
    }

    if (visibleFields.length > 0) {
      const camelCaseName =
        model.name.charAt(0).toLowerCase() + model.name.slice(1)
      schema[camelCaseName] = visibleFields
    }
  }

  return schema
}

// ---------------------------------------------------------------------------
// Backend model info builder
// ---------------------------------------------------------------------------

/**
 * Build enriched model information from the DMMF, applying the same visibility
 * rules as `buildModelSchema()` but also collecting type, nullability, and
 * @id flag per field.
 *
 * **Note:** This function silently excludes sensitive fields without emitting
 * warnings. It is designed to run after `buildModelSchema()` (which emits the
 * warnings). In `generateGqlormArtifacts()` the call order is guaranteed, but
 * callers using this function standalone should be aware that no warnings will
 * be printed for auto-hidden sensitive fields.
 *
 * This is a pure function — safe for testing.
 */
export function buildBackendModelInfo(dmmf: DMMF.Document): BackendModelInfo[] {
  const models: BackendModelInfo[] = []

  for (const model of dmmf.datamodel.models) {
    if (BACKEND_INTERNAL_MODEL_NAMES.has(model.name)) {
      continue
    }

    if (hasDirective(model.documentation, 'hide')) {
      continue
    }

    const fields: BackendFieldInfo[] = []
    const hiddenFields: BackendFieldInfo[] = []

    for (const field of model.fields) {
      // Only include scalar and enum fields
      if (field.kind !== 'scalar' && field.kind !== 'enum') {
        continue
      }

      const fieldInfo: BackendFieldInfo = {
        name: field.name,
        graphqlType: mapDmmfTypeToGraphql(field.type, field.kind),
        isRequired: field.isRequired,
        isId: field.isId,
        hasDefaultValue: field.hasDefaultValue,
        isUpdatedAt: field.isUpdatedAt ?? false,
      }

      // Rule 1: explicit @gqlorm hide → exclude, no warning
      if (hasDirective(field.documentation, 'hide')) {
        hiddenFields.push(fieldInfo)
        continue
      }

      // Rule 2: explicit @gqlorm show → include, no warning
      const isShown = hasDirective(field.documentation, 'show')

      // Rule 3: sensitivity heuristic → exclude with warning
      if (!isShown && isSensitiveField(field.name)) {
        // Warning already emitted by buildModelSchema which runs first
        hiddenFields.push(fieldInfo)
        continue
      }

      // Rule 4: include by default (or Rule 2)
      fields.push(fieldInfo)
    }

    if (fields.length > 0) {
      const camelName = model.name.charAt(0).toLowerCase() + model.name.slice(1)

      const pluralName = pluralize(camelName)

      models.push({
        modelName: model.name,
        camelName,
        pluralName,
        fields,
        hiddenFields,
        idField: fields.find((f) => f.isId),
        isPublic: hasAccessDirective(model.documentation, 'public'),
        allowMutations: hasAccessDirective(model.documentation, 'mutations'),
      })
    }
  }

  return models
}

// ---------------------------------------------------------------------------
// Existing SDL type detection
// ---------------------------------------------------------------------------

/**
 * Regex that matches GraphQL type definitions embedded inside gql template
 * literals, with or without interfaces and directives:
 *
 * - `type Post {`
 * - `type Post implements Node {`
 * - `type Post @key(fields: "id") {`
 *
 * Captures the type name.
 */
const TYPE_DEF_REGEX =
  /\btype\s+([A-Za-z_]\w*)\b(?=\s*(?:(?:implements\b|@)[^{]*)?\{)/g

/**
 * Names that are structural in GraphQL and should not be treated as
 * user-defined model types.
 */
const STRUCTURAL_TYPE_NAMES = new Set(['Query', 'Mutation', 'Subscription'])

/**
 * Scan all SDL files in the given directory, including its subdirectories
 * (matching the `src/graphql/**\/*.sdl.{js,ts}` import in apps), and return the set of GraphQL type
 * names that are already defined by user-authored SDLs.
 *
 * This prevents gqlorm from generating duplicate type definitions that would
 * cause merge conflicts in `makeMergedSchema`.
 */
export function getExistingSdlTypeNames(graphqlDir: string): Set<string> {
  const typeNames = new Set<string>()

  if (!fs.existsSync(graphqlDir)) {
    return typeNames
  }

  // TODO(gqlorm): Is this still needed? We don't genreate __gqlorm__.sdl.ts
  // anymore, do we?
  const sdlFiles = fs
    .readdirSync(graphqlDir, { recursive: true, encoding: 'utf-8' })
    .filter((file) => {
      // Match *.sdl.ts and *.sdl.js but NOT the generated __gqlorm__.sdl.ts
      return (
        /\.sdl\.(ts|js)$/.test(file) &&
        !path.basename(file).startsWith('__gqlorm__')
      )
    })

  for (const file of sdlFiles) {
    const content = fs.readFileSync(path.join(graphqlDir, file), 'utf-8')
    let match: RegExpExecArray | null

    // Reset lastIndex before each file
    TYPE_DEF_REGEX.lastIndex = 0
    while ((match = TYPE_DEF_REGEX.exec(content)) !== null) {
      const name = match[1]
      if (!STRUCTURAL_TYPE_NAMES.has(name)) {
        typeNames.add(name)
      }
    }
  }

  return typeNames
}

// ---------------------------------------------------------------------------
// Access rules
// ---------------------------------------------------------------------------

export interface ModelAccess {
  /**
   * Who the generated queries return records to:
   *
   * - `public`: anyone, because the model is marked with `@gqlorm public`
   * - `scoped`: the user or the organizations the records belong to
   * - `authenticated`: every logged-in user, because nothing in the model says
   *   who its records belong to
   * - `none`: no one. The model says who its records belong to, but that can't
   *   be enforced, so nothing is generated for it.
   */
  read: 'public' | 'scoped' | 'authenticated' | 'none'
  /** Records belong to the user in the configured user field */
  hasUserField: boolean
  /** Records belong to the organization in the configured organization field */
  useOrgScoping: boolean
  canCreate: boolean
  canUpdate: boolean
  canDelete: boolean
  /** Fields that clients can set in create and update mutations */
  writableFields: BackendFieldInfo[]
  /** Hidden fields that resolvers have to select to be able to scope records */
  hiddenScopingFields: BackendFieldInfo[]
}

/**
 * Decide what gqlorm generates for a model, and who gets access to it.
 *
 * Mutations are only generated for models that are marked with
 * `@gqlorm mutations`, because they let users create any record they would own.
 * That's not safe for records that grant access to something, like user roles,
 * and gqlorm can't tell which ones do.
 *
 * Marked models also need to belong to a user or to an organization, and can't
 * be the membership model. Being allowed to join an organization or to change a
 * role depends on rules that only the app knows.
 */
export function getModelAccess(
  model: BackendModelInfo,
  config: GqlormBackendConfig,
): ModelAccess {
  const hasField = (fields: BackendFieldInfo[], name: string) =>
    fields.some((f) => f.name === name)

  const allFields = [...model.fields, ...model.hiddenFields]
  const hasUserField = hasField(allFields, config.membershipUserField)
  const hasOrgField = hasField(allFields, config.membershipOrganizationField)

  // The membership model is where organization scoping gets its data from.
  // Scoping it by organization would be a self-referential N+1.
  const isMembershipModel = model.camelName === config.membershipModelCamel
  const useOrgScoping =
    hasOrgField && config.membershipModelExists && !isMembershipModel

  const isMissingMembershipModel =
    hasOrgField && !config.membershipModelExists && !isMembershipModel

  const isScoped = hasUserField || useOrgScoping

  let read: ModelAccess['read'] = 'authenticated'
  if (model.isPublic) {
    read = 'public'
  } else if (isScoped) {
    read = 'scoped'
  } else if (hasOrgField || isMembershipModel) {
    read = 'none'
  }

  const canWrite =
    model.allowMutations &&
    !!model.idField &&
    isScoped &&
    !isMembershipModel &&
    !isMissingMembershipModel

  const writableFields = model.fields.filter(
    (field) =>
      !field.isId &&
      !field.isUpdatedAt &&
      field.name !== config.membershipUserField,
  )

  // GraphQL input types need at least one field
  const canSetFields = canWrite && writableFields.length > 0

  return {
    read,
    hasUserField,
    useOrgScoping,
    // Creating a record in an organization requires the client to say which one
    canCreate:
      canSetFields &&
      (!useOrgScoping ||
        hasField(model.fields, config.membershipOrganizationField)),
    canUpdate: canSetFields,
    canDelete: canWrite,
    writableFields,
    hiddenScopingFields: model.hiddenFields.filter(
      (f) =>
        f.name === config.membershipUserField ||
        f.name === config.membershipOrganizationField,
    ),
  }
}

/**
 * Describe the models that gqlorm can't scope to a user or an organization, or
 * can't generate requested mutations for, and what to do about them.
 */
export function getAccessWarnings(
  models: BackendModelInfo[],
  config: GqlormBackendConfig,
): string[] {
  const {
    membershipModel,
    membershipUserField: userField,
    membershipOrganizationField: orgField,
  } = config

  const names = (
    matches: (access: ModelAccess, model: BackendModelInfo) => boolean,
  ) =>
    models
      .filter((model) => matches(getModelAccess(model, config), model))
      .map((model) => model.modelName)

  const alternatives =
    `  - Write an SDL file for the model, to decide who can do what\n` +
    `  - Add \`/// @gqlorm hide\` to the model, to leave it out\n` +
    `  - Add \`/// @gqlorm public\` to the model, to let anyone read all of ` +
    `its records, even when logged out\n`

  const warnings: string[] = []

  const authenticated = names((access) => access.read === 'authenticated')
  if (authenticated.length > 0) {
    warnings.push(
      `[gqlorm] These models have no \`${userField}\` or \`${orgField}\` ` +
        `field: ${authenticated.join(', ')}. Every logged-in user can read ` +
        `all of their records. To change that, do one of the following:\n\n` +
        `  - Add a \`${userField}\` or \`${orgField}\` field to the model, ` +
        `to limit access to the records' owners\n` +
        alternatives,
    )
  }

  const withheld = names((access) => access.read === 'none')
  if (withheld.length > 0) {
    warnings.push(
      `[gqlorm] No queries are generated for these models: ` +
        `${withheld.join(', ')}. Their records belong to organizations, and ` +
        `gqlorm needs a \`${membershipModel}\` model with \`${userField}\` ` +
        `and \`${orgField}\` fields to know which users belong to which ` +
        `organization. Do one of the following:\n\n` +
        `  - Add that model to your Prisma schema, or configure ` +
        `\`membershipModel\`, \`membershipUserField\` and ` +
        `\`membershipOrganizationField\` under \`[experimental.gqlorm]\` in ` +
        `cedar.toml\n` +
        alternatives,
    )
  }

  const withoutMutations = names(
    (access, model) => model.allowMutations && !access.canDelete,
  )
  if (withoutMutations.length > 0) {
    warnings.push(
      `[gqlorm] \`/// @gqlorm mutations\` has no effect on these models: ` +
        `${withoutMutations.join(', ')}. Mutations are only generated for ` +
        `models with a visible \`@id\` field and a \`${userField}\` or ` +
        `\`${orgField}\` field. Models with a \`${orgField}\` field also ` +
        `need a \`${membershipModel}\` model, which never gets mutations ` +
        `itself. Write an SDL file and a service for the mutations you need, ` +
        `or remove the directive.\n`,
    )
  }

  return warnings
}

/**
 * Emit the code that rejects requests without a current user.
 */
function pushAuthCheck(
  lines: string[],
  { needsUserId }: { needsUserId: boolean },
): void {
  lines.push('        if (!context.currentUser) {')
  lines.push(
    `          throw new AuthenticationError("You don't have permission to do that.")`,
  )
  lines.push('        }')

  if (!needsUserId) {
    return
  }

  lines.push("        const currentUserId = context.currentUser['id']")
  lines.push(
    '        if (currentUserId === undefined || currentUserId === null) {',
  )
  lines.push(
    `          throw new AuthenticationError("Could not determine the current user's ID.")`,
  )
  lines.push('        }')
}

/**
 * Generate the full TypeScript source for `.cedar/gqlorm/backend.ts`.
 *
 * The generated file exports:
 * - `schema`: a gql DocumentNode with type defs and Query fields
 * - `createGqlormResolvers(db: GqlormDb)`: a factory function that takes a
 *   Prisma client-like object and returns a resolvers object
 *
 * The file does NOT import `db` directly. Instead, the Babel inject plugin
 * imports `db` from `src/lib/db` in `graphql.ts` (where that alias resolves
 * correctly) and passes it to `createGqlormResolvers`.
 *
 * The generated `GqlormDb` interface is scoped to exactly the visible models
 * and fields — no hidden/sensitive fields, no @gqlorm hide models, no
 * dependency on the generated Prisma client path or @prisma/client.
 */
export function generateGqlormBackendContent(
  allModels: BackendModelInfo[],
  config: GqlormBackendConfig = DEFAULT_GQLORM_BACKEND_CONFIG,
): string {
  const models = allModels
    .map((model) => {
      const access = getModelAccess(model, config)

      return {
        ...model,
        access,
        selectFields: [...model.fields, ...access.hiddenScopingFields],
      }
    })
    .filter((model) => model.access.read !== 'none')

  if (models.length === 0) {
    return ''
  }

  const anyModelNeedsOrgScoping = models.some((m) => m.access.useOrgScoping)

  const lines: string[] = [
    '// This file is auto-generated by Cedar gqlorm codegen.',
    '// Do not edit — it will be overwritten on every codegen run.',
    '// To hide a model from gqlorm, add /// @gqlorm hide in schema.prisma.',
    '',
    "import gql from 'graphql-tag'",
    '',
    '// Minimal context type used in auth checks',
    'interface GqlormContext {',
    '  currentUser: Record<string, unknown> | null | undefined',
    '}',
    '',
    '// Generated minimal interface — only visible models and fields, only the',
    '// operations used by this file. No @gqlorm hide models, no sensitive fields.',
    '// Scoped to avoid any dependency on the generated Prisma client path or',
    '// @prisma/client (which is an empty shim in Prisma v7).',
    'interface GqlormDb {',
  ]

  // --- GqlormDb interface ---
  for (const model of models) {
    const selectType = model.selectFields
      .map((f) => `${f.name}: true`)
      .join('; ')

    lines.push(`  ${model.camelName}: {`)

    // findMany
    lines.push('    findMany(args: {')
    lines.push('      where?: Record<string, unknown>')
    lines.push(`      select: Partial<{ ${selectType} }>`)
    lines.push('    }): Promise<')
    lines.push('      Array<{')
    for (const field of model.selectFields) {
      const tsType = graphqlTypeToTsInterfaceType(
        field.graphqlType,
        field.isRequired,
      )
      lines.push(`        ${field.name}: ${tsType}`)
    }
    lines.push('      }>')
    lines.push('    >')

    // findUnique (only if there's an id field)
    if (model.idField) {
      const idTsType = graphqlTypeToTsType(model.idField.graphqlType)
      lines.push('    findUnique(args: {')
      lines.push(`      where: { ${model.idField.name}: ${idTsType} }`)
      lines.push(`      select: { ${selectType} }`)
      lines.push('    }): Promise<{')
      for (const field of model.selectFields) {
        const tsType = graphqlTypeToTsInterfaceType(
          field.graphqlType,
          field.isRequired,
        )
        lines.push(`      ${field.name}: ${tsType}`)
      }
      lines.push('    } | null>')
    }

    // findFirst — needed for org-scoping when this is the membership model
    if (
      anyModelNeedsOrgScoping &&
      model.camelName === config.membershipModelCamel
    ) {
      lines.push('    findFirst(args: {')
      lines.push('      where: Record<string, unknown>')
      lines.push('    }): Promise<Record<string, unknown> | null>')
    }

    if (model.access.canCreate) {
      lines.push('    create(args: {')
      lines.push('      data: Record<string, unknown>')
      lines.push(`      select: { ${selectType} }`)
      lines.push('    }): Promise<{')
      for (const field of model.selectFields) {
        const tsType = graphqlTypeToTsInterfaceType(
          field.graphqlType,
          field.isRequired,
        )
        lines.push(`      ${field.name}: ${tsType}`)
      }
      lines.push('    }>')
    }

    if (model.idField && model.access.canUpdate) {
      const idTsType = graphqlTypeToTsType(model.idField.graphqlType)
      lines.push('    update(args: {')
      lines.push(`      where: { ${model.idField.name}: ${idTsType} }`)
      lines.push('      data: Record<string, unknown>')
      lines.push(`      select: { ${selectType} }`)
      lines.push('    }): Promise<{')
      for (const field of model.selectFields) {
        const tsType = graphqlTypeToTsInterfaceType(
          field.graphqlType,
          field.isRequired,
        )
        lines.push(`      ${field.name}: ${tsType}`)
      }
      lines.push('    }>')
    }

    if (model.idField && model.access.canDelete) {
      const idTsType = graphqlTypeToTsType(model.idField.graphqlType)
      lines.push('    delete(args: {')
      lines.push(`      where: { ${model.idField.name}: ${idTsType} }`)
      lines.push(`      select: { ${selectType} }`)
      lines.push('    }): Promise<{')
      for (const field of model.selectFields) {
        const tsType = graphqlTypeToTsInterfaceType(
          field.graphqlType,
          field.isRequired,
        )
        lines.push(`      ${field.name}: ${tsType}`)
      }
      lines.push('    }>')
    }

    lines.push('  }')
  }

  // Membership model entry in GqlormDb if any model needs org scoping
  // and the model wasn't already emitted by the models loop above
  const membershipAlreadyInModels = models.some(
    (m) => m.camelName === config.membershipModelCamel,
  )
  if (anyModelNeedsOrgScoping && !membershipAlreadyInModels) {
    lines.push(`  ${config.membershipModelCamel}: {`)
    lines.push('    findMany(args: {')
    lines.push('      where: Record<string, unknown>')
    lines.push(`      select: { ${config.membershipOrganizationField}: true }`)
    lines.push('    }): Promise<')
    lines.push(
      `      Array<{ ${config.membershipOrganizationField}: unknown }>`,
    )
    lines.push('    >')
    lines.push('    findFirst(args: {')
    lines.push('      where: Record<string, unknown>')
    lines.push('    }): Promise<Record<string, unknown> | null>')
    lines.push('  }')
  }

  lines.push('}')
  lines.push('')

  // --- schema ---
  lines.push('export const schema = gql`')

  for (const model of models) {
    lines.push(`  type ${model.modelName} {`)
    for (const field of model.fields) {
      const nullMark = field.isRequired ? '!' : ''
      lines.push(`    ${field.name}: ${field.graphqlType}${nullMark}`)
    }
    lines.push('  }')
    lines.push('')

    if (model.access.canCreate) {
      lines.push(`  input Create${model.modelName}Input {`)
      for (const field of model.access.writableFields) {
        const isClientRequired = field.isRequired && !field.hasDefaultValue
        const nullMark = isClientRequired ? '!' : ''
        lines.push(`    ${field.name}: ${field.graphqlType}${nullMark}`)
      }
      lines.push('  }')
      lines.push('')
    }

    if (model.access.canUpdate) {
      lines.push(`  input Update${model.modelName}Input {`)
      for (const field of model.access.writableFields) {
        lines.push(`    ${field.name}: ${field.graphqlType}`)
      }
      lines.push('  }')
      lines.push('')
    }
  }

  lines.push('  type Query {')
  for (const model of models) {
    const authDirective =
      model.access.read === 'public' ? '@skipAuth' : '@requireAuth'
    lines.push(
      `    ${model.pluralName}: [${model.modelName}!]! ${authDirective}`,
    )
    if (model.idField) {
      const idNullMark = model.idField.isRequired ? '!' : ''
      lines.push(
        `    ${model.camelName}(${model.idField.name}: ${model.idField.graphqlType}${idNullMark}): ${model.modelName} ${authDirective}`,
      )
    }
  }
  lines.push('  }')

  const anyModelHasMutations = models.some(
    (m) => m.access.canCreate || m.access.canUpdate || m.access.canDelete,
  )

  if (anyModelHasMutations) {
    lines.push('')
    lines.push('  type Mutation {')
    for (const model of models) {
      if (model.access.canCreate) {
        lines.push(
          `    create${model.modelName}(input: Create${model.modelName}Input!): ${model.modelName}! @requireAuth`,
        )
      }

      if (model.idField && model.access.canUpdate) {
        const idNullMark = model.idField.isRequired ? '!' : ''
        lines.push(
          `    update${model.modelName}(${model.idField.name}: ${model.idField.graphqlType}${idNullMark}, input: Update${model.modelName}Input!): ${model.modelName}! @requireAuth`,
        )
      }

      if (model.idField && model.access.canDelete) {
        const idNullMark = model.idField.isRequired ? '!' : ''
        lines.push(
          `    delete${model.modelName}(${model.idField.name}: ${model.idField.graphqlType}${idNullMark}): ${model.modelName}! @requireAuth`,
        )
      }
    }
    lines.push('  }')
  }

  lines.push('`')
  lines.push('')

  // --- factory function ---
  lines.push(
    '// db is passed in from graphql.ts by the Babel inject plugin, which imports it',
  )
  lines.push(
    "// from 'src/lib/db' in a context where that alias resolves correctly.",
  )
  lines.push('export function createGqlormResolvers(db: GqlormDb) {')
  lines.push('  return {')
  lines.push('    Query: {')

  for (let i = 0; i < models.length; i++) {
    const model = models[i]
    const selectObj = model.selectFields
      .map((f) => `${f.name}: true`)
      .join(', ')

    const { read } = model.access
    // Queries for public models return all records, no matter who owns them
    const hasUserField = read === 'scoped' && model.access.hasUserField
    const useOrgScoping = read === 'scoped' && model.access.useOrgScoping
    const contextArg = read === 'public' ? '_context' : 'context'

    // findMany resolver
    lines.push(
      `      ${model.pluralName}: async (_root: unknown, _args: unknown, ${contextArg}: GqlormContext) => {`,
    )

    if (hasUserField || useOrgScoping) {
      pushAuthCheck(lines, { needsUserId: true })
      lines.push('        const where: Record<string, unknown> = {}')

      if (hasUserField) {
        lines.push('        // Scope to the current user')
        lines.push(
          `        where['${config.membershipUserField}'] = currentUserId`,
        )
      }

      if (useOrgScoping) {
        lines.push("        // Scope to the current user's organizations")
        lines.push(
          `        const memberships = await db.${config.membershipModelCamel}.findMany({`,
        )
        lines.push(
          `          where: { ${config.membershipUserField}: currentUserId },`,
        )
        lines.push(
          `          select: { ${config.membershipOrganizationField}: true },`,
        )
        lines.push('        })')
        lines.push(
          `        const organizationIds = memberships.map((m) => m.${config.membershipOrganizationField})`,
        )
        lines.push(
          `        where['${config.membershipOrganizationField}'] = { in: organizationIds }`,
        )
      }

      lines.push(`        return db.${model.camelName}.findMany({`)
      lines.push('          where,')
      lines.push(`          select: { ${selectObj} },`)
      lines.push('        })')
    } else {
      if (read !== 'public') {
        pushAuthCheck(lines, { needsUserId: false })
      }

      lines.push(`        return db.${model.camelName}.findMany({`)
      lines.push(`          select: { ${selectObj} },`)
      lines.push('        })')
    }

    lines.push('      },')

    // findUnique resolver
    if (model.idField) {
      const idFieldName = model.idField.name
      const tsType = graphqlTypeToTsType(model.idField.graphqlType)
      lines.push(
        `      ${model.camelName}: async (_root: unknown, { ${idFieldName} }: { ${idFieldName}: ${tsType} }, ${contextArg}: GqlormContext) => {`,
      )

      if (read !== 'public') {
        pushAuthCheck(lines, { needsUserId: read === 'scoped' })
      }

      lines.push('')
      lines.push(
        `        const record = await db.${model.camelName}.findUnique({`,
      )
      lines.push(`          where: { ${idFieldName} },`)
      lines.push(`          select: { ${selectObj} },`)
      lines.push('        })')
      lines.push('')
      lines.push('        if (!record) {')
      lines.push('          return null')
      lines.push('        }')

      if (hasUserField) {
        lines.push('')
        lines.push('        // Verify the current user owns this record')
        lines.push(
          `        if (record.${config.membershipUserField} !== currentUserId) {`,
        )
        lines.push(
          `          throw new ForbiddenError('Not authorized to access this resource')`,
        )
        lines.push('        }')
      }

      if (useOrgScoping) {
        lines.push('')
        lines.push(
          "        // Verify the current user belongs to the record's organization",
        )
        lines.push(
          `        const membership = await db.${config.membershipModelCamel}.findFirst({`,
        )
        lines.push('          where: {')
        lines.push(`            ${config.membershipUserField}: currentUserId,`)
        lines.push(
          `            ${config.membershipOrganizationField}: record.${config.membershipOrganizationField},`,
        )
        lines.push('          },')
        lines.push('        })')
        lines.push('        if (!membership) {')
        lines.push(
          `          throw new ForbiddenError('Not authorized to access this resource')`,
        )
        lines.push('        }')
      }

      lines.push('')
      lines.push('        return record')
      lines.push('      },')
    }

    // Blank line between models for readability (but not after the last one)
    if (i < models.length - 1) {
      lines.push('')
    }
  }

  lines.push('    },')

  if (anyModelHasMutations) {
    lines.push('    Mutation: {')
  }

  for (const model of models) {
    const { hasUserField, useOrgScoping, canCreate, canUpdate, canDelete } =
      model.access

    const selectObj = model.selectFields
      .map((f) => `${f.name}: true`)
      .join(', ')

    if (canCreate) {
      lines.push(
        `      create${model.modelName}: async (_root: unknown, { input }: { input: Record<string, unknown> }, context: GqlormContext) => {`,
      )

      pushAuthCheck(lines, { needsUserId: true })
      lines.push('        const data: Record<string, unknown> = { ...input }')

      if (hasUserField) {
        lines.push(
          `        data['${config.membershipUserField}'] = currentUserId`,
        )
      }

      if (useOrgScoping) {
        lines.push(
          `        const organizationId = data['${config.membershipOrganizationField}']`,
        )
        lines.push(
          '        if (organizationId === undefined || organizationId === null) {',
        )
        lines.push(
          `          throw new ForbiddenError('Organization membership is required for this operation')`,
        )
        lines.push('        }')
        lines.push(
          `        const membership = await db.${config.membershipModelCamel}.findFirst({`,
        )
        lines.push('          where: {')
        lines.push(`            ${config.membershipUserField}: currentUserId,`)
        lines.push(
          `            ${config.membershipOrganizationField}: organizationId,`,
        )
        lines.push('          },')
        lines.push('        })')
        lines.push('        if (!membership) {')
        lines.push(
          `          throw new ForbiddenError('Not authorized to access this resource')`,
        )
        lines.push('        }')
      }

      lines.push(`        return db.${model.camelName}.create({`)
      lines.push('          data,')
      lines.push(`          select: { ${selectObj} },`)
      lines.push('        })')
      lines.push('      },')
    }

    // Mutations are only generated for models with a unique ID field.
    if (!model.idField || !canDelete) {
      continue
    }

    const idFieldName = model.idField.name
    const idTsType = graphqlTypeToTsType(model.idField.graphqlType)

    if (canUpdate) {
      lines.push(
        `      update${model.modelName}: async (_root: unknown, { ${idFieldName}, input }: { ${idFieldName}: ${idTsType}; input: Record<string, unknown> }, context: GqlormContext) => {`,
      )

      pushAuthCheck(lines, { needsUserId: true })
      lines.push(
        `        const existingRecord = await db.${model.camelName}.findUnique({`,
      )
      lines.push(`          where: { ${idFieldName} },`)
      lines.push(`          select: { ${selectObj} },`)
      lines.push('        })')
      lines.push('        if (!existingRecord) {')
      lines.push(
        `          throw new ForbiddenError('Not authorized to access this resource')`,
      )
      lines.push('        }')
      lines.push('        const data: Record<string, unknown> = { ...input }')

      if (hasUserField) {
        lines.push(
          `        if (existingRecord.${config.membershipUserField} !== currentUserId) {`,
        )
        lines.push(
          `          throw new ForbiddenError('Not authorized to access this resource')`,
        )
        lines.push('        }')
        lines.push(`        delete data['${config.membershipUserField}']`)
      }

      if (useOrgScoping) {
        lines.push(
          `        const currentOrganizationId = existingRecord.${config.membershipOrganizationField}`,
        )
        lines.push(
          `        const currentOrganizationMembership = await db.${config.membershipModelCamel}.findFirst({`,
        )
        lines.push('          where: {')
        lines.push(`            ${config.membershipUserField}: currentUserId,`)
        lines.push(
          `            ${config.membershipOrganizationField}: currentOrganizationId,`,
        )
        lines.push('          },')
        lines.push('        })')
        lines.push('        if (!currentOrganizationMembership) {')
        lines.push(
          `          throw new ForbiddenError('Not authorized to access this resource')`,
        )
        lines.push('        }')
        lines.push(
          `        const requestedOrganizationId = input['${config.membershipOrganizationField}'] ?? currentOrganizationId`,
        )
        lines.push(
          `        const requestedOrganizationMembership = await db.${config.membershipModelCamel}.findFirst({`,
        )
        lines.push('          where: {')
        lines.push(`            ${config.membershipUserField}: currentUserId,`)
        lines.push(
          `            ${config.membershipOrganizationField}: requestedOrganizationId,`,
        )
        lines.push('          },')
        lines.push('        })')
        lines.push('        if (!requestedOrganizationMembership) {')
        lines.push(
          `          throw new ForbiddenError('Not authorized to access this resource')`,
        )
        lines.push('        }')
      }

      lines.push(`        return db.${model.camelName}.update({`)
      lines.push(`          where: { ${idFieldName} },`)
      lines.push('          data,')
      lines.push(`          select: { ${selectObj} },`)
      lines.push('        })')
      lines.push('      },')
    }

    lines.push(
      `      delete${model.modelName}: async (_root: unknown, { ${idFieldName} }: { ${idFieldName}: ${idTsType} }, context: GqlormContext) => {`,
    )

    pushAuthCheck(lines, { needsUserId: true })
    lines.push(
      `        const existingRecord = await db.${model.camelName}.findUnique({`,
    )
    lines.push(`          where: { ${idFieldName} },`)
    lines.push(`          select: { ${selectObj} },`)
    lines.push('        })')
    lines.push('        if (!existingRecord) {')
    lines.push(
      `          throw new ForbiddenError('Not authorized to access this resource')`,
    )
    lines.push('        }')

    if (hasUserField) {
      lines.push(
        `        if (existingRecord.${config.membershipUserField} !== currentUserId) {`,
      )
      lines.push(
        `          throw new ForbiddenError('Not authorized to access this resource')`,
      )
      lines.push('        }')
    }

    if (useOrgScoping) {
      lines.push(
        `        const membership = await db.${config.membershipModelCamel}.findFirst({`,
      )
      lines.push('          where: {')
      lines.push(`            ${config.membershipUserField}: currentUserId,`)
      lines.push(
        `            ${config.membershipOrganizationField}: existingRecord.${config.membershipOrganizationField},`,
      )
      lines.push('          },')
      lines.push('        })')
      lines.push('        if (!membership) {')
      lines.push(
        `          throw new ForbiddenError('Not authorized to access this resource')`,
      )
      lines.push('        }')
    }

    lines.push(`        return db.${model.camelName}.delete({`)
    lines.push(`          where: { ${idFieldName} },`)
    lines.push(`          select: { ${selectObj} },`)
    lines.push('        })')
    lines.push('      },')
    lines.push('')
  }

  while (lines[lines.length - 1] === '') {
    lines.pop()
  }

  if (anyModelHasMutations) {
    lines.push('    },')
  }

  lines.push('  }')
  lines.push('}')
  lines.push('')

  // Only import what's used, to avoid TS6133 errors
  const usedErrors = ['AuthenticationError', 'ForbiddenError'].filter((name) =>
    lines.some((line) => line.includes(`throw new ${name}(`)),
  )
  if (usedErrors.length > 0) {
    lines.splice(
      lines.indexOf("import gql from 'graphql-tag'") + 1,
      0,
      `import { ${usedErrors.join(', ')} } from '@cedarjs/graphql-server'`,
    )
  }

  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// Main codegen entry point
// ---------------------------------------------------------------------------

/**
 * Generate gqlorm artifacts from the Prisma schema.
 *
 * Reads the project's Prisma schema via DMMF, applies visibility rules
 * (@gqlorm directives + sensitivity heuristics), and writes:
 *
 * 1. `.cedar/gqlorm-schema.json` — the frontend ModelSchema (field names only)
 * 2. `.cedar/gqlorm/backend.ts` — auto-generated GraphQL types and resolvers
 *    for models that don't already have manually-written SDL files
 *
 * Cedar targets Node.js 24, which strips TypeScript types natively without any
 * flags, so backend.ts can be imported directly at runtime
 *
 * Returns the same `{ files, errors }` shape used by other generators so it
 * can be integrated into `generate.ts` without special handling.
 */
export async function generateGqlormArtifacts(): Promise<{
  files: string[]
  errors: { message: string; error: unknown }[]
}> {
  if (!getConfig().experimental?.gqlorm?.enabled) {
    // Clean up any stale files left over from when gqlorm was previously
    // enabled, so that disabling the flag removes all generated artifacts.
    const generatedBase = getPaths().generated.base
    const staleFiles = [
      path.join(generatedBase, 'gqlorm', 'backend.ts'),
      path.join(generatedBase, 'gqlorm-schema.json'),
      path.join(generatedBase, 'types', 'includes', 'web-gqlorm-models.d.ts'),
    ]
    for (const staleFile of staleFiles) {
      if (fs.existsSync(staleFile)) {
        fs.unlinkSync(staleFile)
      }
    }
    return { files: [], errors: [] }
  }

  const files: string[] = []
  const errors: { message: string; error: unknown }[] = []

  try {
    const { schemas } = await getPrismaSchemas()

    const mod = await import('@prisma/internals')
    // ESM vs CJS interop: in ESM context @prisma/internals resolves
    // everything onto `default`, in CJS it's directly on the module.
    const { getDMMF } = (mod.default || mod) as typeof PrismaInternals
    const dmmf = await getDMMF({ datamodel: schemas })
    const paths = getPaths()

    // -----------------------------------------------------------------------
    // 1. Frontend ModelSchema (.cedar/gqlorm-schema.json)
    // -----------------------------------------------------------------------
    const generatedBase = paths.generated.base
    const modelSchema = buildModelSchema(dmmf)
    const frontendModels = buildFrontendModelInfo(dmmf)

    const schemaOutputPath = path.join(generatedBase, 'gqlorm-schema.json')
    const webTypesOutputPath = path.join(
      generatedBase,
      'types',
      'includes',
      'web-gqlorm-models.d.ts',
    )

    fs.mkdirSync(path.dirname(schemaOutputPath), { recursive: true })
    fs.writeFileSync(schemaOutputPath, JSON.stringify(modelSchema, null, 2))
    files.push(schemaOutputPath)

    fs.mkdirSync(path.dirname(webTypesOutputPath), { recursive: true })
    fs.writeFileSync(
      webTypesOutputPath,
      generateWebGqlormModelsContent(frontendModels),
    )
    files.push(webTypesOutputPath)

    // -----------------------------------------------------------------------
    // 2. Backend (.cedar/gqlorm/backend.ts)
    // -----------------------------------------------------------------------
    const backendOutputDir = path.join(generatedBase, 'gqlorm')
    const backendOutputPath = path.join(backendOutputDir, 'backend.ts')

    const graphqlDir = paths.api.graphql
    const existingTypes = getExistingSdlTypeNames(graphqlDir)
    const allModels = buildBackendModelInfo(dmmf)

    const gqlormConfig = getConfig().experimental.gqlorm
    const membershipModel: string = gqlormConfig.membershipModel ?? 'Membership'
    const membershipModelCamel =
      membershipModel.charAt(0).toLowerCase() + membershipModel.slice(1)
    const membershipUserField: string =
      gqlormConfig.membershipUserField ?? 'userId'
    const membershipOrganizationField: string =
      gqlormConfig.membershipOrganizationField ?? 'organizationId'

    // Check if membership model exists in the DMMF (not just gqlorm-visible models)
    const membershipModelExists = dmmf.datamodel.models.some(
      (m) => m.name === membershipModel,
    )

    const backendConfig: GqlormBackendConfig = {
      membershipModel,
      membershipModelCamel,
      membershipUserField,
      membershipOrganizationField,
      membershipModelExists,
    }

    // Filter out models whose type name already exists in user-authored SDLs
    const gqlormModels = allModels.filter(
      (m) => !existingTypes.has(m.modelName),
    )

    for (const warning of getAccessWarnings(gqlormModels, backendConfig)) {
      console.warn(warning)
    }

    const backendContent = generateGqlormBackendContent(
      gqlormModels,
      backendConfig,
    )

    if (backendContent) {
      fs.mkdirSync(backendOutputDir, { recursive: true })
      fs.writeFileSync(backendOutputPath, backendContent)
      files.push(backendOutputPath)
    } else {
      // No models to generate — clean up stale file if it exists
      if (fs.existsSync(backendOutputPath)) {
        fs.unlinkSync(backendOutputPath)
      }
    }
  } catch (error) {
    errors.push({
      message: 'Failed to generate gqlorm schema artifacts',
      error,
    })
  }

  return { files, errors }
}

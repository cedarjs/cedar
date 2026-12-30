/**
 * Rewrites Prisma queries so they only reach the rows that belong to one
 * scope, such as an organization or a user. It's the part that
 * `@cedarjs/ownership` and `@cedarjs/tenancy` share, and an internal API: both
 * packages are always released together.
 */

type FilterOutDollarPrefixed<T> = T extends `$${string}`
  ? never
  : T extends symbol // Remove symbol here, because it doesn't help users
    ? never
    : T

/**
 * The Prisma Client's model accessor names (`project`, `organization`, ...),
 * excluding client-level members like `$transaction` and `$extends`.
 */
export type ModelNamesFor<TClient> = FilterOutDollarPrefixed<keyof TClient>

/**
 * How the package that does the scoping talks about it in errors.
 */
export interface ScopeWording {
  /** The npm package. `'@cedarjs/tenancy'` */
  packageName: string
  /** The function that creates the extension. `'createTenancyExtension'` */
  factoryName: string
  /** What rows are scoped to. `'organization'` */
  noun: string
  /** Finishes "a row that has to ...". `'be in the current organization'` */
  belong: string
  /** Finishes "a row ...". `'in the current organization'` */
  belonging: string
  /** Finishes "rows ...". `'in different organizations'` */
  belongingToOthers: string
  /** The method that returns a client for one scope. `'$forOrg'` */
  scopedMethod: string
  /** The argument of that method. `'organizationId'` */
  scopedArgument: string
  /** The method that returns a client without scoping. `'$withoutTenant'` */
  unscopedMethod: string
  /** Creates the error for a query that isn't allowed. */
  createError: (message: string) => Error
  /** Creates the error for a query on `model` without a scope. */
  createMissingScopeError: (model: string) => Error
}

/**
 * A single field entry from Prisma's runtime data model. The `prisma-client`
 * generator's compact runtime data model records only these four properties
 * per field — notably not `isList`, `isRequired`, `relationFromFields`, or
 * `relationToFields` — so relation cardinality has to be derived rather than
 * read directly; see `isListRelationField` below.
 */
interface RuntimeField {
  name: string
  kind: 'scalar' | 'object' | 'enum'
  type: string
  relationName?: string
}

interface RuntimeModel {
  fields: RuntimeField[]
}

interface RuntimeDataModel {
  models: Record<string, RuntimeModel>
}

interface ClientWithRuntimeDataModel {
  _runtimeDataModel: RuntimeDataModel
}

/**
 * Reads the Prisma Client's internal runtime data model, the source of
 * truth this extension uses to find relation fields and their target
 * models without any configuration from the app. `_runtimeDataModel` isn't
 * part of Prisma's public API, so this is checked at runtime rather than
 * assumed: an incompatible `@prisma/client` version fails loudly here
 * instead of silently scoping nothing.
 */
function getRuntimeDataModel(
  client: unknown,
  { packageName, factoryName }: ScopeWording,
): RuntimeDataModel {
  const candidate = client as Partial<ClientWithRuntimeDataModel>

  if (
    !candidate._runtimeDataModel ||
    typeof candidate._runtimeDataModel !== 'object' ||
    typeof candidate._runtimeDataModel.models !== 'object'
  ) {
    throw new Error(
      `${packageName} could not find a \`_runtimeDataModel\` on this Prisma ` +
        `Client. ${factoryName}() reads it to discover relations ` +
        'between models; check that the installed `@prisma/client` version ' +
        'supports Client Extensions (`$extends`).',
    )
  }

  return candidate._runtimeDataModel
}

interface ClientWithEngineConfig {
  _engineConfig?: { inlineSchema?: unknown }
}

/**
 * Reads the `.prisma` schema source the client was generated from.
 * `prisma-client` embeds it verbatim on the client instance so the query
 * compiler can use it; it's copied there from `PrismaClientOptions` as
 * `client._engineConfig.inlineSchema`. Like `_runtimeDataModel`, this isn't
 * part of Prisma's public API, so this returns `undefined` for a missing or
 * non-string value, and callers decide what that means for them.
 */
function getInlineSchemaText(client: unknown): string | undefined {
  const candidate = client as Partial<ClientWithEngineConfig>
  const inlineSchema = candidate._engineConfig?.inlineSchema
  return typeof inlineSchema === 'string' ? inlineSchema : undefined
}

/**
 * Removes `//` and block comments from a schema, so that a model that's
 * commented out isn't read as one. A string can contain `//`, as in a URL. The
 * end of a string or block comment is optional in the pattern, so that one
 * that's never closed is matched in one go, instead of being retried from each
 * of its characters.
 */
function stripComments(schemaText: string): string {
  return schemaText.replace(
    /"(?:\\.|[^"\\\n])*"?|\/\/[^\n]*|\/\*(?:[^*]|\*(?!\/))*(?:\*\/)?/g,
    (match) => (match.startsWith('"') ? match : ' '),
  )
}

/**
 * Locates one `model <modelName> { ... }` block in `schemaText`, returning
 * the index range of its body (the text between the braces), or `null` when
 * there is no such model. The closing brace is found by counting brace
 * depth from the opening one — rather than matching up to the first `}`,
 * which a quoted attribute value (`@default("{}")`) or a `//` comment can
 * contain before the model actually ends — so a `"` or `'` opens a string
 * that braces inside it don't affect. `schemaText` can't have comments in it;
 * see `stripComments`. Similar in technique to `findModelBlock` in
 * `packages/cli/src/commands/setup/tenancy/schemaPrisma.ts`, which solves
 * the same problem for schema-editing; not shared as an import, since that
 * is a CLI-only package and this runs at request time in an app.
 */
function findModelBodyRange(
  schemaText: string,
  searchFrom: number,
): { modelName: string; bodyStart: number; bodyEnd: number } | null {
  const headerPattern = /model\s+(\w+)\s*\{/g
  headerPattern.lastIndex = searchFrom
  const headerMatch = headerPattern.exec(schemaText)

  if (!headerMatch) {
    return null
  }

  const modelName = headerMatch[1]
  const bodyStart = headerMatch.index + headerMatch[0].length
  let depth = 1
  let index = bodyStart
  let quote: '"' | "'" | undefined

  for (; index < schemaText.length && depth > 0; index++) {
    const char = schemaText[index]

    if (quote) {
      if (char === '\\') {
        // Skip an escaped character inside the string (e.g. `\"`) so it
        // can't be mistaken for the closing quote.
        index++
      } else if (char === quote) {
        quote = undefined
      }
      continue
    }

    if (char === '"' || char === "'") {
      quote = char
    } else if (char === '{') {
      depth++
    } else if (char === '}') {
      depth--
    }
  }

  if (depth !== 0) {
    return null
  }

  return { modelName, bodyStart, bodyEnd: index - 1 }
}

/**
 * The result of line-parsing one model body: which field names were
 * actually read off a line (`knownFields`), and which of those declared a
 * type ending in `[]` (`listFields`, always a subset of `knownFields`).
 * `knownFields` is what lets `isListRelationField` tell "this field is
 * to-one" apart from "this field was never classified" — see there.
 */
interface ParsedModelFields {
  knownFields: Set<string>
  listFields: Set<string>
}

/**
 * Parses `model X { ... }` blocks out of a `.prisma` schema source and
 * returns, per model, which fields were read off a line and which of those
 * are lists (type ending in `[]`) — the exact list-cardinality signal
 * Prisma's compact runtime data model doesn't carry (see
 * `isListRelationField`). Model bodies are located by `findModelBodyRange`,
 * which counts brace depth (rather than matching up to the first `}`) so a
 * brace inside a quoted attribute value can't be mistaken for the model's
 * end. Beyond that, this is a line-oriented reading of the schema, not a full
 * parser: for each non-blank, non-comment, non-`@@`
 * attribute line inside a model block, only the first two whitespace-
 * separated tokens (field name, type) are read, so `@relation(...)`,
 * `@map(...)` and other attributes on the same line are ignored along with
 * everything after them.
 *
 * Exported only for `parseListFieldsFromSchema.test.ts`; not part of this
 * package's public API.
 */
export function parseListFieldsFromSchema(
  schemaSource: string,
): Map<string, ParsedModelFields> {
  const schemaText = stripComments(schemaSource)
  const fieldsByModel = new Map<string, ParsedModelFields>()

  let searchFrom = 0
  let block = findModelBodyRange(schemaText, searchFrom)

  while (block !== null) {
    const { modelName, bodyStart, bodyEnd } = block
    const body = schemaText.slice(bodyStart, bodyEnd)
    const knownFields = new Set<string>()
    const listFields = new Set<string>()

    for (const rawLine of body.split('\n')) {
      const line = rawLine.trim()

      if (!line || line.startsWith('@@')) {
        continue
      }

      const [fieldName, fieldType] = line.split(/\s+/)
      if (!fieldName || !fieldType) {
        continue
      }

      knownFields.add(fieldName)
      if (fieldType.endsWith('[]')) {
        listFields.add(fieldName)
      }
    }

    fieldsByModel.set(modelName, { knownFields, listFields })
    searchFrom = bodyEnd + 1
    block = findModelBodyRange(schemaText, searchFrom)
  }

  return fieldsByModel
}

/**
 * Builds the schema-derived field map for this client, or `undefined` when
 * the schema source isn't available (an older or non-`prisma-client`
 * generator output), in which case `isListRelationField` falls back to its
 * naming-convention heuristic.
 */
function getListFieldsByModel(
  client: unknown,
): Map<string, ParsedModelFields> | undefined {
  const schemaText = getInlineSchemaText(client)
  return schemaText === undefined
    ? undefined
    : parseListFieldsFromSchema(schemaText)
}

/**
 * One `@relation(fields: [...], references: [...])`: the scalar fields on a
 * model that hold the key of the `target` row its `relation` field points at.
 */
interface ForeignKey {
  relation: string
  isRequired: boolean
  target: string
  fields: string[]
  references: string[]
}

const RELATION_PATTERN =
  /^[ \t]*(\w+)[ \t]+(\w+)(\??)[ \t][^\n]*?@relation\(([^)]*)\)/gm

function parseFieldList(relationArguments: string, name: string): string[] {
  const list = new RegExp(`\\b${name}\\s*:\\s*\\[([^\\]]*)\\]`).exec(
    relationArguments,
  )
  return list
    ? list[1]
        .split(',')
        .map((field) => field.trim())
        .filter(Boolean)
    : []
}

/**
 * Reads every model's foreign keys from the `.prisma` schema source. The
 * runtime data model doesn't say which scalar fields are foreign keys, or to
 * what.
 *
 * Exported only for `foreignKeys.test.ts`; not part of this package's public
 * API.
 */
export function parseForeignKeysFromSchema(
  schemaSource: string,
): Map<string, ForeignKey[]> {
  const schemaText = stripComments(schemaSource)
  const foreignKeysByModel = new Map<string, ForeignKey[]>()

  let block = findModelBodyRange(schemaText, 0)

  while (block !== null) {
    const body = schemaText.slice(block.bodyStart, block.bodyEnd)
    const foreignKeys: ForeignKey[] = []

    for (const match of body.matchAll(RELATION_PATTERN)) {
      const [, relation, target, optional, relationArguments] = match
      const fields = parseFieldList(relationArguments, 'fields')
      const references = parseFieldList(relationArguments, 'references')

      if (fields.length > 0 && fields.length === references.length) {
        foreignKeys.push({
          relation,
          isRequired: optional === '',
          target,
          fields,
          references,
        })
      }
    }

    foreignKeysByModel.set(block.modelName, foreignKeys)
    block = findModelBodyRange(schemaText, block.bodyEnd + 1)
  }

  return foreignKeysByModel
}

/**
 * Every model's foreign keys. Throws when the schema source isn't available,
 * or when a relation's foreign key can't be found in it: that key would
 * otherwise be written without checking which scope the row it points at
 * belongs to.
 */
function getForeignKeysByModel(
  client: unknown,
  runtimeDataModel: RuntimeDataModel,
  listFieldsByModel: Map<string, ParsedModelFields> | undefined,
  { packageName, factoryName }: ScopeWording,
): Map<string, ForeignKey[]> {
  const schemaText = getInlineSchemaText(client)

  if (schemaText === undefined || listFieldsByModel === undefined) {
    throw new Error(
      `${packageName} could not find the Prisma schema on this Prisma ` +
        `Client. ${factoryName}() reads it to find foreign keys; ` +
        'check that the installed `@prisma/client` version is supported.',
    )
  }

  const foreignKeysByModel = parseForeignKeysFromSchema(schemaText)
  const relationsWithForeignKey = new Set<string>()
  // Two pairs of models can use the same relation name
  const getRelationKey = (model: string, field: RuntimeField) =>
    [field.relationName, ...[model, field.type].sort()].join(' ')

  for (const [model, foreignKeys] of foreignKeysByModel) {
    for (const { relation } of foreignKeys) {
      const field = findField(runtimeDataModel, model, relation)
      if (field) {
        relationsWithForeignKey.add(getRelationKey(model, field))
      }
    }
  }

  for (const [model, { fields }] of Object.entries(runtimeDataModel.models)) {
    const parsedModel = listFieldsByModel.get(model)

    // A view can't be written to, so its foreign keys don't matter
    if (
      !parsedModel &&
      !new RegExp(`\\bview\\s+${model}\\b`).test(stripComments(schemaText))
    ) {
      throw new Error(
        `${packageName} could not find the model "${model}" in the Prisma ` +
          'schema.',
      )
    }

    for (const field of fields) {
      // A many-to-many relation has a list on both sides and no foreign key
      const needsForeignKey =
        isRelationField(field) &&
        parsedModel?.knownFields.has(field.name) &&
        !parsedModel.listFields.has(field.name) &&
        foreignKeysByModel.has(field.type)

      if (
        needsForeignKey &&
        !relationsWithForeignKey.has(getRelationKey(model, field))
      ) {
        throw new Error(
          `${packageName} could not find the foreign key of ` +
            `"${model}.${field.name}" in the Prisma schema.`,
        )
      }
    }
  }

  return foreignKeysByModel
}

export function pascalToCamel(name: string): string {
  return name.length === 0 ? name : name.charAt(0).toLowerCase() + name.slice(1)
}

/**
 * Models that Cedar itself owns and that no app row-scopes: the data
 * migration bookkeeping table created by `yarn cedar data-migrate install`.
 * They are never scoped, so framework tooling that runs outside a request keeps
 * working without the app having to know about them.
 */
const FRAMEWORK_MODELS = new Set(['RW_DataMigration'])

/** Reads everything that scoping needs to know about the Prisma schema. */
export function readSchema(client: unknown, wording: ScopeWording) {
  const runtimeDataModel = getRuntimeDataModel(client, wording)
  const listFieldsByModel = getListFieldsByModel(client)

  return {
    /** The names of the app's own models, as in the schema (`Project`). */
    modelNames: Object.keys(runtimeDataModel.models).filter(
      (name) => !FRAMEWORK_MODELS.has(name),
    ),
    runtimeDataModel,
    listFieldsByModel,
    foreignKeysByModel: getForeignKeysByModel(
      client,
      runtimeDataModel,
      listFieldsByModel,
      wording,
    ),
  }
}

export type Schema = ReturnType<typeof readSchema>

/**
 * How a row of a model shows which scope it belongs to: the name of the field
 * that holds the scope's id, or the relation to a row that belongs to it.
 */
export type ModelScope = string | { through: string }

/**
 * Shared state threaded through every rewriting helper below: the resolved
 * config plus the runtime data model, so none of them need their own copy.
 */
interface RewriteContext {
  wording: ScopeWording
  scopes: Map<string, ModelScope>
  allowUncheckedRelations: boolean
  runtimeDataModel: RuntimeDataModel
  listFieldsByModel: Map<string, ParsedModelFields> | undefined
  foreignKeysByModel: Map<string, ForeignKey[]>
  getScopeId: () => string | undefined
  /**
   * The foreign keys that the operation sets, collected while its arguments
   * are rewritten and checked by `verifyRowReferences` before it runs.
   */
  rowReferences: RowReference[]
}

/**
 * A foreign key that an operation sets to point at a row of a scoped
 * model. `key` holds the values, by the target model's field names.
 */
interface RowReference {
  model: string
  foreignKey: ForeignKey
  key: UnknownRecord
}

/** The field that holds the scope's id, for a model that has one. */
function getScopeField(ctx: RewriteContext, model: string): string | undefined {
  const scope = ctx.scopes.get(model)
  return typeof scope === 'string' ? scope : undefined
}

function requireScopeId(ctx: RewriteContext, model: string): string {
  const scopeId = ctx.getScopeId()

  if (scopeId === undefined) {
    throw ctx.wording.createMissingScopeError(model)
  }

  return scopeId
}

// Below, Prisma query-extension args are treated as plain JSON-shaped data
// (`UnknownRecord`) rather than typed against Prisma's generated per-model
// arg types: the whole point of this extension is to handle every model's
// arguments the same way, driven by the runtime data model instead of by
// per-model TypeScript types that don't exist generically.
type UnknownRecord = Record<string, unknown>

function isPlainObject(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function findField(
  runtimeDataModel: RuntimeDataModel,
  modelName: string,
  fieldName: string,
): RuntimeField | undefined {
  return runtimeDataModel.models[modelName]?.fields.find(
    (field) => field.name === fieldName,
  )
}

/**
 * The field on the other side of `model.field`'s relation. Two pairs of models
 * can use the same relation name, so the name alone doesn't tell.
 */
function findOppositeField(
  ctx: RewriteContext,
  model: string,
  field: RuntimeField,
): RuntimeField | undefined {
  return ctx.runtimeDataModel.models[field.type]?.fields.find(
    ({ name, relationName, type }) =>
      relationName === field.relationName &&
      type === model &&
      // The two sides of a relation from a model to itself
      (field.type !== model || name !== field.name),
  )
}

function isRelationField(
  field: RuntimeField | undefined,
): field is RuntimeField & {
  kind: 'object'
} {
  return field?.kind === 'object'
}

/**
 * The naming-convention fallback used when the schema-driven read (see
 * `isListRelationField`) has no answer for a field: a to-one relation field
 * is usually paired with a scalar foreign-key field on the same model,
 * named `<field>Id`. When no such sibling field exists, the relation is
 * treated as the "many" side — the fail-closed choice, since wrongly
 * assuming "many" only adds a `where` filter Prisma rejects loudly, while
 * wrongly assuming "to-one" would silently skip scoping a list relation.
 * This gets two shapes wrong that a correctly parsed schema handles
 * correctly: a to-one foreign key not named `<field>Id`, and the non-owning
 * side of a one-to-one relation (which has no foreign key at all, on either
 * side, despite being to-one).
 */
function isListByForeignKeyHeuristic(
  ctx: RewriteContext,
  modelName: string,
  field: RuntimeField,
): boolean {
  const foreignKeyFieldName = `${field.name}Id`
  const ownFields = ctx.runtimeDataModel.models[modelName]?.fields ?? []
  const hasOwnForeignKey = ownFields.some(
    (f) => f.kind === 'scalar' && f.name === foreignKeyFieldName,
  )
  return !hasOwnForeignKey
}

/**
 * Whether a relation field is the "many" side. The runtime data model
 * doesn't carry `isList` (see `RuntimeField` above), so this reads it from
 * the inline `.prisma` schema source instead, via `ctx.listFieldsByModel`
 * (built once per client by `parseListFieldsFromSchema`): a field is a list
 * exactly when its declared type ends in `[]`, whatever the field is named
 * and on whichever side of the relation it sits.
 *
 * Two distinct gaps in the schema-driven read fall back to
 * `isListByForeignKeyHeuristic` rather than assuming to-one:
 *
 * - `ctx.listFieldsByModel` is `undefined` when the schema source itself
 *   wasn't available on the client at all (see `getInlineSchemaText`).
 * - The model has a parsed entry, but `field.name` isn't in its
 *   `knownFields`: `parseListFieldsFromSchema` reads a model body
 *   line-by-line and only classifies fields whose line it actually parsed,
 *   so a field present in the runtime data model but missing from
 *   `knownFields` means that read is incomplete for this model — a schema
 *   shape the line parser doesn't yet handle, not evidence the field is
 *   to-one. Trusting an absence here is exactly how the cross-tenant leak
 *   this function's fallback exists to prevent would reappear the next time
 *   the line parser meets a schema shape it doesn't handle, so an unknown
 *   field is treated the same as "no schema available" rather than as
 *   "not a list".
 */
function isListRelationField(
  ctx: RewriteContext,
  modelName: string,
  field: RuntimeField,
): boolean {
  const parsedModel = ctx.listFieldsByModel?.get(modelName)
  if (parsedModel?.knownFields.has(field.name)) {
    return parsedModel.listFields.has(field.name)
  }

  return isListByForeignKeyHeuristic(ctx, modelName, field)
}

/**
 * The foreign keys that can change which scope a row of `model` belongs to: the
 * one to the scope's own model, and compound ones that include the scope field.
 * Foreign keys to scoped models can't, because the rows they're connected to
 * are always in the current scope.
 */
function findScopeForeignKeys(
  ctx: RewriteContext,
  model: string,
): ForeignKey[] {
  const scopeField = getScopeField(ctx, model)
  const foreignKeys = ctx.foreignKeysByModel.get(model) ?? []
  return foreignKeys.filter(
    ({ fields, target }) =>
      scopeField !== undefined &&
      fields.includes(scopeField) &&
      !ctx.scopes.has(target),
  )
}

/**
 * Whether a create leaves `foreignKey` null by not setting one of its fields.
 * A field that's also in another foreign key doesn't count, because a nested
 * create can get it from the parent row.
 */
function isLeftNull(
  ctx: RewriteContext,
  model: string,
  foreignKey: ForeignKey,
  data: UnknownRecord,
): boolean {
  const otherFields = (ctx.foreignKeysByModel.get(model) ?? [])
    .filter((other) => other !== foreignKey)
    .flatMap(({ fields }) => fields)

  return (
    !foreignKey.isRequired &&
    foreignKey.fields.some(
      (field) => data[field] === undefined && !otherFields.includes(field),
    )
  )
}

const NUMBER_OPERATIONS = ['increment', 'decrement', 'multiply', 'divide']

/**
 * Collects the foreign keys in a create row or `update` data that point at
 * scoped rows. The database only checks that such a row exists, not which scope
 * it belongs to.
 */
function collectRowReferences(
  ctx: RewriteContext,
  model: string,
  data: UnknownRecord,
  { isCreate }: { isCreate: boolean },
): void {
  for (const foreignKey of ctx.foreignKeysByModel.get(model) ?? []) {
    if (!ctx.scopes.has(foreignKey.target)) {
      continue
    }

    const key: UnknownRecord = {}

    foreignKey.fields.forEach((field, index) => {
      const reference = foreignKey.references[index]

      // The row's own scope, which is always the current one, and which the
      // lookup filters on
      if (
        field === getScopeField(ctx, model) &&
        reference === getScopeField(ctx, foreignKey.target)
      ) {
        return
      }

      const raw = data[field]
      if (
        isPlainObject(raw) &&
        NUMBER_OPERATIONS.some((operation) => operation in raw)
      ) {
        throw ctx.wording.createError(
          `Cannot calculate "${model}.${field}", because it points at a ` +
            `"${foreignKey.target}" that has to ${ctx.wording.belong}. ` +
            'Set it to an id instead.',
        )
      }
      // `Object.hasOwn`, because the bytes of a `Bytes` key have a `set` method
      key[reference] =
        isPlainObject(raw) && Object.hasOwn(raw, 'set') ? raw.set : raw
    })

    const values = Object.values(key)

    // A foreign key with a null in it doesn't point at a row
    if (values.includes(null) || values.every((value) => value === undefined)) {
      continue
    }

    if (values.includes(undefined)) {
      if (isCreate && isLeftNull(ctx, model, foreignKey, data)) {
        continue
      }
      throw ctx.wording.createError(
        `Set all of ${foreignKey.fields.join(', ')} on "${model}" together. ` +
          `They point at a "${foreignKey.target}" that has to ` +
          `${ctx.wording.belong}.`,
      )
    }

    ctx.rowReferences.push({ model, foreignKey, key })
  }
}

/**
 * Refuses a write that gives a row to another scope through a relation, which
 * sets the scope field just like the scalar does. For a compound foreign key,
 * `connect` gets the scope added, so it only finds rows in that scope.
 */
function checkScopeRelations(
  ctx: RewriteContext,
  model: string,
  scopeField: string,
  data: UnknownRecord,
): void {
  const { noun } = ctx.wording

  for (const { relation, fields, references } of findScopeForeignKeys(
    ctx,
    model,
  )) {
    const operations = data[relation]
    if (!isPlainObject(operations)) {
      continue
    }

    const reference = references[fields.indexOf(scopeField)]
    const scopeId = requireScopeId(ctx, model)
    const { connectOrCreate, create, disconnect, upsert } = operations
    let { connect } = operations

    if (
      fields.length > 1 &&
      isPlainObject(connect) &&
      connect[reference] === undefined
    ) {
      connect = { ...connect, [reference]: scopeId }
      data[relation] = { ...operations, connect }
    }

    const connectsToCurrentScope =
      !connect || (isPlainObject(connect) && connect[reference] === scopeId)

    if (
      connectOrCreate ||
      create ||
      disconnect ||
      upsert ||
      !connectsToCurrentScope
    ) {
      throw ctx.wording.createError(
        `Cannot change the ${noun} of a "${model}" through ` +
          `"${relation}". It can only be connected to a row whose ` +
          `\`${reference}\` is the current ${noun}'s.`,
      )
    }
  }
}

/**
 * The same as `checkScopeRelations`, but from the other side of the relation:
 * connecting a row there sets the row's scope field, whichever scope is the
 * current one.
 */
function validateScopeBackRelation(
  ctx: RewriteContext,
  model: string,
  field: RuntimeField,
  operations: UnknownRecord,
): void {
  const opposite = findOppositeField(ctx, model, field)
  const setsScope = findScopeForeignKeys(ctx, field.type).some(
    ({ relation }) => relation === opposite?.name,
  )
  if (!setsScope) {
    return
  }

  const { noun, unscopedMethod } = ctx.wording
  const { connect, connectOrCreate, create, createMany, upsert } = operations
  const { disconnect, set } = operations

  if (connect || connectOrCreate || disconnect || set) {
    throw ctx.wording.createError(
      `Cannot connect or disconnect a "${field.type}" through ` +
        `"${field.name}", because that can change which ${noun} it ` +
        `belongs to. Update the "${field.type}" instead, or use ` +
        `\`db.${unscopedMethod}()\` to move rows between ${noun}s on purpose.`,
    )
  }

  if (create || createMany || upsert) {
    throw ctx.wording.createError(
      `Cannot create a "${field.type}" through "${field.name}", because the ` +
        `${noun} it would belong to isn't checked there. Create the ` +
        `"${field.type}" on its own instead, or use ` +
        `\`db.${unscopedMethod}()\`.`,
    )
  }
}

/** How many rows one lookup asks for, to stay below databases' limits. */
const LOOKUP_SIZE = 500

interface LookupClient {
  [accessor: string]: {
    count: (args: { where: UnknownRecord }) => Promise<number>
  }
}

interface TransactionParams {
  kind: 'itx' | 'batch'
}

/**
 * The client to look rows up on: one on the operation's own interactive
 * transaction when it runs in one, so rows that were made earlier in the
 * transaction are found. A query extension isn't given that client, and
 * `_createItxClient` isn't part of Prisma's public API, so it's checked at
 * runtime, like `_runtimeDataModel`.
 */
function getLookupClient(
  client: unknown,
  transaction: TransactionParams | undefined,
  { packageName }: ScopeWording,
): LookupClient {
  if (transaction?.kind !== 'itx') {
    // Prisma's own type for the client an extension gets has no models
    return client as LookupClient
  }

  const { _createItxClient: createItxClient } = client as {
    _createItxClient?: unknown
  }

  if (typeof createItxClient !== 'function') {
    throw new Error(
      `${packageName} could not find \`_createItxClient\` on this Prisma ` +
        'Client. It is needed to check foreign keys inside a transaction; ' +
        'check that the installed `@prisma/client` version is supported.',
    )
  }

  return createItxClient.call(client, transaction)
}

/** A text that's different for every value a foreign key can have. */
function toLookupText(value: unknown): string {
  // `String()` drops the milliseconds of a `Date`
  if (value instanceof Date) {
    return value.toISOString()
  }
  // ... and reads a `Buffer` as UTF-8, where different bytes can look the same
  if (value instanceof Uint8Array) {
    return Buffer.from(value).toString('hex')
  }
  return String(value)
}

/**
 * Checks that every row the operation points a foreign key at belongs to the
 * current scope. A row can't move to another scope, so the answer still holds when the operation itself runs.
 */
async function verifyRowReferences(
  ctx: RewriteContext,
  client: unknown,
  transaction: TransactionParams | undefined,
): Promise<void> {
  if (ctx.rowReferences.length === 0) {
    return
  }

  const lookupClient = getLookupClient(client, transaction, ctx.wording)
  const byForeignKey = new Map<ForeignKey, RowReference[]>()

  for (const reference of ctx.rowReferences) {
    const group = byForeignKey.get(reference.foreignKey)
    if (group) {
      group.push(reference)
    } else {
      byForeignKey.set(reference.foreignKey, [reference])
    }
  }

  for (const [foreignKey, references] of byForeignKey) {
    const { model } = references[0]
    const { target } = foreignKey
    const scope = scopeFilter(ctx, target)
    const keys = [
      ...new Map(
        references.map(({ key }) => [
          JSON.stringify(Object.values(key).map(toLookupText)),
          key,
        ]),
      ).values(),
    ]

    for (let start = 0; start < keys.length; start += LOOKUP_SIZE) {
      const chunk = keys.slice(start, start + LOOKUP_SIZE)
      const [field, ...otherFields] = Object.keys(chunk[0])
      const rows =
        otherFields.length === 0
          ? { [field]: { in: chunk.map((key) => key[field]) } }
          : { OR: chunk }
      const found = await lookupClient[pascalToCamel(target)].count({
        where: { AND: [rows, scope] },
      })

      if (found !== chunk.length) {
        const fields = foreignKey.fields
          .filter((field) => field !== getScopeField(ctx, model))
          .map((field) => `"${model}.${field}"`)
          .join(', ')
        const { belonging, belongingToOthers, unscopedMethod } = ctx.wording
        throw ctx.wording.createError(
          `${fields} has to point at a "${target}" ${belonging}, and there ` +
            `is no such row. Use \`db.${unscopedMethod}()\` to connect rows ` +
            `${belongingToOthers} on purpose.` +
            (transaction?.kind === 'batch'
              ? ' A row that is created in the same `$transaction([...])` ' +
                "isn't found either; use `$transaction(async (tx) => ...)`."
              : ''),
        )
      }
    }
  }
}

/**
 * Applies `fn` to `value`, whether it's a single item, an array of items, or
 * absent. Every nested-write and nested-filter argument Prisma accepts is
 * either one of these shapes (`connect: { id }` vs `connect: [{ id }, ...]`)
 * or absent entirely, so this is the one place that distinction is handled.
 */
function mapRows<T>(
  value: unknown,
  fn: (row: unknown) => T,
): T | T[] | undefined | null {
  if (value === undefined || value === null) {
    return value
  }
  if (Array.isArray(value)) {
    return value.map(fn)
  }
  return fn(value)
}

/**
 * The filter that matches the rows of `model` in the current scope, or
 * `undefined` for a model that isn't scoped.
 */
function scopeFilter(
  ctx: RewriteContext,
  model: string,
): UnknownRecord | undefined {
  const scope = ctx.scopes.get(model)

  if (scope === undefined) {
    return undefined
  }

  const scopeId = requireScopeId(ctx, model)
  if (typeof scope === 'string') {
    return { [scope]: scopeId }
  }

  const parent = findField(ctx.runtimeDataModel, model, scope.through)
  return { [scope.through]: parent && scopeFilter(ctx, parent.type) }
}

/**
 * Merges a scope's filter into a `where` clause without inspecting
 * the existing clause's contents: an existing `where` (however it uses
 * `AND`/`OR`/`NOT` or relation filters) is wrapped, unchanged, alongside the
 * scope's filter. With no existing `where`, the scope's filter is the whole
 * filter.
 */
function mergeWhereWithScope(
  ctx: RewriteContext,
  model: string,
  where: unknown,
): UnknownRecord {
  const filter = scopeFilter(ctx, model)

  if (where === undefined || where === null) {
    return filter ?? {}
  }
  return { AND: [where, filter] }
}

/**
 * Adds the scope's filter to a `WhereUniqueInput`-shaped
 * object used to target an existing row: `connect`, `disconnect`, `set`,
 * `delete` and `deleteMany` targets. Non-object values (`true`/`false`,
 * used for optional to-one `disconnect`/`delete`) pass through untouched —
 * there's no row identifier to scope.
 */
function injectWhereRow(
  ctx: RewriteContext,
  model: string,
  where: unknown,
): unknown {
  return mapRows(where, (row) => {
    if (!isPlainObject(row)) {
      return row
    }
    const filter = scopeFilter(ctx, model)
    if (!filter) {
      return row
    }
    // The caller's own filter on the same field still has to match
    return Object.keys(filter).some((key) => key in row)
      ? { ...row, AND: [row.AND ?? [], filter].flat() }
      : { ...row, ...filter }
  })
}

/**
 * Injects the scope field into a create row (or array of rows), rejecting
 * a row that already sets a different value. `shallow` skips recursing into
 * the row's own relation fields, for `createMany`/`createManyAndReturn`
 * rows, which Prisma never allows nested relation writes on.
 */
function injectCreateRow(
  ctx: RewriteContext,
  model: string,
  data: unknown,
  options: { shallow?: boolean } = {},
): unknown {
  return mapRows(data, (row) => injectCreateRowSingle(ctx, model, row, options))
}

/**
 * Sets the scope of a new row. Prisma takes either foreign keys or relations in
 * one row, not both, so the scope is set in the way the rest of the row uses.
 */
function setScopeOnCreate(
  ctx: RewriteContext,
  model: string,
  scopeField: string,
  row: UnknownRecord,
): void {
  const scopeId = requireScopeId(ctx, model)
  const usesRelations = (ctx.foreignKeysByModel.get(model) ?? []).some(
    ({ relation }) => isPlainObject(row[relation]),
  )
  const scopeForeignKeys = findScopeForeignKeys(ctx, model)

  if (!usesRelations || scopeForeignKeys.length === 0) {
    row[scopeField] = scopeId
    return
  }

  checkScopeRelations(ctx, model, scopeField, row)
  delete row[scopeField]

  for (const { relation, references } of scopeForeignKeys) {
    if (references.length === 1 && row[relation] === undefined) {
      row[relation] = { connect: { [references[0]]: scopeId } }
    }
  }
}

function injectCreateRowSingle(
  ctx: RewriteContext,
  model: string,
  row: unknown,
  options: { shallow?: boolean },
): unknown {
  if (!isPlainObject(row)) {
    return row
  }

  const next: UnknownRecord = { ...row }

  const scopeField = getScopeField(ctx, model)

  if (scopeField === undefined && ctx.scopes.has(model)) {
    requireScopeId(ctx, model)
  }

  if (scopeField !== undefined) {
    const scopeId = requireScopeId(ctx, model)
    const existing = next[scopeField]
    if (existing !== undefined && existing !== scopeId) {
      const { noun } = ctx.wording
      throw ctx.wording.createError(
        `Cannot set "${model}.${scopeField}" to a different ${noun} than ` +
          `the current ${noun}.`,
      )
    }
    setScopeOnCreate(ctx, model, scopeField, next)
  }

  collectRowReferences(ctx, model, next, { isCreate: true })

  if (!options.shallow) {
    for (const [key, value] of Object.entries(next)) {
      const field = findField(ctx.runtimeDataModel, model, key)
      if (isRelationField(field) && isPlainObject(value)) {
        next[key] = processRelationOperations(ctx, model, field, value, {
          isCreate: true,
        })
      }
    }
  }

  return next
}

/**
 * Validates (and recurses through) an `update`-shaped `data` object: the
 * scope field, if present, must equal the current scope's id (rejecting an
 * attempt to move a row to another scope), and every relation field
 * present gets the same nested-write treatment as a create.
 */
function validateAndRecurseUpdateData(
  ctx: RewriteContext,
  model: string,
  data: unknown,
): unknown {
  if (!isPlainObject(data)) {
    return data
  }

  const next: UnknownRecord = { ...data }

  const scopeField = getScopeField(ctx, model)

  if (scopeField !== undefined && scopeField in next) {
    const raw = next[scopeField]
    // Prisma's scalar update syntax allows either the bare value or
    // `{ set: value }`; both mean "set the field to this value".
    const value = isPlainObject(raw) && 'set' in raw ? raw.set : raw
    const scopeId = requireScopeId(ctx, model)
    if (value !== scopeId) {
      throw ctx.wording.createError(
        `Cannot change "${model}.${scopeField}" to a different ` +
          `${ctx.wording.noun}.`,
      )
    }
  }

  if (scopeField !== undefined) {
    checkScopeRelations(ctx, model, scopeField, next)
  }

  collectRowReferences(ctx, model, next, { isCreate: false })

  for (const [key, value] of Object.entries(next)) {
    const field = findField(ctx.runtimeDataModel, model, key)
    if (isRelationField(field) && isPlainObject(value)) {
      next[key] = processRelationOperations(ctx, model, field, value, {
        isCreate: false,
      })
    }
  }

  return next
}

/**
 * The to-many nested `update` shape is `{ where, data }`. The to-one shape is
 * either that, with an optional `where`, or the `data` object directly. Any
 * other key means it's the latter. So does a `data` that isn't an object of
 * `model`'s fields, for a model with a field that's called `data` itself.
 */
function isUpdateEnvelope(
  ctx: RewriteContext,
  model: string,
  entry: UnknownRecord,
): boolean {
  const { data } = entry

  if (
    !isPlainObject(data) ||
    !Object.keys(entry).every((key) => key === 'where' || key === 'data')
  ) {
    return false
  }

  return (
    'where' in entry ||
    !findField(ctx.runtimeDataModel, model, 'data') ||
    Object.keys(data).every((key) =>
      findField(ctx.runtimeDataModel, model, key),
    )
  )
}

function processUpdateEntry(
  ctx: RewriteContext,
  model: string,
  entry: unknown,
): unknown {
  if (!isPlainObject(entry)) {
    return entry
  }

  if (isUpdateEnvelope(ctx, model, entry)) {
    return {
      ...entry,
      ...('where' in entry && {
        where: injectWhereRow(ctx, model, entry.where),
      }),
      data: validateAndRecurseUpdateData(ctx, model, entry.data),
    }
  }
  return validateAndRecurseUpdateData(ctx, model, entry)
}

function processUpdateManyEntry(
  ctx: RewriteContext,
  model: string,
  entry: unknown,
): unknown {
  if (!isPlainObject(entry)) {
    return entry
  }
  return {
    ...entry,
    where: injectWhereMany(ctx, model, entry.where),
    data: validateAndRecurseUpdateData(ctx, model, entry.data),
  }
}

function processUpsertEntry(
  ctx: RewriteContext,
  model: string,
  entry: unknown,
): unknown {
  if (!isPlainObject(entry)) {
    return entry
  }
  const next: UnknownRecord = { ...entry }
  if ('where' in next) {
    next.where = injectWhereRow(ctx, model, next.where)
  }
  if ('create' in next) {
    next.create = injectCreateRow(ctx, model, next.create)
  }
  if ('update' in next) {
    next.update = validateAndRecurseUpdateData(ctx, model, next.update)
  }
  return next
}

/**
 * Gives the operations on a single related row a `where`, which Prisma
 * otherwise leaves out, so the scope's filter can be added to it. A row that's
 * reached from a scoped one needs it too: an unscoped client can connect rows
 * of different scopes, and so can rows from before the extension was added.
 *
 * From a scoped row with the foreign key on it (`ownsForeignKey`), two
 * operations are left as they are:
 *
 * - `disconnect`, because only the scoped row changes.
 * - `upsert`, because with a filter Prisma throws when there is no related row
 *   yet.
 */
function scopeToOneOperations(
  ctx: RewriteContext,
  model: string,
  operations: UnknownRecord,
  { ownsForeignKey }: { ownsForeignKey: boolean },
): void {
  const { update, upsert } = operations

  if (isPlainObject(update)) {
    operations.update = isUpdateEnvelope(ctx, model, update)
      ? { ...update, where: update.where ?? {} }
      : { where: {}, data: update }
  }
  if (isPlainObject(upsert) && !ownsForeignKey) {
    operations.upsert = { ...upsert, where: upsert.where ?? {} }
  }
  if (operations.disconnect === true && !ownsForeignKey) {
    operations.disconnect = {}
  }
  if (operations.delete === true) {
    operations.delete = {}
  }
}

/**
 * Checks a nested `updateMany` or `deleteMany` on rows that belong to a scope
 * through another row. Prisma can't filter on relations there, so it's only
 * allowed from that other row, which has to be in the current scope itself.
 */
function scopeManyOperations(
  ctx: RewriteContext,
  model: string,
  field: RuntimeField,
  { deleteMany, updateMany }: UnknownRecord,
): void {
  if (!isScopedThroughAnotherRow(ctx, field.type)) {
    return
  }
  if ((deleteMany || updateMany) && !isScopeRelation(ctx, model, field)) {
    const operation = deleteMany ? 'deleteMany' : 'updateMany'
    throw ctx.wording.createError(
      `Cannot use \`${operation}\` on "${field.name}", because Prisma can't ` +
        `check there which ${ctx.wording.noun} a "${field.type}" belongs to. ` +
        `Use \`${operation}\` on "${field.type}" itself instead.`,
    )
  }
}

/**
 * Refuses the nested writes that can disconnect another scope's row from a row
 * of a model that isn't scoped, which any scope's rows can be connected to:
 *
 * - `set` on a list, which disconnects every row that isn't in the new list.
 * - Connecting a one-to-one relation, which disconnects the row that's
 *   connected already. When its foreign key is required, Prisma throws instead.
 *
 * A new row of the unscoped model has nothing connected to it, so it can be
 * created together with the scoped rows (`isCreate`).
 */
function checkReplacedRows(
  ctx: RewriteContext,
  model: string,
  field: RuntimeField,
  { connect, connectOrCreate, create, set }: UnknownRecord,
  { isCreate }: { isCreate: boolean },
): void {
  const { noun, unscopedMethod } = ctx.wording
  const fromScoped = ctx.scopes.has(model)

  if (
    ctx.allowUncheckedRelations ||
    fromScoped === ctx.scopes.has(field.type) ||
    (isCreate && !fromScoped)
  ) {
    return
  }

  if (set && !fromScoped) {
    throw ctx.wording.createError(
      `Cannot use \`set\` on "${model}.${field.name}", because it also ` +
        `disconnects other ${noun}s' rows. Use \`connect\` and ` +
        `\`disconnect\` instead, or \`db.${unscopedMethod}()\`.`,
    )
  }

  const scopedModel = fromScoped ? model : field.type
  const otherModel = fromScoped ? field.type : model
  const opposite = findOppositeField(ctx, model, field)
  const scopedSide = fromScoped ? field : opposite
  const otherSide = fromScoped ? opposite : field
  const foreignKey = ctx.foreignKeysByModel
    .get(scopedModel)
    ?.find(({ relation }) => relation === scopedSide?.name)

  if (
    !otherSide ||
    isListRelationField(ctx, otherModel, otherSide) ||
    !foreignKey ||
    foreignKey.isRequired ||
    findScopeForeignKeys(ctx, scopedModel).includes(foreignKey)
  ) {
    return
  }

  // A row of the model that isn't scoped can be created from the scoped side,
  // because nothing is connected to a new row
  if (connect || connectOrCreate || (create && !fromScoped)) {
    throw ctx.wording.createError(
      `Cannot connect "${model}.${field.name}", because that disconnects the ` +
        `"${scopedModel}" that is connected already, which could be another ` +
        `${noun}'s. Set "${scopedModel}.${foreignKey.fields.join('", "')}" ` +
        `instead, or use \`db.${unscopedMethod}()\`.`,
    )
  }
}

function isScopedThroughAnotherRow(ctx: RewriteContext, model: string) {
  return ctx.scopes.has(model) && getScopeField(ctx, model) === undefined
}

/** Whether `field` is the other side of the relation its rows belong through. */
function isScopeRelation(
  ctx: RewriteContext,
  model: string,
  field: RuntimeField,
): boolean {
  const scope = ctx.scopes.get(field.type)
  return (
    typeof scope === 'object' &&
    findOppositeField(ctx, model, field)?.name === scope.through
  )
}

/**
 * Adds the scope's filter to a nested `updateMany` or `deleteMany`. See
 * `scopeManyOperations` for the rows that don't need it.
 */
function injectWhereMany(ctx: RewriteContext, model: string, where: unknown) {
  return isScopedThroughAnotherRow(ctx, model)
    ? where
    : injectWhereRow(ctx, model, where)
}

/**
 * Rewrites the nested-write operations object under a relation field —
 * whichever of `create`/`createMany`/`connect`/`connectOrCreate`/
 * `disconnect`/`set`/`update`/`updateMany`/`upsert`/`delete`/`deleteMany`
 * are present — targeting `field`'s model.
 */
function processRelationOperations(
  ctx: RewriteContext,
  model: string,
  field: RuntimeField,
  opsValue: UnknownRecord,
  options: { isCreate: boolean },
): UnknownRecord {
  const targetModel = field.type
  const next: UnknownRecord = { ...opsValue }

  validateScopeBackRelation(ctx, model, field, next)
  checkReplacedRows(ctx, model, field, next, options)
  scopeManyOperations(ctx, model, field, next)

  if (ctx.scopes.has(targetModel) && !isListRelationField(ctx, model, field)) {
    const foreignKeys = ctx.foreignKeysByModel.get(model) ?? []
    scopeToOneOperations(ctx, targetModel, next, {
      ownsForeignKey:
        ctx.scopes.has(model) &&
        foreignKeys.some(({ relation }) => relation === field.name),
    })
  }

  if ('create' in next) {
    next.create = injectCreateRow(ctx, targetModel, next.create)
  }
  if ('createMany' in next && isPlainObject(next.createMany)) {
    const createMany = next.createMany
    next.createMany = {
      ...createMany,
      data: injectCreateRow(ctx, targetModel, createMany.data, {
        shallow: true,
      }),
    }
  }
  if ('connect' in next) {
    next.connect = injectWhereRow(ctx, targetModel, next.connect)
  }
  if ('connectOrCreate' in next) {
    next.connectOrCreate = mapRows(next.connectOrCreate, (entry) => {
      if (!isPlainObject(entry)) {
        return entry
      }
      return {
        ...entry,
        where: injectWhereRow(ctx, targetModel, entry.where),
        create: injectCreateRow(ctx, targetModel, entry.create),
      }
    })
  }
  if ('disconnect' in next) {
    next.disconnect = injectWhereRow(ctx, targetModel, next.disconnect)
  }
  if ('set' in next) {
    next.set = injectWhereRow(ctx, targetModel, next.set)
  }
  if ('delete' in next) {
    next.delete = injectWhereRow(ctx, targetModel, next.delete)
  }
  if ('deleteMany' in next) {
    next.deleteMany = injectWhereMany(ctx, targetModel, next.deleteMany)
  }
  if ('update' in next) {
    next.update = mapRows(next.update, (entry) =>
      processUpdateEntry(ctx, targetModel, entry),
    )
  }
  if ('updateMany' in next) {
    next.updateMany = mapRows(next.updateMany, (entry) =>
      processUpdateManyEntry(ctx, targetModel, entry),
    )
  }
  if ('upsert' in next) {
    next.upsert = mapRows(next.upsert, (entry) =>
      processUpsertEntry(ctx, targetModel, entry),
    )
  }

  return next
}

/**
 * Rewrites one relation's `include`/`select` value. Only a list relation to
 * a scoped model gets a `where` merged in — Prisma doesn't accept
 * `where` on a to-one relation's include at all — but every relation's value
 * is still walked for further nested `include`/`select` regardless, since a
 * scoped relation can be reached several hops deep from an unscoped model.
 */
function walkRelationIncludeValue(
  ctx: RewriteContext,
  model: string,
  field: RuntimeField,
  value: unknown,
): unknown {
  const targetModel = field.type
  const isList = isListRelationField(ctx, model, field)
  const shouldScope = ctx.scopes.has(targetModel) && isList

  if (
    value &&
    !isList &&
    !ctx.allowUncheckedRelations &&
    ctx.scopes.has(targetModel) &&
    !ctx.scopes.has(model)
  ) {
    const { noun, unscopedMethod } = ctx.wording
    throw ctx.wording.createError(
      `Cannot read "${model}.${field.name}", because Prisma can't filter a ` +
        `relation to a single row, so this could be another ${noun}'s ` +
        `"${targetModel}". Query "${targetModel}" on its own instead, or use ` +
        `\`db.${unscopedMethod}()\`.`,
    )
  }

  if (value === true) {
    return shouldScope ? { where: scopeFilter(ctx, targetModel) } : true
  }

  if (!isPlainObject(value)) {
    // e.g. `false` in a `select`.
    return value
  }

  const next: UnknownRecord = { ...value }

  if (shouldScope) {
    next.where = mergeWhereWithScope(ctx, targetModel, next.where)
  }

  // `where`, `orderBy`, `take`, `skip`, `cursor` and `distinct` narrow which
  // related rows come back; they aren't more relations to walk into, and
  // are left exactly as the caller wrote them.
  if ('include' in next) {
    next.include = walkIncludeOrSelect(ctx, targetModel, next.include)
  }
  if ('select' in next) {
    next.select = walkIncludeOrSelect(ctx, targetModel, next.select)
  }

  return next
}

/**
 * Expands `_count: true` into the `select` form when the model has a
 * scoped list relation. The shorthand counts every to-many relation, and a
 * relation reached from an unscoped model is not otherwise limited to one
 * scope, so leaving it as-is would count another scope's rows.
 * Every relation the shorthand covers is listed, so the counts a caller gets
 * back are the same ones, only scoped.
 */
function expandCountShorthand(ctx: RewriteContext, model: string): unknown {
  const listRelations = (
    ctx.runtimeDataModel.models[model]?.fields ?? []
  ).filter(
    (field) => isRelationField(field) && isListRelationField(ctx, model, field),
  )

  const scopesAnything = listRelations.some((field) =>
    ctx.scopes.has(field.type),
  )

  if (!scopesAnything) {
    return true
  }

  const select: UnknownRecord = {}

  for (const field of listRelations) {
    select[field.name] = walkRelationIncludeValue(ctx, model, field, true)
  }

  return { select }
}

function walkCountSelect(
  ctx: RewriteContext,
  model: string,
  value: unknown,
): unknown {
  if (value === true) {
    return expandCountShorthand(ctx, model)
  }

  if (!isPlainObject(value)) {
    return value
  }

  const next: UnknownRecord = { ...value }

  if (isPlainObject(next.select)) {
    const select: UnknownRecord = { ...next.select }
    for (const [key, fieldValue] of Object.entries(select)) {
      const field = findField(ctx.runtimeDataModel, model, key)
      if (isRelationField(field)) {
        select[key] = walkRelationIncludeValue(ctx, model, field, fieldValue)
      }
    }
    next.select = select
  }

  return next
}

/**
 * Walks an `include` or `select` object, scoping any list relation to a
 * scoped model it reaches, at any depth, from any model — including an unscoped
 * one, which is never itself restricted but whose relations are.
 */
function walkIncludeOrSelect(
  ctx: RewriteContext,
  model: string,
  node: unknown,
): unknown {
  if (!isPlainObject(node)) {
    return node
  }

  const next: UnknownRecord = { ...node }

  for (const [key, value] of Object.entries(next)) {
    if (key === '_count') {
      next._count = walkCountSelect(ctx, model, value)
      continue
    }

    const field = findField(ctx.runtimeDataModel, model, key)
    if (!isRelationField(field)) {
      // A scalar field selection, or a key this model doesn't have; leave
      // it untouched rather than guess.
      continue
    }

    next[key] = walkRelationIncludeValue(ctx, model, field, value)
  }

  return next
}

const UNIQUE_WHERE_OPERATIONS = new Set([
  'findUnique',
  'findUniqueOrThrow',
  'update',
  'delete',
  'upsert',
])

const FILTER_WHERE_OPERATIONS = new Set([
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'count',
  'aggregate',
  'groupBy',
  'updateMany',
  'updateManyAndReturn',
  'deleteMany',
])

/**
 * Every model operation this extension supports. Operations outside this set
 * (MongoDB's `findRaw`/`aggregateRaw`, and any operation Prisma adds later)
 * are rejected rather than passed through un-scoped, since the extension has
 * no way to know whether they honor the `where` clause it injects.
 */
const SUPPORTED_OPERATIONS = new Set([
  ...UNIQUE_WHERE_OPERATIONS,
  ...FILTER_WHERE_OPERATIONS,
  'create',
  'createMany',
  'createManyAndReturn',
])

/**
 * Rewrites the arguments for one Prisma operation on `model`, per the
 * behavior table: top-level `where`/`data` injection when `model` is
 * scoped, plus nested-write and `include`/`select` scoping that runs
 * regardless, since an unscoped model can reach a scoped relation.
 */
function rewriteOperationArgs(
  ctx: RewriteContext,
  model: string,
  operation: string,
  argsIn: unknown,
): UnknownRecord {
  if (!SUPPORTED_OPERATIONS.has(operation)) {
    const { noun, unscopedMethod } = ctx.wording
    throw ctx.wording.createError(
      `Operation '${operation}' is not supported on a client that is scoped ` +
        `to one ${noun}. Use db.${unscopedMethod}() for operations that ` +
        'intentionally bypass scoping.',
    )
  }

  const args: UnknownRecord = isPlainObject(argsIn) ? { ...argsIn } : {}

  if (ctx.scopes.has(model)) {
    if (UNIQUE_WHERE_OPERATIONS.has(operation)) {
      args.where = injectWhereRow(ctx, model, args.where ?? {})
    } else if (FILTER_WHERE_OPERATIONS.has(operation)) {
      args.where = mergeWhereWithScope(ctx, model, args.where)
    }
  }

  if ('data' in args) {
    if (operation === 'createMany' || operation === 'createManyAndReturn') {
      args.data = injectCreateRow(ctx, model, args.data, { shallow: true })
    } else if (operation === 'create') {
      args.data = injectCreateRow(ctx, model, args.data)
    } else if (
      operation === 'update' ||
      operation === 'updateMany' ||
      operation === 'updateManyAndReturn'
    ) {
      args.data = validateAndRecurseUpdateData(ctx, model, args.data)
    }
  }

  if (operation === 'upsert') {
    if ('create' in args) {
      args.create = injectCreateRow(ctx, model, args.create)
    }
    if ('update' in args) {
      args.update = validateAndRecurseUpdateData(ctx, model, args.update)
    }
  }

  if ('include' in args) {
    args.include = walkIncludeOrSelect(ctx, model, args.include)
  }
  if ('select' in args) {
    args.select = walkIncludeOrSelect(ctx, model, args.select)
  }

  return args
}

/**
 * A client that the methods for changing the scope can be called on. Prisma's interactive
 * transaction client has no `$extends`, so a client built for it couldn't
 * stay on the transaction's connection; leaving `$extends` out of its type
 * makes calling them on a `tx` a type error, and `assertNotTransaction` refuses
 * it at runtime.
 */
export type ExtendableClient = { $extends: unknown }

/**
 * The client methods a scoped client blocks (see `blockRawSql`) and
 * an unscoped one allows.
 */
export type RawSqlMethod =
  | '$queryRaw'
  | '$queryRawTyped'
  | '$queryRawUnsafe'
  | '$executeRaw'
  | '$executeRawUnsafe'

/**
 * Raw SQL typed the way the un-extended client types it, instead of as
 * always throwing.
 */
type AllowedRawSql<TClient> = Pick<
  TClient,
  Extract<keyof TClient, RawSqlMethod>
>

/**
 * The `tx` and the options of `TDb`'s interactive `$transaction`, read from
 * Prisma's own signature. A conditional type matches the last overload, which
 * for Prisma is the interactive one (the batch form comes first).
 */
type InteractiveTransaction<TDb> = TDb extends {
  $transaction: (
    fn: (tx: infer Tx) => Promise<unknown>,
    options?: infer Options,
  ) => Promise<unknown>
}
  ? { tx: Tx; options: Options }
  : never

/**
 * The `$transaction` of an unscoped client: its callback's `tx` is `db`'s own transaction client with raw SQL allowed, like the client it was started
 * on (at runtime it's built from that unscoped client). `db`'s own overloads
 * follow it, unchanged: the batch form, and the callback form for a callback
 * that names `db`'s `tx` type. Keeping them also lets TypeScript call
 * `$transaction` on a union of `db` and the unscoped client, using the
 * signatures the two have in common.
 */
type UnscopedTransaction<TDb, TClient> = (<R>(
  fn: (
    tx: Omit<InteractiveTransaction<TDb>['tx'], RawSqlMethod> &
      AllowedRawSql<TClient>,
  ) => Promise<R>,
  options?: InteractiveTransaction<TDb>['options'],
) => Promise<R>) &
  (TDb extends { $transaction: infer T } ? T : never)

/**
 * The members of an unscoped client that are typed differently from `db`'s:
 * raw SQL is allowed, on the client and on its interactive transactions' `tx`.
 */
export type UnscopedMembers<TDb, TClient> = AllowedRawSql<TClient> & {
  $transaction: UnscopedTransaction<TDb, TClient>
}

export interface ScopingOptions {
  wording: ScopeWording
  schema: Schema
  /** The scoped models, by their name in the schema (`Project`). */
  scopes: Map<string, ModelScope>
  /**
   * Whether queries can use relations between a scoped model and one that
   * isn't scoped in ways that Prisma can't filter: reading a single related
   * row, like `user.include.profile`, and the writes that
   * `checkReplacedRows` describes. Those can reach another scope's rows.
   */
  allowUncheckedRelations: boolean
}

/**
 * Returns the parts of a Prisma Client extension that scope its queries. The
 * package that uses it calls `$extends` and adds its own methods, so their names
 * and types are its own.
 */
export function createScoping(client: unknown, options: ScopingOptions) {
  const { schema, wording, scopes, allowUncheckedRelations } = options
  const { runtimeDataModel, listFieldsByModel, foreignKeysByModel } = schema
  const config = {
    wording,
    scopes,
    allowUncheckedRelations,
    runtimeDataModel,
    listFieldsByModel,
    foreignKeysByModel,
  }

  function blockRawSql(): never {
    throw wording.createError(
      `Raw SQL is not allowed on a client that is scoped to one ` +
        `${wording.noun}. Use db.${wording.unscopedMethod}() for raw queries ` +
        'that intentionally bypass scoping.',
    )
  }

  const blockedRawSql = {
    $queryRaw: blockRawSql,
    $queryRawTyped: blockRawSql,
    $queryRawUnsafe: blockRawSql,
    $executeRaw: blockRawSql,
    $executeRawUnsafe: blockRawSql,
  }

  return {
    /** For the `client` part of a scoped client's extension. */
    blockedRawSql,

    /** The `query` part of a scoped client's extension. */
    buildQueryExtension(getScopeId: () => string | undefined) {
      return {
        $allModels: {
          // Prisma's extension callback args are opaque (`JsArgs`, a union over
          // every model's every operation's args type); this extension's whole
          // job is to handle them generically via the runtime data model, so
          // they're read as `unknown` and rebuilt as plain objects rather than
          // cast to a specific args type. `__internalParams` is how Prisma
          // tells a query extension which transaction the operation runs in.
          async $allOperations({
            model,
            operation,
            args,
            query,
            __internalParams,
          }: any) {
            const ctx: RewriteContext = {
              ...config,
              getScopeId,
              rowReferences: [],
            }
            const rewritten = rewriteOperationArgs(ctx, model, operation, args)
            await verifyRowReferences(
              ctx,
              client,
              __internalParams?.transaction,
            )
            const result = await query(rewritten)

            // Prisma can run an `upsert` as one `INSERT ... ON CONFLICT`. That
            // writes nothing when the row it conflicts with isn't in the scope
            if (operation === 'upsert' && result === null) {
              throw wording.createError(
                `Cannot upsert this "${model}". There already is one with the ` +
                  `same unique value, and it has to ${wording.belong}.`,
              )
            }

            return result
          },
        },
        ...blockedRawSql,
      }
    },

    /**
     * Refuses to change the scope of a transaction client. `caller` is what the
     * method was called on.
     */
    assertNotTransaction(caller: unknown) {
      const isTransactionClient =
        typeof caller === 'object' && caller !== null && !('$extends' in caller)

      if (isTransactionClient) {
        const { scopedMethod, scopedArgument, unscopedMethod } = wording
        throw wording.createError(
          `${scopedMethod}() and ${unscopedMethod}() can't be called on a ` +
            'transaction client: the client they return would run its queries ' +
            'outside the transaction. Start the transaction on the client you ' +
            `need instead, e.g. db.${scopedMethod}(${scopedArgument})` +
            '.$transaction(async (tx) => ...).',
        )
      }
    },
  }
}

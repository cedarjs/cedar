// This file should only be asynchronously imported by the CLI (typically by
// being statically imported by a *Handler.js file that is in turn
// asynchronously imported by the CLI.)
//
// Importing this file has side effects that can't be run until after we've set
// CWD, plus importing this file statically also makes the CLI startup time
// much slower

import { paramCase } from 'change-case'
import pascalcase from 'pascalcase'

import { pluralize, isPlural, isSingular } from '@cedarjs/utils/cedarPluralize'

interface ModelField {
  name: string
  relationName?: string
  type: string
}

interface Model {
  fields: readonly ModelField[]
}

/**
 * Creates a route path, either returning the existing path if passed, or
 * creating one based on the name. If the passed path is just a route parameter
 * a new path based on the name is created, with the parameter appended to it
 */
export const pathName = (path: string | undefined, name: string) => {
  let routePath = path

  if (path && path.startsWith('{') && path.endsWith('}')) {
    routePath = `/${paramCase(name)}/${path}`
  }

  if (!routePath) {
    routePath = `/${paramCase(name)}`
  }

  return routePath
}

export function removeGeneratorName(
  name: string,
  generatorName: string,
): string {
  // page -> Page
  const pascalComponentName = pascalcase(generatorName)

  // Replace 'Page' at the end of `name` with ''
  const coercedName = name.replace(new RegExp(pascalComponentName + '$'), '')

  return coercedName
}

export const validateName = (name: string) => {
  if (name.match(/^\W/)) {
    throw new Error(
      'The <name> argument must start with a letter, number or underscore.',
    )
  }
}

/**
 * Names of the fields that Cedar's dbAuth setup adds to the user model for
 * authentication. They should never be exposed through the GraphQL API, so
 * the SDL, service and scaffold generators skip them when generating GraphQL
 * types and inputs, forms, cells and test inputs. (Database scenarios keep
 * them, since creating rows requires the ones that are non-optional.)
 */
export const SENSITIVE_FIELDS = [
  'hashedPassword',
  'salt',
  'resetToken',
  'resetTokenExpiresAt',
  'passkeyChallenge',
  'passkeyUserHandle',
  'webAuthnChallenge',
  'webAuthnUserHandle',
]

/**
 * The models that dbAuth uses internally. The generators skip relations to
 * them, so that generating the SDL for the user model doesn't let everyone with
 * access to it see where users are logged in, or what they log in with. SDL
 * that's generated for one of these models is for admins (see `isAuthModel`).
 */
const INTERNAL_AUTH_MODELS = [
  'UserSession',
  'UserCredential',
  'OAuth',
  'EmailLink',
]

interface NamedField {
  name: string
  type: string
  kind?: string
}

interface CreatableField extends NamedField {
  isRequired: boolean
  hasDefaultValue?: boolean
}

const isInternalAuthRelation = (field: NamedField) => {
  // An app can have an enum with the same name
  return field.kind !== 'enum' && INTERNAL_AUTH_MODELS.includes(field.type)
}

/**
 * Given all fields of a model, returns the names of the ones the generators
 * should exclude from generated SDL, forms, cells and test inputs (see
 * `SENSITIVE_FIELDS` and `INTERNAL_AUTH_MODELS`).
 *
 * `salt` is a generic enough word that it can be totally benign on its own
 * (think `Recipe.salt`), so it's only treated as sensitive when the model has
 * at least one other sensitive field
 */
export const redactedModelFields = (fields: readonly NamedField[]) => {
  const redacted = fields
    .filter((field) => {
      return (
        SENSITIVE_FIELDS.includes(field.name) || isInternalAuthRelation(field)
      )
    })
    .map((field) => field.name)

  if (redacted.length === 1 && redacted[0] === 'salt') {
    return []
  }

  return redacted
}

/**
 * Whether dbAuth uses the model to log users in. It's either the user model,
 * which is the one with fields that dbAuth uses, or one of the models that
 * dbAuth uses internally. Whoever can change their records can take over other
 * users' accounts, so generated queries and mutations for them are for admins.
 */
export const isAuthModel = (model: {
  name: string
  fields: readonly NamedField[]
}) => {
  return (
    INTERNAL_AUTH_MODELS.includes(model.name) ||
    redactedModelFields(model.fields).length > 0
  )
}

/**
 * Returns the names of the fields that a new record has to have, but that the
 * generated create input doesn't have, because they may contain sensitive data.
 * If there are any, creating a record through GraphQL always fails, so the
 * generators leave out everything that does.
 */
export const requiredRedactedFields = (fields: readonly CreatableField[]) => {
  const redactedFields = redactedModelFields(fields)

  return fields
    .filter((field) => {
      return (
        redactedFields.includes(field.name) &&
        field.kind !== 'object' &&
        field.isRequired &&
        !field.hasDefaultValue
      )
    })
    .map((field) => field.name)
}

/**
 * Fields the SDL generator leaves out of the create and update input types,
 * because the database sets them
 */
export const DEFAULT_IGNORE_FIELDS_FOR_INPUT = ['createdAt', 'updatedAt']

/**
 * Returns the fields in the generated `Update<Model>Input` type that are
 * nullable in GraphQL but required in the Prisma model.
 *
 * GraphQL can't express "optional, but not null", so every field in the update
 * input is nullable. Prisma doesn't accept `null` for required fields, so the
 * generated `update<Model>` service turns `null` into `undefined` for these
 * fields, which Prisma treats as "leave unchanged".
 */
export const requiredFieldsInUpdateInput = (model: InputModel) => {
  return inputFields(model)
    .filter((field) => {
      // Lists and ids are always non-nullable in the generated input types
      return field.isRequired && !field.isList && !field.isId
    })
    .map((field) => field.name)
}

/**
 * Returns the nullable Json fields in the generated create and update input
 * types.
 *
 * Prisma doesn't accept `null` for Json fields. The generated services pass
 * `Prisma.DbNull` instead, which sets the column to NULL.
 */
export const nullableJsonFieldsInInput = (model: InputModel) => {
  return inputFields(model)
    .filter((field) => {
      return field.type === 'Json' && !field.isRequired && !field.isList
    })
    .map((field) => field.name)
}

interface InputModel {
  fields: readonly {
    name: string
    type: string
    kind: string
    isRequired: boolean
    isList: boolean
    isId: boolean
  }[]
}

/**
 * The model fields that the SDL generator can include in the create and
 * update input types
 */
const inputFields = (model: InputModel) => {
  const redactedFields = redactedModelFields(model.fields)

  return model.fields.filter((field) => {
    return (
      field.kind !== 'object' &&
      !DEFAULT_IGNORE_FIELDS_FOR_INPUT.includes(field.name) &&
      !redactedFields.includes(field.name)
    )
  })
}

// Returns all relations to other models, except the ones to internal auth models
export const relationsForModel = (model: Model | undefined) => {
  return model?.fields
    .filter((f: ModelField) => f.relationName && !isInternalAuthRelation(f))
    .map((field: ModelField) => {
      return field.name
    })
}

/**
 * Returns the optional to-one relations of a model.
 *
 * The generated relation resolvers return `null` for these when the parent
 * record doesn't exist, for example when a relation is selected from a
 * `delete<Model>` mutation. Every other relation is non-nullable in the
 * generated SDL, so its resolver throws instead.
 */
export const nullableRelationsForModel = (model: InputModel) => {
  return model.fields
    .filter((f) => f.kind === 'object' && !f.isList && !f.isRequired)
    .map((f) => f.name)
}

// Returns only relations that are of datatype Int
export const intForeignKeysForModel = (model: Model) => {
  return model.fields
    .filter((f: ModelField) => f.name.match(/Id$/) && f.type === 'Int')
    .map((f: ModelField) => f.name)
}

/**
 * Adds "List" to the end of words we can't pluralize
 */
export const forcePluralizeWord = (word: string) => {
  // If word is both plural and singular (like equipment), then append "List"
  if (isPlural(word) && isSingular(word)) {
    return pascalcase(`${word}_list`)
  }

  return pluralize(word)
}

const routeParamToTsType: Record<string, string> = {
  Int: 'number',
  Float: 'number',
  Boolean: 'boolean',
  String: 'string',
}

export const mapRouteParamTypeToTsType = (
  paramType: keyof typeof routeParamToTsType,
) => {
  return routeParamToTsType[paramType] || 'unknown'
}

const prismaScalarToTsType: Record<string, string> = {
  String: 'string',
  Boolean: 'boolean',
  Int: 'number',
  // The routes to scaffolded pages have no param type for BigInt ids, so the
  // pages get them as strings
  BigInt: 'string',
  Float: 'number',
  Decimal: 'number',
  DateTime: 'string',
  Bytes: 'string',
}

export const mapPrismaScalarToPagePropTsType = (
  scalarType: keyof typeof prismaScalarToTsType,
) => {
  return prismaScalarToTsType[scalarType] || 'unknown'
}

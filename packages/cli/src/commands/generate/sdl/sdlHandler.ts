import path from 'node:path'

import type * as DMMF from '@prisma/dmmf'
import ansis from 'ansis'
import boxen from 'boxen'
import camelcase from 'camelcase'
import { Listr } from 'listr2'

import { colors as c } from '@cedarjs/cli-helpers/colors'
import { formatCedarCommand } from '@cedarjs/cli-helpers/packageManager/display'
import { recordTelemetryAttributes } from '@cedarjs/cli-helpers/telemetry'
import { generate as generateTypes } from '@cedarjs/internal/dist/generate/generate'
import { getConfig, getPaths } from '@cedarjs/project-config'
import { errorTelemetry } from '@cedarjs/telemetry'
import { pluralize } from '@cedarjs/utils/cedarPluralize'

import {
  ADMIN_ROLE,
  belongsToOrganization,
  withAuthDirective,
} from '../../../lib/authDirective.js'
import { prettify, transformTSToJS } from '../../../lib/index.js'
import {
  prepareForRollback,
  addFunctionToRollback,
} from '../../../lib/rollback.js'
import {
  getSchema,
  getEnum,
  verifyModelName,
} from '../../../lib/schemaHelpers.js'
import {
  DEFAULT_IGNORE_FIELDS_FOR_INPUT,
  isAuthModel,
  nullableRelationsForModel,
  redactedModelFields,
  relationsForModel,
  requiredRedactedFields,
} from '../helpers.js'
import { files as serviceFiles, getIdName } from '../service/serviceHandler.js'
import { templateForFile } from '../yargsHandlerHelpers.js'

import {
  addStubHeader,
  missingRelatedModels,
  writeFilesWithStubsTask,
} from './stubFiles.js'

const missingIdConsoleMessage = () => {
  const line1 =
    ansis.bold.yellow('WARNING') +
    ': Cannot generate CRUD SDL without an `@id` database column.'
  const line2 = 'If you are trying to generate for a many-to-many join table '
  const line3 = "you'll need to update your schema definition to include"
  const line4 = 'an `@id` column. Read more here: '
  const line5 = ansis.underline.blue(
    'https://cedarjs.com/docs/schema-relations',
  )

  console.error(
    boxen(line1 + '\n\n' + line2 + '\n' + line3 + '\n' + line4 + '\n' + line5, {
      padding: 1,
      margin: { top: 1, bottom: 3, right: 1, left: 2 },
      borderStyle: 'single',
    }),
  )
}

const addFieldGraphQLComment = (
  field: { documentation?: string; name: string },
  str: string,
): string => {
  const description = field.documentation || `Description for ${field.name}.`

  return `
  "${description}"
  ${str}`
}

interface ModelSchemaField {
  isId: boolean
  name: string
  type: string
  documentation?: string
  kind: string
  isList: boolean
  isRequired: boolean
  isUnique?: boolean
  hasDefaultValue?: boolean
  default?: unknown
}

interface ModelSchema {
  name: string
  fields: readonly ModelSchemaField[]
  primaryKey?: { fields: readonly string[] } | null
  uniqueIndexes?: readonly { name: string | null; fields: readonly string[] }[]
  documentation?: string
}

export const modelFieldToSDL = ({
  field,
  required = true,
  docs = false,
}: {
  field: {
    name: string
    type: string
    kind: string
    isList: boolean
    isRequired: boolean
    isId: boolean
    documentation?: string
  }
  required?: boolean
  docs?: boolean
}): string => {
  const prismaTypeToGraphqlType: Record<string, string> = {
    Json: 'JSON',
    Decimal: 'Float',
    Bytes: 'Byte',
  }

  const gqlType = prismaTypeToGraphqlType[field.type] || field.type
  // Prisma scalar and enum lists never contain null, so their items are
  // non-nullable. Strict mode needs this for the generated inputs to match
  // Prisma's input types
  const listItemType = field.kind === 'object' ? gqlType : `${gqlType}!`
  const type = field.isList ? `[${listItemType}]` : gqlType
  // lists and id fields are always required (lists can be empty, that's fine)
  const isRequired =
    (field.isRequired && required) || field.isList || field.isId
  const fieldContent = `${field.name}: ${type}${isRequired ? '!' : ''}`

  if (docs) {
    return addFieldGraphQLComment(field, fieldContent)
  } else {
    return fieldContent
  }
}

const modelRedactedFields = (model: ModelSchema) => {
  return redactedModelFields(model.fields)
}

const querySDL = (model: ModelSchema, docs = false) => {
  const redactedFields = modelRedactedFields(model)

  return model.fields
    .filter((field) => !redactedFields.includes(field.name))
    .map((field) => modelFieldToSDL({ field, docs }))
}

const inputSDL = (model: ModelSchema, required: boolean, docs = false) => {
  const ignoredFields = [
    ...DEFAULT_IGNORE_FIELDS_FOR_INPUT,
    ...modelRedactedFields(model),
  ]
  const idField = model.fields.find((field) => field.isId)

  // Only ignore the id field if it has a default value
  if (idField?.default !== undefined) {
    ignoredFields.push(idField.name)
  }

  return model.fields
    .filter((field) => {
      return !ignoredFields.includes(field.name) && field.kind !== 'object'
    })
    .map((field) => modelFieldToSDL({ field, required, docs }))
}

function idInputSDL(idType: IdType, docs: boolean) {
  if (!Array.isArray(idType)) {
    return []
  }

  return idType.map((field) => modelFieldToSDL({ field, required: true, docs }))
}

// creates the CreateInput type (all fields are required)
const createInputSDL = (model: ModelSchema, docs = false) => {
  return inputSDL(model, true, docs)
}

// creates the UpdateInput type (not all fields are required)
const updateInputSDL = (model: ModelSchema, docs = false) => {
  return inputSDL(model, false, docs)
}

type IdType = string | readonly ModelSchemaField[] | undefined

function idType(model: ModelSchema | undefined, crud?: boolean): IdType {
  if (!crud || !model) {
    return undefined
  }

  // When using a composite primary key, we need to return an array of fields
  if (model.primaryKey?.fields.length) {
    const { fields: fieldNames } = model.primaryKey
    return fieldNames
      .map((name) => model.fields.find((f) => f.name === name))
      .filter((f): f is ModelSchemaField => f !== undefined)
  }

  const idField = model.fields.find((field) => field.isId)

  if (!idField) {
    missingIdConsoleMessage()
    throw new Error('Failed: Could not generate SDL')
  }

  return idField.type
}

const idName = (model: ModelSchema, crud?: boolean): string | undefined => {
  if (!crud) {
    return undefined
  }

  const idField = model.fields.find((field) => field.isId)
  if (!idField) {
    missingIdConsoleMessage()
    throw new Error('Failed: Could not generate SDL')
  }
  return idField.name
}

// Get enum definition and fields from user-defined types
const enumsForModel = async (model: ModelSchema) => {
  const enums = await Promise.all(
    model.fields
      .filter((field) => field.kind === 'enum')
      .map((field) => getEnum(field.type)),
  )

  return enums.reduce((acc: DMMF.DatamodelEnum[], curr) => acc.concat(curr), [])
}

const sdlFromSchemaModel = async (
  name: string,
  crud: boolean,
  docs = false,
) => {
  const schemaResult = await getSchema(name)

  if (!schemaResult || !('fields' in schemaResult)) {
    throw new Error(
      `No schema definition found for \`${name}\` in schema.prisma file`,
    )
  }

  const model = schemaResult

  const enums = await enumsForModel(model)

  const modelName = model.name
  const modelDescription =
    model.documentation || `Representation of ${modelName}.`

  const idTypeRes = idType(model, crud)

  return {
    modelName,
    modelDescription,
    query: querySDL(model, docs).join('\n    '),
    createInput: createInputSDL(model, docs).join('\n    '),
    updateInput: updateInputSDL(model, docs).join('\n    '),
    idInput: idInputSDL(idTypeRes, docs).join('\n    '),
    idType: idType(model, crud),
    idName: idName(model, crud),
    relations: relationsForModel(model),
    enums,
    canCreate: requiredRedactedFields(model.fields).length === 0,
    belongsToOrg: belongsToOrganization(model),
    adminOnly: isAuthModel(model),
  }
}

/**
 * Returns the SDL and service files to generate for the given model.
 */
export const files = async ({
  name,
  crud = true,
  docs = false,
  tests,
  typescript,
}: {
  name: string
  crud?: boolean
  docs?: boolean
  tests?: boolean
  typescript?: boolean
}) => {
  const extension = typescript ? 'ts' : 'js'
  const sdlData = await sdlFromSchemaModel(name, crud, docs)

  const [outputPath, content] = await templateForFile({
    name,
    side: 'api',
    sidePathSection: 'graphql',
    generator: 'sdl',
    templatePath: 'sdl.ts.template',
    templateVars: { docs, name, crud, ...sdlData },
    outputPath: `${camelcase(pluralize(name))}.sdl.${extension}`,
  })

  // The other directives are longer, so lines may have to be wrapped
  const sdl = await prettify(
    'sdl.ts.template',
    withAuthDirective(content, {
      belongsToOrg: sdlData.belongsToOrg,
      adminOnly: sdlData.adminOnly,
    }),
  )
  const template = typescript ? sdl : await transformTSToJS(outputPath, sdl)

  return {
    [outputPath]: template,
    ...(await serviceFiles({
      name,
      crud,
      tests,
      relations: sdlData.relations,
      typescript,
    })),
  }
}

interface RecordKey {
  fields: readonly string[]
  /** The name of the key in a Prisma `where`, if it has more than one field */
  whereArg?: string
}

/**
 * Returns the fields that identify a single record of a model. That's the id,
 * unless the model doesn't have one, or it may contain sensitive data
 */
const recordKey = async (model: ModelSchema) => {
  const idName = await getIdName(model.name)
  const redactedFields = modelRedactedFields(model)
  const keys: RecordKey[] = [
    typeof idName === 'object' ? idName : { fields: idName ? [idName] : [] },
    ...model.fields
      .filter((field) => field.isUnique)
      .map((field) => ({ fields: [field.name] })),
    ...(model.uniqueIndexes ?? []).map(({ name, fields }) => {
      return { fields, whereArg: name || fields.join('_') }
    }),
  ]
  const key = keys.find(({ fields }) => {
    const keyFields = model.fields.filter(({ name }) => fields.includes(name))

    return (
      keyFields.length > 0 &&
      keyFields.every((field) => {
        return field.isRequired && !redactedFields.includes(field.name)
      })
    )
  })

  if (!key) {
    throw new Error(
      `Could not generate SDL for the related model \`${model.name}\`, because ` +
        'all fields that identify a record may contain sensitive data. Add ' +
        `an SDL file for ${model.name} first.`,
    )
  }

  return key
}

/**
 * Returns the stub SDL and service files for a model. Only the fields that
 * identify a record are in the GraphQL type. The other fields are written as
 * comments, so that generating SDL for one model doesn't expose data from the
 * models it's related to. The service has resolvers for all relations, so that
 * uncommenting a relation in the SDL is enough to use it.
 */
const stubModelFiles = async (
  name: string,
  { docs, typescript }: { docs: boolean; typescript?: boolean },
) => {
  const model = await getSchema(name)

  if (!model || !('fields' in model)) {
    throw new Error(
      `No schema definition found for \`${name}\` in schema.prisma file`,
    )
  }

  const key = await recordKey(model)
  const redactedFields = modelRedactedFields(model)
  const fieldsSDL = (fields: readonly ModelSchemaField[]) => {
    return fields.map((field) => modelFieldToSDL({ field, docs }).trim())
  }
  const commentedFields = fieldsSDL(
    model.fields.filter((field) => {
      return (
        !key.fields.includes(field.name) && !redactedFields.includes(field.name)
      )
    }),
  )
    // A field that has a description takes up two lines
    .flatMap((field) => field.split('\n'))
    .map((line) => `# ${line.trim()}`)

  const templateArgs = { name, side: 'api', generator: 'sdl' } as const
  const componentName = camelcase(pluralize(name))
  const relations = relationsForModel(model) ?? []

  const generatedFiles = [
    await templateForFile({
      ...templateArgs,
      sidePathSection: 'graphql',
      templatePath: 'relatedModel.sdl.ts.template',
      templateVars: {
        docs,
        modelDescription:
          model.documentation || `Representation of ${model.name}.`,
        keyFields: fieldsSDL(
          model.fields.filter((field) => key.fields.includes(field.name)),
        ).join('\n    '),
        commentedFields: commentedFields.join('\n    '),
        enums: await enumsForModel(model),
      },
      outputPath: `${componentName}.sdl.ts`,
    }),
  ]

  if (relations.length > 0) {
    const where = key.fields.map((field) => `${field}: root.${field}`)

    generatedFiles.push(
      await templateForFile({
        ...templateArgs,
        sidePathSection: 'services',
        templatePath: 'relatedModel.service.ts.template',
        templateVars: {
          relations,
          nullableRelations: nullableRelationsForModel(model),
          where: key.whereArg
            ? `${key.whereArg}: { ${where.join(', ')} }`
            : where.join(', '),
        },
        outputPath: path.join(componentName, `${componentName}.ts`),
      }),
    )
  }

  if (typescript) {
    return generatedFiles
  }

  return Promise.all(
    generatedFiles.map(async ([outputPath, content]) => [
      outputPath.replace(/\.ts$/, '.js'),
      await transformTSToJS(outputPath, content),
    ]),
  )
}

/**
 * Returns stub SDL and service files for each model in `models`, since GraphQL
 * type generation fails when a generated SDL references a type that isn't
 * defined anywhere (see `stubModelFiles`). Each stub is tagged with a header
 * explaining why it exists and how to replace it (see `addStubHeader`).
 */
export const stubFiles = async (
  models: string[],
  generatedFor: string,
  { docs = false, typescript }: { docs?: boolean; typescript?: boolean },
) => {
  const generatedFiles: Record<string, string> = {}

  for (const stubModel of models) {
    const modelFiles = await stubModelFiles(stubModel, { docs, typescript })

    for (const [stubPath, stubContent] of modelFiles) {
      generatedFiles[stubPath] = addStubHeader({
        content: stubContent,
        stubModel,
        generatedFor,
      })
    }
  }

  return generatedFiles
}

/**
 * Returns `Model.fieldName` strings for every field on the given models that
 * the generator excludes from the GraphQL schema because it may contain
 * sensitive data (see `SENSITIVE_FIELDS`)
 */
export const redactedSensitiveFields = async (modelNames: string[]) => {
  const redacted: string[] = []

  for (const modelName of modelNames) {
    const model = await getSchema(modelName)

    if (!model || !('fields' in model)) {
      continue
    }

    for (const fieldName of modelRedactedFields(model)) {
      redacted.push(`${model.name}.${fieldName}`)
    }
  }

  return redacted
}

/**
 * Prints a warning naming the fields that were excluded from the generated
 * SDL because they may contain sensitive data
 */
export const printRedactedFieldsNote = (redactedFields: string[]) => {
  if (redactedFields.length === 0) {
    return
  }

  console.log()
  console.log(
    c.warning(
      'The following fields were excluded from the generated SDL because ' +
        `they may contain sensitive data: ${redactedFields.join(', ')}`,
    ),
  )
  console.log(
    c.warning(
      'If you want to expose any of them through your GraphQL API you can ' +
        'add them to the SDL file manually.',
    ),
  )
}

/**
 * Prints what the SDL stubs that were generated for related models are for
 */
export const printStubsNote = (name: string, stubModels: string[]) => {
  if (stubModels.length === 0) {
    return
  }

  console.log()
  console.log(
    c.info(
      `${name} is related to models that don't have SDL files of ` +
        `their own yet: ${stubModels.join(', ')}`,
    ),
  )
  console.log(
    c.info(
      'SDL stubs were generated for them, where most fields are commented ' +
        'out. Uncomment the ones you want to use.',
    ),
  )
}

/**
 * Prints who can use the generated queries and mutations, if the model is one
 * that dbAuth uses to log users in
 */
export const printAuthModelNote = async (name: string, crud: boolean) => {
  const model = await getSchema(name)

  if (!model || !('fields' in model) || !isAuthModel(model)) {
    return
  }

  const graphqlDir = path.relative(getPaths().base, getPaths().api.graphql)
  const missingFields = requiredRedactedFields(model.fields)

  console.log()
  console.log(
    c.warning(
      `Only users with the role ${ADMIN_ROLE} can use the ` +
        `${crud ? 'queries and mutations' : 'queries'} for ${name}, because ` +
        'your app uses it to log users in. If your admins have another role, ' +
        `change \`roles\` in ${graphqlDir}.`,
    ),
  )

  if (crud && missingFields.length > 0) {
    console.log(
      c.warning(
        `There is no \`create${name}\` mutation, because it can't set these ` +
          `required fields: ${missingFields.join(', ')}`,
      ),
    )
  }

  // Only the user model has fields that other users may want to see
  if (modelRedactedFields(model).length > 0) {
    console.log(
      c.warning(
        `The fields of ${name} can still be read through other models, like ` +
          'the author of a post. Put what other users may see in a separate ' +
          'model instead: ' +
          'https://cedarjs.com/docs/auth/dbauth#what-other-users-can-see',
      ),
    )
  }
}

// TODO: Add --dry-run command
export const handler = async ({
  model,
  crud,
  force,
  tests,
  typescript,
  docs,
  rollback,
}: {
  model: string
  crud: boolean
  force: boolean
  tests?: boolean
  typescript?: boolean
  docs: boolean
  rollback: boolean
}) => {
  if (tests === undefined) {
    tests = getConfig().generate.tests
  }

  recordTelemetryAttributes({
    command: 'generate sdl',
    crud,
    force,
    tests,
    typescript,
    docs,
    rollback,
  })

  try {
    const { name } = await verifyModelName({ name: model })
    const missingModels = await missingRelatedModels(name)
    const redactedFields = await redactedSensitiveFields([
      name,
      ...missingModels,
    ])

    const tasks = new Listr(
      [
        {
          title: 'Generating SDL files...',
          task: async () => {
            const f = {
              ...(await files({ name, tests, crud, typescript, docs })),
              ...(await stubFiles(missingModels, name, { typescript, docs })),
            }
            return writeFilesWithStubsTask(f, { overwriteExisting: force })
          },
        },
        {
          title: `Generating types ...`,
          task: async () => {
            const { errors } = await generateTypes()

            for (const { message, error } of errors) {
              console.error(message)
              console.log()
              console.error(error)
              console.log()
            }

            addFunctionToRollback(generateTypes, true)
          },
        },
      ].filter(Boolean),
      {
        rendererOptions: { collapseSubtasks: false },
        exitOnError: true,
        silentRendererCondition: process.env.NODE_ENV === 'test',
      },
    )

    if (rollback && !force) {
      prepareForRollback(tasks)
    }
    await tasks.run()

    printStubsNote(name, missingModels)

    if (missingModels.length > 0) {
      console.log(
        c.info('To generate full SDL and services for them instead, run'),
      )
      for (const stubModel of missingModels) {
        console.log(
          c.info(`  ${formatCedarCommand(['generate', 'sdl', stubModel])}`),
        )
      }
    }

    printRedactedFieldsNote(redactedFields)
    await printAuthModelNote(name, crud)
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

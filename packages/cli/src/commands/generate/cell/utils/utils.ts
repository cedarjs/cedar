import pascalcase from 'pascalcase'

import { listQueryTypeFieldsInProject } from '@cedarjs/internal/dist/gql'
import { getParsedScalars } from '@cedarjs/project-config'
import { singularize } from '@cedarjs/utils/cedarPluralize'

import { getSchema } from '../../../../lib/schemaHelpers.js'
import { redactedModelFields } from '../../helpers.js'

export const getCellOperationNames = async (): Promise<string[]> => {
  const { getProject } = await import('@cedarjs/structure')

  return getProject()
    .cells.map((x) => {
      return x.queryOperationName
    })
    .filter((name): name is string => Boolean(name))
}

export const uniqueOperationName = async (
  name: string,
  { index = 1, list = false }: { index?: number; list?: boolean },
): Promise<string> => {
  let operationName = pascalcase(
    index <= 1 ? `find_${name}_query` : `find_${name}_query_${index}`,
  )

  if (list) {
    operationName =
      index <= 1
        ? `${pascalcase(name)}Query`
        : `${pascalcase(name)}Query_${index}`
  }

  const cellOperationNames = await getCellOperationNames()
  if (!cellOperationNames.includes(operationName)) {
    return operationName
  }
  return uniqueOperationName(name, { index: index + 1 })
}

export const operationNameIsUnique = async (
  operationName: string,
): Promise<boolean> => {
  const cellOperationNames = await getCellOperationNames()
  return !cellOperationNames.includes(operationName)
}

interface PrismaField {
  isId: boolean
  type: string
  name: string
  kind: string
  isList: boolean
  enumValues?: readonly { name: string }[]
}

interface PrismaModel {
  name: string
  fields: readonly PrismaField[]
}

/**
 * Returns the model with the given name, or `undefined` if there isn't one.
 *
 * It's also `undefined` when the Prisma schema can't be read, so that the
 * destroy generator works without a Prisma schema.
 */
export const findModel = async (
  name: string,
): Promise<PrismaModel | undefined> => {
  try {
    const model = await getSchema(pascalcase(singularize(name)))

    return model && 'fields' in model ? model : undefined
  } catch {
    return undefined
  }
}

/**
 * Finds the model whose name is at the end of a Cell's name, like `Quest` for
 * `EditQuest` and `LatestQuests`. The longest model name wins.
 */
export const findTrailingModel = async (
  cellName: string,
): Promise<PrismaModel | undefined> => {
  const words = pascalcase(cellName).match(/[A-Z][^A-Z]*/g) ?? []

  for (let i = 1; i < words.length; i++) {
    const model = await findModel(words.slice(i).join(''))

    if (model) {
      return model
    }
  }

  return undefined
}

const getMockValue = (field: PrismaField): string | undefined => {
  if (field.kind === 'enum') {
    const enumValue = field.enumValues?.[0]?.name

    return enumValue && `'${enumValue}' as const`
  }

  switch (field.type) {
    case 'String':
      return field.name.toLowerCase().includes('email')
        ? "'foo@bar.com'"
        : "'String'"
    case 'Boolean':
      return 'true'
    case 'Int':
    case 'BigInt':
      return '1'
    case 'Float':
    case 'Decimal':
      return '1.5'
    case 'DateTime':
      return getParsedScalars().DateTime === 'Date'
        ? "new Date('2026-01-01T12:00:00.000Z')"
        : "'2026-01-01T12:00:00.000Z'"
    case 'Json':
      return "{ foo: 'bar' }"
    case 'Bytes':
      // The bytes 1, 2 and 3 as base64, which is what the web side gets
      return "'AQID'"
    default:
      return undefined
  }
}

/**
 * Returns the code for the fields of a model in a Cell's mock. The id is left
 * out, because the mock templates write it themselves. So are relations, and
 * the fields that aren't in the generated SDL.
 */
export const getMockFields = (model: PrismaModel | undefined): string => {
  if (!model) {
    return ''
  }

  const redactedFields = redactedModelFields(model.fields)

  return model.fields
    .filter((field) => !field.isId && !redactedFields.includes(field.name))
    .map((field) => {
      const value = getMockValue(field)

      if (!value) {
        return ''
      }

      return `${field.name}: ${field.isList ? `[${value}]` : value},\n`
    })
    .join('')
}

export const getIdType = (model: PrismaModel): string | undefined => {
  return model.fields.find((field) => field.isId)?.type
}

export const getIdName = (model: PrismaModel): string | undefined => {
  return model.fields.find((field) => field.isId)?.name
}

/**
 * This function checks the project for the field name supplied,
 * assuming the schema file has been generated in .cedar/schema.graphql
 * @example
 * checkProjectForQueryField('blogPost') => true/false
 * checkProjectForQueryField('cedar') => true
 *
 **/
export const checkProjectForQueryField = async (
  queryFieldName: string,
): Promise<boolean> => {
  const queryFields = await listQueryTypeFieldsInProject()

  return queryFields.includes(queryFieldName)
}

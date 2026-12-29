import { formatCedarCommand } from '@cedarjs/cli-helpers/packageManager/display'
import { generate as generateTypes } from '@cedarjs/internal/dist/generate/generate'
import { isPlural } from '@cedarjs/utils/cedarPluralize'

import { nameVariants, transformTSToJSMap } from '../../../lib/index.js'
import { isWordPluralizable } from '../../../lib/pluralHelpers.js'
import { addFunctionToRollback } from '../../../lib/rollback.js'
import { forcePluralizeWord, removeGeneratorName } from '../helpers.js'
import {
  createHandler,
  templateForComponentFile,
} from '../yargsHandlerHelpers.js'
import type { TypescriptHandlerArgv } from '../yargsHandlerHelpers.js'

import {
  checkProjectForQueryField,
  findModel,
  findTrailingModel,
  getIdName,
  getIdType,
  getMockFields,
  operationNameIsUnique,
  uniqueOperationName,
} from './utils/utils.js'

const COMPONENT_SUFFIX = 'Cell'
const CEDAR_WEB_PATH_NAME = 'components'

type CellArgv = TypescriptHandlerArgv & {
  list?: boolean
  query?: string
  beforeQuery?: boolean
  afterQuery?: boolean
  isEmpty?: boolean
  fragment?: string
}

/**
 * Works out which model a Cell shows, and which field on the `Query` type its
 * query should select.
 *
 * The model is the one with the same name as the Cell, or else the one whose
 * name the Cell's name ends with, like `Quest` for `EditQuest`. The query field
 * has the same name as the Cell, unless only the model has a query.
 */
const resolveCellQuery = async (name: string, list = false) => {
  const singularOrPluralName = removeGeneratorName(name, 'cell')
  const isListCell =
    list ||
    (isWordPluralizable(singularOrPluralName) && isPlural(singularOrPluralName))
  const toQueryName = (word: string) =>
    isListCell ? forcePluralizeWord(word) : word

  const cellName = toQueryName(singularOrPluralName)
  let queryField = nameVariants(cellName).camelName
  let model = await findModel(singularOrPluralName)

  if (!model) {
    model = await findTrailingModel(singularOrPluralName)

    if (model && !(await checkProjectForQueryField(queryField))) {
      queryField = nameVariants(toQueryName(model.name)).camelName
    }
  }

  return {
    cellName,
    typeName: model?.name ?? singularOrPluralName,
    isListCell,
    model,
    queryField,
  }
}

export const files = async ({
  name,
  typescript = false,
  list = false,
  query,
  stories,
  tests,
  beforeQuery = false,
  afterQuery = false,
  isEmpty = false,
  fragment = '',
}: CellArgv): Promise<Record<string, string>> => {
  if (fragment) {
    if (list) {
      throw new Error(
        'The --list flag cannot be combined with --fragment; fragment cells always render a single item.',
      )
    }
    if (beforeQuery) {
      throw new Error(
        'The --before-query flag cannot be combined with --fragment; fragment cells never fire a query of their own.',
      )
    }
    if (query) {
      throw new Error(
        "The --query flag cannot be combined with --fragment; fragment cells don't have an operation name.",
      )
    }
  }

  const { cellName, typeName, isListCell, model, queryField } = fragment
    ? {
        cellName: removeGeneratorName(name, 'cell'),
        typeName: nameVariants(fragment).pascalName,
        isListCell: false,
        model: await findModel(fragment),
        queryField: undefined,
      }
    : await resolveCellQuery(name, list)

  const idName = (model && getIdName(model)) ?? 'id'
  const idType = (model && getIdType(model)) ?? 'Int'
  const mockIdValues =
    idType === 'String' ? ["'42'", "'43'", "'44'"] : [42, 43, 44]
  const mockFields = getMockFields(model)
  const templateNameSuffix = isListCell ? 'List' : ''

  // Every query needs a unique operation name
  let operationName: string | undefined = query
  let fragmentName: string | undefined
  let fragmentOnType: string | undefined
  let fragmentPropName: string | undefined

  if (fragment) {
    // The fragment is named `<CellName>Fragment`, so createFragmentCell
    // derives the data prop from the GraphQL type the fragment selects from
    // (see getFragmentPropName in createFragmentCell.tsx). The prop is derived
    // from `fragmentOnType` the same way here. `nameVariants().camelName` can
    // differ from that, e.g. `foo2D` for the type `Foo2d`
    fragmentOnType = typeName
    fragmentPropName =
      fragmentOnType.charAt(0).toLowerCase() + fragmentOnType.slice(1)
    fragmentName = `${nameVariants(cellName).pascalName}CellFragment`
  } else if (operationName) {
    const userSpecifiedOperationNameIsUnique =
      await operationNameIsUnique(operationName)

    if (!userSpecifiedOperationNameIsUnique) {
      throw new Error(`Specified query name: "${operationName}" is not unique!`)
    }
  } else {
    operationName = await uniqueOperationName(cellName, {
      list: isListCell,
    })
  }

  const extension = typescript ? '.tsx' : '.jsx'
  const cellFile = await templateForComponentFile({
    name: cellName,
    suffix: COMPONENT_SUFFIX,
    extension,
    webPathSection: CEDAR_WEB_PATH_NAME,
    generator: 'cell',
    templatePath: fragment
      ? 'cellFragment.tsx.template'
      : `cell${templateNameSuffix}.tsx.template`,
    templateVars: fragment
      ? {
          fragmentName,
          fragmentOnType,
          idName,
          camelName: fragmentPropName,
          afterQuery,
          isEmpty,
        }
      : {
          operationName,
          queryField,
          idName,
          idType,
          beforeQuery,
          afterQuery,
          isEmpty,
        },
  })

  const testFile = await templateForComponentFile({
    name: cellName,
    suffix: COMPONENT_SUFFIX,
    extension: `.test${extension}`,
    webPathSection: CEDAR_WEB_PATH_NAME,
    generator: 'cell',
    templatePath: fragment ? 'testFragment.js.template' : 'test.js.template',
    templateVars: fragment
      ? { camelName: fragmentPropName }
      : {
          idName: isListCell ? undefined : idName,
          mockIdValues: isListCell ? undefined : mockIdValues,
        },
  })

  const storiesFile = await templateForComponentFile({
    name: cellName,
    suffix: COMPONENT_SUFFIX,
    extension: `.stories${extension}`,
    webPathSection: CEDAR_WEB_PATH_NAME,
    generator: 'cell',
    templatePath: fragment
      ? 'storiesFragment.tsx.template'
      : 'stories.tsx.template',
  })

  const mockFile = await templateForComponentFile({
    name: cellName,
    suffix: COMPONENT_SUFFIX,
    extension: typescript ? '.mock.ts' : '.mock.js',
    webPathSection: CEDAR_WEB_PATH_NAME,
    generator: 'cell',
    templatePath: `mock${templateNameSuffix}.ts.template`,
    templateVars: fragment
      ? {
          idName,
          mockIdValues,
          mockFields,
          typeName,
          camelName: fragmentPropName,
        }
      : {
          idName,
          mockIdValues,
          mockFields,
          typeName,
        },
  })

  const files = [cellFile]

  if (stories) {
    files.push(storiesFile)
  }

  if (tests) {
    files.push(testFile)
  }

  if (stories || tests) {
    files.push(mockFile)
  }

  return transformTSToJSMap(files, typescript)
}

const skippedTypesMessage = (
  cellName: string,
  queryField: string,
  modelName: string | undefined,
) => {
  const reason =
    `Skipping type generation: "${queryField}" isn't a query in your GraphQL ` +
    'schema.'

  if (modelName) {
    const command = formatCedarCommand(['generate', 'sdl', modelName])

    return `${reason} To add it, run '${command}'.`
  }

  return (
    `${reason} Change the query in ${nameVariants(cellName).pascalName}Cell ` +
    'to one that is. Types for the web side can only be generated when all ' +
    'queries are in the schema.'
  )
}

type GenerateTypesArgv = Pick<CellArgv, 'name' | 'list' | 'fragment'>

export const generateTypesTask = async (
  { name, list, fragment }: GenerateTypesArgv,
  task: { skip: (msg: string) => void },
) => {
  // Fragment cells aren't backed by a query field on the Query type, so
  // there's no SDL field to check for - always generate types.
  if (!fragment) {
    const { cellName, model, queryField } = await resolveCellQuery(name, list)

    if (!(await checkProjectForQueryField(queryField))) {
      task.skip(skippedTypesMessage(cellName, queryField, model?.name))
      return
    }
  }

  const { errors } = await generateTypes()

  for (const { message, error } of errors) {
    console.error(message)
    console.log()
    console.error(error)
    console.log()
  }

  addFunctionToRollback(generateTypes, true)
}

export const handler = createHandler({
  componentName: 'cell',
  filesFn: files,
  includeAdditionalTasks: (argv: GenerateTypesArgv) => {
    return [
      {
        title: `Generating types ...`,
        task: (_ctx: unknown, task: { skip: (msg: string) => void }) => {
          return generateTypesTask(argv, task)
        },
      },
    ]
  },
})

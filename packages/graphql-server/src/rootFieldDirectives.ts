import { specifiedDirectives } from 'graphql'
import type { DirectiveNode, GraphQLSchema } from 'graphql'

export const DIRECTIVE_REQUIRED_ERROR_MESSAGE =
  'You must specify one of @requireAuth, @skipAuth or a custom directive'

export interface RootField {
  typeName: string
  fieldName: string
  directives: readonly DirectiveNode[] | undefined
}

// TODO: Remove `redwood` and `cedarjs` when they're removed from the root
// schema
const EXEMPT_QUERIES = ['cedar', 'cedarjs', 'redwood', 'currentUser']

const BUILT_IN_DIRECTIVES = specifiedDirectives.map(({ name }) => name)

/**
 * The queries that expose Cedar's own details, and `currentUser`, don't need a
 * directive.
 */
export function isExemptRootField({
  typeName,
  fieldName,
}: Pick<RootField, 'typeName' | 'fieldName'>) {
  return typeName === 'Query' && EXEMPT_QUERIES.includes(fieldName)
}

/**
 * GraphQL's own directives, like `@deprecated`, don't protect a field.
 */
function hasCedarDirective({ directives = [] }: RootField) {
  return directives.some(
    ({ name }) => !BUILT_IN_DIRECTIVES.includes(name.value),
  )
}

/**
 * Throws an error that lists every root field that doesn't have `@requireAuth`,
 * `@skipAuth` or a custom directive. Both the build and the GraphQL server use
 * this, so they enforce the same rule.
 */
export function assertRootFieldsHaveDirectives(rootFields: RootField[]) {
  const unprotectedFields = rootFields.filter(
    (field) => !isExemptRootField(field) && !hasCedarDirective(field),
  )

  if (unprotectedFields.length > 0) {
    const fieldList = unprotectedFields
      .map(({ fieldName, typeName }) => `- ${fieldName} ${typeName}`)
      .join('\n')

    throw new Error(`${DIRECTIVE_REQUIRED_ERROR_MESSAGE} for\n${fieldList} \n`)
  }
}

/**
 * Checks the root fields of an executable schema.
 *
 * The directives are read from each field's AST node, because that's where
 * `useCedarDirective` finds the directives it runs. No directive can run for a
 * field without an AST node, so such a field counts as unprotected.
 */
export function assertSchemaHasDirectives(schema: GraphQLSchema) {
  const rootTypes = [
    schema.getQueryType(),
    schema.getMutationType(),
    schema.getSubscriptionType(),
  ]

  const rootFields = rootTypes.flatMap((type) =>
    type
      ? Object.values(type.getFields()).map((field) => ({
          typeName: type.name,
          fieldName: field.name,
          directives: field.astNode?.directives,
        }))
      : [],
  )

  assertRootFieldsHaveDirectives(rootFields)
}

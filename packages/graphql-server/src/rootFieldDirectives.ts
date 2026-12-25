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
 * Throws an error that lists every root field without a directive. Both the
 * build and the GraphQL server use this, so they enforce the same rule.
 */
export function assertRootFieldsHaveDirectives(rootFields: RootField[]) {
  const unprotectedFields = rootFields.filter(
    (field) => !isExemptRootField(field) && !field.directives?.length,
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
export function assertSchemaHasDirectives(
  schema: GraphQLSchema,
  { includeSubscriptions }: { includeSubscriptions: boolean },
) {
  const rootTypes = [
    schema.getQueryType(),
    schema.getMutationType(),
    includeSubscriptions ? schema.getSubscriptionType() : undefined,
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

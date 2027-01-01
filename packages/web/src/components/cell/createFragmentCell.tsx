import React from 'react'

import type { OperationVariables } from '@apollo/client'
import { useQuery } from '@apollo/client/react'
import type {
  DocumentNode,
  FragmentDefinitionNode,
  VariableDefinitionNode,
} from 'graphql'
import {
  getOperationAST,
  Kind,
  OperationTypeNode,
  separateOperations,
  visit,
} from 'graphql'

import { fragmentRegistry, useFragment } from '../../apollo/fragmentRegistry.js'

import { useCellOperationVariables } from './CellOperationVariablesContext.js'
import type { CreateCellProps, DataObject } from './cellTypes.js'
import { isDataEmpty } from './isCellEmpty.js'
import { useCellPolling } from './useCellPolling.js'

function getFragmentDefinition(
  fragment: DocumentNode,
  displayName: string,
): FragmentDefinitionNode {
  const fragmentDefinition = fragment.definitions.find(
    (definition): definition is FragmentDefinitionNode =>
      definition.kind === Kind.FRAGMENT_DEFINITION,
  )

  if (!fragmentDefinition) {
    throw new Error(
      `The FRAGMENT export in ${displayName} must contain a GraphQL ` +
        'fragment definition, like ' +
        '`fragment AuthorCellFragment on User { fullName }`',
    )
  }

  return fragmentDefinition
}

/**
 * Derives the Cell's data prop name: the prop the parent Cell passes the
 * fragment data in with, and the prop `Success` (and `Empty`) receive the
 * data as.
 *
 * The first of these rules that applies picks the name:
 *
 * 1. For a fragment named with an underscore, like `AuthorCell_author`, the
 *    part after the last underscore is used (`author`).
 * 2. For a fragment named after the Cell, followed by `Fragment` and a
 *    PascalCased prop name, like `PostCellFragmentAuthor` in `PostCell`, the
 *    camelCased prop name is used (`author`).
 * 3. Otherwise the type the fragment is defined on is used, camelCased
 *    (`fragment AuthorCellFragment on User` -> `user`).
 *
 * Keep this in sync with parseGqlFragmentPropName in
 * packages/internal/src/gql.ts, which is used when generating the mirror
 * types for fragment Cells.
 */
function getFragmentPropName(
  fragmentDefinition: FragmentDefinitionNode,
  cellName: string,
) {
  const fragmentName = fragmentDefinition.name.value
  // TODO(fragment-underscore): Remove the underscore rule (rule 1 above) in a
  // future major version. `<CellName>Fragment<Prop>` (rule 2) covers the same
  // use case without an underscore. Remove it together with the same rule in
  // parseGqlFragmentPropName in packages/internal/src/gql.ts, and update everything else tagged
  // `TODO(fragment-underscore)`.
  const underscoreIndex = fragmentName.lastIndexOf('_')

  if (underscoreIndex > 0 && underscoreIndex < fragmentName.length - 1) {
    return fragmentName.slice(underscoreIndex + 1)
  }

  const cellFragmentPrefix = cellName + 'Fragment'
  const propNameSuffix = fragmentName.slice(cellFragmentPrefix.length)

  if (
    fragmentName.startsWith(cellFragmentPrefix) &&
    /^[A-Z]/.test(propNameSuffix)
  ) {
    return propNameSuffix.charAt(0).toLowerCase() + propNameSuffix.slice(1)
  }

  const typename = fragmentDefinition.typeCondition.name.value

  return typename.charAt(0).toLowerCase() + typename.slice(1)
}

function isDataRef(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function prepareRefetch(
  query: DocumentNode,
  fragmentName: string,
  displayName: string,
) {
  const operation = getOperationAST(query)
  if (operation?.operation !== OperationTypeNode.QUERY) {
    throw new Error(`REFETCH in ${displayName} must contain a single query.`)
  }

  const definitions = operation.variableDefinitions ?? []
  if (
    !definitions.some((definition) => definition.variable.name.value === 'id')
  ) {
    throw new Error(`REFETCH in ${displayName} must declare the $id variable.`)
  }

  // Only definitions reachable from the query count. A provider can register
  // additional fragments when it renders, after the Cell module is imported.
  const operationName = operation.name?.value ?? ''
  function reachableFragments() {
    const document = separateOperations(fragmentRegistry.transform(query))[
      operationName
    ]
    const names = new Set(
      document.definitions
        .filter((definition) => definition.kind === Kind.FRAGMENT_DEFINITION)
        .map((definition) => definition.name.value),
    )
    return { document, names }
  }

  const { document, names } = reachableFragments()
  if (names.has(fragmentName)) {
    return { definitions }
  }

  let unresolved = false
  visit(document, {
    FragmentSpread(node) {
      if (!names.has(node.name.value)) {
        unresolved = true
      }
    },
  })
  const message = `REFETCH in ${displayName} must spread the Cell's FRAGMENT (...${fragmentName}).`
  if (!unresolved) {
    throw new Error(message)
  }

  return {
    definitions,
    validate() {
      if (!reachableFragments().names.has(fragmentName)) {
        throw new Error(message)
      }
    },
  }
}

function getRefetchVariables(
  definitions: readonly VariableDefinitionNode[],
  id: unknown,
  parentVariables: OperationVariables | undefined,
  displayName: string,
) {
  if (typeof id !== 'number' && typeof id !== 'string') {
    throw new Error(
      `REFETCH in ${displayName} requires an id. Select id in the Cell's FRAGMENT.`,
    )
  }

  const variables: OperationVariables = { id }
  for (const definition of definitions) {
    const name = definition.variable.name.value
    if (name === 'id') {
      continue
    }

    const value =
      parentVariables && Object.hasOwn(parentVariables, name)
        ? parentVariables[name]
        : undefined
    if (
      definition.type.kind === Kind.NON_NULL_TYPE &&
      (value === null || (value === undefined && !definition.defaultValue))
    ) {
      throw new Error(
        `REFETCH in ${displayName} requires $${name}. Pass it from the parent query Cell or give the variable a default.`,
      )
    }
    if (value !== undefined) {
      variables[name] = value
    }
  }
  return variables
}

/**
 * Creates a Cell out of a GraphQL fragment and components that render its
 * data.
 *
 * A fragment Cell reads its initial data from its parent. The parent spreads the
 * fragment in its QUERY and passes the matching slice of the query result
 * down via a prop named after the fragment (see `getFragmentPropName`).
 * `Success` receives the data as that same prop. The data is read
 * synchronously, so fragment Cells never render `Loading`. An optional
 * REFETCH query lets the Cell refresh its entity in the cache.
 *
 * When the GraphQL client supports it (Apollo does), the fragment data is
 * read from the client's cache, so the Cell re-renders when other queries or
 * mutations update the underlying entity. The cache read uses the variables
 * of the nearest query Cell above, so fragments can use that query's
 * variables. If the cache read is incomplete,
 * the passed-in object itself is used as the data snapshot.
 */
export function createFragmentCell<
  CellProps extends Record<string, unknown>,
  CellVariables extends OperationVariables = OperationVariables,
  GQLResult = any,
>({
  FRAGMENT,
  REFETCH,
  pollWhile,
  pollInterval,
  pollFor,
  afterQuery = (data) => data,
  isEmpty = isDataEmpty,
  Empty,
  Success,
  displayName = 'Cell',
}: CreateCellProps<CellProps, CellVariables, GQLResult>): React.FC<CellProps> {
  if (!FRAGMENT) {
    throw new Error(
      `createFragmentCell() for ${displayName} requires a FRAGMENT`,
    )
  }

  // Assigning to a `const` here (as opposed to using the destructured
  // variable directly) makes the `!FRAGMENT` narrowing above hold inside
  // `NamedCell` below
  const fragment = FRAGMENT

  const fragmentDefinition = getFragmentDefinition(fragment, displayName)
  const fragmentName = fragmentDefinition.name.value
  const propName = getFragmentPropName(fragmentDefinition, displayName)
  if (pollWhile && !REFETCH) {
    throw new Error(
      `pollWhile in ${displayName} requires a REFETCH query. Export REFETCH or poll the parent query Cell.`,
    )
  }

  // Registering the fragment makes it possible for parent Cells to spread it
  // in their QUERY by name, without having to interpolate the fragment
  // document. Registration happens when the Cell module is imported, which is
  // always before the parent (which imports the Cell to render it) fires its
  // query.
  fragmentRegistry.register(fragment)

  const refetchQuery = REFETCH
    ? prepareRefetch(REFETCH, fragmentName, displayName)
    : undefined

  function RefetchableSuccess({
    query,
    variables,
    active,
    successProps,
  }: {
    query: DocumentNode
    variables: OperationVariables
    active: boolean
    successProps: DataObject
  }) {
    // A skipped query can be refetched explicitly. Its result goes into
    // Apollo's normalized cache, which the fragment already subscribes to.
    const {
      client,
      observable,
      refetch: runQuery,
    } = useQuery<DataObject>(query, {
      skip: true,
      variables,
    })
    const hasId = variables.id != null
    const refetch = React.useCallback(
      () => (hasId ? runQuery() : Promise.resolve()),
      [hasId, runQuery],
    )

    const { startPolling, stopPolling } = useCellPolling({
      refetch,
      observable,
      active,
      pollInterval,
      pollFor,
      client,
      variables,
    })

    // See the generic Success props assertion in NamedCell below
    return (
      <Success
        {...(successProps as any)}
        refetch={refetch}
        startPolling={startPolling}
        stopPolling={stopPolling}
      />
    )
  }

  function NamedCell(props: React.PropsWithChildren<CellProps>) {
    const { children: _, [propName]: rawSlice, ...rest } = props

    const dataRef = isDataRef(rawSlice) ? rawSlice : undefined

    // The fragment can use the variables of the query it's spread in (like
    // `comments(first: $count)`). The cache stores such fields under keys
    // that include their arguments, so reading them back needs the same
    // variables
    const operationVariables = useCellOperationVariables()

    const fragmentResult = useFragment({
      fragment,
      fragmentName,
      from: dataRef ?? {},
      variables: operationVariables,
    })

    if (!(propName in props)) {
      throw new Error(
        `${displayName} must be passed a \`${propName}\` prop. Render it ` +
          `from a parent Cell that spreads \`...${fragmentName}\` in its ` +
          `QUERY, and pass the matching data object: ` +
          `\`<${displayName} ${propName}={data.someField} />\``,
      )
    }

    // Prefer the live cache read. Fall back to the data snapshot passed in
    // via the prop when the cache can't provide a complete result (e.g. when
    // prerendering, in tests, or with GraphQL clients without `useFragment`
    // support). A slice that is null (a nullable field, or a partial error
    // with `errorPolicy: 'all'`) stays null and renders `Empty` below.
    const data = fragmentResult.complete
      ? fragmentResult.data
      : (dataRef ?? null)

    const afterQueryData = afterQuery({ [propName]: data })

    // `rest` is typed as `Omit<PropsWithChildren<CellProps>, string>` because
    // `propName` is only known at runtime, not as a string literal type --
    // TS can't tell which key was destructured out, so it conservatively
    // omits every string key. At runtime `rest` does hold the remaining
    // `CellProps`, so this reflects that.
    const restProps = rest as Partial<CellProps>

    // `Empty`/`Success` are checked against this Cell's real `GQLResult` and
    // `CellVariables` at its own call site. Inside this generic factory
    // function those are still abstract, and there's no way for TS to verify
    // structurally that `restProps`/`afterQueryData` line up with them, so
    // the merged props are asserted here rather than checked (see the same
    // pattern, with more detail, in createCell.tsx)
    const successProps = { ...restProps, ...afterQueryData }

    if (isEmpty({ [propName]: data }, { isDataEmpty }) && Empty) {
      return <Empty {...(successProps as any)} />
    }

    if (REFETCH && refetchQuery) {
      refetchQuery.validate?.()
      const variables = dataRef
        ? getRefetchVariables(
            refetchQuery.definitions,
            dataRef.id,
            operationVariables,
            displayName,
          )
        : {}

      return (
        <RefetchableSuccess
          query={REFETCH}
          variables={variables}
          active={!!dataRef && (pollWhile?.(afterQueryData) ?? false)}
          successProps={successProps}
        />
      )
    }

    return <Success {...(successProps as any)} />
  }

  NamedCell.displayName = displayName

  return (props: CellProps) => {
    return <NamedCell {...props} />
  }
}

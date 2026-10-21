// These are normally auto-imported by babel
import React from 'react'

import type { DocumentNode } from 'graphql'
import { gql } from 'graphql-tag'
import { describe, expect, test } from 'tstyche'

import type {
  CellProps,
  CellSuccessProps,
  TypedDocumentNode,
} from '@cedarjs/web'
import type { CellQueryTypes } from '@cedarjs/web/cellTypes'

type ExampleQueryVariables = {
  category: string
  saved: boolean
}

// Just an example model returned from the query
type Recipe = {
  __typename?: 'Recipe'
  id: string
  name: string
}

// This is the type returned by querying
// e.g. query ListRecipes { recipes { id name } }
type QueryResult = {
  __typename?: 'Query'
  recipes: Recipe[]
}

// This is how graphql-codegen defines queries that don't take vars
type EmptyVariables = { [key: string]: never }

// This Cell takes a customProp i.e. one not provided by the Cell's query
interface SuccessProps extends CellSuccessProps<QueryResult> {
  customProp: number
}

const recipeCell = {
  QUERY: gql`
    query ListRecipes {
      recipes {
        id
        name
      }
    }
  `,
  Loading: () => null,
  Empty: () => null,
  Failure: () => null,
  Success: (props: SuccessProps) => {
    return (
      <>
        <h1>Example Component</h1>
        <ul>
          <li>Recipe prop {props.recipes.length} </li>
          <li>Custom prop {props.customProp}</li>
        </ul>
      </>
    )
  },
}

// Like real generated Cells, this fixture's Success is annotated with both
// the query result and the query variables. (`recipeCell` above leaves
// `TVariables` at its default.)
interface SuccessWithVariablesProps extends CellSuccessProps<
  QueryResult,
  ExampleQueryVariables
> {
  customProp: number
}

const recipeCellWithVariables = {
  ...recipeCell,
  Success: (props: SuccessWithVariablesProps) => {
    return <h1>{props.recipes.length}</h1>
  },
}

describe('CellProps mapper type', () => {
  describe('when beforeQuery does not exist', () => {
    test('Inputs expect props outside cell', () => {
      type CellInputs = CellProps<
        typeof recipeCell.Success,
        QueryResult,
        typeof recipeCell,
        ExampleQueryVariables
      >

      expect<CellInputs>().type.toBeAssignableFrom({
        customProp: 55,
        category: 'Dinner',
        saved: true,
      })
    })

    test('Inputs still expect custom props when query does not take variables', () => {
      type CellWithoutVariablesInputs = CellProps<
        typeof recipeCell.Success,
        QueryResult,
        typeof recipeCell,
        EmptyVariables
      >

      expect<CellWithoutVariablesInputs>().type.toBeAssignableFrom({
        customProp: 55,
      })
    })
  })

  describe('when beforeQuery exists and has arguments', () => {
    test('Inputs expect props outside cell', () => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const cellWithBeforeQuery = {
        ...recipeCell,
        beforeQuery: ({ word }: { word: string }) => {
          return {
            variables: {
              category: word,
              saved: !!word,
            },
          }
        },
      }

      type CellWithBeforeQueryInputs = CellProps<
        typeof cellWithBeforeQuery.Success,
        QueryResult,
        typeof cellWithBeforeQuery,
        ExampleQueryVariables
      >

      // Note that the gql variables are no longer required here
      expect<CellWithBeforeQueryInputs>().type.toBeAssignableFrom({
        word: 'abracadabra',
        customProp: 99,
      })
    })

    test('Inputs reject beforeQuery args that are missing or of the wrong type', () => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const cellWithBeforeQuery = {
        ...recipeCellWithVariables,
        beforeQuery: ({ word }: { word: string }) => {
          return {
            variables: {
              category: word,
              saved: !!word,
            },
          }
        },
      }

      type CellWithBeforeQueryInputs = CellProps<
        typeof cellWithBeforeQuery.Success,
        QueryResult,
        typeof cellWithBeforeQuery,
        ExampleQueryVariables
      >

      // `word` is missing
      expect<CellWithBeforeQueryInputs>().type.not.toBeAssignableFrom({
        customProp: 99,
      })

      // `word` has the wrong type
      expect<CellWithBeforeQueryInputs>().type.not.toBeAssignableFrom({
        word: 42,
        customProp: 99,
      })

      // `customProp` is missing
      expect<CellWithBeforeQueryInputs>().type.not.toBeAssignableFrom({
        word: 'abracadabra',
      })
    })

    test('Inputs do not require the query variables when beforeQuery computes them', () => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const cellWithBeforeQuery = {
        ...recipeCellWithVariables,
        beforeQuery: ({ word }: { word: string }) => {
          return {
            variables: {
              category: word,
              saved: !!word,
            },
          }
        },
      }

      type CellWithBeforeQueryInputs = CellProps<
        typeof cellWithBeforeQuery.Success,
        QueryResult,
        typeof cellWithBeforeQuery,
        ExampleQueryVariables
      >

      // Even though `Success` is annotated with the query's variables
      // (`category` and `saved`), the Cell's caller only provides `word`
      expect<CellWithBeforeQueryInputs>().type.toBeAssignableFrom({
        word: 'abracadabra',
        customProp: 99,
      })
    })

    test('Inputs still expect custom props when query does not take variables', () => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const cellWithBeforeQuery = {
        ...recipeCell,
        beforeQuery: ({ fetchPolicy }: { fetchPolicy: string }) => {
          return {
            fetchPolicy,
          }
        },
      }

      type CellWithBeforeQueryInputs = CellProps<
        typeof cellWithBeforeQuery.Success,
        QueryResult,
        typeof cellWithBeforeQuery,
        EmptyVariables
      >

      expect<CellWithBeforeQueryInputs>().type.toBeAssignableFrom({
        fetchPolicy: 'cache-only',
        customProp: 55,
      })
    })
  })

  describe('when beforeQuery exists and has no arguments', () => {
    test('Inputs expect props outside cell', () => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const cellWithBeforeQuery = {
        ...recipeCell,
        beforeQuery: () => {
          return {
            variables: {
              category: 'Dinner',
              saved: true,
            },
          }
        },
      }

      type CellWithBeforeQueryInputs = CellProps<
        typeof cellWithBeforeQuery.Success,
        QueryResult,
        typeof cellWithBeforeQuery,
        ExampleQueryVariables
      >

      // Note that the gql variables are no longer required here
      expect<CellWithBeforeQueryInputs>().type.toBeAssignableFrom({
        customProp: 99,
      })

      // A zero-arg beforeQuery accepts any props, including none at all
      expect<CellWithBeforeQueryInputs>().type.toBeAssignableFrom({})
      expect<CellWithBeforeQueryInputs>().type.toBeAssignableFrom({
        anything: 'goes',
      })
    })

    test('Inputs still expect custom props when query does not take variables', () => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const cellWithBeforeQuery = {
        ...recipeCell,
        beforeQuery: () => {
          return {
            fetchPolicy: 'cache-only',
          }
        },
      }

      type CellWithBeforeQueryInputs = CellProps<
        typeof cellWithBeforeQuery.Success,
        QueryResult,
        typeof cellWithBeforeQuery,
        EmptyVariables
      >

      expect<CellWithBeforeQueryInputs>().type.toBeAssignableFrom({
        customProp: 55,
      })
    })
  })
})

describe('CellQueryTypes', () => {
  type UserQuery = { user: { id: number; name: string } }
  type UserVariables = { id: number }

  type TypedDocument = TypedDocumentNode<UserQuery, UserVariables>
  // gql.tada documents carry this optional decoration without implementing
  // the complete TypedDocumentNode interface
  type DecoratedDocument = DocumentNode & {
    __apiType?: (variables: UserVariables) => UserQuery
  }

  type UserCell = {
    Success: (
      props: CellSuccessProps<UserQuery, UserVariables>,
    ) => React.JSX.Element
  }

  // The props of a Cell's default export, exactly as the generated mirror
  // types (mirror-typed-cell.d.ts.template in @cedarjs/internal) compute them
  type MirrorCellInputs<Cell extends UserCell & { QUERY: unknown }> = CellProps<
    Cell['Success'],
    CellQueryTypes<Cell['QUERY']>[0],
    Cell,
    CellQueryTypes<Cell['QUERY']>[1]
  >

  test('infers the result and variables of a TypedDocumentNode', () => {
    expect<CellQueryTypes<TypedDocument>>().type.toBe<
      [UserQuery, UserVariables]
    >()
  })

  test('infers the result and variables of a decorated document', () => {
    expect<CellQueryTypes<DecoratedDocument>>().type.toBe<
      [UserQuery, UserVariables]
    >()
  })

  test('infers the result and variables of a function returning a typed document', () => {
    expect<CellQueryTypes<() => TypedDocument>>().type.toBe<
      [UserQuery, UserVariables]
    >()
  })

  test('falls back to any for an untyped document', () => {
    expect<CellQueryTypes<DocumentNode>>().type.toBe<[any, any]>()
  })

  test('Cell props from a typed TypedDocumentNode QUERY', () => {
    type Inputs = MirrorCellInputs<UserCell & { QUERY: TypedDocument }>

    expect<Inputs>().type.toBeAssignableFrom({ id: 1 })
    // The query variables are required
    expect<Inputs>().type.not.toBeAssignableFrom({})
    // and keep their declared types
    expect<Inputs>().type.not.toBeAssignableFrom({ id: 'wrong' })
    // The query result is supplied by the Cell, not by its caller
    expect<Inputs>().type.not.toBeAssignableFrom({
      id: 1,
      user: { id: 1, name: 'Ada' },
    })
  })

  test('Cell props from a typed decorated document QUERY', () => {
    type Inputs = MirrorCellInputs<UserCell & { QUERY: DecoratedDocument }>

    expect<Inputs>().type.toBeAssignableFrom({ id: 1 })
    expect<Inputs>().type.not.toBeAssignableFrom({})
    expect<Inputs>().type.not.toBeAssignableFrom({ id: 'wrong' })
    expect<Inputs>().type.not.toBeAssignableFrom({
      id: 1,
      user: { id: 1, name: 'Ada' },
    })
  })

  test('Cell props from a function QUERY returning a typed document', () => {
    type Inputs = MirrorCellInputs<UserCell & { QUERY: () => TypedDocument }>

    expect<Inputs>().type.toBeAssignableFrom({ id: 1 })
    expect<Inputs>().type.not.toBeAssignableFrom({})
    expect<Inputs>().type.not.toBeAssignableFrom({ id: 'wrong' })
    expect<Inputs>().type.not.toBeAssignableFrom({
      id: 1,
      user: { id: 1, name: 'Ada' },
    })
  })

  test('Cell props from an untyped QUERY accept anything', () => {
    type Inputs = MirrorCellInputs<UserCell & { QUERY: DocumentNode }>

    expect<Inputs>().type.toBe<any>()
  })
})

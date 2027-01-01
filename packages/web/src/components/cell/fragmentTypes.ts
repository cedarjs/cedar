import type { GraphQLCodegenDataMasking } from '@apollo/client/masking'

// The generated types for a query, or a fragment, don't include the fields
// that only a child Cell's `FRAGMENT` lists. They have a reference to the
// fragment's type instead:
//
//   author: { id: string } & {
//     ' $fragmentRefs'?: { AuthorCellFragment: AuthorCellFragment }
//   }
//
// Only the types are like this. At runtime the data has all the fields.

type IsAny<T> = 0 extends 1 & T ? true : false

/**
 * The type of a fragment Cell's data prop: an object from a query that spreads
 * the Cell's `FRAGMENT`. Cedar's generated types use this to type the prop.
 *
 * @example
 * import type { AuthorCellFragment } from 'types/graphql'
 *
 * type Props = { user: FragmentCellData<AuthorCellFragment> }
 */
export type FragmentCellData<TFragment> =
  // `any` is what the fragment's type is when `types/graphql` is missing
  true extends IsAny<TFragment>
    ? any
    : GraphQLCodegenDataMasking.FragmentType<TFragment>

/** The keys that only exist in the generated types, never in the data */
type MaskingKey = ' $fragmentRefs' | ' $fragmentName'

type UnionToIntersection<U> = (
  U extends unknown ? (arg: U) => void : never
) extends (arg: infer I) => void
  ? I
  : never

/**
 * Whether there's a masking key anywhere in `T`. Types without one are left as
 * they are, which matters for scalars that are mapped to a class, like `Date`.
 *
 * `TSeen` has the types that are already being looked at. It makes this stop
 * for types that refer to themselves, like the one for JSON. The function types
 * in it are only assignable to each other when their `T`s are identical. It's
 * not enough that the `T`s are assignable to each other, because objects that
 * only differ in their optional keys are. TypeScript doesn't make that
 * distinction if the function type is moved to a type alias.
 */
type ContainsMasking<T, TSeen = never> =
  true extends IsAny<T>
    ? false
    : T extends (...args: never[]) => unknown
      ? false
      : T extends object
        ? (<U>() => U extends T ? 1 : 2) extends TSeen
          ? false
          : T extends readonly unknown[]
            ? ContainsMasking<T[number], TSeen | (<U>() => U extends T ? 1 : 2)>
            : // An index signature matches all keys, and only scalars have one
              string extends keyof T
              ? false
              : [MaskingKey & keyof T] extends [never]
                ? ContainsMasking<
                    T[keyof T],
                    TSeen | (<U>() => U extends T ? 1 : 2)
                  >
                : true
        : false

type FragmentRefs<T> = T extends { ' $fragmentRefs'?: infer Refs }
  ? NonNullable<Refs>
  : never

/**
 * All fields of the fragments that are spread in `T`, including those of
 * fragments that the fragments themselves spread
 */
type SpreadFields<T> = ' $fragmentRefs' extends keyof T
  ? UnionToIntersection<
      WithSpreadFields<FragmentRefs<T>[keyof FragmentRefs<T>]>
    >
  : unknown

type WithSpreadFields<T> = T extends unknown ? T & SpreadFields<T> : never

/**
 * What makes `T` accepted as the data prop of the fragment Cells it has the
 * data for
 */
type MaskingInfo<T> = (' $fragmentRefs' extends keyof T
  ? { ' $fragmentRefs'?: FragmentRefs<T> }
  : unknown) &
  (' $fragmentName' extends keyof T ? FragmentCellData<T> : unknown)

type WithFields<TFields> = {
  [K in keyof TFields as Exclude<K, MaskingKey>]: WithFragments<TFields[K]>
}

/**
 * A generated query or fragment type, with the fields of all its child Cells'
 * fragments included. Use it for data you write yourself, like mocks and test
 * data, which needs the children's fields too.
 *
 * The data can be passed to everything that takes the generated type, and to
 * the child Cells.
 *
 * @example
 * import type { FindPost } from 'types/graphql'
 *
 * export const standard = (): WithFragments<FindPost> => ({
 *   post: { id: 1, author: { id: 2, email: 'kris@example.com' } },
 * })
 */
export type WithFragments<T> =
  true extends IsAny<T>
    ? T
    : T extends readonly unknown[]
      ? // A tuple can only be a scalar
        number extends T['length']
        ? WithFragments<T[number]>[]
        : T
      : true extends ContainsMasking<T>
        ? WithFields<T & SpreadFields<T>> & MaskingInfo<T>
        : T

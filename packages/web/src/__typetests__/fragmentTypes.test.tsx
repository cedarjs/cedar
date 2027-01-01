import { describe, expect, it } from 'tstyche'

import type {
  CellSuccessProps,
  FragmentCellData,
  WithFragments,
} from '@cedarjs/web'

// The types below are written the way GraphQL codegen generates them

type AuthorCellFragment = {
  id: string
  email: string
  offices: { city: string }[]
} & { ' $fragmentName'?: 'AuthorCellFragment' }

type OtherCellFragment = { id: string } & {
  ' $fragmentName'?: 'OtherCellFragment'
}

type Author = { id: string; offices: { id: string }[] } & {
  ' $fragmentRefs'?: { AuthorCellFragment: AuthorCellFragment }
}

type FindPost = { post: { id: string; author: Author } | null }

type NodeCellFragment_User = { email: string } & {
  ' $fragmentName'?: 'NodeCellFragment_User'
}
type NodeCellFragment_Post = { title: string } & {
  ' $fragmentName'?: 'NodeCellFragment_Post'
}
type NodeCellFragment = NodeCellFragment_User | NodeCellFragment_Post

type FindNode = {
  node:
    | {
        ' $fragmentRefs'?: { NodeCellFragment_User: NodeCellFragment_User }
      }
    | {
        ' $fragmentRefs'?: { NodeCellFragment_Post: NodeCellFragment_Post }
      }
}

type JsonValue =
  string | number | null | JsonValue[] | { [key: string]: JsonValue }

// The way Prisma's `JsonValue` is defined
type PrismaJsonValue =
  string | number | boolean | PrismaJsonObject | PrismaJsonArray | null
type PrismaJsonObject = { [Key in string]?: PrismaJsonValue }
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- see above
interface PrismaJsonArray extends Array<PrismaJsonValue> {}

declare class Decimal {
  private value: string
  toFixed(): string
}

describe('FragmentCellData', () => {
  it("accepts data from a query that spreads the Cell's fragment", () => {
    expect<FragmentCellData<AuthorCellFragment>>().type.toBeAssignableFrom<
      CellSuccessProps<FindPost>['post']['author']
    >()
  })

  it('accepts a fragment on an interface or a union', () => {
    expect<FragmentCellData<NodeCellFragment>>().type.toBeAssignableFrom<
      FindNode['node']
    >()
  })

  it('rejects data without the fragment', () => {
    expect<FragmentCellData<AuthorCellFragment>>().type.not.toBeAssignableFrom<{
      id: string
    }>()
  })

  it("rejects data with another Cell's fragment", () => {
    expect<FragmentCellData<OtherCellFragment>>().type.not.toBeAssignableFrom<
      FindPost['post']
    >()
    expect<
      FragmentCellData<OtherCellFragment>
    >().type.not.toBeAssignableFrom<Author>()
  })

  it('is any when the fragment type is', () => {
    expect<FragmentCellData<any>>().type.toBe<any>()
  })
})

describe('WithFragments', () => {
  type FullPost = NonNullable<WithFragments<FindPost>['post']>

  it("includes the fields of the child Cells' fragments", () => {
    expect<FullPost['author']['email']>().type.toBe<string>()
  })

  it('merges lists that both the parent and the child select from', () => {
    expect<FullPost['author']['offices'][number]>().type.toBeAssignableFrom<{
      id: string
      city: string
    }>()
    expect<
      FullPost['author']['offices'][number]
    >().type.not.toBeAssignableFrom<{ id: string }>()
  })

  it('requires the fields of the child', () => {
    expect<FullPost['author']>().type.not.toBeAssignableFrom<{
      id: string
      offices: []
    }>()
  })

  it('includes a fragment that another fragment spreads on the same object', () => {
    type ProfileCellFragment = { name: string } & {
      ' $fragmentRefs'?: { AuthorCellFragment: AuthorCellFragment }
    } & { ' $fragmentName'?: 'ProfileCellFragment' }
    type FindUser = {
      user: { ' $fragmentRefs'?: { ProfileCellFragment: ProfileCellFragment } }
    }
    type FullUser = WithFragments<FindUser>['user']

    expect<FullUser>().type.toBeAssignableFrom<{
      name: string
      id: string
      email: string
      offices: []
    }>()
    expect<FullUser>().type.not.toBeAssignableFrom<{ name: string }>()
    expect<FullUser['email']>().type.toBe<string>()
    expect<
      FragmentCellData<ProfileCellFragment>
    >().type.toBeAssignableFrom<FullUser>()
  })

  it('can be used as the generated type, and as the data of the child Cell', () => {
    expect<FindPost>().type.toBeAssignableFrom<WithFragments<FindPost>>()
    expect<FragmentCellData<AuthorCellFragment>>().type.toBeAssignableFrom<
      FullPost['author']
    >()
  })

  it('keeps the types of an interface or a union apart', () => {
    type Node = WithFragments<FindNode>['node']

    expect<Node>().type.toBeAssignableFrom<{ email: string }>()
    expect<Node>().type.toBeAssignableFrom<{ title: string }>()
    expect<Node>().type.not.toBeAssignableFrom<{ id: string }>()
  })

  it("gives data for the Cell itself when it's passed a fragment", () => {
    type FullAuthor = WithFragments<AuthorCellFragment>

    expect<FullAuthor>().type.toBeAssignableFrom<{
      id: string
      email: string
      offices: []
    }>()
    expect<
      FragmentCellData<AuthorCellFragment>
    >().type.toBeAssignableFrom<FullAuthor>()
  })

  it('leaves scalars as they are', () => {
    type Masked = {
      json: JsonValue
      date: Date
      price: Decimal
    } & { ' $fragmentRefs'?: { AuthorCellFragment: AuthorCellFragment } }
    type Full = WithFragments<Masked>

    expect<Full['json']>().type.toBeAssignableTo<JsonValue>()
    expect<Full['date']>().type.toBe<Date>()
    expect<Full['price']>().type.toBe<Decimal>()
  })

  it('handles recursive scalars next to the objects that have fragments', () => {
    type Query = {
      post: { meta: JsonValue; prismaMeta: PrismaJsonValue; author: Author }
      settings: { json: JsonValue; prismaJson: PrismaJsonValue }
    }
    type Full = WithFragments<Query>

    expect<Full['post']['author']['email']>().type.toBe<string>()
    expect<Full['post']['meta']>().type.toBeAssignableTo<JsonValue>()
    expect<Full['post']['meta']>().type.toBeAssignableFrom<JsonValue>()
    expect<
      Full['post']['prismaMeta']
    >().type.toBeAssignableTo<PrismaJsonValue>()
    expect<
      Full['post']['prismaMeta']
    >().type.toBeAssignableFrom<PrismaJsonValue>()
    expect<Full['settings']>().type.toBe<Query['settings']>()
    expect<Query>().type.toBeAssignableFrom<Full>()
    expect<WithFragments<{ json: JsonValue }>>().type.toBe<{
      json: JsonValue
    }>()
  })

  it('finds fragments in objects that are assignable to the one around them', () => {
    // Codegen makes fields with `@include` or `@skip` optional
    type Query = {
      comment: { id: string; parent?: { id: string; author: Author } }
      post: { id: string; offices: { id: string }[]; author?: Author | null }
    }
    type Full = WithFragments<Query>
    type Parent = NonNullable<Full['comment']['parent']>
    type PostAuthor = NonNullable<Full['post']['author']>

    expect<Parent['author']['email']>().type.toBe<string>()
    expect<PostAuthor['email']>().type.toBe<string>()
  })

  it('leaves scalars that are tuples as they are', () => {
    type Query = { place: { point: [number, number]; author: Author } }

    expect<WithFragments<Query>['place']['point']>().type.toBe<
      [number, number]
    >()
  })

  it('leaves types without fragments as they are', () => {
    type Post = { post: { id: string; createdAt: Date } | null }

    expect<WithFragments<Post>>().type.toBe<Post>()
  })
})

---
description: Declarative data fetching with Cells
---

# Cells

Cells are a declarative approach to data fetching and one of Cedar's signature modes of abstraction.
By providing conventions around data fetching, Cedar can get in between the request and the response to do things like query optimization and more, all without you ever having to change your code.

While it might seem like there's a lot of magic involved, all a Cell really does is execute a GraphQL query and manage its lifecycle.
The idea is that, by exporting named constants that declare what you want your UI to look like throughout a query's lifecycle,
Cedar can assemble these into a component template at build-time using a Babel plugin.
All without you having to write a single line of imperative code!

## Generating a Cell

You can generate a Cell with Cedar's Cell generator:

```bash
yarn cedar generate cell <name>
```

This creates a directory named `<name>Cell` in `web/src/components` with four files:

| File                    | Description                                             |
| :---------------------- | :------------------------------------------------------ |
| `<name>Cell.js`         | The actual Cell                                         |
| `<name>Cell.test.js`    | Jest tests for each state of the Cell                   |
| `<name>Cell.stories.js` | Storybook stories for each state of the Cell            |
| `<name>Cell.mock.js`    | Mock data for both the Jest tests and Storybook stories |

### Which query the Cell uses

If `<name>` is one of the models in your `schema.prisma`, the Cell queries that model. So does a Cell whose name ends with the name of a model. For example, with a `User` model, `yarn cedar generate cell EditUser` gives you a Cell with this query:

```graphql
query FindEditUserQuery($id: Int!) {
  editUser: user(id: $id) {
    id
  }
}
```

If your GraphQL schema already has a query with the same name as the Cell, like `editUser` in this example, the Cell uses that query.

The mock data has values for the model's fields, except relations and sensitive fields like `hashedPassword`, so the mock keeps working when you add more of the model's fields to the query.

When there's no matching model or query, you need to change the query in the Cell yourself. Cedar can't generate types for the web side until every query is in your GraphQL schema.

### Single Item Cell vs List Cell

Sometimes you want a Cell that renders a single item and other times you want a Cell that renders a list.
Cedar's Cell generator can do both.

First, it detects if `<name>` is singular or plural.
For example, to generate a Cell that renders a list of users, run `yarn cedar generate cell users`.
Second, for irregular words whose singular and plural are the same, such as "equipment" or "pokemon", you can pass `--list` to tell Cedar to generate a list Cell explicitly:

```bash
yarn cedar generate cell equipment --list
```

## Cells in-depth

Cells exports five constants: `QUERY`, `Loading` , `Empty` , `Failure` and `Success`. If `<name>` matches a model in your `schema.prisma`, the root query in `QUERY` gets something out of the database right away. Otherwise, make sure to change the root query. See the [Cells](tutorial/chapter2/cells.md#our-first-cell) section of the Tutorial for a great example of this.

## Usage

With Cells, you have a total of seven exports to work with:

| Name          | Type              | Description                                                  |
| :------------ | :---------------- | :----------------------------------------------------------- |
| `QUERY`       | `string,function` | The query to execute                                         |
| `beforeQuery` | `function`        | Lifecycle hook; prepares variables and options for the query |
| `isEmpty`     | `function`        | Lifecycle hook; decides if the Cell should render Empty      |
| `Loading`     | `component`       | If the request is in flight, render this component           |
| `Empty`       | `component`       | If there's no data (`null` or `[]`), render this component   |
| `Failure`     | `component`       | If something went wrong, render this component               |
| `Success`     | `component`       | If the data has loaded, render this component                |

Only `QUERY` and `Success` are required. If you don't export `Empty`, empty results are sent to `Success`, and if you don't export `Failure`, error is output to the console.

In addition to displaying the right component at the right time, Cells also funnel the right props to the right component. `Loading`, `Empty`, `Failure`, and `Success` all have access to the props passed down from the Cell in good ol' React fashion, and most of the `useQuery` hook's return as a prop called `queryResult`. In addition to all those props, `Empty` and `Success` also get the `data` returned from the query and an `updating` prop indicating whether the Cell is currently fetching new data. `Failure` also gets `updating` and exclusive access to `error` and `errorCode`.

We mentioned above that Cells receive "most" of what's returned from the `useQuery` hook. You can see exactly what `useQuery` returns in Apollo Client's [API reference](https://www.apollographql.com/docs/react/api/react/hooks/#result). Again note that `error` and `data` get some special treatment.

### QUERY

`QUERY` can be a string or a function. If `QUERY` is a function, it has to return a valid GraphQL document.

It's more-than ok to have more than one root query. Here's an example:

```jsx {7-10}
export const QUERY = gql`
  query {
    posts {
      id
      title
    }
    authors {
      id
      name
    }
  }
`
```

So in this case, both `posts` and `authors` would be available to `Success`:

```jsx
export const Success = ({ posts, authors }) => {
  // ...
}
```

Normally queries have variables. Cells are setup to use any props they receive from their parent as variables (things are setup this way in `beforeQuery`). For example, here `BlogPostCell` takes a prop, `numberToShow`, so `numberToShow` is just available to your `QUERY`:

```jsx {7}
import BlogPostsCell from 'src/components/BlogPostsCell'

const HomePage = () => {
  return (
    <div>
      <h1>Home</h1>
      <BlogPostsCell numberToShow={3} />
    </div>
  )
}

export default HomePage
```

```jsx {2-3}
export const QUERY = gql`
  query ($numberToShow: Int!) {
    posts(numberToShow: $numberToShow) {
      id
      title
    }
  }
`
```

This means you can think backwards about your Cell's props from your SDL: whatever the variables in your SDL are, that's what your Cell's props should be.

### beforeQuery

`beforeQuery` is a lifecycle hook. The best way to think about it is as a chance to configure [Apollo Client's `useQuery` hook](https://www.apollographql.com/docs/react/api/react/hooks#options).

You can scaffold a typed `beforeQuery` stub with the cell generator's `--before-query` flag (`isEmpty` has an `--is-empty` equivalent):

```bash
yarn cedar generate cell Post --before-query
```

By default, `beforeQuery` gives any props passed from the parent component to `QUERY` so that they're available as variables for it. It'll also set the fetch policy to `'cache-and-network'` since we felt it matched the behavior users want most of the time:

```jsx
export const beforeQuery = (props) => {
  return {
    variables: props,
    fetchPolicy: 'cache-and-network',
  }
}
```

For example, if you wanted to turn on Apollo's polling option, and prevent caching, you could export something like this (see Apollo's docs on [polling](https://www.apollographql.com/docs/react/data/queries/#polling) and [caching](https://www.apollographql.com/docs/react/data/queries/#setting-a-fetch-policy))

```jsx
export const beforeQuery = (props) => {
  return { variables: props, fetchPolicy: 'no-cache', pollInterval: 2500 }
}
```

If your Cell renders a form for editing a record, set the fetch policy to `'network-only'`, so that the form doesn't start with old values from the cache. See [Default values and fresh data](forms.md#default-values-and-fresh-data) for why.

You can also use `beforeQuery` to populate variables with data not included in the Cell's props (like from React's Context API or a global state management library). If you provide a `beforeQuery` function, the Cell will automatically change the type of its props to match the first argument of the function.

```jsx
// The Cell will take no props: <Cell />
export const beforeQuery = () => {
  const { currentUser } = useAuth()

  return {
    variables: { userId: currentUser.id },
  }
}
```

<Tabs groupId="js-ts">
<TabItem value="js" label="JavaScript">

```jsx
// The cell will take 1 prop named "word": <Cell word="abc">
export const beforeQuery = ({ word }) => {
  return {
    variables: { magicWord: word },
  }
}
```

</TabItem>
<TabItem value="ts" label="TypeScript">

```tsx
import type { CellBeforeQueryResult } from '@cedarjs/web'

interface BeforeQueryProps {
  word: string
}

type BeforeQueryResult = CellBeforeQueryResult<{ magicWord: string }>

// The cell will take 1 prop named "word" that is a string: <Cell word="abc">
export const beforeQuery = ({ word }: BeforeQueryProps): BeforeQueryResult => {
  return {
    variables: { magicWord: word },
  }
}
```

</TabItem>
</Tabs>

#### Skipping the query

Sometimes you don't want a Cell's query to run at all—maybe a value it depends on isn't available yet. Say you have a search page where `SearchResultsCell` takes the search term as a prop: until the user has typed something, there's nothing to search for. Most of the time the idiomatic solution is to not render the Cell until you have what you need:

```jsx
const SearchPage = () => {
  const [searchTerm, setSearchTerm] = useState('')

  return (
    <>
      <SearchInput value={searchTerm} onChange={setSearchTerm} />
      {searchTerm ? (
        <SearchResultsCell searchTerm={searchTerm} />
      ) : (
        <p>Start typing to search</p>
      )}
    </>
  )
}
```

This keeps the Cell's contract simple (a rendered Cell always shows one of
`Loading`, `Empty`, `Failure` or `Success`), and TypeScript checks the Cell's
props at the call site with no extra work.

But sometimes the condition is the Cell's own business rather than the parent's.
Maybe the query depends on a value from a global store, or should only run when
there's a signed-in user. The parent could check that too, but then every place
that renders the Cell has to duplicate the check. To keep the condition in the
Cell itself, return Apollo's
[`skipToken`](https://www.apollographql.com/docs/react/api/react/skipToken)
from `beforeQuery` instead of an options object:

```jsx
import { skipToken } from '@apollo/client/react'

export const beforeQuery = ({ id }) => {
  const otherId = useStore((state) => state.getOther(id))

  return otherId ? { variables: { id, otherId } } : skipToken
}
```

A skipped Cell renders nothing at all (neither `Loading`, `Empty`, `Failure` nor
`Success`) just as if the parent hadn't rendered it.

You can also skip by returning Apollo's `skip` option
(`{ variables, skip: true }`), but prefer `skipToken`: with `skip` you still
have to supply fully typed variables even though the query won't run, which
tends to force non-null assertions like `id!`. With `skipToken` each branch of
the ternary type-checks on its own.
([Apollo recommends `skipToken` for the same reason](https://www.apollographql.com/docs/react/api/react/skipToken#why-do-we-recommend-skiptoken-over--skip-true-).)
In TypeScript, you can annotate `beforeQuery`'s return type with
`CellBeforeQueryResult<YourQueryVariables>` from `@cedarjs/web` to get full type
checking of your variables.

Finally, if you want to keep showing the previous result instead of rendering
nothing, like keeping the last search results on screen while the user clears
the search box, don't skip. Render the Cell unconditionally, freeze the
variables at their last valid value, and let the cache serve the stale data:

```jsx
export const beforeQuery = ({ searchTerm }) => {
  const lastSearchTerm = useRef(searchTerm)

  if (searchTerm) {
    lastSearchTerm.current = searchTerm
  }

  if (searchTerm) {
    return { variables: { searchTerm } }
  } else if (lastSearchTerm.current) {
    // Serve the last result from the cache without hitting the network
    return {
      variables: { searchTerm: lastSearchTerm.current },
      fetchPolicy: 'cache-first',
    }
  }

  return skipToken
}
```

### isEmpty

`isEmpty` is an optional lifecycle hook. It returns a boolean to indicate if the Cell should render empty. Use it to override the default check, which checks if the Cell's root fields are null or empty arrays.

It receives two parameters: 1) the `data`, and 2) an object that has the default `isEmpty` function, named `isDataEmpty`, so that you can extend the default:

```jsx
export const isEmpty = (data, { isDataEmpty }) => {
  return isDataEmpty(data) || data?.blog?.status === 'hidden'
}
```

### afterQuery

:::warning[Deprecated]

`afterQuery` is deprecated and will be removed in a future major release.
Transform the data inside `Success` instead.

:::

`afterQuery` is a lifecycle hook. It gets the data returned from `QUERY`, and
what it returns is passed to `Success` and `Empty` as props:

```jsx
export const afterQuery = ({ event }) => ({
  event: { ...event, startsAt: new Date(event.startsAt) },
})

export const Success = ({ event }) => (
  <p>Starts {event.startsAt.toLocaleDateString()}</p>
)
```

A Cell without `afterQuery` does the same in `Success`, where TypeScript knows
the type of the transformed data:

```jsx
export const Success = ({ event }) => {
  const startsAt = new Date(event.startsAt)

  return <p>Starts {startsAt.toLocaleDateString()}</p>
}
```

If `Empty` uses the transformed data too, put the code in a function that both
components call.

`isEmpty` gets the data as `QUERY` returned it, so `afterQuery` has no say in
whether the Cell renders `Empty` or `Success`.

### Loading

If there's no cached data and the request is in flight, a Cell renders `Loading`.

When you're developing locally, you can catch your Cell waiting to hear back for a moment if set your speed in the Inspector's **Network** tab to something like "Slow 3G".

But why bother with Slow 3G when Cedar comes with Storybook? Storybook makes developing components like `Loading` (and `Failure`) a breeze. We don't have to put up with hacky workarounds like Slow 3G or intentionally breaking our app just to develop our components.

### Empty

A Cell renders this component if there's no data.
By no data, we mean if the response is 1) `null` or 2) an empty array (`[]`).

### Failure

A Cell renders this component if something went wrong. You can quickly see this in action if you add an untyped field to your `QUERY`:

```jsx {6}
const QUERY = gql`
  query {
    posts {
      id
      title
      unTypedField
    }
  }
`
```

But, like `Loading`, Storybook is probably a better place to develop this.

{/* In development, we have it so that errors blanket the page. */}
{/* In production, failed cells won't break your app, they'll just be empty divs... */}

In this example, we use the `errorCode` to conditionally render the error heading title, and we also use it for our translation string.

<Tabs groupId="js-ts">
<TabItem value="js" label="JavaScript">

```jsx
export const Failure = ({ error, errorCode }) => {
  const { t } = useTranslation()
  return (
    <div style={{ color: 'red' }}>
      {errorCode === 'NO_CONFIG' ? <h1>NO_CONFIG</h1> : <h1>ERROR</h1>}
      Error: {error.message} - Code: {errorCode} - {t(`error.${errorCode}`)}
    </div>
  )
}
```

</TabItem>
<TabItem value="ts" label="TypeScript">

```tsx
import type { CellFailureProps } from '@cedarjs/web'

export const Failure = ({ error, errorCode }: CellFailureProps) => {
  const { t } = useTranslation()
  return (
    <div style={{ color: 'red' }}>
      {errorCode === 'NO_CONFIG' ? <h1>NO_CONFIG</h1> : <h1>ERROR</h1>}
      Error: {error.message} - Code: {errorCode} - {t(`error.${errorCode}`)}
    </div>
  )
}
```

</TabItem>
</Tabs>

### Success

If everything went well, a Cell renders `Success`.

As mentioned, Success gets exclusive access to the `data` prop. But if you try to destructure it from `props`, you'll notice that it doesn't exist. This is because Cedar adds a layer of convenience: Cedar spreads `data` into `Success` so that you can just destructure whatever data you were expecting from your `QUERY` directly.

So, if you're querying for `posts` and `authors`, instead of doing:

```jsx
export const Success = ({ data }) => {
  const { posts, authors } = data

  // ...
}
```

Cedar lets you do:

```jsx
export const Success = ({ posts, authors }) => {
  // ...
}
```

Note that you can still pass any other props to `Success`. After all, it's just a React component.

:::tip

Looking for info on how TypeScript works with Cells? Check out the [Utility Types](typescript/utility-types.md#cells) doc.

:::

### When should I use a Cell?

Whenever you want to fetch data. Let Cedar juggle what's displayed when. You just focus on what those things should look like.

While you can use a Cell whenever you want to fetch data, it's important to note that you don't have to. You can do anything you want! For example, for one-off queries, there's always `useApolloClient`. This hook returns the client, which you can use to execute queries, among other things:

```jsx
// In a react component...

client = useApolloClient()

client.query({
  query: gql`
    ...
  `,
})
```

### Can I Perform a Mutation in a Cell?

Absolutely. We do so in our [example todo app](https://github.com/redwoodjs/example-todo/blob/f29069c9dc89fa3734c6f99816442e14dc73dbf7/web/src/components/TodoListCell/TodoListCell.js#L26-L44).
We also don't think it's an anti-pattern to do so. Far from it—your cells might end up containing a lot of logic and really serve as the hub of your app in many ways.

It's also important to remember that, besides exporting certain things with certain names, there aren't many rules around Cells&mdash;everything you can do in a regular component still goes.

## Cell Types Reference

All Cell-related types are exported from `@cedarjs/web` and share the `Cell` prefix. A nice side effect of the shared prefix is that typing `Cell` inside an `import type { ... } from '@cedarjs/web'` statement makes your editor's autocomplete list the whole family.

| Type                                   | What it types                                                                                                                                       |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CellSuccessProps<TData, TVariables>`  | Props of the `Success` and `Empty` components: the query's data (spread as individual props), plus `queryResult` and `updating`                     |
| `CellFailureProps<TVariables>`         | Props of the `Failure` component: `error`, `errorCode`, `queryResult` and `updating`                                                                |
| `CellLoadingProps<TVariables>`         | Props of the `Loading` component                                                                                                                    |
| `CellSuccessData<TData>`               | Just the data part of `CellSuccessProps`, useful when passing the query result on to other functions or components                                  |
| `CellBeforeQueryResult<TVariables>`    | Return type of [`beforeQuery`](#beforequery): the query options, or `skipToken` to [skip the query](#skipping-the-query)                            |
| `CellBeforeQueryOptions<TVariables>`   | The options object variant of `CellBeforeQueryResult`: `variables` plus any other option Apollo Client's `useQuery` hook accepts                    |
| `TypedDocumentNode<TData, TVariables>` | The `QUERY` document. Annotating `QUERY` with it flows the query's data and variable types through to the rest of the Cell                          |
| `WithFragments<TData>`                 | The query result including the fields of child Cells' fragments, for [mocks and test data](#mocks-and-test-data)                                    |
| `CellProps<...>`                       | The complete prop interface of a Cell as seen by the components rendering it. Used by Cedar's generated types&mdash;you'll rarely write it yourself |

For worked examples of `CellSuccessProps`, `CellFailureProps`, and `CellLoadingProps`, see the [Utility Types](typescript/utility-types.md#cells) doc. For `CellBeforeQueryResult`, see the [`beforeQuery`](#beforequery) section above.

## Fragment Cells: Aggregating Queries

Nesting a Cell inside another Cell's `Success` component works, but it creates a
request waterfall: the parent Cell has to finish its query before the child Cell
can even start its own. For a Cell that only ever renders a slice of its
parent's data, you can avoid the second request entirely by exporting a
`FRAGMENT` instead of a `QUERY`:

<Tabs groupId="js-ts">
<TabItem value="js" label="JavaScript">

```jsx title="web/src/components/AuthorCell/AuthorCell.jsx"
export const FRAGMENT = gql`
  fragment AuthorCellFragment on User {
    id
    email
    fullName
  }
`

export const Success = ({ user }) => (
  <span>
    {user.fullName} ({user.email})
  </span>
)
```

</TabItem>
<TabItem value="ts" label="TypeScript">

```tsx title="web/src/components/AuthorCell/AuthorCell.tsx"
import type { AuthorCellFragment } from 'types/graphql'

export const FRAGMENT = gql`
  fragment AuthorCellFragment on User {
    id
    email
    fullName
  }
`

interface SuccessProps {
  user: AuthorCellFragment
}

export const Success = ({ user }: SuccessProps) => (
  <span>
    {user.fullName} ({user.email})
  </span>
)
```

</TabItem>
</Tabs>

The parent Cell spreads the fragment in its `QUERY` and passes the matching data
object down as a prop. The fragment is defined `on User`, so the Cell takes (and
`Success` receives) a `user` prop:

<Tabs groupId="js-ts">
<TabItem value="js" label="JavaScript">

```jsx title="web/src/components/BlogPostCell/BlogPostCell.jsx"
import AuthorCell from 'src/components/AuthorCell'

export const QUERY = gql`
  query FindBlogPostQuery($id: Int!) {
    post(id: $id) {
      id
      title
      body
      author {
        ...AuthorCellFragment
      }
    }
  }
`

export const Success = ({ post }) => (
  <article>
    <h2>{post.title}</h2>
    <AuthorCell user={post.author} />
    <div>{post.body}</div>
  </article>
)
```

</TabItem>
<TabItem value="ts" label="TypeScript">

```tsx title="web/src/components/BlogPostCell/BlogPostCell.tsx"
import type {
  FindBlogPostQuery,
  FindBlogPostQueryVariables,
} from 'types/graphql'

import type { CellSuccessProps, TypedDocumentNode } from '@cedarjs/web'

import AuthorCell from 'src/components/AuthorCell'

export const QUERY: TypedDocumentNode<
  FindBlogPostQuery,
  FindBlogPostQueryVariables
> = gql`
  query FindBlogPostQuery($id: Int!) {
    post(id: $id) {
      id
      title
      body
      author {
        ...AuthorCellFragment
      }
    }
  }
`

export const Success = ({
  post,
}: CellSuccessProps<FindBlogPostQuery, FindBlogPostQueryVariables>) => (
  <article>
    <h2>{post.title}</h2>
    <AuthorCell user={post.author} />
    <div>{post.body}</div>
  </article>
)
```

</TabItem>
</Tabs>

One network request fetches everything. You don't have to import or interpolate
the fragment into the parent's `QUERY` &mdash; fragment Cells automatically
register their fragment with the GraphQL client, so spreading it by name is
enough (importing the child Cell to render it is what pulls the fragment in).

A few things to know about fragment Cells:

- The data prop's name comes from the fragment name:
  - For a fragment named after the Cell, like `AuthorCellFragment`, it's the
    camelCased name of the type the fragment is defined on (`on User` becomes
    `user`).
  - To pick a different name, add it to the fragment name in PascalCase:
    `AuthorCellFragmentAuthor` in `AuthorCell` gives an `author` prop.
  - A fragment name with an underscore, like `AuthorCell_author`, gives the part
    after the last underscore (`author`). This takes precedence over the other
    rules. {/* TODO(fragment-underscore): Remove this bullet when the underscore rule is removed */}
  - Any other fragment name gives the camelCased type name.

  The parent passes the data in with that prop, and `Success` (and `Empty`)
  receive the data as that same prop.

- In TypeScript projects, a type named exactly like the fragment
  (`AuthorCellFragment` in the example above) is generated in `types/graphql`.
  Use it for the data prop in the Cell's own components. The parent's types
  [don't include the fragment's fields](#each-cell-lists-the-fields-it-reads).
- There's no `Loading` or `Failure` state. The data is read synchronously from
  the parent's query result, so by the time a fragment Cell renders, the data is
  already there. `Empty` and `isEmpty` work like they do in regular Cells, and a
  `null` data prop (a nullable field, or a partial error
  when the parent uses `errorPolicy: 'all'`) renders `Empty`.
- Include the type's `id` in the fragment. With it, the Cell reads its data live
  from the GraphQL client's cache, so it automatically re-renders when a
  mutation or another query updates that entity. Without it, the Cell still
  renders (it falls back to the data object it was passed), but it only updates
  when the parent re-renders.
  The `id` has to be [unique for its type](#unique-ids).
- A fragment can use the variables of the query it's spread in, like
  `comments(first: $count) { body }` with `$count` declared in the parent
  Cell's `QUERY`. The fragment Cell reads its data from the cache with the
  parent Cell's variables (including default values), so live updates work
  for these fields too. Nested fragment Cells use the variables of the nearest
  Cell with a `QUERY` above them.
- This works for lists too: a parent Cell that fetches
  `posts { author { ...AuthorCellFragment } }` can render one
  `<AuthorCell user={post.author} />` per post, still with a single request.

### Each Cell lists the fields it reads

In TypeScript projects, the parent's types leave out the fields that only a
child Cell's `FRAGMENT` lists. That way you can change what a child Cell fetches
without breaking its parents. Say that `BlogPostCell` from the example above
wants to link to the author's email address:

```tsx
// Property 'email' does not exist on type ...
<a href={`mailto:${post.author.email}`}>Write to the author</a>
```

The fix is to list the field in the parent's `QUERY` too. It's still only fetched
once:

```graphql
author {
  email
  ...AuthorCellFragment
}
```

If the parent needs many of the child's fields, the code that uses them might
belong in the child.

This only applies to the `FRAGMENT` of a fragment Cell in another file. You can
read the fields of all other fragments, like one you use to share fields between
a query and a mutation. And only the types are affected. At runtime the data has
all the fields.

If you get a type error that mentions `$fragmentRefs` where you render a fragment
Cell, the object you pass to it comes from a query that doesn't spread the Cell's
`FRAGMENT`.

#### Mocks and test data

Data that you write yourself, like in a mock, needs the child Cells' fields as
well. Type it with `WithFragments`, which adds them to the generated type:

```ts title="web/src/components/BlogPostCell/BlogPostCell.mock.ts"
import type { FindBlogPostQuery } from 'types/graphql'

import type { WithFragments } from '@cedarjs/web'

export const standard = (): WithFragments<FindBlogPostQuery> => ({
  post: {
    id: 1,
    title: 'Hello',
    body: 'My first post',
    author: { id: 2, email: 'kris@example.com', fullName: 'Kris Doe' },
  },
})
```

It works for a fragment too. `WithFragments<AuthorCellFragment>` is the type of
the data you pass to `<AuthorCell>` when you render it by itself in a test or a
story.

### Unique ids

By default, the GraphQL client's cache keeps one object per type and `id`, for
the whole app. If two different objects have the same type and the same `id`,
the one that was fetched last overwrites the other, and Cells show the wrong
data. There's no warning when this happens.

An `id` that is a table's primary key on its own is unique already. The ones to
look out for are ids that a service makes up, for something that isn't a record
of its own:

```js title="api/src/services/albums/albums.js"
export const Album = {
  photoGroups: async (_args, { root }) => [
    // Don't do this: every album has a group with the id 'favorites'
    { id: 'favorites', photos: await favoritePhotos(root.id) },
  ],
}
```

Go from one album to another and back, and the first album shows the second
album's favorites until its own have been fetched again. Include the parent's
`id` to make each one unique:

```js
{ id: `${root.id}-favorites`, photos: await favoritePhotos(root.id) }
```

If a type has nothing to build a unique `id` from, leave the `id` out. The cache
then keeps the object as part of its parent. A fragment Cell for such a type
doesn't get live updates of its own, so a regular component that takes the data
as a prop often does the job just as well.

## Polling a Cell

If an order's files need time to generate previews, call `useCellPolling` in
`Success`. It runs the nearest query Cell's `QUERY` with its current variables
while any preview is pending. You can also call it in `Empty` to wait for the
first result, or in a component below the Cell.

```jsx
import { useCellPolling } from '@cedarjs/web'

import OrderFilesCell from 'src/components/OrderFilesCell'

export const QUERY = gql`
  query FindOrder($id: Int!) {
    order(id: $id) {
      id
      files {
        previewPending
      }
      ...OrderFilesCellFragment
    }
  }
`

export const Success = ({ order }) => {
  useCellPolling({ while: order.files.some((file) => file.previewPending) })

  return <OrderFilesCell order={order} />
}
```

For a list, poll once in the Cell that loads it. List the fields the condition
reads in that Cell's own `QUERY`, even when a child Cell's fragment also selects
them. TypeScript leaves fields selected only by a child's fragment out of the
parent's data type.

Alternatively, move the call to `useCellPolling` from the parent's `Success`
to `OrderFilesCell` to poll just one order. Pass a query and its variables.
Here the query finds the order by its number. Include the cache key and spread
the fragment so Apollo can update every component that reads the order.

```jsx
import { useCellPolling } from '@cedarjs/web'

export const FRAGMENT = gql`
  fragment OrderFilesCellFragment on Order {
    id
    number
    files {
      id
      previewPending
    }
  }
`

const REFRESH = gql`
  query RefreshOrderFiles($number: String!) {
    orderByNumber(number: $number) {
      ...OrderFilesCellFragment
    }
  }
`

export const Success = ({ order }) => {
  const pending = order.files.some((file) => file.previewPending)
  useCellPolling({
    while: pending,
    query: REFRESH,
    variables: { number: order.number },
    pollInterval: 1000,
    pollFor: 60_000,
  })

  return <p>{pending ? 'Preparing previews' : 'Previews ready'}</p>
}
```

When you pass a `query`, declare every variable the fragment uses in that
query and pass it in `variables` with the same value as in the parent's query.
For example, if the fragment selects `comments(first: $count)` and the parent
requests five comments, declare `$count` in the polling query and pass
`count: 5` too. If you omit an optional variable, the request can succeed but
Apollo stores the result under a different cache key. The fragment Cell keeps
showing the old data.

Each call waits `pollInterval` milliseconds (default 3,000) before the first
request and between requests. It waits for one request to finish before
starting the next. A failed poll leaves the current data on screen and tries
again at the next interval.

Polling stops when `while` becomes false, the component unmounts, or `pollFor`
milliseconds (default 120,000) have elapsed. Only time with the tab visible
counts. When you return to the tab, the hook checks right away. Re-rendering
with the same query and variables keeps the time limit.

`useCellPolling` updates the page through Apollo's cache. If `beforeQuery`
sets a `client`, the query Cell polls with that client even when you pass a
`query`. In a fragment Cell or under a nested `ApolloProvider`, an explicit
query uses the nearest provider's client.

Query Cells with `fetchPolicy: 'no-cache'` don't read cache updates. For these Cells, set
Apollo's `pollInterval` in [`beforeQuery`](#beforequery) and leave out
`useCellPolling` so only one polling schedule runs.

For a one-time refresh from a button, use Apollo's `useLazyQuery` with
`fetchPolicy: 'network-only'` and pass the variables when you run the query.

## Refetching a Cell From a Component Below It

A mutation in one part of a page often changes what other parts of the page
show. When the mutation's response doesn't include all the changed fields, the
Cell that fetched the page's data has to run its query again.

`useCellRefetch` gives any component rendered below a Cell a function that does
that. In this example a page's query Cell renders a few fragment Cells, and a
button in one of them refreshes the whole page:

<Tabs groupId="js-ts">
<TabItem value="js" label="JavaScript">

```jsx title="web/src/components/OrderActionsCell/OrderActionsCell.jsx"
import { useCellRefetch, useMutation } from '@cedarjs/web'

export const FRAGMENT = gql`
  fragment OrderActionsCellFragment on Order {
    id
  }
`

const CANCEL_ORDER = gql`
  mutation CancelOrderMutation($id: Int!) {
    cancelOrder(id: $id) {
      id
    }
  }
`

export const Success = ({ order }) => {
  const [refetch, { refetching }] = useCellRefetch()
  const [cancelOrder, { loading }] = useMutation(CANCEL_ORDER, {
    onCompleted: refetch,
  })

  return (
    <button
      disabled={loading || refetching}
      onClick={() => cancelOrder({ variables: { id: order.id } })}
    >
      Cancel order
    </button>
  )
}
```

</TabItem>
<TabItem value="ts" label="TypeScript">

```tsx title="web/src/components/OrderActionsCell/OrderActionsCell.tsx"
import type {
  CancelOrderMutation,
  CancelOrderMutationVariables,
  OrderActionsCellFragment,
} from 'types/graphql'

import { useCellRefetch, useMutation } from '@cedarjs/web'
import type { TypedDocumentNode } from '@cedarjs/web'

export const FRAGMENT = gql`
  fragment OrderActionsCellFragment on Order {
    id
  }
`

const CANCEL_ORDER: TypedDocumentNode<
  CancelOrderMutation,
  CancelOrderMutationVariables
> = gql`
  mutation CancelOrderMutation($id: Int!) {
    cancelOrder(id: $id) {
      id
    }
  }
`

interface SuccessProps {
  order: OrderActionsCellFragment
}

export const Success = ({ order }: SuccessProps) => {
  const [refetch, { refetching }] = useCellRefetch()
  const [cancelOrder, { loading }] = useMutation(CANCEL_ORDER, {
    onCompleted: refetch,
  })

  return (
    <button
      disabled={loading || refetching}
      onClick={() => cancelOrder({ variables: { id: order.id } })}
    >
      Cancel order
    </button>
  )
}
```

</TabItem>
</Tabs>

`loading || refetching` is `true` from the click until the page has its new
data, so the button can't be clicked again while the page shows old data.

A few things to know about `useCellRefetch`:

- It refetches the nearest Cell with a `QUERY` above the component. Fragment
  Cells don't have a query of their own, so they're passed over. It works in the
  Cell's own `Success`, `Empty`, `Failure` and `Loading` too, and in components
  that aren't Cells, like a dialog or a table row.
- `refetch` runs the Cell's whole query, with the variables it already has. It
  ignores any arguments. If the query is expensive, consider returning the
  changed fields from the mutation instead, so that the cache is updated without
  a refetch.
- `refetch` returns a promise that resolves when the refetch is done. It never
  rejects. If the refetch fails, the Cell renders `Failure`, like it does when
  its first request fails.
- `refetching` is only `true` for refetches started by the same
  `useCellRefetch()` call. To show that the Cell is fetching for any reason, use
  the `updating` prop in the Cell's `Success`.
- With streaming SSR, a Cell renders `Loading` while it refetches. To keep the
  current page visible, refetch in a transition, with
  `onCompleted: () => startTransition(refetch)`, and use `isPending` from
  React's `useTransition` in place of `refetching`. React holds back state
  updates made inside a transition, so `refetching` doesn't turn `true` in time.
- A field whose value is new in every response, like a signed URL, changes on
  every refetch, which makes an `<img>` or `<iframe>` that uses it load again.
  If that's a problem, keep the first value for each `id` in the component that
  renders it.
- If there's no Cell with a `QUERY` above the component, `refetch` does nothing,
  and logs a warning in development. That means tests and stories can render
  `Success` by itself without any extra setup.

`useCellRefetch` only reaches Cells above the component. To refetch a query that
lives somewhere else, like in a layout or in a child Cell, use the
[`refetchQueries`](https://www.apollographql.com/docs/react/data/mutations#refetching-queries)
option of `useMutation`.

## Importing a Cell

Import a Cell by its directory, not by the Cell file inside it:

```jsx
// Do this
import AuthorCell from 'src/components/AuthorCell'

// Not this
import AuthorCell from 'src/components/AuthorCell/AuthorCell'
```

The Cell file itself only has named exports (`QUERY`, `Success`, etc.). The
default export, the actual `<AuthorCell>` component, is added by Cedar at build
time by wrapping those exports in `createCell`. To give TypeScript a matching
type, Cedar generates a "mirror" type definition for the Cell's directory in
`.cedar/types/mirror` (see [Generated Types](typescript/generated-types.md)).
That generated type is only picked up when you import the directory.

If you import the Cell file directly, TypeScript reads the file as you wrote it
and reports an error like this one:

```
TS1192: Module '".../src/components/AuthorCell/AuthorCell"' has no default export.
```

The fix is to change the import to the directory form. Watch out for editor
auto-imports, as they sometimes pick the file path.

## How Does Cedar Know a Cell is a Cell?

You just have to end a filename in "Cell" right? Well, while that's basically correct, there is one other thing you should know.

Cedar looks for all files ending in "Cell" (so if you want your component to be a Cell, its filename does have to end in "Cell"), but if the file 1) doesn't export a const named `QUERY` (or `FRAGMENT`) and 2) has a default export, then it'll be skipped.

When would you want to do this? If you just want a file to end in "Cell" for some reason. Otherwise, don't worry about it!

{/* Source: https://github.com/redwoodjs/redwood/pull/597 */}
{/* Source: https://github.com/redwoodjs/redwood/pull/554 */}
{/* Code: https://github.com/redwoodjs/redwood/blob/60cb628d5f369d62607fa2f47c694d9a5c00540d/packages/core/config/babel-preset.js#L132-L136 */}
{/* Code: https://github.com/redwoodjs/redwood/blob/60cb628d5f369d62607fa2f47c694d9a5c00540d/packages/core/src/babel-plugin-redwood-cell.ts#L58-L60 */}

## Advanced Example: Implementing a Cell Yourself

If we didn't do all that build-time stuff for you, how might you go about implementing a Cell yourself?

Consider the [example from the Tutorial](tutorial/chapter2/cells.md#our-first-cell) where we're fetching posts:

<Tabs groupId="js-ts">
<TabItem value="js" label="JavaScript">

```jsx
export const QUERY = gql`
  query FindPosts {
    posts {
      id
      title
      body
      createdAt
    }
  }
`

export const Loading = () => <div>Loading...</div>

export const Empty = () => <div>No posts yet!</div>

export const Failure = ({ error }) => (
  <div>Error loading posts: {error.message}</div>
)

export const Success = ({ posts }) => {
  return posts.map((post) => (
    <article key={post.id}>
      <h2>{post.title}</h2>
      <div>{post.body}</div>
    </article>
  ))
}
```

</TabItem>
<TabItem value="ts" label="TypeScript">

```tsx
import type { FindPosts, FindPostsVariables } from 'types/graphql'

import type {
  CellFailureProps,
  CellSuccessProps,
  TypedDocumentNode,
} from '@cedarjs/web'

export const QUERY: TypedDocumentNode<FindPosts, FindPostsVariables> = gql`
  query FindPosts {
    posts {
      id
      title
      body
      createdAt
    }
  }
`

export const Loading = () => <div>Loading...</div>

export const Empty = () => <div>No posts yet!</div>

export const Failure = ({ error }: CellFailureProps<FindPostsVariables>) => (
  <div>Error loading posts: {error.message}</div>
)

export const Success = ({
  posts,
}: CellSuccessProps<FindPosts, FindPostsVariables>) => {
  return posts.map((post) => (
    <article key={post.id}>
      <h2>{post.title}</h2>
      <div>{post.body}</div>
    </article>
  ))
}
```

</TabItem>
</Tabs>

And now let's say that Babel isn't going to come along and assemble our exports. What might we do?

We'd probably do something like this:

{/* {35,39,44,47,49} */}

```jsx
const QUERY = gql`
  query {
    posts {
      id
      title
      body
      createdAt
    }
  }
`

const Loading = () => <div>Loading...</div>

const Empty = () => <div>No posts yet!</div>

const Failure = ({ error }) => <div>Error loading posts: {error.message}</div>

const Success = ({ posts }) => {
  return posts.map((post) => (
    <article>
      <h2>{post.title}</h2>
      <div>{post.body}</div>
    </article>
  ))
}

const isEmpty = (data) => {
  return isDataNull(data) || isDataEmptyArray(data)
}

export const Cell = () => {
  return (
    <Query query={QUERY}>
      {({ error, loading, data }) => {
        if (error) {
          if (Failure) {
            return <Failure error={error} />
          } else {
            console.error(error)
          }
        } else if (loading) {
          return <Loading />
        } else if (data) {
          if (typeof Empty !== 'undefined' && isEmpty(data)) {
            return <Empty />
          } else {
            return <Success {...data} />
          }
        } else {
          throw 'Cannot render Cell: graphQL success but `data` is null'
        }
      }}
    </Query>
  )
}
```

That's a lot of code. A lot of imperative code too.

We're basically just dumping the contents of [createCell.tsx](https://github.com/cedarjs/cedar/blob/main/packages/web/src/components/cell/createCell.tsx) into this file. Can you imagine having to do this every time you wanted to fetch data that might be delayed in responding? Yikes.

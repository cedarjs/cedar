---
description: Utility types exposed by Cedar
---

# Cedar Utility Types

Besides generating types for you, Cedar exposes a handful of utility types for Cells, Scenarios, and DbAuth.
You'll see these helpers quite often if you use the generators, so let's walk through some of them. By the end of this, you'll likely see a pattern in these types and their use of [Generics](https://www.typescriptlang.org/docs/handbook/2/generics.html).

## Cells

Cells created using the generators come with all the types your normally need, including the `CellSuccessProps`, `CellFailureProps`, and `CellLoadingProps` utility types.

### `CellSuccessProps<TData, TVariables>`

This is used to type the props of your Cell's `Success` component.
It takes two arguments as generics:

| Generic      | Description                                                                              |
| :----------- | :--------------------------------------------------------------------------------------- |
| `TData`      | The type of data you're expecting to receive (usually the type generated from the query) |
| `TVariables` | An optional second parameter for the type of the query's variables                       |

Not only does `CellSuccessProps` type the data returned from the query, but it also types the variables and methods returned by Apollo Client's `useQuery` hook!

```ts title="web/src/components/BlogPostCell.tsx"
import type {
  FindBlogPostQuery,
  FindBlogPostQueryVariables,
} from 'types/graphql'

// highlight-next-line
import type { CellSuccessProps } from '@cedarjs/web'

// ...

// highlight-next-line
type SuccessProps = CellSuccessProps<
  FindBlogPostQuery,
  FindBlogPostQueryVariables
>

export const Success = ({
  blogPost, // From the query. This is typed of course
  queryResult, // 👈 From Apollo Client. This is typed too!
  // highlight-next-line
}: SuccessProps) => {
  // ...
}
```

### `CellFailureProps<TVariables>`

This gives you the types of the props in your Cell's `Failure` component.
It takes `TVariables` as an optional generic parameter, which is useful if you want to print error messages like `"Couldn't load data for ${variables.searchTerm}"`:

```ts title="web/src/components/BlogPostCell.tsx"
import type {
  FindBlogPostQuery,
  FindBlogPostQueryVariables
} from 'types/graphql'

// highlight-next-line
import type { CellFailureProps } from '@cedarjs/web'

// ...

export const Failure = ({
  error,
  variables // 👈 Variables is typed based on the generic
  // highlight-next-line
}: CellFailureProps<FindBlogPostQueryVariables>) => (
  // ...
)
```

### `CellLoadingProps<TVariables>`

Similar to `CellFailureProps`, but for the props of your Cell's `Loading` component:

```ts title="web/src/components/BlogPostCell.tsx"
import type {
  FindBlogPostQuery,
  FindBlogPostQueryVariables
} from 'types/graphql'

// highlight-next-line
import type { CellLoadingProps } from '@cedarjs/web'

// ...

// highlight-next-line
export const Loading = (props: CellLoadingProps<FindBlogPostQueryVariables>) => (
  <div>Loading...</div>
)
```

### `WithFragments<TData>`

The generated type for a query leaves out the fields that only a child Cell's `FRAGMENT` lists. `WithFragments` adds them, which is what you need for mocks and test data:

```ts title="web/src/components/BlogPostCell/BlogPostCell.mock.ts"
import type { FindBlogPostQuery } from 'types/graphql'

// highlight-next-line
import type { WithFragments } from '@cedarjs/web'

export const standard = (): WithFragments<FindBlogPostQuery> => ({
  post: {
    id: 1,
    author: { id: 2, email: 'kris@example.com' },
  },
})
```

See [Each Cell lists the fields it reads](../cells.md#each-cell-lists-the-fields-it-reads).

---

## Scenarios & Testing

Over on the api side, when you generate SDLs and Services, Cedar generates tests and scenarios with all the types required. Let's take a deeper look at scenario types.

### `defineScenario`

This is actually a function, not a type, but it knows about all the models in your Prisma schema. Each record is checked against the `create` arguments of its own model, and the result has the types of the records that end up in the database:

```ts title="api/src/services/posts/posts.scenarios.ts"
export const standard = defineScenario({
  user: {
    kris: {
      data: { name: 'Kris' },
    },
  },
  post: {
    // `scenario.user.kris` is a `User`
    one: (scenario) => ({
      data: { title: 'String', userId: scenario.user.kris.id },
    }),
  },
})

export type StandardScenario = typeof standard
```

```ts title="api/src/services/posts/posts.test.ts"
import type { StandardScenario } from './posts.scenarios.js'

scenario('returns a single post', async (scenario: StandardScenario) => {
  const result = await post({ id: scenario.post.one.id })

  expect(result?.userId).toEqual(scenario.user.kris.id)
})
```

The types don't keep track of the `select`, `omit` and `include` of each record. All fields are in the type, also the ones a record leaves out, and relations are typed as `any`.

TypeScript doesn't report unknown extra fields in what a function returns. Missing fields and wrong types are errors in functions too.

The types come from the `Prisma` namespace that `api/src/lib/db` exports. Without that file, the records in a scenario aren't checked.

#### Type arguments

You can also pass the types yourself. All records are then checked against the same type, and they're `any` in the result.

```
defineScenario<PrismaCreateType, TName, TKeys>
```

| Generic            | Description                                                                             |
| :----------------- | :-------------------------------------------------------------------------------------- |
| `PrismaCreateType` | The type of the arguments for Prisma's create operation. Use a union for several models |
| `TName`            | (Optional) the name or names of the models in your scenario                             |
| `TKeys`            | (Optional) the key(s) in your scenario                                                  |

```ts title="api/src/services/posts/posts.scenarios.ts"
import type { Prisma } from 'src/lib/db'

export const standard = defineScenario<Prisma.PostCreateArgs, 'post', 'one'>({
  //👇 TName
  post: {
    // 👇 TKeys
    one: {
      // 👇 PrismaCreateType
      data: { title: 'String', body: 'String', metadata: { foo: 'bar' } },
    },
  },
})
```

### `ScenarioData<TModel, TName, TKeys>`

Use this type for the records of a scenario that passes type arguments to `defineScenario`. For other scenarios `typeof standard` has the right types.

It takes three generic parameters:

| Generic  | Description                                                                     |
| :------- | :------------------------------------------------------------------------------ |
| `TModel` | The Prisma model that'll be returned                                            |
| `TName`  | (Optional) the name of the model. ("post" in the example below)                 |
| `TKeys`  | (Optional) the key(s) used to define the scenario. ("one" in the example below) |

```ts title="api/src/services/posts/posts.scenarios.ts"
import type { Post } from 'src/lib/db'

//...

export type StandardScenario = ScenarioData<Post, 'post', 'one'>
```

You can of course just define the type in the test file instead of importing it. Just be aware that if you change your scenario, you need to update the type in the test file too!

## DbAuth

When you setup dbAuth, the generated files in `api/src/lib/auth.ts` and `api/src/functions/auth.ts` have all the types you need. Let's break down some of the utility types.

### `DbAuthSession`

You'll notice an import at the top of `api/src/lib/auth.ts`:

```ts title="api/src/lib/auth.ts"
import type { DbAuthSession } from '@cedarjs/api'
```

`DbAuthSession` is a utility type that's used to type the argument to `getCurrentUser`, `session`:

```ts title="api/src/lib/auth.ts"
export const getCurrentUser = async (session: DbAuthSession<number>) => {
  return await db.user.findUnique({
    where: { id: session.id },
    select: { id: true },
  })
}
```

The generic it takes should be the type of your User model's `id` field.
It's usually a `string` or a `number`, but it depends on how you've defined it.

Because a session only ever contains `id`, all we're doing here is defining the type of `id`.

### `DbAuthHandlerOptions`

`DbAuthHandlerOptions` gives you access to all the types you need to configure your dbAuth handler function in `api/src/function/auth.ts`.
It also takes a generic, `TUser`—the type of your User model. Note that this is not the same type as `CurrentUser`.

You can import the type of the User model directly from Prisma and pass it to `DbAuthHandlerOptions`:

```ts
import type { User as PrismaUser } from 'api/db/generated/prisma/client.mts'

import type { DbAuthHandlerOptions } from '@cedarjs/api'

export const handler = async (
  event: APIGatewayProxyEvent,
  context: Context
) => {
  // Pass in the generic to the type here 👇
  const forgotPasswordOptions: DbAuthHandlerOptions<PrismaUser>['forgotPassword'] =
    {
      // ...

      // Now in the handler function, `user` will be typed
      handler: (user) => {
        return user
      },

      // ...
    }

  // ...
}
```

Note that in strict mode, you'll likely see errors where the handlers expect "truthy" values. All you have to do is make sure you return a boolean. For example, `return !!user` instead of `return user`.

## Directives

### `ValidatorDirectiveFunc`

When you generate a [validator directive](directives.md#validators) you will see your `validate` function typed already with `ValidatorDirectiveFunc<TDirectiveArgs>`

```ts
import {
  createValidatorDirective,
  // highlight-next-line
  ValidatorDirectiveFunc,
} from '@cedarjs/graphql-server'

export const schema = gql`
  directive @myValidator on FIELD_DEFINITION
`
// 👇 makes sure "context" and directive args are typed
// highlight-next-line
const validate: ValidatorDirectiveFunc = ({ context, directiveArgs }) => {
```

This type takes a single generic - the type of your `directiveArgs`.

Let's take a look at the built-in `@requireAuth(roles: ["ADMIN"])` directive, for example - which we ship with your Cedar app by default in `./api/src/directives/requireAuth/requireAuth.ts`

```ts
// highlight-next-line
type RequireAuthValidate = ValidatorDirectiveFunc<{ roles?: string[] }>

const validate: RequireAuthValidate = ({ directiveArgs }) => {
  // roles 👇 will be typed correctly as string[] | undefined
  // highlight-next-line
  const { roles } = directiveArgs
  // ....
}
```

| Generic          | Description                                               |
| :--------------- | :-------------------------------------------------------- |
| `TDirectiveArgs` | The type of arguments passed to your directive in the SDL |

### `TransformerDirectiveFunc`

When you generate a [transformer directive](directives.md#transformers) you will see your `transform` function typed with `TransformDirectiveFunc<TField, TDirectiveArgs>`.

```ts
// 👇 makes sure the functions' arguments are typed
// highlight-next-line
const transform: TransformerDirectiveFunc = ({ context, resolvedValue }) => {
```

This type takes two generics - the type of the field you are transforming, and the type of your `directiveArgs`.

So for example, let's say you have a transformer directive `@maskedEmail(permittedRoles: ['ADMIN'])` that you apply to `String` fields. You would pass in the following types

```ts
type MaskedEmailTransform = TransformerDirectiveFunc<
  string,
  { permittedRoles?: string[] }
>
```

| Generic          | Description                                                                    |
| :--------------- | :----------------------------------------------------------------------------- |
| `TField`         | This will type `resolvedValue` i.e. the type of the field you are transforming |
| `TDirectiveArgs` | The type of arguments passed to your directive in the SDL                      |

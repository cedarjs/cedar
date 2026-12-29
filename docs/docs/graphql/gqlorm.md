---
description:
  Prisma-inspired GraphQL query builder with automatic schema generation and
  live queries
---

# gqlorm

`gqlorm` is a Prisma-inspired GraphQL query builder that lets you fetch data
from your Cedar backend using an ORM-style API on the frontend. Instead of
hand-writing GraphQL documents, you write familiar Prisma-like queries and
gqlorm generates the GraphQL for you – complete with live-query support.

```tsx
// Before: writing GraphQL by hand
const QUERY = gql`
  query FindTodos @live {
    todos {
      id
      title
      body
      done
    }
  }
`

// With gqlorm: Prisma-style queries
const { data } = useLiveQuery((db) => db.todo.findMany())
```

:::caution

gqlorm is an **experimental** feature. Enable it in `cedar.toml` and expect APIs
to evolve as the feature matures.

:::

## What gqlorm provides

- **Auto-generated GraphQL types and resolvers** from your Prisma schema. No
  manual SDL required for basic reads, and mutations for the models you choose
- **ORM-style query builder** on the frontend: `db.todo.findMany()`,
  `db.post.findUnique({ where: { id: 1 } })`, etc.
- **Real-time data** using live queries. The `useLiveQuery` hook automatically
  adds the `@live` directive and React's reactivity updates your page. **Cedar
  detects changes at the database level**. When data changes, affected live
  queries are invalidated and re-fetched automatically. This makes updates
  agnostic to where the change originated: a GraphQL mutation, a background job,
  a direct database write, or an external service
- **Automatic auth scoping:** Queries and mutations require a logged-in user, and
  are scoped to the current user and organization when your schema includes
  membership fields
- **Sensitive-field filtering.** Fields like `password`, `secret`, and `token`
  are redacted from the GraphQL API by default

## Enabling gqlorm

The simplest way to enable gqlorm is to run the
`yarn cedar experimental setup-live-queries` command.

### Manual setup

If you want to do it manually, do this:

#### `cedar.toml` config

Add the experimental flag to your `cedar.toml`:

```toml title="cedar.toml"
[experimental.gqlorm]
enabled = true
```

When you run `yarn cedar dev` or `yarn cedar build`, Cedar generates three
artifacts in `.cedar/`:

| File                                           | Purpose                                                            |
| :--------------------------------------------- | :----------------------------------------------------------------- |
| `.cedar/gqlorm-schema.json`                    | Frontend model schema mapping model names to visible scalar fields |
| `.cedar/gqlorm/backend.ts`                     | Auto-generated GraphQL SDL and resolvers for the API side          |
| `.cedar/types/includes/web-gqlorm-models.d.ts` | TypeScript type declarations for the frontend query builder        |

Like everything else in `.cedar/`, these artifacts are generated automatically
and should not be edited by hand.

#### Frontend setup

Import the generated schema and call `configureGqlorm` once at app startup.
Typically you do this at the top of `App.tsx`:

```tsx title="web/src/App.tsx"
import { configureGqlorm } from '@cedarjs/gqlorm/setup'
import schema from '../../.cedar/gqlorm-schema.json' with { type: 'json' }

configureGqlorm({ schema })
```

`configureGqlorm` is idempotent and safe to call multiple times. Passing
`schema` lets the query builder know which scalar fields exist for each model,
so `useLiveQuery((db) => db.todo.findMany())` requests every visible field
instead of falling back to `id` only.

## Fetching data with `useLiveQuery`

`useLiveQuery` is the primary way to get real-time data on the web side. Pass it
a query function and it returns `{ data, loading, error }` just like a standard
GraphQL query hook. The query is annotated with `@live`, which registers it for
automatic invalidation. When data changes in your database, Cedar detects the
change and re-fetches any affected queries, no matter where the change came
from. A mutation from another user, a background job, even a direct SQL write
would trigger an update.

```tsx title="web/src/components/LiveTodos/LiveTodos.tsx"
import { useLiveQuery } from '@cedarjs/gqlorm/react/useLiveQuery'

const LiveTodos = () => {
  const { data, loading, error } = useLiveQuery((db) => db.todo.findMany())

  if (loading) {
    return <div>Loading...</div>
  }

  if (error) {
    return <div>Error: {error.message}</div>
  }

  if (!data || data.length === 0) {
    return <div>No todos yet</div>
  }

  return (
    <ul>
      {data.map((todo) => (
        <li key={todo.id}>{todo.title}</li>
      ))}
    </ul>
  )
}

export default LiveTodos
```

### Supported query operations

The query function supports the same read operations you know from Prisma:

| Operation           | Description                             | Example                                               |
| :------------------ | :-------------------------------------- | :---------------------------------------------------- |
| `findMany`          | List all matching records               | `db.todo.findMany()`                                  |
| `findUnique`        | Fetch a single record by unique field   | `db.todo.findUnique({ where: { id: 1 } })`            |
| `findFirst`         | Fetch the first matching record         | `db.todo.findFirst({ where: { done: true } })`        |
| `findUniqueOrThrow` | Like `findUnique` but throws if missing | `db.todo.findUniqueOrThrow({ where: { id: 1 } })`     |
| `findFirstOrThrow`  | Like `findFirst` but throws if missing  | `db.todo.findFirstOrThrow({ where: { done: true } })` |

`findFirst`, `findUniqueOrThrow`, and `findFirstOrThrow` are client-side
abstractions. They generate GraphQL queries against the same singular-model
field that `findUnique` uses. The only difference is how the result is handled:
`findUnique`/`findFirst` return `null` when no record matches, while
`findUniqueOrThrow`/`findFirstOrThrow` throw an error.

### Filtering and sorting

You can use `where`, `orderBy`, `take`, and `skip` just like Prisma:

```tsx
const { data } = useLiveQuery((db) =>
  db.post.findMany({
    where: { published: true },
    orderBy: { createdAt: 'desc' },
    take: 10,
  })
)
```

Complex `where` clauses with `AND`, `OR`, and operators like `gt`, `contains`,
etc are also supported:

```tsx
const { data } = useLiveQuery((db) =>
  db.post.findMany({
    where: {
      AND: [{ published: true }, { createdAt: { gt: '2024-01-01' } }],
    },
  })
)
```

### Selecting specific fields

Without an explicit `select`, `useLiveQuery` requests every visible scalar field
defined in the generated schema. To request only specific fields, pass a
`select` object:

```tsx
const { data } = useLiveQuery((db) =>
  db.todo.findMany({
    select: { id: true, title: true },
  })
)
```

## Query builder API (advanced)

If you need more control — for example to build a one-off GraphQL document
without React — you can use the query builder directly:

```ts
import { buildQuery, buildQueryFromFunction } from '@cedarjs/gqlorm'

// Build from model/operation/args
const graphqlQuery = buildQuery('todo', 'findMany', {
  where: { done: false },
})

// Build from a query function
const liveQuery = buildQueryFromFunction(
  (db) => db.todo.findUnique({ where: { id: 1 } }),
  { isLive: true }
)
```

Both return a `GraphQLQuery` object with `query` (string) and optional
`variables`.

## Controlling schema visibility

gqlorm decides which models and fields are exposed through a small set of rules
you control with documentation directives in `schema.prisma`.

### Hide a model

Add `/// @gqlorm hide` above the model to exclude it entirely:

```prisma title="api/db/schema.prisma"
/// @gqlorm hide
model InternalAuditLog {
  id        Int      @id @default(autoincrement())
  action    String
  createdAt DateTime @default(now())
}
```

Cedar's own `BackgroundJob` model and data migration models never get generated
queries or mutations. Write an SDL file for `BackgroundJob` if you want to show
your jobs to admins, for example.

### Make a model public

Generated queries require a logged-in user. Add `/// @gqlorm public` above a
model to let anyone read **all** of its records, even when they're logged out:

```prisma title="api/db/schema.prisma"
/// @gqlorm public
model Announcement {
  id    Int    @id @default(autoincrement())
  title String
}
```

This only affects reads. It also turns off the user and organization scoping
described [below](#auth-and-multi-tenancy) for the model's queries, but not for
its mutations.

### Generate mutations for a model

gqlorm only generates queries by default. Add `/// @gqlorm mutations` above a
model to also get mutations for creating, updating and deleting single records:

```prisma title="api/db/schema.prisma"
/// @gqlorm mutations
model SavedFilter {
  id     Int    @id @default(autoincrement())
  name   String
  userId Int
}
```

This generates `createSavedFilter`, `updateSavedFilter` and `deleteSavedFilter`.
The model needs an `@id` field, and a `userId` or `organizationId` field that
says who its records belong to. If the `organizationId` field is hidden there's no
create mutation, because users can't say which organization the record is for.
If there are no other visible fields for users to set, only the delete mutation is
generated.

:::warning

Users can create, update and delete all records they own, and set any visible
field on them. Don't generate mutations for models where owning a record grants
access to something, like a `UserRole` model with `userId` and `name` fields, or
the `OAuth` model that dbAuth uses. Write an SDL file and a service for those
instead.

:::

### Hide or show a field

Add `/// @gqlorm hide` or `/// @gqlorm show` above a field:

```prisma title="api/db/schema.prisma"
model User {
  id       Int    @id @default(autoincrement())
  email    String @unique
  /// @gqlorm hide
  apiKey   String // stays hidden even though it doesn't match the heuristic
  /// @gqlorm show
  metadata Json  // explicitly exposed even if the heuristic would hide it
}
```

### Sensitive-field heuristics

By default, gqlorm hides any scalar field whose lowercased name contains one of
these substrings:

`password`, `secret`, `token`, `hash`, `salt`, `apikey`, `secretkey`,
`encryptionkey`, `privatekey`

If a field is auto-hidden, Cedar prints a warning at build time telling you how
to confirm the hide (`/// @gqlorm hide`) or override it (`/// @gqlorm show`).

## Auth and multi-tenancy

All generated queries and mutations require a logged-in user, except queries for
models marked with [`/// @gqlorm public`](#make-a-model-public). What that user
gets access to depends on the fields in the model:

| Fields in the model                               | Queries return                                      | Mutations, if [turned on](#generate-mutations-for-a-model) |
| :------------------------------------------------ | :-------------------------------------------------- | :--------------------------------------------------------- |
| `userId`                                          | The user's own records                              | For the user's own records                                 |
| `organizationId`                                  | Records in organizations the user is a member of    | For records in those organizations                         |
| Both                                              | The user's own records in those organizations       | For the user's own records in those                        |
| Neither                                           | All records, to every logged-in user                | Not available                                              |
| `organizationId`, but there's no membership model | Nothing, unless the model also has a `userId` field | Not available                                              |

Scoping also works when the `userId` or `organizationId` field is hidden with
`/// @gqlorm hide`.

When Cedar generates the backend it prints a warning with the names of the models
that every logged-in user can read, and of those that get no queries. If the
access they get isn't what you want, you can:

- add a `userId` or `organizationId` field to the model
- write an SDL file for the model, to decide who can do what
- hide the model with `/// @gqlorm hide`
- make it readable by everyone with `/// @gqlorm public`

### The membership model

Organization scoping needs a model that says which users belong to which
organizations. By default that's a model named `Membership`, with `userId` and
`organizationId` fields.

Users can read their own memberships, but gqlorm never generates mutations
for the membership model. Who can join an organization or change a role is up to
your app, so write your own SDL and services for that.

### Configuring membership fields

If your schema uses different names, configure them in `cedar.toml`:

```toml title="cedar.toml"
[experimental.gqlorm]
enabled = true
membershipModel = "TeamMember"
membershipUserField = "memberId"
membershipOrganizationField = "teamId"
```

## How the backend works

Cedar generates `.cedar/gqlorm/backend.ts` during the build. This file:

1. Exports a `schema` object (a `gql` document) with GraphQL types for each
   visible model, `Query` fields for `findMany` and `findUnique`, and `Mutation`
   fields for models marked with `/// @gqlorm mutations`.
2. Exports a `createGqlormResolvers(db)` factory that returns resolver functions
   wired to your Prisma client.

The frontend query builder supports five operations (`findMany`, `findUnique`,
`findFirst`, `findUniqueOrThrow`, `findFirstOrThrow`), but the backend only
needs two GraphQL fields: a plural one (`models`) for `findMany`, and a singular
one (`model`) for the other four. `findFirst`, `findUniqueOrThrow`, and
`findFirstOrThrow` are client-side abstractions — the generated GraphQL queries
hit the same singular-model resolver as `findUnique`, and only differ in how the
result is handled (returning `null` vs. throwing).

A Babel plugin injects the `db` import into `api/src/functions/graphql.ts` and
passes it to `createGqlormResolvers`, so the generated resolvers are merged into
your GraphQL schema automatically.

If you already have a manually-written SDL file that defines a type with the
same name (e.g. `type Todo { ... }` anywhere in `api/src/graphql/`), gqlorm
skips generating that model to avoid duplicate-type errors.

## Limitations and known behavior

- **The query builder is read-only** — it supports `findMany`, `findUnique`,
  `findFirst`, etc. To use
  [generated mutations](#generate-mutations-for-a-model), write the GraphQL
  mutation yourself and use `useMutation`.
- **Scalar and enum fields only** — relation fields are excluded from the
  generated schema. You can still use `include` in the query builder, but nested
  relations default to selecting `id` only unless the schema is extended.
- **Live queries require a stateful server** — because `@live` uses Server-Sent
  Events, you cannot use live queries on serverless deploy targets like Netlify
  or Vercel without additional infrastructure. See the
  [Realtime docs](realtime.md) for details.
- **Experimental flag required** — all gqlorm behavior is gated behind
  `experimental.gqlorm.enabled`.

## Summary

gqlorm lets you treat your GraphQL API like a Prisma client on the frontend.
After enabling the (experimental) gqlorm feature, you can write:

```tsx
const { data } = useLiveQuery((db) => db.todo.findMany())
```

and Cedar handles the rest: generating the GraphQL document, keeping it in sync
with your schema, scoping it to the current user, and re-fetching automatically
when data changes in your database.

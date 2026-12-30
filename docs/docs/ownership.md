# User-Owned Data

In many apps, every row belongs to one user: a journal, a budget, a list of
recipes. `@cedarjs/ownership` makes your database queries only reach the rows of
the signed-in user, so your services don't have to filter by `userId`, and
forgetting to can't show somebody else's data.

```ts
// Only the current user's quests
export const quests = () => db.quest.findMany()
```

## When to use it

Ask one question: **will several people work with the same data?**

- **No:** use this package. It fits journals, habit trackers, personal finance,
  reading lists and single-player games.
- **Yes, or probably later:** use [organizations](tenancy.md) instead. They come
  with memberships, roles and invitations, which this package doesn't have. An
  app can give every new user an organization of their own, so nobody notices
  them until they invite somebody.

An app uses one of the two. They can't be combined.

## Setup

You need a `User` model with a [string id](tenancy.md#string-user-ids), which
`yarn cedar setup auth dbAuth` adds. Then run:

```shell
yarn cedar setup ownership
```

It reads your Prisma schema, and adds an extension to `db` that says who owns
the rows of each model:

```ts title="api/src/lib/db.ts"
import { createOwnershipExtension } from '@cedarjs/ownership'

export const db = prismaClient.$extends(
  createOwnershipExtension<typeof prismaClient>({
    models: {
      quest: 'userId',
      npc: 'userId',
      journalEntry: { through: 'quest' },
    },
    unscoped: ['user', 'userSession', 'userCredential'],
  })
)
```

| Option      | Description                                                                                                                                                                                                       |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `models`    | The models whose rows belong to a user, with the field that holds the user's id. Use `{ through: 'quest' }` for a row that belongs to a user through another row. That has to be a required relation.             |
| `unscoped`  | The models whose rows don't belong to one user. Queries on them reach every row. `User` and dbAuth's other models have to be here, because dbAuth reads them before it knows who the user is.                     |
| `getUserId` | Optional. Returns the id of the user whose rows queries can reach, or `undefined` when there is none. The default is `context.currentUser?.id`, so `getCurrentUser` in `api/src/lib/auth` has to return the `id`. |

Every model has to be in `models` or `unscoped`. When you add a model and forget
to, your app doesn't start, and the error tells you what to add. Keep this
extension last if `db` has several.

## What it does

| Query                                       | What happens                                                                                                                                              |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reads, updates and deletes                  | Only find the current user's rows. Somebody else's row is treated like one that doesn't exist.                                                            |
| Creates                                     | The new row has to belong to the current user. Prisma's types ask for the `userId`, so pass it.                                                           |
| Anything that points at another row         | That row has to belong to the current user too, whether you set `questGiverId` or use `connect`. A foreign key costs one extra query, to look the row up. |
| Lists that you `include`                    | Only have the current user's rows.                                                                                                                        |
| A single row through an `unscoped` model    | `db.user.findMany({ include: { profile: true } })` throws, because Prisma can't filter that row. Query it on its own instead: `db.profile.findFirst()`.   |
| Creating rows through the user              | `db.user.update({ data: { quests: { create } } })` throws. Create the quest on its own instead.                                                           |
| Replacing what a shared row is connected to | `db.tag.update({ data: { quests: { set } } })` throws, because it would disconnect other users' quests from the tag. Use `connect` and `disconnect`.      |
| Raw SQL                                     | Throws. Use `db.$forAllUsers()`, and write the filter yourself.                                                                                           |
| No signed-in user                           | Throws an `OwnershipError`, except for `unscoped` models.                                                                                                 |

Use `requireCurrentUserId()` for the `userId` of a new row:

```ts title="api/src/services/quests/quests.ts"
import { requireCurrentUserId } from '@cedarjs/ownership'

export const createQuest = ({ input }) =>
  db.quest.create({ data: { ...input, userId: requireCurrentUserId() } })

export const updateQuest = ({ id, input }) =>
  db.quest.update({ where: { id }, data: input })
```

Your GraphQL fields still need `@requireAuth`. It gives visitors a proper error,
and it protects everything that isn't a database query.

## Working for somebody else

Jobs, webhooks, seeds and scripts run without a signed-in user, so they have to
say whose rows they work with:

```ts
// One user's rows, whoever is signed in
db.$forUser(userId).quest.findMany()

// Every user's rows. Raw SQL works here too
db.$forAllUsers().quest.count()
```

Prefer `$forUser()`. With `$forAllUsers()` nothing is checked, so the code has
to filter by itself. A `tx` has neither of them; start the transaction on the
client you need: `db.$forUser(userId).$transaction(async (tx) => ...)`.

### Data that visitors can see

For a page that shows one user's public data, use `$forUser()` with a filter for
what's public:

```ts
export const publicQuests = ({ userId }) =>
  db.$forUser(userId).quest.findMany({ where: { isPublic: true } })
```

### AI assistants

An assistant that acts for a user should reach what that user can reach, and
nothing more. When it runs in the user's own request, it already does. When it
runs in a job, give its tools `db.$forUser(userId)`, with a `userId` that comes
from the job and never from the model's output.

An assistant with permissions of its own, or with access to several people's
data, is a member of a group. Use [organizations](tenancy.md) for that.

## Testing

`mockCurrentUser()` decides whose rows a test reaches:

```ts
scenario('one user can’t read another’s quests', async (scenario) => {
  mockCurrentUser({ id: scenario.user.eve.id })

  expect(await quest({ id: scenario.quest.ilsas.id })).toBeNull()
})
```

Scenarios can create rows for any user. The `db` in your tests is scoped too,
though, so check what happened to another user's rows with `db.$forAllUsers()`.
With `db`, `expect(await db.quest.count()).toBe(0)` can pass only because the
rows belong to somebody else.

## Limits

- A filter on an `unscoped` model can still ask about other users' rows:
  `db.user.findMany({ where: { quests: { some: { title } } } })` finds everyone
  with such a quest. Don't let users choose filters like that.
- Every user can change and delete the rows of an `unscoped` model. Deleting one
  also disconnects or deletes other users' rows that point at it, depending on
  the relation's `onDelete`. Check in your service who may do that.
- For a model with `through`, `updateMany` and `deleteMany` inside another write
  only work from the row it belongs through, such as `journalEntries` in a
  `quest.update()`. From any other row they throw.
- When a row of an `unscoped` model can only have one row connected to it, like a
  seat with one booking, `seat: { connect }` throws if the booking's `seatId` is
  optional. Prisma would take the seat from the booking that has it. Set
  `seatId` instead, which fails when the seat is taken.
- A row can be connected to another user's row, if that was done with
  `$forAllUsers()` or before you added ownership. Prisma can't filter a relation
  to a single row, so `include` and `select` then return that row, and a filter
  can match it. A nested `upsert` can update it, and a nested `connect`,
  `create` or `set` can disconnect it. A nested `update` or `delete` throws.
- The rows of one `createMany` don't see each other. To create
  [rows that point at each other](tenancy.md#rows-that-point-at-each-other),
  create the ones that are pointed at first.

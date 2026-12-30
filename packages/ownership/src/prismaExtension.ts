import { Prisma as PrismaExtension } from '@prisma/client/extension'

import { getAsyncStoreInstance } from '@cedarjs/context/dist/store.js'

import { getCurrentUserId } from './currentUser.js'
import { OwnershipError } from './errors.js'
import {
  createScoping,
  findField,
  pascalToCamel,
  readSchema,
} from './scoping.js'
import type {
  ExtendableClient,
  ModelNamesFor,
  ModelScope,
  RawSqlMethod,
  Schema,
  ScopeWording,
  UnscopedMembers,
} from './scoping.js'

export type { ModelNamesFor }

/**
 * What Prisma's types say about one model. It's how a delegate, like
 * `db.quest`, refers to its own fields.
 */
type ModelPayload<TClient, TModel extends keyof TClient> =
  TClient[TModel] extends Record<symbol, { types: { payload: infer Payload } }>
    ? Payload
    : never

type FieldNames<TPayload> = TPayload extends { scalars: infer Scalars }
  ? Extract<keyof Scalars, string>
  : string

type RelationNames<TPayload> = TPayload extends { objects: infer Objects }
  ? Extract<keyof Objects, string>
  : string

export interface OwnershipConfig<TClient> {
  /**
   * The models whose rows belong to one user, and how to find that user: the
   * field that holds the user's id (`'userId'`), or the relation to the row it
   * belongs to its user through (`{ through: 'quest' }`).
   */
  models: {
    [TModel in ModelNamesFor<TClient>]?:
      | FieldNames<ModelPayload<TClient, TModel>>
      | { through: RelationNames<ModelPayload<TClient, TModel>> }
  }
  /**
   * The models whose rows don't belong to one user. Queries on them reach every
   * row. Every model has to be in either `models` or `unscoped`, so a new one
   * can't be left out by mistake.
   */
  unscoped: ModelNamesFor<TClient>[]
  /**
   * Returns the id of the user whose rows queries can reach, or `undefined` when
   * there is none. Default: `context.currentUser?.id`.
   */
  getUserId?: () => string | undefined
}

const WORDING: ScopeWording = {
  packageName: '@cedarjs/ownership',
  factoryName: 'createOwnershipExtension',
  noun: 'user',
  belong: 'belong to the current user',
  belonging: 'that belongs to the current user',
  belongingToOthers: 'of different users',
  scopedMethod: '$forUser',
  scopedArgument: 'userId',
  unscopedMethod: '$forAllUsers',
  createError: (message) => new OwnershipError(message),
  createMissingScopeError: missingUserError,
}

function missingUserError(model: string): OwnershipError {
  const inRequest = getAsyncStoreInstance().getStore() !== undefined

  if (!inRequest) {
    return new OwnershipError(
      `Every "${model}" belongs to a user, and this code is running outside a ` +
        'request, so there is no current user. Use `db.$forUser(userId)` when ' +
        'it works for one user (a job or a webhook), or `db.$forAllUsers()` ' +
        'when it works for all of them on purpose (a seed, a data migration, ' +
        'an admin task).',
    )
  }

  return new OwnershipError(
    `Every "${model}" belongs to a user, and nobody is signed in. Add ` +
      '`@requireAuth` to the query or mutation. For data that visitors can ' +
      'see, use `db.$forUser(userId)` to read what belongs to one user, or ' +
      "`db.$forAllUsers()` to read everyone's.",
  )
}

/**
 * Checks `models` and `unscoped` against the schema, and returns how each
 * scoped model finds its owner. Every mistake stops the app when it starts,
 * instead of leaving rows without an owner's check.
 */
function resolveScopes(
  models: Record<string, ModelScope | undefined>,
  unscoped: string[],
  schema: Schema,
): Map<string, ModelScope> {
  const nameByAccessor = new Map(
    schema.modelNames.map((name) => [pascalToCamel(name), name]),
  )
  const scopes = new Map<string, ModelScope>()

  for (const [accessor, scope] of Object.entries(models)) {
    const name = nameByAccessor.get(accessor)
    if (name && scope !== undefined) {
      scopes.set(name, scope)
    }
  }

  const accessors = [...nameByAccessor.keys()]
  // A model that's set to `undefined` doesn't count as configured
  const owned = Object.keys(models).filter((name) => models[name] !== undefined)
  const configured = [...owned, ...unscoped]
  const unknown = configured.filter((name) => !nameByAccessor.has(name))
  const missing = accessors.filter((name) => !configured.includes(name))
  const duplicate = unscoped.filter((name) => owned.includes(name))

  if (unknown.length > 0) {
    throw new OwnershipError(
      `There is no model called ${quote(unknown)} for ` +
        'createOwnershipExtension() in api/src/lib/db. Expected one of: ' +
        `${accessors.join(', ')}.`,
    )
  }
  if (duplicate.length > 0) {
    throw new OwnershipError(
      `${quote(duplicate)} can't be in both \`models\` and \`unscoped\`.`,
    )
  }
  if (missing.length > 0) {
    throw new OwnershipError(
      `Who owns the rows of ${quote(missing)}? Tell ` +
        'createOwnershipExtension() in api/src/lib/db. Add the model to ' +
        "`models` with the field that holds the user's id (`'userId'`), or " +
        'with the relation it belongs to its user through (`{ through: ' +
        "'quest' }`). Add it to `unscoped` if its rows don't belong to one " +
        'user.',
    )
  }

  for (const [model, scope] of scopes) {
    checkScope(model, scope, scopes, schema)
  }

  return scopes
}

function checkScope(
  model: string,
  scope: ModelScope,
  scopes: Map<string, ModelScope>,
  { foreignKeysByModel, runtimeDataModel }: Schema,
) {
  if (typeof scope === 'string') {
    const field = findField(runtimeDataModel, model, scope)
    if (field?.kind !== 'scalar' || field.type !== 'String') {
      throw new OwnershipError(
        `"${model}.${scope}" has to be a \`String\` field in the Prisma ` +
          `schema that holds the id of the user that owns the "${model}".`,
      )
    }
    return
  }

  const seen = new Set<string>()
  let current = model
  let currentScope: ModelScope | undefined = scope

  while (typeof currentScope === 'object') {
    const { through } = currentScope
    const foreignKey = foreignKeysByModel
      .get(current)
      ?.find(({ relation }) => relation === through)

    if (!foreignKey?.isRequired) {
      throw new OwnershipError(
        `"${current}.${through}" has to be a required relation with its ` +
          `foreign key on "${current}". Otherwise a "${current}" could be ` +
          'without an owner. Add a field for the id of its user instead.',
      )
    }
    if (!scopes.has(foreignKey.target) || seen.has(current)) {
      throw new OwnershipError(
        `"${current}" belongs to a user through "${through}", and that ` +
          `"${foreignKey.target}" doesn't belong to a user.`,
      )
    }

    seen.add(current)
    current = foreignKey.target
    currentScope = scopes.get(current)
  }
}

function quote(names: string[]) {
  return names.map((name) => `"${name}"`).join(', ')
}

/**
 * The type of `db.$forAllUsers()`: `db`'s own type, with raw SQL typed the way
 * the un-extended client types it instead of as always throwing, on the client
 * and on its interactive transactions' `tx`. Every other member has exactly
 * `db`'s type, so a function can take either client.
 */
export type AllUsersClient<TDb, TClient> = Omit<
  TDb,
  RawSqlMethod | '$transaction' | '$forUser' | '$forAllUsers'
> &
  UnscopedMembers<TDb, TClient> & {
    $forUser(this: ExtendableClient, userId: string): TDb
    $forAllUsers(this: ExtendableClient): AllUsersClient<TDb, TClient>
  }

/**
 * Builds a Prisma Client extension that makes queries only reach the current
 * user's rows, and adds `db.$forUser(userId)` and `db.$forAllUsers()` for code
 * that works for somebody else.
 *
 * It should be the last extension on `db`: the clients that those two methods
 * return are built from the client this one extends, so an extension that's
 * added after it isn't on them, though their type says it is.
 */
export function createOwnershipExtension<TClient>(
  config: OwnershipConfig<TClient>,
) {
  return PrismaExtension.defineExtension((client) => {
    const schema = readSchema(client, WORDING)
    const scoping = createScoping(client, {
      wording: WORDING,
      schema,
      scopes: resolveScopes(config.models, config.unscoped.map(String), schema),
      allowUncheckedRelations: false,
    })

    // Both methods are typed by overload signatures. TypeScript infers `T` from
    // the client a call is made on, which an extension can't name in any other
    // way: the client type it gets is Prisma's generic one, not the app's. The
    // implementations build what the signatures describe.

    /** A client for one user's rows, whoever is signed in. */
    function $forUser<T extends ExtendableClient>(this: T, userId: string): T
    function $forUser(this: unknown, userId: string): unknown {
      scoping.assertNotTransaction(this)
      return buildScopedClient(() => userId)
    }

    /** A client that reaches every user's rows, and allows raw SQL. */
    function $forAllUsers<T extends ExtendableClient>(
      this: T,
    ): AllUsersClient<T, TClient>
    function $forAllUsers(this: unknown): unknown {
      scoping.assertNotTransaction(this)
      return allUsersClient
    }

    function buildScopedClient(getUserId: () => string | undefined) {
      return client.$extends({
        name: 'cedarjs-ownership',
        query: scoping.buildQueryExtension(getUserId),
        client: { $forUser, $forAllUsers, ...scoping.blockedRawSql },
      })
    }

    const allUsersClient = client.$extends({
      name: 'cedarjs-ownership-all-users',
      client: { $forUser, $forAllUsers },
    })

    return buildScopedClient(config.getUserId ?? getCurrentUserId)
  })
}

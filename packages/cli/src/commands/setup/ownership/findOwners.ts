import type * as DMMF from '@prisma/dmmf'

/**
 * Models that dbAuth and background jobs read when there is no current user:
 * to find out who is signing in, or because no request is involved.
 */
const FRAMEWORK_MODELS = [
  'User',
  'UserSession',
  'UserCredential',
  'OAuth',
  'EmailLink',
  'BackgroundJob',
]

/** Cedar's own bookkeeping table, which the extension leaves alone itself. */
const DATA_MIGRATION_MODEL = 'RW_DataMigration'

export interface Owners {
  /** The options for `createOwnershipExtension`. */
  models: Record<string, string | { through: string }>
  unscoped: string[]
  /** The models it can't tell the owner of, which the app has to decide on. */
  undecided: string[]
}

type Models = readonly Pick<DMMF.Model, 'name' | 'fields'>[]

/**
 * Finds out who owns the rows of each model. Only a model with one possible
 * owner gets one: a required relation to the id of `User`, or, for a model that
 * has no relation to `User`, to a row that belongs to a user.
 */
export function findOwners(models: Models): Owners {
  const owners: Owners = { models: {}, unscoped: [], undecided: [] }
  const remaining = new Map(models.map((model) => [model.name, model]))

  remaining.delete(DATA_MIGRATION_MODEL)

  for (const name of FRAMEWORK_MODELS) {
    if (remaining.delete(name)) {
      owners.unscoped.push(toAccessor(name))
    }
  }

  const userId = models
    .find(({ name }) => name === 'User')
    ?.fields.find(({ isId }) => isId)?.name
  // The models that belong to a user, also the ones with several ways to do so
  const owned = new Set<string>()

  for (const model of remaining.values()) {
    const toUser = getForeignKeys(model).filter(({ type }) => type === 'User')
    const [relation] = toUser

    if (toUser.length === 1 && relation.isRequired) {
      const fields = relation.relationFromFields ?? []
      if (fields.length === 1 && relation.relationToFields?.[0] === userId) {
        owned.add(model.name)
        owners.models[toAccessor(model.name)] = fields[0]
        remaining.delete(model.name)
      }
    }
  }

  const getOwnedParents = (model: Models[number]) => {
    const foreignKeys = getForeignKeys(model)
    return foreignKeys.some(({ type }) => type === 'User')
      ? []
      : foreignKeys.filter(({ isRequired, type }) => {
          return isRequired && owned.has(type)
        })
  }

  // Each round finds the models that belong to the ones from the round before
  let previousSize
  do {
    previousSize = owned.size
    for (const model of remaining.values()) {
      if (getOwnedParents(model).length > 0) {
        owned.add(model.name)
      }
    }
  } while (owned.size > previousSize)

  for (const model of remaining.values()) {
    const parents = getOwnedParents(model)
    if (parents.length === 1) {
      owners.models[toAccessor(model.name)] = { through: parents[0].name }
      remaining.delete(model.name)
    }
  }

  owners.undecided = [...remaining.keys()].map(toAccessor)

  return owners
}

/** The relations that `model` holds the foreign key of. */
function getForeignKeys({ fields }: Pick<DMMF.Model, 'fields'>) {
  return fields.filter(
    ({ relationFromFields }) => (relationFromFields?.length ?? 0) > 0,
  )
}

/** The name of a model on the Prisma Client: `journalEntry` */
function toAccessor(model: string) {
  return model.charAt(0).toLowerCase() + model.slice(1)
}

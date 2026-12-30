import { Prisma as PrismaExtension } from '@prisma/client/extension'

import { context } from '@cedarjs/context'
import { getAsyncStoreInstance } from '@cedarjs/context/dist/store.js'
import {
  createScoping,
  pascalToCamel,
  readSchema,
} from '@cedarjs/ownership/scoping'
import type {
  ExtendableClient,
  ModelNamesFor,
  RawSqlMethod,
  ScopeWording,
  UnscopedMembers,
} from '@cedarjs/ownership/scoping'

import { getCurrentOrg } from './context.js'
import { TenantScopeError } from './errors.js'

export type { ModelNamesFor }

export interface TenancyConfig<TClient> {
  /**
   * The column name on every tenant-owned model that stores the
   * organization id. Default: `'organizationId'`.
   */
  tenantField?: string
  /**
   * Either the exact list of tenant-owned models, or every model except the
   * ones listed in `allExcept`. `allExcept` is the safer default for an app:
   * a model added later is scoped automatically instead of silently staying
   * unscoped because it was never added to an explicit list. Cedar's own
   * `RW_DataMigration` model is never tenant-owned in either form.
   */
  models: ModelNamesFor<TClient>[] | { allExcept: ModelNamesFor<TClient>[] }
  /**
   * Returns the current tenant id, or `undefined` when none is in scope.
   * Default: reads `context.currentOrg?.id` from `@cedarjs/context`.
   */
  getTenantId?: () => string | undefined
}

/**
 * Resolves `config.models` (camelCase accessor names, either an explicit
 * list or an `allExcept` list) against the client's PascalCase model names,
 * returning the set of tenant-owned PascalCase model names.
 *
 * Throws for any configured name that does not match a runtime model, so a
 * typo in `models` or `allExcept` stops the app at startup instead of
 * silently leaving a model un-scoped.
 */
function resolveTenantModelNames<TClient>(
  modelsConfig: TenancyConfig<TClient>['models'],
  allModelNames: string[],
): Set<string> {
  const allAccessorNames = new Set(allModelNames.map(pascalToCamel))

  if (Array.isArray(modelsConfig)) {
    const configured = new Set(modelsConfig.map((name) => String(name)))
    const unknown = [...configured].filter(
      (name) => !allAccessorNames.has(name),
    )
    if (unknown.length > 0) {
      throw new TenantScopeError(
        `Unknown model${unknown.length > 1 ? 's' : ''} in tenancy ` +
          `config.models: ${unknown.join(', ')}. Expected one of: ` +
          `${[...allAccessorNames].join(', ')}.`,
      )
    }
    return new Set(
      allModelNames.filter((name) => configured.has(pascalToCamel(name))),
    )
  }

  const excluded = new Set(modelsConfig.allExcept.map((name) => String(name)))
  const unknown = [...excluded].filter((name) => !allAccessorNames.has(name))
  if (unknown.length > 0) {
    throw new TenantScopeError(
      `Unknown model${unknown.length > 1 ? 's' : ''} in tenancy ` +
        `config.models.allExcept: ${unknown.join(', ')}. Expected one of: ` +
        `${[...allAccessorNames].join(', ')}.`,
    )
  }
  return new Set(
    allModelNames.filter((name) => !excluded.has(pascalToCamel(name))),
  )
}

/**
 * A query on a tenant-owned model with nothing in scope means one of three
 * things, and the way out differs for each, so the message says which one
 * this is rather than listing all three every time. What separates them is
 * how much request state there is: no request context at all, a request with
 * nobody signed in, or a signed-in user whose request named no organization.
 */
function tenantScopeError(model: string): TenantScopeError {
  const inRequest = getAsyncStoreInstance().getStore() !== undefined

  if (!inRequest) {
    return new TenantScopeError(
      `"${model}" is tenant-owned, and this code is running outside a ` +
        'request, so there is no organization in scope. Use ' +
        '`db.$forOrg(organizationId)` when the organization is known (a job ' +
        'or a webhook), or `db.$withoutTenant()` when the code works across ' +
        'organizations on purpose (a seed, a data migration, an admin task).',
    )
  }

  if (!context.currentUser) {
    return new TenantScopeError(
      `"${model}" is tenant-owned, and this request has nobody signed in, ` +
        "so no organization was resolved for it. Read one organization's " +
        'data for an anonymous visitor with `db.$forOrg(organizationId)`, ' +
        'which names the organization explicitly.',
    )
  }

  return new TenantScopeError(
    `"${model}" is tenant-owned, and the signed-in user has no organization ` +
      'in scope for this request. Either the request carried no `cedar-org` ' +
      'header, which queries made outside an organization route and functions not ' +
      'wrapped in `withTenancy` do not, or the user has no membership yet ' +
      'and needs one before they can read tenant-owned data.',
  )
}

const WORDING: ScopeWording = {
  packageName: '@cedarjs/tenancy',
  factoryName: 'createTenancyExtension',
  noun: 'organization',
  belong: 'be in the current organization',
  belonging: 'in the current organization',
  belongingToOthers: 'in different organizations',
  scopedMethod: '$forOrg',
  scopedArgument: 'organizationId',
  unscopedMethod: '$withoutTenant',
  createError: (message) => new TenantScopeError(message),
  createMissingScopeError: tenantScopeError,
}

/**
 * The type of `db.$withoutTenant()`: `db`'s own type, with raw SQL typed the
 * way the un-extended client types it instead of as always throwing, on the
 * client and on its interactive transactions' `tx`. Every other member, the
 * models included, has exactly `db`'s type, so code can take either client
 * without the two forming a union TypeScript can't call model methods on.
 */
export type UnscopedClient<TDb, TClient> = Omit<
  TDb,
  RawSqlMethod | '$transaction' | '$forOrg' | '$withoutTenant'
> &
  UnscopedMembers<TDb, TClient> & {
    $forOrg(this: ExtendableClient, organizationId: string): TDb
    $withoutTenant(this: ExtendableClient): UnscopedClient<TDb, TClient>
  }

/**
 * Builds a Prisma Client extension that scopes every operation on a
 * tenant-owned model to the tenant id `config.getTenantId()` (or the
 * default reader of `context.currentOrg?.id`) returns, and adds
 * `db.$forOrg(organizationId)` / `db.$withoutTenant()` escape hatches.
 *
 * Every client the escape hatches return carries them too, and
 * `db.$forOrg(id)` has the same type as `db`: TypeScript takes that type from
 * the client the method is called on (`this`). So the tenancy extension
 * should be the last one `db` is extended with; one added after it would be
 * in the type of a `$forOrg` client but not on the client itself.
 *
 * See `docs/implementation-plans/2026-08-26-multi-tenancy.md` ("Layer 1")
 * for the full behavior table this implements.
 */
export function createTenancyExtension<TClient>(
  config: TenancyConfig<TClient>,
) {
  const tenantField = config.tenantField ?? 'organizationId'
  const getTenantId = config.getTenantId ?? (() => getCurrentOrg()?.id)

  return PrismaExtension.defineExtension((client) => {
    const schema = readSchema(client, WORDING)
    const tenantModels = resolveTenantModelNames(
      config.models,
      schema.modelNames,
    )
    const scoping = createScoping(client, {
      wording: WORDING,
      schema,
      scopes: new Map([...tenantModels].map((model) => [model, tenantField])),
      allowUncheckedRelations: true,
    })

    // `$forOrg` and `$withoutTenant` are typed by overload signatures rather
    // than their implementations: TypeScript infers `T` from the client a
    // call is made on (`db`, or a client `$forOrg` returned), which a
    // Prisma Client extension has no other way to name, since the client
    // type the extension callback gets is Prisma's generic one, not the
    // app's. The implementations build the client the signatures describe:
    // the same client `db` was built from, extended the same way (except
    // `$withoutTenant` doesn't scope), so the claim is kept here, in one
    // place, instead of in casts at every caller.

    /**
     * A client scoped to `organizationId` regardless of request context —
     * for background jobs, webhooks, and other code that knows the tenant
     * but doesn't run inside a request.
     */
    function $forOrg<T extends ExtendableClient>(
      this: T,
      organizationId: string,
    ): T
    function $forOrg(this: unknown, organizationId: string): unknown {
      scoping.assertNotTransaction(this)
      return buildScopedClient(() => organizationId)
    }

    /**
     * An unscoped client for code that intentionally reads or writes across
     * organizations: seeds, data migrations, admin tooling. Nothing here is
     * scoped, and raw SQL is allowed.
     */
    function $withoutTenant<T extends ExtendableClient>(
      this: T,
    ): UnscopedClient<T, TClient>
    function $withoutTenant(this: unknown): unknown {
      scoping.assertNotTransaction(this)
      return unscopedClient
    }

    function buildScopedClient(tenantIdSource: () => string | undefined) {
      return client.$extends({
        name: 'cedarjs-tenancy',
        query: scoping.buildQueryExtension(tenantIdSource),
        client: { $forOrg, $withoutTenant, ...scoping.blockedRawSql },
      })
    }

    const unscopedClient = client.$extends({
      name: 'cedarjs-tenancy-unscoped',
      client: { $forOrg, $withoutTenant },
    })

    return buildScopedClient(getTenantId)
  })
}

import type { A } from 'ts-toolbelt'

/**
 * Use this function to define your scenario.
 *
 * @example
 * export const standard = defineScenario({
 *   user: {
 *     dom: {
 *       data: { name: 'Dom Saadi', email: 'dom@cedarjs.com' },
 *     },
 *   },
 *   post: {
 *     first: (scenario) => ({
 *       data: { title: 'First Post', authorId: scenario.user.dom.id },
 *     }),
 *   },
 * })
 *
 * export type StandardScenario = typeof standard
 */
export const defineScenario: DefineScenario = (data) => {
  return data
}

/**
 * @example
 * {
 *   dannyUser: {
 *     data: {
 *       id: 1,
 *       name: 'Danny',
 *     },
 *   },
 * }
 *
 * @example
 *   krisUser: (scenario) => {
 *     return {
 *       data: {
 *         id: 2,
 *         name: 'Kris',
 *       },
 *     }
 *   }
 */
type ScenarioDefinitionMap<
  PrismaCreateType extends { data: any },
  ModelName extends string | number | symbol = string | number | symbol,
  TKeys extends string | number | symbol = string | number | symbol,
> = Record<
  TKeys,
  | A.Compute<PrismaCreateType>
  | ((
      scenario: Record<ModelName, Record<TKeys, any>>,
    ) => A.Compute<PrismaCreateType>)
>

// -----
// The types below are used to provide global types for scenario and defineScenario, used in testing
// ---

type Key = string | number | symbol

/** `Prisma.TypeMap`'s models, by the name they have on `db` */
type Models<TTypeMap> = TTypeMap extends { model: infer TModels }
  ? {
      [
        TModelName in keyof TModels as TModelName extends string
          ? Uncapitalize<TModelName>
          : never
      ]: TModels[TModelName]
    }
  : never

type CreateArgs<TModel> = TModel extends {
  operations: { create: { args: infer TArgs } }
}
  ? TArgs
  : never

/**
 * A created record, with all its fields.
 *
 * The types don't keep track of the `select`, `omit` and `include` of each
 * record. Fields that a record leaves out are still in its type. Relations
 * (and composite types) are `any`, for the scenarios that ask for them.
 */
type CreatedRecord<TModel> = TModel extends {
  payload: {
    scalars: infer TScalars
    objects: infer TRelations
    composites: infer TComposites
  }
}
  ? TScalars & Record<keyof TRelations | keyof TComposites, any>
  : never

/**
 * What one record in a scenario can be: arguments for Prisma's `create`, or a
 * function that returns them. `TCreateArgs` is `never` unless it's passed to
 * `defineScenario` as a type argument.
 */
type ScenarioEntry<TTypeMap, TCreateArgs, TModelName, TScenario> = [
  TCreateArgs,
] extends [never]
  ? TModelName extends keyof Models<TTypeMap>
    ? | CreateArgs<Models<TTypeMap>[TModelName]>
      | ((scenario: TScenario) => CreateArgs<Models<TTypeMap>[TModelName]>)
    : `${TModelName & string} is not a Prisma model`
  : TCreateArgs | ((scenario: TScenario) => TCreateArgs)

/** The records a function in the scenario can use */
type AvailableRecords<
  TTypeMap,
  TCreateArgs,
  TModelNames extends Key,
  TKeys extends Key,
> = [TCreateArgs] extends [never]
  ? {
      [TModelName in TModelNames & keyof Models<TTypeMap>]: Record<
        TKeys,
        CreatedRecord<Models<TTypeMap>[TModelName]>
      >
    }
  : Record<TModelNames, Record<TKeys, any>>

/**
 * `defineScenario` for a project with a Prisma client.
 *
 * Without type arguments `TScenario` is inferred, and each entry is checked
 * against the create args of its own model. With type arguments (one to
 * three), all entries are checked against `TCreateArgs`.
 *
 * This is one signature instead of two overloads because TypeScript reports
 * the errors of overloads at the call, and not at the field that's wrong.
 */
interface DefineScenarioForModels<TTypeMap> {
  <
    TCreateArgs extends { data: any } = never,
    TModelNames extends Key = Key,
    TKeys extends Key = Key,
    TScenario = Record<TModelNames, Record<TKeys, unknown>>,
  >(
    scenario: {
      [TModelName in keyof TScenario]: {
        [TKey in keyof TScenario[TModelName]]: ScenarioEntry<
          TTypeMap,
          NoInfer<TCreateArgs>,
          TModelName,
          AvailableRecords<TTypeMap, TCreateArgs, TModelNames, TKeys>
        >
      }
    } & {
      // Only here to infer `TModelNames` and `TKeys`. The functions in a
      // scenario need them before `TScenario` is known.
      [TModelName in TModelNames]?: { [TKey in TKeys]?: unknown }
    },
  ): [TCreateArgs] extends [never]
    ? {
        [TModelName in keyof TScenario]: Record<
          keyof TScenario[TModelName],
          TModelName extends keyof Models<TTypeMap>
            ? CreatedRecord<Models<TTypeMap>[TModelName]>
            : never
        >
      }
    : Record<TModelNames, Record<TKeys, any>>
}

// Note that the generics are **inside** the interface
// This is so we can assign it to a const when we generate scenarios.d.ts
interface UntypedDefineScenario {
  <
    PrismaCreateType extends { data: any },
    ModelName extends string | number | symbol = string | number | symbol,
    TKeys extends string | number | symbol = string | number | symbol,
  >(
    scenarioMap: Record<
      ModelName,
      ScenarioDefinitionMap<PrismaCreateType, ModelName, TKeys>
    >,
  ): Record<ModelName, Record<TKeys, any>>
}

/**
 * The type of `defineScenario`. The types that Cedar generates for a project
 * pass the project's `Prisma.TypeMap`. Without it (or when it's `any`, because
 * it couldn't be resolved) the models aren't known.
 */
export type DefineScenario<TTypeMap = any> = 0 extends 1 & TTypeMap
  ? UntypedDefineScenario
  : DefineScenarioForModels<TTypeMap>

/**
 * Type of data seeded by the scenario, for scenarios that pass type arguments
 * to `defineScenario`. Without type arguments, `typeof standard` is the type of
 * the seeded data.
 *
 * @example
 * import type { Prisma, Product } from 'src/lib/db'
 *
 * export const standard = defineScenario<Prisma.ProductCreateArgs>({
 *   product: {
 *     shirt: {
 *       data: { id: 55, price: 10 },
 *     },
 *   },
 * })
 *
 * export type StandardScenario = ScenarioData<Product, 'product'>
 *
 * // You can also define each of the keys in your scenario, so you get stricter type checking
 * export type StandardScenario = ScenarioData<Product, 'product', 'shirt'>
 */
export declare type ScenarioData<
  TModel, // the prisma model, imported from @prisma/client e.g. "Product"
  TName extends string | number = string | number, // (optional) name of the prisma model e.g. "product"
  TKeys extends string | number = string | number, // (optional) name of each of the seeded scenarios e.g. "shirt"
> = Record<TName, Record<TKeys, TModel>>

interface TestFunctionWithScenario<TData> {
  (scenario?: TData): Promise<void>
}

interface DescribeBlockWithGetScenario<TData> {
  (getScenario: () => TData): void
}

export interface Scenario {
  (title: string, testFunction: TestFunctionWithScenario<any>): void
}

// Overload scenario function for namedScenario
export interface Scenario {
  (
    namedScenario: string,
    title: string,
    testFunction: TestFunctionWithScenario<any>,
  ): void
}

export interface Scenario {
  only: Scenario
}

export interface DescribeScenario {
  <TData = any>(
    title: string,
    describeBlock: DescribeBlockWithGetScenario<TData>,
  ): void
}

export interface DescribeScenario {
  <TData>(
    title: string,
    describeBlock: DescribeBlockWithGetScenario<TData>,
  ): void
}

// Overload for namedScenario
export interface DescribeScenario {
  <TData>(
    namedScenario: string,
    title: string,
    describeBlock: DescribeBlockWithGetScenario<TData>,
  ): void
}

export interface DescribeScenario {
  only: DescribeScenario
}

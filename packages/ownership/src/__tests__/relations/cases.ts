/**
 * Every kind of relation, between every kind of model. `buildSchema()` returns
 * a Prisma schema with a pair of models for each of them, and
 * `relations.test.ts` runs its queries on them.
 */

/**
 * Whose rows a model has:
 *
 * - `own`: one user's, by its `userId`.
 * - `through`: one user's, through its `parent`.
 * - `parent`: like `own`, and the `through` model on the other side of the
 *   relation belongs to its user through this one.
 * - `shared`: all users'.
 */
export type Ownership = 'own' | 'through' | 'parent' | 'shared'

interface Shape {
  /** The model that the foreign key is on. */
  foreignKey: 'source' | 'target' | 'none'
  isRequired: boolean
  isUnique: boolean
}

export interface RelationCase {
  name: string
  source: string
  sourceOwnership: Ownership
  target: string
  targetOwnership: Ownership
  shape: Shape
  /** The relation's field on the source. */
  field: string
  /** The relation's field on the target. */
  oppositeField: string
  /** The model that `through` rows belong to their user through. */
  parent: string
  /** The table of a many-to-many relation, and its columns. */
  joinTable: { name: string; source: 'A' | 'B'; target: 'A' | 'B' }
}

export interface RelationModel {
  name: string
  ownership: Ownership
  parent: string
}

const PAIRS: [source: Ownership, target: Ownership][] = [
  ['own', 'own'],
  ['own', 'through'],
  ['own', 'shared'],
  ['through', 'own'],
  ['through', 'through'],
  ['through', 'shared'],
  ['shared', 'own'],
  ['shared', 'through'],
  ['parent', 'through'],
]

const SHAPES: Shape[] = [
  { foreignKey: 'source', isRequired: true, isUnique: false },
  { foreignKey: 'source', isRequired: false, isUnique: false },
  { foreignKey: 'source', isRequired: true, isUnique: true },
  { foreignKey: 'source', isRequired: false, isUnique: true },
  { foreignKey: 'target', isRequired: true, isUnique: false },
  { foreignKey: 'target', isRequired: false, isUnique: false },
  { foreignKey: 'target', isRequired: true, isUnique: true },
  { foreignKey: 'target', isRequired: false, isUnique: true },
  { foreignKey: 'none', isRequired: false, isUnique: false },
]

/** The shapes of a relation from a model to itself. */
const SELF_SHAPES = SHAPES.filter(
  ({ foreignKey, isRequired }) => foreignKey !== 'target' && !isRequired,
)

function describeShape({ foreignKey, isRequired, isUnique }: Shape): string {
  if (foreignKey === 'none') {
    return 'many-to-many'
  }
  const kind = isUnique ? 'one-to-one' : 'one-to-many'
  const optionality = isRequired ? 'required' : 'optional'
  return `${kind}, ${optionality}, foreign key on the ${foreignKey}`
}

export const relationCases: RelationCase[] = []
export const relationModels: RelationModel[] = []

const models: string[] = []
const backRelations: Record<string, string[]> = { User: [], Folder: [] }

function addModel(name: string, fields: string[]): void {
  models.push(`model ${name} {\n  ${fields.join('\n  ')}\n}`)
}

/**
 * The fields of a model, except for the relation that's tested. `Decoy` uses
 * the same relation name for another pair of models, and comes before it.
 */
function getCommonFields(
  { name, ownership, parent }: RelationModel,
  id: number,
): string[] {
  const fields = ['id String @id @default(uuid(7))', 'name String']

  if (ownership === 'through') {
    // `Folder` isn't on the other side of the relation that's tested, so this
    // relation doesn't need a name
    const relationName = parent === 'Folder' ? '' : `"Parent${id}", `

    backRelations[parent]?.push(`${name} ${name}[]`)
    fields.push(
      `parent ${parent} @relation(${relationName}fields: [parentId], references: [id])`,
      'parentId String',
    )
  } else if (ownership !== 'shared') {
    backRelations.User.push(`${name} ${name}[]`)
    fields.push(
      'user User @relation(fields: [userId], references: [id])',
      'userId String',
    )
  }

  fields.push(`decoys Decoy${id}${name}[] @relation("Relation${id}")`)
  addModel(`Decoy${id}${name}`, [
    'id String @id',
    `row ${name} @relation("Relation${id}", fields: [rowId], references: [id])`,
    'rowId String',
  ])

  return fields
}

/** The two sides of a relation, for a model called `source` and `target`. */
function getRelationFields(
  id: number,
  { foreignKey, isRequired, isUnique }: Shape,
  source: string,
  target: string,
) {
  const relation = `"Relation${id}"`
  const optional = isRequired ? '' : '?'
  const withForeignKey = (field: string, model: string) => [
    `${field} ${model}${optional} @relation(${relation}, fields: [${field}Id], references: [id])`,
    `${field}Id String${optional}${isUnique ? ' @unique' : ''}`,
  ]
  const withoutForeignKey = (field: string, model: string) => [
    `${field} ${model}${isUnique ? '?' : '[]'} @relation(${relation})`,
  ]

  return {
    source: (foreignKey === 'source' ? withForeignKey : withoutForeignKey)(
      'target',
      target,
    ),
    target: (foreignKey === 'target' ? withForeignKey : withoutForeignKey)(
      'source',
      source,
    ),
  }
}

for (const [sourceOwnership, targetOwnership] of PAIRS) {
  for (const shape of SHAPES) {
    const id = relationCases.length + 1
    const source = `Source${id}`
    const target = `Target${id}`
    const parent = sourceOwnership === 'parent' ? source : 'Folder'
    const sourceModel = { name: source, ownership: sourceOwnership, parent }
    const targetModel = { name: target, ownership: targetOwnership, parent }
    const fields = getRelationFields(id, shape, source, target)

    relationModels.push(sourceModel, targetModel)
    addModel(source, [
      ...getCommonFields(sourceModel, id),
      ...(sourceOwnership === 'parent'
        ? [`children ${target}[] @relation("Parent${id}")`]
        : []),
      ...fields.source,
    ])
    addModel(target, [...getCommonFields(targetModel, id), ...fields.target])
    relationCases.push({
      name: `${sourceOwnership} to ${targetOwnership}, ${describeShape(shape)}`,
      source,
      sourceOwnership,
      target,
      targetOwnership,
      shape,
      field: 'target',
      oppositeField: 'source',
      parent,
      joinTable: { name: `_Relation${id}`, source: 'A', target: 'B' },
    })
  }
}

for (const ownership of ['own', 'through'] as const) {
  for (const shape of SELF_SHAPES) {
    const id = relationCases.length + 1
    const name = `Self${id}`
    const model = { name, ownership, parent: 'Folder' }
    const fields = getRelationFields(id, shape, name, name)

    relationModels.push(model)
    addModel(name, [
      ...getCommonFields(model, id),
      ...fields.source,
      ...fields.target,
    ])

    const relationCase = {
      source: name,
      sourceOwnership: ownership,
      target: name,
      targetOwnership: ownership,
      parent: 'Folder',
    }
    const isManyToMany = shape.foreignKey === 'none'
    relationCases.push(
      {
        ...relationCase,
        name: `${ownership} to itself, ${describeShape(shape)}`,
        shape,
        field: 'target',
        oppositeField: 'source',
        // Prisma sorts the two fields, and column A has the rows of the first
        joinTable: { name: `_Relation${id}`, source: 'B', target: 'A' },
      },
      {
        ...relationCase,
        name: `${ownership} to itself, the other side of ${describeShape(shape)}`,
        shape: isManyToMany ? shape : { ...shape, foreignKey: 'target' },
        field: 'source',
        oppositeField: 'target',
        joinTable: { name: `_Relation${id}`, source: 'A', target: 'B' },
      },
    )
  }
}

export const unscopedModels = [
  'User',
  ...models
    .map((model) => /^model (Decoy\w+)/.exec(model)?.[1])
    .filter((name): name is string => name !== undefined),
  ...relationModels
    .filter(({ ownership }) => ownership === 'shared')
    .map(({ name }) => name),
]

export function buildSchema(): string {
  return [
    'datasource db {\n  provider = "sqlite"\n}',
    'generator client {\n  provider = "prisma-client"\n  output = "./client"\n}',
    `model User {\n  id String @id\n  folders Folder[]\n  ${backRelations.User.join('\n  ')}\n}`,
    'model Folder {\n  id String @id\n  user User @relation(fields: [userId], references: [id])\n  userId String\n  ' +
      `${backRelations.Folder.join('\n  ')}\n}`,
    ...models,
    '',
  ].join('\n\n')
}

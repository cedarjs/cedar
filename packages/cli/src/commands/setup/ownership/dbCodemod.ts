import j from 'jscodeshift'

import type { Owners } from './findOwners.js'

/**
 * Extends `api/src/lib/db.ts`'s `db` export with `@cedarjs/ownership`'s Prisma
 * extension:
 *
 *   export const db = prismaClient.$extends(
 *     createOwnershipExtension<typeof prismaClient>({
 *       models: { quest: 'userId', journalEntry: { through: 'quest' } },
 *       unscoped: ['user'],
 *     }),
 *   )
 *
 * It's added after any other `$extends`. `options.owners` has the models. A
 * JavaScript file doesn't get the type argument.
 *
 * Throws `CEDAR_CODEMOD_ERR_TENANCY` when `db` already has the tenancy
 * extension, `CEDAR_CODEMOD_ERR_OLD_FORMAT` when it's an inline
 * `new PrismaClient()`, and `CEDAR_CODEMOD_ERR_DB_SHAPE_NOT_FOUND` when there is
 * no `db` export.
 */
export default function transform(
  fileInfo: j.FileInfo,
  _api: j.API,
  options: j.Options,
) {
  const root = j.withParser('tsx')(fileInfo.source)
  const calls = (name: string) =>
    root.find(j.CallExpression, { callee: { name } }).length > 0

  if (calls('createOwnershipExtension')) {
    return fileInfo.source
  }
  if (calls('createTenancyExtension')) {
    throw new Error('CEDAR_CODEMOD_ERR_TENANCY')
  }

  let found = false

  root
    .find(j.VariableDeclaration, { declarations: [{ id: { name: 'db' } }] })
    .forEach((path) => {
      const declaration = path.node.declarations[0]

      if (!j.VariableDeclarator.check(declaration)) {
        return
      }
      if (j.NewExpression.check(declaration.init)) {
        throw new Error('CEDAR_CODEMOD_ERR_OLD_FORMAT')
      }
      if (!j.Expression.check(declaration.init)) {
        return
      }

      found = true
      declaration.init = j.callExpression(
        j.memberExpression(declaration.init, j.identifier('$extends')),
        [j.callExpression(j.identifier('createOwnershipExtension'), [])],
      )
    })

  if (!found) {
    throw new Error('CEDAR_CODEMOD_ERR_DB_SHAPE_NOT_FOUND')
  }

  root
    .find(j.ImportDeclaration)
    .at(-1)
    .insertAfter(
      j.importDeclaration(
        [j.importSpecifier(j.identifier('createOwnershipExtension'))],
        j.literal('@cedarjs/ownership'),
      ),
    )

  const { models, unscoped }: Owners = options.owners

  // JavaScript has no type arguments. It would parse this one as comparisons
  const typeArgument = /\.[cm]?tsx?$/.test(fileInfo.path)
    ? '<typeof prismaClient>'
    : ''

  // Added as text, for the type argument, and so that Prettier can keep the
  // options on as few lines as possible. The call is only in the file once.
  return root
    .toSource()
    .replace(
      'createOwnershipExtension()',
      `createOwnershipExtension${typeArgument}({\n` +
        `models: ${JSON.stringify(models)},\n` +
        `unscoped: ${JSON.stringify(unscoped)} })`,
    )
}

import MagicString from 'magic-string'
import { parseSync, Visitor } from 'oxc-parser'

/**
 * Makes `createGraphQLHandler(__cedar_graphqlOptions)` wait with creating its
 * GraphQL server until the handler is called.
 *
 * The dev middleware serves GraphQL with a server it creates from
 * `__cedar_graphqlOptions`, so it doesn't call the handler. The handler's own
 * server would exit the dev process if there's an error in the schema.
 *
 * Expects code that `applyGraphqlOptionsExtract` has transformed. Returns null
 * if there is no such call.
 */
export function applyLazyGraphqlHandler(code: string): string | null {
  if (!code.includes('__cedar_graphqlOptions')) {
    return null
  }

  const { program } = parseSync('graphql.ts', code, {
    // 'ts' parses JS too
    lang: 'ts',
    sourceType: 'module',
  })

  const s = new MagicString(code)

  new Visitor({
    CallExpression(node) {
      const [options] = node.arguments

      if (
        node.callee.type === 'Identifier' &&
        options?.type === 'Identifier' &&
        options.name === '__cedar_graphqlOptions'
      ) {
        s.appendLeft(
          node.start,
          '((handler) => (...args) => (handler ??= ',
        ).appendRight(node.end, ')(...args))()')
      }
    },
  }).visit(program)

  return s.hasChanged() ? s.toString() : null
}

import { parse as parsePath } from 'node:path'

import babelGenerator from '@babel/generator'
import { parse } from '@babel/parser'
import * as t from '@babel/types'
import {
  getOperationAST,
  Kind,
  OperationTypeNode,
  parse as parseGraphQL,
  separateOperations,
  visit,
} from 'graphql'
import type { Plugin } from 'vite'

// This plugin is used both by prerender (ESM) and vite (CJS in current Cedar
// apps), that's why we need to do this
const generate = babelGenerator.default || babelGenerator

// A cell can export the declarations below.
const EXPECTED_EXPORTS_FROM_CELL = [
  'beforeQuery',
  'QUERY',
  'FRAGMENT',
  'data',
  'isEmpty',
  'afterQuery',
  'Loading',
  'Success',
  'Failure',
  'Empty',
]

const CLIENT_EXPORTS = ['REFETCH', 'pollWhile', 'pollInterval', 'pollFor']

// Imported or interpolated documents aren't available until runtime.
function staticDocument(node?: t.Expression | null) {
  while (
    t.isTSAsExpression(node) ||
    t.isTSSatisfiesExpression(node) ||
    t.isTSNonNullExpression(node)
  ) {
    node = node.expression
  }

  let source
  if (
    t.isTaggedTemplateExpression(node) &&
    t.isIdentifier(node.tag, { name: 'gql' })
  ) {
    source = node.quasi
  } else if (
    t.isCallExpression(node) &&
    t.isIdentifier(node.callee) &&
    ['gql', 'graphql'].includes(node.callee.name)
  ) {
    source = node.arguments[0]
  }
  if (t.isStringLiteral(source)) {
    return parseGraphQL(source.value)
  }
  if (t.isTemplateLiteral(source) && !source.expressions.length) {
    return parseGraphQL(source.quasis[0].value.raw)
  }
  return undefined
}

function validateRefetch(
  cellExports: Map<string, t.Expression | null | undefined>,
  id: string,
) {
  const fragmentCell =
    cellExports.has('FRAGMENT') &&
    !cellExports.has('QUERY') &&
    !cellExports.has('data')
  if (!cellExports.has('REFETCH')) {
    if (fragmentCell && cellExports.has('pollWhile')) {
      throw new Error(
        `${id}: pollWhile on a fragment Cell requires a REFETCH query.`,
      )
    }
    return
  }

  if (!fragmentCell) {
    throw new Error(
      `${id}: REFETCH requires a fragment Cell. Export FRAGMENT without QUERY or data.`,
    )
  }

  const document = staticDocument(cellExports.get('REFETCH'))
  if (!document) {
    return
  }

  const operation = getOperationAST(document)
  if (operation?.operation !== OperationTypeNode.QUERY) {
    throw new Error(`${id}: REFETCH must contain a single query.`)
  }
  const variables = operation.variableDefinitions ?? []
  if (!variables.some(({ variable }) => variable.name.value === 'id')) {
    throw new Error(`${id}: REFETCH must declare the $id variable.`)
  }

  const fragment = staticDocument(
    cellExports.get('FRAGMENT'),
  )?.definitions.find(
    (definition) => definition.kind === Kind.FRAGMENT_DEFINITION,
  )
  if (fragment) {
    const name = fragment.name.value
    // A spread without a local definition can reach this Cell through the
    // fragment registry. The Cell checks the expanded query at runtime.
    const localFragments = new Set(
      document.definitions
        .filter((definition) => definition.kind === Kind.FRAGMENT_DEFINITION)
        .map((definition) => definition.name.value),
    )
    let found = false
    const reachable = separateOperations(document)[operation.name?.value ?? '']
    visit(reachable, {
      FragmentSpread(node) {
        if (node.name.value === name || !localFragments.has(node.name.value)) {
          found = true
        }
      },
    })
    if (!found) {
      throw new Error(
        `${id}: REFETCH must spread the Cell's FRAGMENT (...${name}).`,
      )
    }
  }
}

/**
 * Vite plugin that wraps files with a suffix of `Cell` in CedarJS's `createCell`
 * higher order component. The HOC deals with the lifecycle methods during a GraphQL query.
 *
 * This transforms:
 * ```js
 * export const QUERY = gql`...`
 * export const Loading = () => <div>Loading...</div>
 * export const Success = ({ data }) => <div>{data}</div>
 * ```
 *
 * Into:
 * ```js
 * import { createCell } from '@cedarjs/web'
 * export const QUERY = gql`...`
 * export const Loading = () => <div>Loading...</div>
 * export const Success = ({ data }) => <div>{data}</div>
 * const MyCell = createCell({ QUERY, Loading, Success, displayName: 'MyCell' })
 * export default MyCell
 * ```
 */
export function cedarCellTransform({ prerender = false } = {}): Plugin {
  return {
    name: prerender ? 'cedar-cell-transform' : 'vite-plugin-cedar-cell',
    transform(code: string, id: string) {
      // Only process files that end with 'Cell' (e.g., UserCell.tsx, PostCell.js)
      if (!id.match(/Cell\.[jt]sx?$/)) {
        return null
      }

      // Extract the filename without extension (e.g., "UserCell" from "/path/to/UserCell.tsx")
      const cellComponentName = parsePath(id).name

      let ast
      try {
        ast = parse(code, {
          sourceType: 'module',
          plugins: [
            'jsx',
            'typescript',
            'decorators-legacy',
            'classProperties',
            'objectRestSpread',
            'asyncGenerators',
            'functionBind',
            'exportDefaultFrom',
            'exportNamespaceFrom',
            'dynamicImport',
            'nullishCoalescingOperator',
            'optionalChaining',
          ],
        })
      } catch (error) {
        console.warn(`Failed to transform Cell file ${id}:`, error)
        return null
      }

      const cellExports = new Map<string, t.Expression | null | undefined>()
      for (const statement of ast.program.body) {
        // A default export means the Cell is already wrapped.
        if (t.isExportDefaultDeclaration(statement)) {
          return null
        }
        if (!t.isExportNamedDeclaration(statement)) {
          continue
        }

        const declaration = statement.declaration
        if (t.isVariableDeclaration(declaration)) {
          for (const { id, init } of declaration.declarations) {
            if (t.isIdentifier(id)) {
              cellExports.set(id.name, init)
            }
          }
        } else if (t.isFunctionDeclaration(declaration) && declaration.id) {
          cellExports.set(declaration.id.name, undefined)
        }
      }

      const server = cellExports.has('data')
      if (
        !server &&
        !cellExports.has('QUERY') &&
        !cellExports.has('FRAGMENT')
      ) {
        return null
      }

      validateRefetch(cellExports, id)
      const createCell = t.identifier(
        server ? 'createServerCell' : 'createCell',
      )
      const importFrom = server
        ? '@cedarjs/web/dist/components/cell/createServerCell'
        : '@cedarjs/web'
      ast.program.body.unshift(
        t.importDeclaration(
          [t.importSpecifier(createCell, createCell)],
          t.stringLiteral(importFrom),
        ),
      )

      const properties = []
      for (const name of cellExports.keys()) {
        if (
          EXPECTED_EXPORTS_FROM_CELL.includes(name) ||
          (!server && CLIENT_EXPORTS.includes(name))
        ) {
          const key = t.identifier(name)
          properties.push(t.objectProperty(key, key, false, true))
        }
      }
      properties.push(
        t.objectProperty(
          t.identifier('displayName'),
          t.stringLiteral(cellComponentName),
        ),
      )

      const cell = t.callExpression(createCell, [
        t.objectExpression(properties),
      ])
      if (prerender) {
        ast.program.body.push(t.exportDefaultDeclaration(cell))
      } else {
        // React Fast Refresh needs a named binding for the Cell to be an HMR boundary.
        const component = t.identifier(cellComponentName)
        ast.program.body.push(
          t.variableDeclaration('const', [
            t.variableDeclarator(component, cell),
          ]),
          t.exportDefaultDeclaration(component),
        )
      }

      const result = generate(ast, { retainLines: true, compact: false })
      return { code: result.code, map: result.map }
    },
  }
}

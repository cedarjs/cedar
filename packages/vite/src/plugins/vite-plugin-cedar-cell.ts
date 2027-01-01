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

type CellBinding = { local: string; init?: t.Expression | null }

function collectCellExports(body: t.Statement[]) {
  const bindings = new Map<string, CellBinding>()
  const names = new Map<string, string>()
  function addBinding(
    local: string,
    exported: boolean,
    init?: t.Expression | null,
  ) {
    bindings.set(local, { local, init })
    if (exported) {
      names.set(local, local)
    }
  }

  for (const statement of body) {
    // A default export means the Cell is already wrapped.
    if (t.isExportDefaultDeclaration(statement)) {
      return null
    }
    if (t.isImportDeclaration(statement) && statement.importKind !== 'type') {
      for (const specifier of statement.specifiers) {
        if (
          !t.isImportSpecifier(specifier) ||
          specifier.importKind !== 'type'
        ) {
          addBinding(specifier.local.name, false)
        }
      }
      continue
    }

    const exported = t.isExportNamedDeclaration(statement)
    if (exported && statement.exportKind === 'type') {
      continue
    }
    if (exported && !statement.declaration) {
      for (const specifier of statement.specifiers) {
        if (t.isExportSpecifier(specifier) && specifier.exportKind === 'type') {
          continue
        }
        const key = specifier.exported
        const name = t.isIdentifier(key) ? key.name : key.value
        if (name === 'default') {
          return null
        }
        if (!statement.source && t.isExportSpecifier(specifier)) {
          names.set(name, specifier.local.name)
        }
      }
      continue
    }

    const declaration = exported ? statement.declaration : statement
    if (t.isVariableDeclaration(declaration) && !declaration.declare) {
      for (const { id, init } of declaration.declarations) {
        for (const local of Object.keys(t.getBindingIdentifiers(id))) {
          addBinding(local, exported, t.isIdentifier(id) ? init : undefined)
        }
      }
    } else if (
      (t.isFunctionDeclaration(declaration) ||
        t.isClassDeclaration(declaration)) &&
      declaration.id &&
      !declaration.declare
    ) {
      addBinding(declaration.id.name, exported)
    }
  }

  // Export specifiers can precede the declarations they reference.
  const cellExports = new Map<string, CellBinding>()
  for (const [name, local] of names) {
    const binding = bindings.get(local)
    if (binding) {
      cellExports.set(name, binding)
    }
  }
  return { cellExports, bindings }
}

function availableName(name: string, bindings: Map<string, CellBinding>) {
  while (bindings.has(name)) {
    name += '_'
  }
  return t.identifier(name)
}

function validateRefetch(cellExports: Map<string, CellBinding>, id: string) {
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

  const document = staticDocument(cellExports.get('REFETCH')?.init)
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
    cellExports.get('FRAGMENT')?.init,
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

      const collected = collectCellExports(ast.program.body)
      if (!collected) {
        return null
      }
      const { cellExports, bindings } = collected

      const server = cellExports.has('data')
      if (
        !server &&
        !cellExports.has('QUERY') &&
        !cellExports.has('FRAGMENT')
      ) {
        return null
      }

      validateRefetch(cellExports, id)
      const factory = server ? 'createServerCell' : 'createCell'
      const createCell = availableName(factory, bindings)
      const importFrom = server
        ? '@cedarjs/web/dist/components/cell/createServerCell'
        : '@cedarjs/web'
      ast.program.body.unshift(
        t.importDeclaration(
          [t.importSpecifier(createCell, t.identifier(factory))],
          t.stringLiteral(importFrom),
        ),
      )

      const properties = []
      for (const [name, { local }] of cellExports) {
        if (
          EXPECTED_EXPORTS_FROM_CELL.includes(name) ||
          (!server && CLIENT_EXPORTS.includes(name))
        ) {
          properties.push(
            t.objectProperty(
              t.identifier(name),
              t.identifier(local),
              false,
              name === local,
            ),
          )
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
        const component = availableName(cellComponentName, bindings)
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

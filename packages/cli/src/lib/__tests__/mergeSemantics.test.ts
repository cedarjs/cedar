import { parse, traverse, types } from '@babel/core'
import type { NodePath } from '@babel/core'
import { describe, it, expect } from 'vitest'

import { semanticIdentity } from '../merge/semanticIdentity.js'

type NodeType = types.Node['type']
type NodeOfType<T extends NodeType> = Extract<types.Node, { type: T }>

function isPathOfType<T extends NodeType>(
  path: NodePath,
  type: T,
): path is NodePath<NodeOfType<T>> {
  return path.type === type
}

function expectSemanticId<T extends NodeType>(
  root: types.Node,
  type: T,
  predicate: (path: NodePath<NodeOfType<T>>) => boolean,
  expectedIdentity: string,
) {
  const state: { result?: NodePath } = {}
  traverse(root, {
    enter(path) {
      if (isPathOfType(path, type) && predicate(path)) {
        state.result = path
      }
    },
  })
  expect(state.result).toBeDefined()
  if (state.result) {
    expect(semanticIdentity(state.result)).toBe(expectedIdentity)
  }
}

function expectSemanticIdForRoot(root: types.Node) {
  return <T extends NodeType>(
    type: T,
    predicate: (path: NodePath<NodeOfType<T>>) => boolean,
    expectedIdentity: string,
  ) => {
    return expectSemanticId(root, type, predicate, expectedIdentity)
  }
}

const getProgramNode = (code: string) => {
  const ast = parse(code)
  if (!ast) {
    throw new Error('Failed to parse code')
  }
  // Traversing from the File node makes Babel cache the Program's path, which
  // the later traversals from the Program node rely on to resolve parent paths
  const state: { result?: types.Program } = {}
  traverse(ast, {
    Program(path) {
      state.result = path.node
    },
  })
  if (!state.result) {
    throw new Error('No Program node found')
  }
  return state.result
}

describe('Basic behavior', () => {
  const code = `\
    import { foo } from 'src'

    export const globalTypes = {
      locale: {
        name: 'Locale',
        description: 'Internationalization locale',
        defaultValue: 'en',
        toolbar: {
          icon: 'globe',
          items: [
            { value: 'en', right: '🇺🇸', title: 'English' },
            { value: 'fr', right: '🇫🇷', title: 'Français' },
          ],
        },
      },
    }

    const nestedArray = [1, 2, 3, [4, 5, 6, [7, 8, 9]]]

    const func = (param1, param2) => {
        const hello = "Hello"
        return param1 + param2
    }`

  const expId = expectSemanticIdForRoot(getProgramNode(code))

  it('Identifies import statements', () => {
    expId(
      'ImportDeclaration',
      (i) => i.node.source.value === 'src',
      'Program.ImportDeclaration.source.src',
    )
  })

  it('Identifies export declarations', () => {
    expId(
      'VariableDeclarator',
      (e) => types.isIdentifier(e.node.id, { name: 'globalTypes' }),
      'Program.ExportNamedDeclaration.VariableDeclaration.globalTypes',
    )
  })

  it('Identifies top-level object properties', () => {
    expId(
      'ObjectProperty',
      (p) => types.isIdentifier(p.node.key, { name: 'locale' }),
      'Program.ExportNamedDeclaration.VariableDeclaration.globalTypes.ObjectExpression.locale',
    )
  })

  it('Identifies nested object properties', () => {
    expId(
      'ObjectProperty',
      (p) => types.isIdentifier(p.node.key, { name: 'items' }),
      'Program.ExportNamedDeclaration.VariableDeclaration.globalTypes.ObjectExpression.locale.ObjectExpression.toolbar.ObjectExpression.items',
    )
  })

  it('identifies nested arrays', () => {
    expId(
      'ArrayExpression',
      (p) => types.isNumericLiteral(p.node.elements[0], { value: 7 }),
      'Program.VariableDeclaration.nestedArray.ArrayExpression.ArrayExpression.ArrayExpression',
    )
  })

  it('identifies function objects', () => {
    expId(
      'ArrowFunctionExpression',
      (p) =>
        types.isVariableDeclarator(p.parent) &&
        types.isIdentifier(p.parent.id, { name: 'func' }),
      'Program.VariableDeclaration.func.ArrowFunctionExpression',
    )
  })

  it('identifies expressions inside functions', () => {
    expId(
      'VariableDeclarator',
      (p) => types.isIdentifier(p.node.id, { name: 'hello' }),
      'Program.VariableDeclaration.func.ArrowFunctionExpression.BlockStatement.VariableDeclaration.hello',
    )
  })

  it('identifies anonymous expressions', () => {
    expId(
      'ObjectExpression',
      (p) => {
        const property = p.node.properties[0]
        return (
          types.isObjectProperty(property) &&
          types.isIdentifier(property.key, { name: 'value' }) &&
          types.isStringLiteral(property.value, { value: 'en' })
        )
      },
      'Program.ExportNamedDeclaration.VariableDeclaration.globalTypes.ObjectExpression.locale.ObjectExpression.toolbar.ObjectExpression.items.ArrayExpression.ObjectExpression',
    )
  })
})

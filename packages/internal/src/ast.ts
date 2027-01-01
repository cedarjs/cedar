import fs from 'node:fs'
import path from 'path'

import { types } from '@babel/core'
import type { ParserPlugin } from '@babel/parser'
import { parse as babelParse } from '@babel/parser'
import babelTraverse from '@babel/traverse'
import ansis from 'ansis'

import { getPaths } from '@cedarjs/project-config'

import { isFileInsideFolder } from './files.js'

const traverse = babelTraverse.default || babelTraverse

export const fileToAst = (filePath: string): types.Node => {
  const code = fs.readFileSync(filePath, 'utf-8')

  // use jsx plugin for web files, because in JS, the .jsx extension is not used
  const isJsxFile =
    path.extname(filePath).match(/[jt]sx$/) ||
    isFileInsideFolder(filePath, getPaths().web.base)

  const pluginList: (ParserPlugin | false)[] = [
    'typescript',
    'nullishCoalescingOperator',
    'objectRestSpread',
    isJsxFile && 'jsx',
  ]
  const plugins = pluginList.filter((plugin): plugin is ParserPlugin =>
    Boolean(plugin),
  )

  try {
    return babelParse(code, {
      sourceType: 'module',
      plugins,
    })
  } catch (e) {
    console.error(ansis.red(`Error parsing: ${filePath}`))
    console.error(e)
    throw new Error(e instanceof Error ? e.message : String(e)) // we throw, so typescript doesn't complain about returning
  }
}

interface NamedExports {
  name: string
  type: 're-export' | 'variable' | 'function' | 'class'
  location: {
    line: number
    column: number
  }
}
/**
 * get all the named exports in a given piece of code.
 */
export const getNamedExports = (ast: types.Node): NamedExports[] => {
  const namedExports: NamedExports[] = []
  traverse(ast, {
    ExportNamedDeclaration({ node }) {
      if (node.exportKind === 'type') {
        return
      }

      if (node.specifiers.length) {
        for (const specifier of node.specifiers) {
          if (
            types.isExportSpecifier(specifier) &&
            specifier.exportKind === 'type'
          ) {
            continue
          }
          const id = specifier.exported
          namedExports.push({
            name: types.isIdentifier(id) ? id.name : id.value,
            type: 're-export',
            location: {
              line: id.loc?.start.line ?? 1,
              column: id.loc?.start.column ?? 0,
            },
          })
        }
        return
      }

      const declaration = node.declaration
      if (!declaration) {
        return
      }

      if (declaration.type === 'VariableDeclaration') {
        for (const { id } of declaration.declarations) {
          const bindings = types.getBindingIdentifiers(id)
          for (const binding of Object.values(bindings)) {
            namedExports.push({
              name: binding.name,
              type: 'variable',
              location: {
                line: binding.loc?.start.line ?? 1,
                column: binding.loc?.start.column ?? 0,
              },
            })
          }
        }
      } else if (declaration.type === 'FunctionDeclaration') {
        namedExports.push({
          name: declaration?.id?.name as string,
          type: 'function',
          location: {
            line: declaration?.id?.loc?.start.line ?? 1,
            column: declaration?.id?.loc?.start.column ?? 0,
          },
        })
      } else if (declaration.type === 'ClassDeclaration') {
        namedExports.push({
          name: declaration?.id?.name as string,
          type: 'class',
          location: {
            line: declaration?.id?.loc?.start.line ?? 1,
            column: declaration?.id?.loc?.start.column ?? 0,
          },
        })
      }
    },
  })

  return namedExports
}

/**
 * get all the gql queries from the supplied code
 */
export const getGqlQueries = (ast: types.Node) => {
  const gqlQueries: string[] = []
  traverse(ast, {
    TaggedTemplateExpression(path: any) {
      const gqlTag = path.node.tag
      if (gqlTag.type === 'Identifier' && gqlTag.name === 'gql') {
        gqlQueries.push(path.node.quasi.quasis[0].value.raw)
      }
    },
  })

  return gqlQueries
}

export const getCellGqlQuery = (ast: types.Node) => {
  let cellQuery: string | undefined = undefined
  traverse(ast, {
    ExportNamedDeclaration({ node }: any) {
      if (
        node.exportKind === 'value' &&
        types.isVariableDeclaration(node.declaration)
      ) {
        const exportedQueryNode = node.declaration.declarations.find(
          (d: any) => {
            return (
              types.isIdentifier(d.id) &&
              d.id.name === 'QUERY' &&
              types.isTaggedTemplateExpression(d.init)
            )
          },
        )

        if (exportedQueryNode) {
          const templateExpression =
            exportedQueryNode.init as types.TaggedTemplateExpression

          cellQuery = templateExpression.quasi.quasis[0].value.raw
        }
      }
      return
    },
  })

  return cellQuery
}

export const getCellGqlFragment = (ast: types.Node) => {
  let cellFragment: string | undefined
  traverse(ast, {
    ExportNamedDeclaration({ node, scope }) {
      if (node.exportKind === 'type' || node.source) {
        return
      }

      let fragment: types.VariableDeclarator | undefined
      if (types.isVariableDeclaration(node.declaration)) {
        fragment = node.declaration.declarations.find((declaration) =>
          types.isIdentifier(declaration.id, { name: 'FRAGMENT' }),
        )
      } else {
        for (const specifier of node.specifiers) {
          if (
            types.isExportSpecifier(specifier) &&
            specifier.exportKind !== 'type' &&
            (types.isIdentifier(specifier.exported, { name: 'FRAGMENT' }) ||
              types.isStringLiteral(specifier.exported, { value: 'FRAGMENT' }))
          ) {
            // A local export can precede the declaration it names.
            const binding = scope.getBinding(specifier.local.name)?.path.node
            if (
              types.isVariableDeclarator(binding) &&
              types.isIdentifier(binding.id)
            ) {
              fragment = binding
            }
          }
        }
      }

      if (types.isTaggedTemplateExpression(fragment?.init)) {
        cellFragment = fragment.init.quasi.quasis[0].value.raw
      }
    },
  })

  return cellFragment
}

export const hasDefaultExport = (ast: types.Node): boolean => {
  let exported = false
  traverse(ast, {
    ExportDefaultDeclaration() {
      exported = true
      return
    },
  })
  return exported
}

export const getDefaultExportLocation = (
  ast: types.Node,
): { line: number; column: number } | null => {
  // Get the default export
  let defaultExport: types.ExportDefaultDeclaration | undefined
  traverse(ast, {
    ExportDefaultDeclaration(path: any) {
      defaultExport = path.node
    },
  })

  if (!defaultExport) {
    return null
  }

  // Handle the case were we're exporting a variable declared elsewhere
  // as we will want to find the location of that declaration instead
  if (types.isIdentifier(defaultExport.declaration) && types.isFile(ast)) {
    // Directly search the program body for the declaration of the identifier
    // to avoid picking up other identifiers with the same name in the file
    const exportedName = defaultExport.declaration.name
    const declaration = ast.program.body.find((node) => {
      return (
        types.isVariableDeclaration(node) &&
        node.declarations.find((d) => {
          return (
            types.isVariableDeclarator(d) &&
            types.isIdentifier(d.id) &&
            d.id.name === exportedName
          )
        })
      )
    })

    return {
      line: declaration?.loc?.start.line ?? 1,
      column: declaration?.loc?.start.column ?? 0,
    }
  }

  return {
    line: defaultExport.loc?.start.line ?? 1,
    column: defaultExport.loc?.start.column ?? 0,
  }
}

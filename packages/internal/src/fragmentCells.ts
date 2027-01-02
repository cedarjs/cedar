import path from 'node:path'

import type { Types as CodegenTypes } from '@graphql-codegen/plugin-helpers'
import { Kind, visit } from 'graphql'
import type { DirectiveNode } from 'graphql'

import { fileToAst, getCellGqlFragment, getNamedExports } from './ast.js'
import { findCells } from './files.js'
import { parseGqlFragmentName, parseGqlFragmentPropName } from './gql.js'

interface FragmentCell {
  fragmentName: string
  /** The name of the prop the parent passes the fragment's data in with */
  propName: string
}

/**
 * Returns the fragment of the Cell at `cellPath` if it's a fragment Cell: a
 * Cell that gets its data from a parent Cell, through its `FRAGMENT`.
 *
 * `QUERY` takes precedence when a Cell exports both, so that Cell isn't a
 * fragment Cell, and `undefined` is returned.
 */
export const getFragmentCell = (cellPath: string): FragmentCell | undefined => {
  const ast = fileToAst(cellPath)

  if (getNamedExports(ast).some(({ name }) => name === 'QUERY')) {
    return undefined
  }

  const fragment = getCellGqlFragment(ast)

  if (!fragment) {
    return undefined
  }

  const fragmentName = parseGqlFragmentName(fragment)
  const propName = parseGqlFragmentPropName(fragment, path.parse(cellPath).name)

  return fragmentName && propName ? { fragmentName, propName } : undefined
}

const UNMASK_DIRECTIVE: DirectiveNode = {
  kind: Kind.DIRECTIVE,
  name: { kind: Kind.NAME, value: 'unmask' },
}

/**
 * Codegen masks every fragment spread: the fragment's fields are left out of
 * the type of the document that spreads it. Only the fields of a child Cell's
 * `FRAGMENT` should be masked, so this returns copies of `documents` with
 * `@unmask`, which makes codegen include the fields, on all other spreads.
 * That includes spreads of a fragment Cell's `FRAGMENT` in the Cell's own file.
 *
 * The directive is only for codegen. The app's source files don't have it, and
 * it's never sent to the GraphQL server.
 */
export const unmaskSharedFragments = (
  documents: CodegenTypes.DocumentFile[],
): CodegenTypes.DocumentFile[] => {
  const cellPathsByFragment = new Map<string, string>()

  for (const cellPath of findCells()) {
    const fragmentCell = getFragmentCell(cellPath)

    if (fragmentCell) {
      cellPathsByFragment.set(fragmentCell.fragmentName, path.resolve(cellPath))
    }
  }

  return documents.map((file) => {
    if (!file.document) {
      return file
    }

    const filePath = file.location && path.resolve(file.location)

    const document = visit(file.document, {
      FragmentSpread(node) {
        const cellPath = cellPathsByFragment.get(node.name.value)
        const isChildCellFragment = cellPath && cellPath !== filePath
        const isUnmasked = node.directives?.some(
          (directive) => directive.name.value === 'unmask',
        )

        if (isChildCellFragment || isUnmasked) {
          return undefined
        }

        return {
          ...node,
          directives: [...(node.directives ?? []), UNMASK_DIRECTIVE],
        }
      },
    })

    return { ...file, document }
  })
}

import { parse } from '@babel/parser'
import type { JSXAttribute } from '@babel/types'
import { traverseFast } from '@babel/types'

export interface ParsedRoute {
  path: string | undefined
  name: string | undefined
  /** The source code of the `page` prop's value, usually an identifier */
  page: string | undefined
  /** The source code of the whole `<Route>` */
  code: string
  /** The line `<Route>` starts on. The first line is 1 */
  line: number
  start: number
  end: number
}

export interface RouteConflict {
  existingRoute: ParsedRoute
  samePath: boolean
  sameName: boolean
}

/**
 * Finds all `<Route>`s in `code`, which is either a whole routes file or just
 * a `<Route>`. Returns an empty array for code that can't be parsed
 */
export function parseRoutes(code: string): ParsedRoute[] {
  const routes: ParsedRoute[] = []
  let ast: ReturnType<typeof parse>

  try {
    ast = parse(code, {
      sourceType: 'module',
      plugins: ['jsx', 'typescript'],
    })
  } catch {
    return routes
  }

  traverseFast(ast, (node) => {
    if (
      node.type !== 'JSXElement' ||
      node.openingElement.name.type !== 'JSXIdentifier' ||
      node.openingElement.name.name !== 'Route'
    ) {
      return
    }

    const attributes = new Map<unknown, JSXAttribute['value']>()

    for (const attribute of node.openingElement.attributes) {
      if (attribute.type === 'JSXAttribute') {
        attributes.set(attribute.name.name, attribute.value)
      }
    }

    const page = attributes.get('page')
    const start = node.start ?? 0
    const end = node.end ?? 0

    routes.push({
      path: getStringValue(attributes.get('path')),
      name: getStringValue(attributes.get('name')),
      page:
        page?.type === 'JSXExpressionContainer'
          ? code.slice(page.expression.start ?? 0, page.expression.end ?? 0)
          : undefined,
      code: code.slice(start, end),
      line: node.loc?.start.line ?? 1,
      start,
      end,
    })
  })

  return routes
}

/** Handles both `path="/about"` and `path={'/about'}` */
function getStringValue(value: JSXAttribute['value'] | undefined) {
  const literal =
    value?.type === 'JSXExpressionContainer' ? value.expression : value

  return literal?.type === 'StringLiteral' ? literal.value : undefined
}

export function withoutTrailingSlash(path: string | undefined) {
  return path?.replace(/\/$/, '')
}

/**
 * Two paths with the same address compete for the same URLs. The names and
 * types of the parameters don't matter for that, so `/post/{id}`,
 * `/post/{id:Int}` and `/post/{slug}` all have the same address. Glob
 * parameters (`{path...}`) are different, because they also match slashes
 */
function getAddress(path: string | undefined) {
  return withoutTrailingSlash(path)?.replace(/\{[^{}]+\}/g, (param) =>
    /\.\.\.[:}]/.test(param) ? '{...}' : '{}',
  )
}

/**
 * Whether both routes show the same page, at the same path, with the same
 * name. Formatting, the order of the props, and other props don't matter
 */
export function isSameRoute(a: ParsedRoute, b: ParsedRoute) {
  return (
    a.page === b.page &&
    a.name === b.name &&
    withoutTrailingSlash(a.path) === withoutTrailingSlash(b.path)
  )
}

/**
 * Finds the routes in `routesContent` that have the same path or the same name
 * as `newRoute`. There are no conflicts if `newRoute` itself is already there
 */
export function findRouteConflicts(
  routesContent: string,
  newRoute: ParsedRoute,
): RouteConflict[] {
  const existingRoutes = parseRoutes(routesContent)

  if (existingRoutes.some((route) => isSameRoute(route, newRoute))) {
    return []
  }

  return existingRoutes
    .map((existingRoute) => ({
      existingRoute,
      samePath:
        existingRoute.path !== undefined &&
        getAddress(existingRoute.path) === getAddress(newRoute.path),
      sameName:
        existingRoute.name !== undefined &&
        existingRoute.name === newRoute.name,
    }))
    .filter(({ samePath, sameName }) => samePath || sameName)
}

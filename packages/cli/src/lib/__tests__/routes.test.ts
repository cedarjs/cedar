import { describe, expect, test } from 'vitest'

import { findRouteConflicts, parseRoutes } from '../routes.js'

function findConflicts(routes: string, newRoute: string) {
  const routesContent = `
    const Routes = () => {
      return (
        <Router>
          ${routes}
          <Route notfound page={NotFoundPage} />
        </Router>
      )
    }
  `
  const [parsedNewRoute] = parseRoutes(newRoute)

  return findRouteConflicts(routesContent, parsedNewRoute).map(
    ({ existingRoute, samePath, sameName }) => ({
      page: existingRoute.page,
      samePath,
      sameName,
    }),
  )
}

const QUESTS_ROUTE = '<Route path="/quests" page={QuestsPage} name="quests" />'

describe('findRouteConflicts', () => {
  test('same path, different page and name', () => {
    expect(
      findConflicts(
        '<Route path="/quests" page={ListPage} name="list" />',
        QUESTS_ROUTE,
      ),
    ).toEqual([{ page: 'ListPage', samePath: true, sameName: false }])
  })

  test('same name, different path', () => {
    expect(
      findConflicts(
        '<Route path="/list" page={ListPage} name="quests" />',
        QUESTS_ROUTE,
      ),
    ).toEqual([{ page: 'ListPage', samePath: false, sameName: true }])
  })

  test('one route with the same path and another with the same name', () => {
    expect(
      findConflicts(
        `
          <Route path="/quests" page={APage} name="a" />
          <Route path="/b" page={BPage} name="quests" />
        `,
        QUESTS_ROUTE,
      ),
    ).toEqual([
      { page: 'APage', samePath: true, sameName: false },
      { page: 'BPage', samePath: false, sameName: true },
    ])
  })

  test('different path and name', () => {
    expect(
      findConflicts(
        `
          <Route path="/quests/new" page={NewQuestPage} name="newQuest" />
          <Route path="/quests/{id}" page={QuestPage} name="quest" />
        `,
        QUESTS_ROUTE,
      ),
    ).toEqual([])
  })

  test('the route itself', () => {
    expect(findConflicts(QUESTS_ROUTE, QUESTS_ROUTE)).toEqual([])
  })

  test('a redirect with the same path', () => {
    expect(
      findConflicts('<Route path="/quests" redirect="/list" />', QUESTS_ROUTE),
    ).toEqual([{ page: undefined, samePath: true, sameName: false }])
  })

  test.each([
    [
      'in a <Set>',
      `<Set wrap={ScaffoldLayout}>
        <Route path="/quests" page={ListPage} name="list" />
      </Set>`,
    ],
    [
      'in a <Set> in a <PrivateSet>',
      `<PrivateSet unauthenticated="login">
        <Set wrap={ScaffoldLayout}>
          <Route path="/quests" page={ListPage} name="list" />
        </Set>
      </PrivateSet>`,
    ],
    [
      'spread over several lines',
      `<Route
        path="/quests"
        page={ListPage}
        name="list"
      />`,
    ],
    [
      'with the props in another order',
      '<Route name="list" prerender page={ListPage} path="/quests" />',
    ],
    [
      'with single quotes',
      "<Route path='/quests' page={ListPage} name='list'/>",
    ],
    [
      'with braces around the strings',
      `<Route path={'/quests'} page={ListPage} name={"list"} />`,
    ],
    [
      'with a closing tag',
      '<Route path="/quests" page={ListPage} name="list"></Route>',
    ],
    [
      'with a trailing slash',
      '<Route path="/quests/" page={ListPage} name="list" />',
    ],
  ])('a route %s', (_description, route) => {
    expect(findConflicts(route, QUESTS_ROUTE)).toEqual([
      { page: 'ListPage', samePath: true, sameName: false },
    ])
  })

  test.each([
    [
      'a JSX comment',
      '{/* <Route path="/quests" page={A} name="quests" /> */}',
    ],
    [
      'a line comment',
      `{
        // <Route path="/quests" page={A} name="quests" />
      }`,
    ],
  ])('a route in %s', (_description, comment) => {
    expect(findConflicts(comment, QUESTS_ROUTE)).toEqual([])
  })

  test.each([
    ['/quest/{id}', '/quest/{id:Int}', true],
    ['/quest/{id:Int}', '/quest/{id}', true],
    ['/quest/{id}', '/quest/{slug}', true],
    ['/quest/{id}/edit', '/quest/{id:Int}/edit', true],
    ['/quest/{id}', '/quest/{id}/edit', false],
    ['/quest/{id}', '/quest/{path...}', false],
    ['/quest/{path...}', '/quest/{file...}', true],
    ['/quest/{id}', '/quest/new', false],
    ['/', '/', true],
    ['/', '/quest', false],
  ])('existing path %s and new path %s', (existingPath, newPath, conflict) => {
    const conflicts = findConflicts(
      `<Route path="${existingPath}" page={APage} name="a" />`,
      `<Route path="${newPath}" page={BPage} name="b" />`,
    )

    expect(conflicts).toHaveLength(conflict ? 1 : 0)
  })
})

describe('parseRoutes', () => {
  test('includes where the route is', () => {
    const code =
      '<Router>\n  <Route path="/a" page={APage} name="a" />\n</Router>'

    expect(parseRoutes(code)).toEqual([
      {
        path: '/a',
        name: 'a',
        page: 'APage',
        code: '<Route path="/a" page={APage} name="a" />',
        line: 2,
        start: 11,
        end: 52,
      },
    ])
  })

  test("returns no routes for code that can't be parsed", () => {
    expect(parseRoutes('<Router><Route path="/a"')).toEqual([])
  })
})

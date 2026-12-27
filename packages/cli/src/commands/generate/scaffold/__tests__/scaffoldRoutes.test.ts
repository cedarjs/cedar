globalThis.__dirname = __dirname

import fs from 'node:fs'
import path from 'node:path'

import { Listr } from 'listr2'
import { vol } from 'memfs'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

// Load mocks
import '../../../../lib/test'

import { getPaths } from '../../../../lib/index.js'
import type * as SchemaHelpers from '../../../../lib/schemaHelpers.js'
import { tasks } from '../scaffoldHandler.js'

vi.mock('node:fs', async () => ({ default: (await import('memfs')).fs }))
vi.mock('execa')

// Called when the schema is looked up
const onGetSchema = vi.hoisted(() => vi.fn())

vi.mock('../../../../lib/schemaHelpers', async (importOriginal) => {
  return {
    ...(await importOriginal<typeof SchemaHelpers>()),
    getSchema: async () => {
      onGetSchema()

      return {
        name: 'Post',
        fields: [{ name: 'id', kind: 'scalar', type: 'Int', isId: true }],
      }
    },
  }
})

const ROUTER_IMPORT = "import { Router, Route } from '@cedarjs/router'"

const ROUTES = [
  ROUTER_IMPORT,
  '',
  'const Routes = () => {',
  '  return (',
  '    <Router>',
  '      <Route path="/" page={HomePage} name="home" />',
  '    </Router>',
  '  )',
  '}',
  '',
  'export default Routes',
  '',
].join('\n')

/**
 * Runs the scaffold tasks that update the routes file.
 */
function updateRoutes() {
  const taskList = tasks({
    docs: false,
    model: 'Post',
    path: '',
    force: false,
    tests: false,
    typescript: false,
    tailwind: false,
    missingModels: [],
  })

  const routesTasks = taskList.tasks
    .map(({ task }) => task)
    .filter(({ title }) =>
      /^Adding (layout|set|scaffold routes)/.test(String(title)),
    )

  return new Listr(routesTasks, { silentRendererCondition: true }).run()
}

function readRoutes() {
  return fs.readFileSync(getPaths().web.routes, 'utf-8')
}

describe('updating the routes file', () => {
  beforeEach(() => {
    vol.fromJSON({ 'cedar.toml': '', [getPaths().web.routes]: ROUTES })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vol.reset()
  })

  test('adds the imports and the routes', async () => {
    await updateRoutes()

    expect(readRoutes()).toEqual(
      [
        "import { Set, Router, Route } from '@cedarjs/router'",
        '',
        "import PostsScaffoldLayout from 'src/layouts/PostsScaffoldLayout'",
        '',
        'const Routes = () => {',
        '  return (',
        '    <Router>',
        '      <Set wrap={PostsScaffoldLayout}>',
        '        <Route path="/posts/new" page={PostNewPostPage} name="newPost" />',
        '        <Route path="/posts/{id:Int}/edit" page={PostEditPostPage} name="editPost" />',
        '        <Route path="/posts/{id:Int}" page={PostPostPage} name="post" />',
        '        <Route path="/posts" page={PostPostsPage} name="posts" />',
        '      </Set>',
        '      <Route path="/" page={HomePage} name="home" />',
        '    </Router>',
        '  )',
        '}',
        '',
        'export default Routes',
        '',
      ].join('\n'),
    )
  })

  // Vite can miss all but the first of several quick writes to a file. See
  // `addScaffoldRoutes`
  test('writes the routes file once', async () => {
    const writeSpy = vi.spyOn(fs, 'writeFileSync')

    await updateRoutes()

    const writtenFiles = writeSpy.mock.calls.map(([file]) => String(file))
    expect(writtenFiles.map((file) => path.basename(file))).toEqual([
      path.basename(getPaths().web.routes),
    ])
  })

  test('keeps edits saved while the schema is looked up', async () => {
    const editedRoute = '<Route path="/" page={StartPage} name="home" />'
    onGetSchema.mockImplementationOnce(() => {
      fs.writeFileSync(
        getPaths().web.routes,
        ROUTES.replace('{HomePage}', '{StartPage}'),
      )
    })

    await updateRoutes()

    expect(readRoutes()).toContain(editedRoute)
    expect(readRoutes()).toContain('name="posts"')
  })

  test('does not write the routes file when it is up to date', async () => {
    await updateRoutes()
    const writeSpy = vi.spyOn(fs, 'writeFileSync')

    await updateRoutes()

    expect(writeSpy).not.toHaveBeenCalled()
  })

  test('adds the routes when the router import is not found', async () => {
    fs.writeFileSync(getPaths().web.routes, ROUTES.replace(ROUTER_IMPORT, ''))

    await updateRoutes()

    expect(readRoutes()).toContain('name="posts"')
    expect(readRoutes()).not.toContain('@cedarjs/router')
  })
})

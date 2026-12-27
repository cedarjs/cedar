globalThis.__dirname = __dirname

import fs from 'node:fs'
import type * as NodeFs from 'node:fs'
import path from 'path'

import { Listr } from 'listr2'
import { vol } from 'memfs'
import { vi, test, describe, beforeEach, afterEach, expect } from 'vitest'

import '../../../../lib/test'

import type * as Lib from '../../../../lib/index.js'
import { getPaths, getDefaultArgs } from '../../../../lib/index.js'
import type * as SchemaHelpers from '../../../../lib/schemaHelpers.js'
import { files } from '../../../generate/scaffold/scaffoldHandler.js'
import { getYargsDefaults as getDefaults } from '../../../generate/yargsCommandHelpers.js'
import { customOrDefaultTemplatePath } from '../../../generate/yargsHandlerHelpers.js'
import { tasks } from '../scaffoldHandler.js'

/**
 * Runs one task of a task list on its own, with the silent renderer.
 */
function runTask(taskList: Listr, index: number) {
  return new Listr([taskList.tasks[index].task], {
    silentRendererCondition: true,
  }).run()
}

vi.mock('node:fs', async () => ({ default: (await import('memfs')).fs }))
vi.mock('execa')

vi.mock('../../../../lib', async (importOriginal) => {
  const originalLib = await importOriginal<typeof Lib>()
  return {
    ...originalLib,
    generateTemplate: () => '',
  }
})

vi.mock('../../../../lib/schemaHelpers', async (importOriginal) => {
  const originalSchemaHelpers = await importOriginal<typeof SchemaHelpers>()
  const nodePath = await import('node:path')
  // Use importActual to bypass the node:fs mock (memfs) and read from real disk
  const nodeFs = await vi.importActual<typeof NodeFs>('node:fs')
  return {
    ...originalSchemaHelpers,
    getSchema: () =>
      JSON.parse(
        nodeFs.readFileSync(
          nodePath.join(globalThis.__dirname, 'fixtures', 'post.json'),
          'utf-8',
        ),
      ),
  }
})

const templateDirectoryNames = [
  'assets',
  'components',
  'layouts',
  'lib',
  'pages',
]
const templateDirectories = templateDirectoryNames.map((name) => {
  return customOrDefaultTemplatePath({
    side: 'web',
    generator: 'scaffold',
    templatePath: name,
  })
})
const scaffoldTemplates: Record<string, string> = {}
const actualFs = await vi.importActual<typeof NodeFs>('node:fs')
templateDirectories.forEach(async (directory) => {
  const dirFiles = actualFs.readdirSync(directory)
  dirFiles.forEach((file) => {
    const filePath = path.join(directory, file)
    scaffoldTemplates[filePath] = actualFs.readFileSync(filePath, 'utf-8')
  })
})

describe('rw destroy scaffold', () => {
  describe('destroy scaffold post', () => {
    beforeEach(async () => {
      // This fs is needed for the `files` function imported from `generate`
      vol.fromJSON({ 'redwood.toml': '', ...scaffoldTemplates }, '/')

      const postFiles = await files({
        ...getDefaultArgs(getDefaults()),
        docs: false,
        model: 'Post',
        tests: false,
        nestScaffoldByModel: false,
      })

      // This fs is needed for all the tests here
      vol.fromJSON(
        {
          ...scaffoldTemplates,
          ...postFiles,
          [getPaths().web.routes]: [
            '<Routes>',
            '  <Route path="/posts/new" page={NewPostPage} name="newPost" />',
            '  <Route path="/posts/{id:Int}/edit" page={EditPostPage} name="editPost" />',
            '  <Route path="/posts/{id:Int}" page={PostPage} name="post" />',
            '  <Route path="/posts" page={PostsPage} name="posts" />',
            '  <Route path="/" page={HomePage} name="home" />',
            '  <Route notfound page={NotFoundPage} />',
            '</Routes>',
          ].join('\n'),
        },
        '/',
      )
    })

    afterEach(() => {
      vol.fromJSON({ 'redwood.toml': '', ...scaffoldTemplates }, '/')
      vi.spyOn(fs, 'unlinkSync').mockClear()
    })

    test('destroys files', async () => {
      const unlinkSpy = vi.spyOn(fs, 'unlinkSync')
      const t = tasks({
        model: 'Post',
        tests: false,
        nestScaffoldByModel: false,
      })

      return runTask(t, 0).then(async () => {
        const generatedFiles = Object.keys(
          await files({
            ...getDefaultArgs(getDefaults()),
            docs: false,
            model: 'Post',
            tests: false,
            nestScaffoldByModel: false,
          }),
        )
        generatedFiles.forEach((f) => expect(unlinkSpy).toHaveBeenCalledWith(f))
        expect(generatedFiles.length).toEqual(unlinkSpy.mock.calls.length)
      })
    })

    describe('for typescript files', () => {
      beforeEach(async () => {
        vol.reset()
        vol.fromJSON({ 'redwood.toml': '', ...scaffoldTemplates }, '/')
        vol.fromJSON({
          ...scaffoldTemplates,
          ...(await files({
            ...getDefaultArgs(getDefaults()),
            docs: false,
            typescript: true,
            model: 'Post',
            tests: false,
            nestScaffoldByModel: false,
          })),
          [getPaths().web.routes]: [
            '<Routes>',
            '  <Route path="/posts/new" page={NewPostPage} name="newPost" />',
            '  <Route path="/posts/{id:Int}/edit" page={EditPostPage} name="editPost" />',
            '  <Route path="/posts/{id:Int}" page={PostPage} name="post" />',
            '  <Route path="/posts" page={PostsPage} name="posts" />',
            '  <Route path="/" page={HomePage} name="home" />',
            '  <Route notfound page={NotFoundPage} />',
            '</Routes>',
          ].join('\n'),
        })
      })

      test('destroys files', async () => {
        const unlinkSpy = vi.spyOn(fs, 'unlinkSync')
        const t = tasks({
          model: 'Post',
          tests: false,
          nestScaffoldByModel: false,
        })

        return runTask(t, 0).then(async () => {
          const generatedFiles = Object.keys(
            await files({
              ...getDefaultArgs(getDefaults()),
              docs: false,
              typescript: true,
              model: 'Post',
              tests: false,
              nestScaffoldByModel: false,
            }),
          )
          expect(generatedFiles.length).toEqual(unlinkSpy.mock.calls.length)
          generatedFiles.forEach((f) =>
            expect(unlinkSpy).toHaveBeenCalledWith(f),
          )
        })
      })
    })

    test('cleans up routes from Routes.js', async () => {
      const t = tasks({
        model: 'Post',
        tests: false,
        nestScaffoldByModel: false,
      })

      return runTask(t, 1).then(() => {
        const routes = fs.readFileSync(getPaths().web.routes, 'utf-8')
        expect(routes).toEqual(
          [
            '<Routes>',
            '  <Route path="/" page={HomePage} name="home" />',
            '  <Route notfound page={NotFoundPage} />',
            '</Routes>',
          ].join('\n'),
        )
      })
    })
  })

  describe('destroy namespaced scaffold post', () => {
    beforeEach(async () => {
      vol.fromJSON({ 'redwood.toml': '' }, '/')
      vol.fromJSON({
        ...scaffoldTemplates,
        ...(await files({
          ...getDefaultArgs(getDefaults()),
          docs: false,
          model: 'Post',
          path: 'admin',
          tests: false,
          nestScaffoldByModel: false,
        })),
        [getPaths().web.routes]: [
          '<Routes>',
          '  <Route path="/admin/posts/new" page={AdminNewPostPage} name="adminNewPost" />',
          '  <Route path="/admin/posts/{id:Int}/edit" page={AdminEditPostPage} name="adminEditPost" />',
          '  <Route path="/admin/posts/{id:Int}" page={AdminPostPage} name="adminPost" />',
          '  <Route path="/" page={HomePage} name="home" />',
          '  <Route notfound page={NotFoundPage} />',
          '</Routes>',
        ].join('\n'),
      })
    })

    afterEach(() => {
      vol.fromJSON(scaffoldTemplates)
      vi.spyOn(fs, 'unlinkSync').mockClear()
    })

    test('destroys files', async () => {
      const unlinkSpy = vi.spyOn(fs, 'unlinkSync')
      const t = tasks({
        model: 'Post',
        path: 'admin',
        tests: false,
        nestScaffoldByModel: false,
      })

      return runTask(t, 0).then(async () => {
        const generatedFiles = Object.keys(
          await files({
            ...getDefaultArgs(getDefaults()),
            docs: false,
            model: 'Post',
            path: 'admin',
            tests: false,
            nestScaffoldByModel: false,
          }),
        )
        expect(generatedFiles.length).toEqual(unlinkSpy.mock.calls.length)
        generatedFiles.forEach((f) => expect(unlinkSpy).toHaveBeenCalledWith(f))
      })
    })

    describe('for typescript files', () => {
      beforeEach(async () => {
        vol.fromJSON({ 'redwood.toml': '' }, '/')
        vol.fromJSON({
          ...scaffoldTemplates,
          ...(await files({
            ...getDefaultArgs(getDefaults()),
            docs: false,
            model: 'Post',
            path: 'admin',
            tests: false,
            nestScaffoldByModel: false,
          })),
          [getPaths().web.routes]: [
            '<Routes>',
            '  <Route path="/admin/posts/new" page={AdminNewPostPage} name="adminNewPost" />',
            '  <Route path="/admin/posts/{id:Int}/edit" page={AdminEditPostPage} name="adminEditPost" />',
            '  <Route path="/admin/posts/{id:Int}" page={AdminPostPage} name="adminPost" />',
            '  <Route path="/" page={HomePage} name="home" />',
            '  <Route notfound page={NotFoundPage} />',
            '</Routes>',
          ].join('\n'),
        })
      })
      test('destroys files', async () => {
        const unlinkSpy = vi.spyOn(fs, 'unlinkSync')
        const t = tasks({
          model: 'Post',
          path: 'admin',
          tests: false,
          nestScaffoldByModel: false,
        })

        return runTask(t, 0).then(async () => {
          const generatedFiles = Object.keys(
            await files({
              ...getDefaultArgs(getDefaults()),
              docs: false,
              model: 'Post',
              path: 'admin',
              tests: false,
              nestScaffoldByModel: false,
            }),
          )
          expect(generatedFiles.length).toEqual(unlinkSpy.mock.calls.length)
          generatedFiles.forEach((f) =>
            expect(unlinkSpy).toHaveBeenCalledWith(f),
          )
        })
      })
    })

    test('cleans up routes from Routes.js', async () => {
      const t = tasks({
        model: 'Post',
        path: 'admin',
        tests: false,
        nestScaffoldByModel: false,
      })

      return runTask(t, 1).then(() => {
        const routes = fs.readFileSync(getPaths().web.routes, 'utf-8')
        expect(routes).toEqual(
          [
            '<Routes>',
            '  <Route path="/" page={HomePage} name="home" />',
            '  <Route notfound page={NotFoundPage} />',
            '</Routes>',
          ].join('\n'),
        )
      })
    })
  })
})

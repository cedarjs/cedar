globalThis.__dirname = __dirname
vi.mock('node:fs')
vi.mock('../../../../lib', async (importOriginal) => {
  const originalLib = await importOriginal<typeof Lib>()
  return {
    ...originalLib,
    generateTemplate: () => '',
  }
})

import fs from 'node:fs'

import { Listr } from 'listr2'
import { vol } from 'memfs'
import { vi, beforeEach, afterEach, test, expect } from 'vitest'

import type * as CliHelpersProject from '@cedarjs/cli-helpers/project'
import type * as ProjectConfig from '@cedarjs/project-config'

import '../../../../lib/mockTelemetry'
import type * as Lib from '../../../../lib/index.js'
import { getPaths } from '../../../../lib/index.js'
import { files } from '../../../generate/page/pageHandler.js'
import { tasks } from '../pageHandler.js'

/**
 * Runs one task of a task list on its own, with the silent renderer.
 */
function runTask(taskList: Listr, index: number) {
  return new Listr([taskList.tasks[index].task], {
    silentRendererCondition: true,
  }).run()
}

vi.mock('@cedarjs/project-config', async (importOriginal) => {
  const path = await import('node:path')
  const originalProjectConfig = await importOriginal<typeof ProjectConfig>()
  return {
    getPaths: () => {
      const BASE_PATH = '/path/to/project'

      return {
        base: BASE_PATH,
        web: {
          routes: path.join(BASE_PATH, 'web/src/Routes.js'),
          pages: path.join(BASE_PATH, '/web/src/pages'),
        },
        generatorTemplates: path.join(BASE_PATH, 'generatorTemplates'),
      }
    },
    getConfig: () => ({}),
    findUp: originalProjectConfig.findUp,
    ensurePosixPath: originalProjectConfig.ensurePosixPath,
    resolveFile: originalProjectConfig.resolveFile,
  }
})

vi.mock('@cedarjs/cli-helpers/project', async (importOriginal) => {
  const originalCliHelpers = await importOriginal<typeof CliHelpersProject>()

  return {
    ...originalCliHelpers,
    isTypeScriptProject: () => false,
  }
})

vi.mock('@cedarjs/internal/dist/generate/generate', () => {
  return {
    generate: () => {
      return { errors: [] }
    },
  }
})

beforeEach(async () => {
  const f = await files({ name: 'About' })
  vol.fromJSON({
    ...f,
    [getPaths().web.routes]: [
      '<Routes>',
      '  <Route path="/about" page={AboutPage} name="about" />',
      '  <Route path="/" page={HomePage} name="home" />',
      '  <Route notfound page={NotFoundPage} />',
      '</Routes>',
    ].join('\n'),
  })
})

afterEach(() => {
  vol.reset()
  vi.spyOn(fs, 'unlinkSync').mockClear()
})

test('destroys page files', async () => {
  const unlinkSpy = vi.spyOn(fs, 'unlinkSync')
  // An empty path makes the handler use the default route path, the same as
  // leaving out the path argument on the command line
  const t = tasks({ name: 'About', path: '' })

  return runTask(t, 0).then(async () => {
    const generatedFiles = Object.keys(await files({ name: 'About' }))
    expect(generatedFiles.length).toEqual(unlinkSpy.mock.calls.length)
    generatedFiles.forEach((f) => expect(unlinkSpy).toHaveBeenCalledWith(f))
  })
})

test('destroys page files with stories and tests', async () => {
  const fileOptions = { name: 'About', stories: true, tests: true }
  const f = await files(fileOptions)
  vol.fromJSON({
    ...f,
    [getPaths().web.routes]: [
      '<Routes>',
      '  <Route path="/about" page={AboutPage} name="about" />',
      '  <Route path="/" page={HomePage} name="home" />',
      '  <Route notfound page={NotFoundPage} />',
      '</Routes>',
    ].join('\n'),
  })

  const unlinkSpy = vi.spyOn(fs, 'unlinkSync')
  // An empty path makes the handler use the default route path, the same as
  // leaving out the path argument on the command line
  const t = tasks({ name: 'About', path: '' })

  return runTask(t, 0).then(async () => {
    const generatedFiles = Object.keys(await files(fileOptions))
    expect(generatedFiles.length).toEqual(unlinkSpy.mock.calls.length)
    generatedFiles.forEach((f) => expect(unlinkSpy).toHaveBeenCalledWith(f))
  })
})

test('cleans up route from Routes.js', async () => {
  // An empty path makes the handler use the default route path, the same as
  // leaving out the path argument on the command line
  const t = tasks({ name: 'About', path: '' })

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

test('cleans up route with a custom path from Routes.js', async () => {
  const t = tasks({ name: 'About', path: '/about-us' })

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

test('keeps a route with the same name that shows another page', async () => {
  const routesContent = [
    '<Routes>',
    '  <Set wrap={ScaffoldLayout}>',
    '    <Route path="/about" page={AboutAboutPage} name="about" />',
    '  </Set>',
    '</Routes>',
  ].join('\n')
  vol.fromJSON({ [getPaths().web.routes]: routesContent })

  await runTask(tasks({ name: 'About', path: '' }), 1)

  expect(fs.readFileSync(getPaths().web.routes, 'utf-8')).toEqual(routesContent)
})

test('cleans up a route that is spread over several lines', async () => {
  vol.fromJSON({
    [getPaths().web.routes]: [
      '<Routes>',
      '  <Route',
      "    name='about'",
      '    page={AboutPage}',
      "    path='/about'",
      '  />',
      '  <Route notfound page={NotFoundPage} />',
      '</Routes>',
    ].join('\n'),
  })

  await runTask(tasks({ name: 'About', path: '' }), 1)

  expect(fs.readFileSync(getPaths().web.routes, 'utf-8')).toEqual(
    ['<Routes>', '  <Route notfound page={NotFoundPage} />', '</Routes>'].join(
      '\n',
    ),
  )
})

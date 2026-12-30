import fs from 'node:fs'
import type * as NodeFS from 'node:fs'
import path from 'node:path'

import {
  vi,
  describe,
  it,
  test,
  expect,
  beforeEach,
  afterEach,
  beforeAll,
} from 'vitest'

import '../../../../lib/mockTelemetry'

const { memfs, ufs, vol } = await vi.hoisted(async () => {
  const { vol, fs: memfs } = await import('memfs')
  const { ufs } = await import('unionfs')
  return { memfs, ufs, vol }
})

vi.mock('node:fs', async (importOriginal) => {
  const { wrapFsForUnionfs, wrapMemfsForUnionfs } =
    await import('../../../../__tests__/ufsFsProxy.js')
  const originalFs = await importOriginal<typeof NodeFS>()
  ufs.use(wrapFsForUnionfs(originalFs)).use(wrapMemfsForUnionfs(memfs))
  return {
    ...ufs,
    default: ufs,
  }
})

import type * as CliHelpersProject from '@cedarjs/cli-helpers/project'
import { ensurePosixPath } from '@cedarjs/project-config'
import type * as ProjectConfig from '@cedarjs/project-config'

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

import { pathName } from '../../helpers.js'
import * as page from '../page.js'
import * as pageHandler from '../pageHandler.js'

beforeAll(() => {
  vol.fromJSON({ '/path/to/project/redwood.toml': '' }, '/')
})

afterEach(() => {
  vi.clearAllMocks()
  vol.reset()
  vol.fromJSON({ '/path/to/project/redwood.toml': '' }, '/')
})

describe('Single world files', async () => {
  const singleWordFiles = await pageHandler.files({
    name: 'Home',
    tests: true,
    stories: true,
    ...pageHandler.paramVariants(pathName(undefined, 'home')),
  })

  it('returns exactly 3 files', () => {
    expect(Object.keys(singleWordFiles).length).toEqual(3)
  })

  it('creates a page component', () => {
    expect(
      singleWordFiles[
        path.normalize('/path/to/project/web/src/pages/HomePage/HomePage.jsx')
      ],
    ).toMatchSnapshot()
  })

  it('creates a page test', () => {
    expect(
      singleWordFiles[
        path.normalize(
          '/path/to/project/web/src/pages/HomePage/HomePage.test.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  it('creates a page story', () => {
    expect(
      singleWordFiles[
        path.normalize(
          '/path/to/project/web/src/pages/HomePage/HomePage.stories.jsx',
        )
      ],
    ).toMatchSnapshot()
  })
})

describe('multiWorldFiles', async () => {
  const multiWordFiles = await pageHandler.files({
    name: 'ContactUs',
    tests: true,
    stories: true,
    ...pageHandler.paramVariants(pathName(undefined, 'contact-us')),
  })

  it('creates a page component', () => {
    expect(
      multiWordFiles[
        path.normalize(
          '/path/to/project/web/src/pages/ContactUsPage/ContactUsPage.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  it('creates a test for a component with multiple words for a name', () => {
    expect(
      multiWordFiles[
        path.normalize(
          '/path/to/project/web/src/pages/ContactUsPage/ContactUsPage.test.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  it('creates a page story', () => {
    expect(
      multiWordFiles[
        path.normalize(
          '/path/to/project/web/src/pages/ContactUsPage/ContactUsPage.stories.jsx',
        )
      ],
    ).toMatchSnapshot()
  })
})

describe('Plural word files', async () => {
  const pluralWordFiles = await pageHandler.files({
    name: 'Cats',
    tests: true,
    stories: true,
    ...pageHandler.paramVariants(pathName(undefined, 'cats')),
  })

  test('creates a page component with a plural word for name', () => {
    expect(
      pluralWordFiles[
        path.normalize('/path/to/project/web/src/pages/CatsPage/CatsPage.jsx')
      ],
    ).toMatchSnapshot()
  })
})

describe('paramFiles', async () => {
  const paramFiles = await pageHandler.files({
    name: 'Post',
    tests: true,
    stories: true,
    ...pageHandler.paramVariants(pathName('{id}', 'post')),
  })

  it('creates a page component with params', () => {
    expect(
      paramFiles[
        path.normalize('/path/to/project/web/src/pages/PostPage/PostPage.jsx')
      ],
    ).toMatchSnapshot()
  })

  it('creates a test for page component with params', () => {
    expect(
      paramFiles[
        path.normalize(
          '/path/to/project/web/src/pages/PostPage/PostPage.test.jsx',
        )
      ],
    ).toMatchSnapshot()
  })
})

describe('No test files', async () => {
  const noTestsFiles = await pageHandler.files({
    name: 'NoTests',
    tests: false,
    stories: true,
    ...pageHandler.paramVariants(pathName(undefined, 'no-tests')),
  })

  it('doesnt create a test for page component when tests=false', () => {
    expect(Object.keys(noTestsFiles)).toEqual([
      path.normalize(
        '/path/to/project/web/src/pages/NoTestsPage/NoTestsPage.stories.jsx',
      ),
      path.normalize(
        '/path/to/project/web/src/pages/NoTestsPage/NoTestsPage.jsx',
      ),
    ])
  })
})

describe('No stories files', async () => {
  const noStoriesFiles = await pageHandler.files({
    name: 'NoStories',
    tests: true,
    stories: false,
    ...pageHandler.paramVariants(pathName(undefined, 'no-stories')),
  })

  it('doesnt create a story for page component when stories=false', () => {
    expect(Object.keys(noStoriesFiles)).toEqual([
      path.normalize(
        '/path/to/project/web/src/pages/NoStoriesPage/NoStoriesPage.test.jsx',
      ),
      path.normalize(
        '/path/to/project/web/src/pages/NoStoriesPage/NoStoriesPage.jsx',
      ),
    ])
  })
})

test('creates a single-word route name', () => {
  const names = ['Home', 'home']

  names.forEach((name) => {
    expect(pageHandler.routes({ name: name, path: '/' })).toEqual([
      '<Route path="/" page={HomePage} name="home" />',
    ])
  })
})

test('creates a camelCase route name for lowercase words', () => {
  const names = ['FooBar', 'foo_bar', 'foo-bar', 'fooBar']

  names.forEach((name) => {
    expect(pageHandler.routes({ name: name, path: 'foo-bar' })).toEqual([
      '<Route path="foo-bar" page={FooBarPage} name="fooBar" />',
    ])
  })
})

test('creates a camelCase route name for uppercase words', () => {
  const names = ['FOO_BAR', 'FOO-BAR']

  names.forEach((name) => {
    expect(pageHandler.routes({ name: name, path: 'foo-bar' })).toEqual([
      '<Route path="foo-bar" page={FOOBARPage} name="fooBar" />',
    ])
  })
})

test('creates a camelCase route name for uppercase and lowercase mixed words', () => {
  const names = ['FOOBar', 'FOO-Bar', 'FOO_Bar']

  names.forEach((name) => {
    expect(pageHandler.routes({ name: name, path: 'foo-bar' })).toEqual([
      '<Route path="foo-bar" page={FOOBarPage} name="fooBar" />',
    ])
  })
})

test('creates a camelCase route name for multiple word names', () => {
  const names = ['AbTest', 'abTest', 'ab-test', 'ab_test']

  names.forEach((name) => {
    expect(pageHandler.routes({ name: name, path: 'foo-bar' })).toEqual([
      '<Route path="foo-bar" page={AbTestPage} name="abTest" />',
    ])
  })
})

test('creates a camelCase route name for multiple words with uppercase character after special character', () => {
  const names = ['ABtest', 'aBtest', 'a-Btest', 'a_Btest']

  names.forEach((name) => {
    expect(pageHandler.routes({ name: name, path: 'foo-bar' })).toEqual([
      '<Route path="foo-bar" page={ABtestPage} name="aBtest" />',
    ])
  })
})

test('creates a camelCase route name for multiple words starting with uppercase characters', () => {
  const names = ['ABTest', 'AB_test', 'AB-test']

  names.forEach((name) => {
    expect(pageHandler.routes({ name: name, path: 'foo-bar' })).toEqual([
      '<Route path="foo-bar" page={ABTestPage} name="abTest" />',
    ])
  })
})

test('creates a path equal to passed path', () => {
  expect(pageHandler.routes({ name: 'FooBar', path: 'fooBar-baz' })).toEqual([
    '<Route path="fooBar-baz" page={FooBarPage} name="fooBar" />',
  ])
})

test('paramVariants returns empty strings for no params', () => {
  const emptyParams = {
    propParam: '',
    propValueParam: '',
    argumentParam: '',
    paramName: '',
    paramValue: '',
    paramType: '',
  }
  expect(pageHandler.paramVariants(undefined)).toEqual(emptyParams)
  expect(pageHandler.paramVariants('')).toEqual(emptyParams)
  expect(pageHandler.paramVariants('/')).toEqual(emptyParams)
  expect(pageHandler.paramVariants('/post/edit')).toEqual(emptyParams)
})

test('paramVariants finds the param and type in the middle of the path', () => {
  expect(pageHandler.paramVariants('/post/{id:Int}/edit')).toEqual({
    propParam: '{ id }',
    propValueParam: 'id={42}',
    argumentParam: '{ id: 42 }',
    paramName: 'id',
    paramValue: 42,
    paramType: 'number',
  })
})

test('paramVariants handles boolean type', () => {
  expect(pageHandler.paramVariants('/post/edit/{debug:Boolean}')).toEqual({
    propParam: '{ debug }',
    propValueParam: 'debug={true}',
    argumentParam: '{ debug: true }',
    paramName: 'debug',
    paramValue: true,
    paramType: 'boolean',
  })
})

test('paramVariants paramType defaults to string', () => {
  expect(pageHandler.paramVariants('/posts/{id}')).toEqual({
    propParam: '{ id }',
    propValueParam: "id={'42'}",
    argumentParam: "{ id: '42' }",
    paramName: 'id',
    paramValue: '42',
    paramType: 'string',
  })
})

describe('handler', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.mocked(console.info).mockRestore()
    vi.mocked(console.log).mockRestore()
  })

  test('file generation', async () => {
    const routesPath = path.join('/path/to/project/web/src/Routes.js')
    const routesContent = [
      "import { Router, Route } from '@cedarjs/router'",
      '',
      'const Routes = () => {',
      '  return (',
      '    <Router>',
      '      <Route path="/about" page={AboutPage} name="about" />',
      '      <Route notfound page={NotFoundPage} />',
      '    </Router>',
      '  )',
      '}',
      '',
      'export default Routes',
    ].join('\n')

    vol.fromJSON(
      {
        [routesPath]: routesContent,
        'redwood.toml': '',
      },
      '/',
    )

    const spy = vi.spyOn(fs, 'writeFileSync')

    await page.handler({
      name: 'HomePage', // 'Page' should be trimmed from name
      path: '',
      force: false,
      tests: true,
      stories: true,
    })

    expect(spy).toHaveBeenCalled()

    spy.mock.calls.forEach((calls) => {
      const testOutput = {
        // Because windows paths are different, we need to normalise before
        // snapshotting
        filePath: ensurePosixPath(String(calls[0])),
        fileContent: calls[1],
      }
      expect(testOutput).toMatchSnapshot()
    })

    spy.mockRestore()
  })

  test('file generation with route params', async () => {
    const routesPath = path.join('/path/to/project/web/src/Routes.js')
    const routesContent = [
      "import { Router, Route } from '@cedarjs/router'",
      '',
      'const Routes = () => {',
      '  return (',
      '    <Router>',
      '      <Route path="/about" page={AboutPage} name="about" />',
      '      <Route notfound page={NotFoundPage} />',
      '    </Router>',
      '  )',
      '}',
      '',
      'export default Routes',
    ].join('\n')

    vol.fromJSON(
      {
        [routesPath]: routesContent,
        'redwood.toml': '',
      },
      '/',
    )

    const spy = vi.spyOn(fs, 'writeFileSync')

    await page.handler({
      name: 'post',
      path: '{id}',
      force: false,
      tests: true,
      stories: true,
    })

    expect(spy).toHaveBeenCalled()

    spy.mock.calls.forEach((calls) => {
      const testOutput = {
        filePath: ensurePosixPath(String(calls[0])),
        fileContent: calls[1],
      }
      expect(testOutput).toMatchSnapshot()
    })

    spy.mockRestore()
  })
})

describe('handler with a routes file that already has a similar route', () => {
  const routesPath = path.join('/path/to/project/web/src/Routes.js')
  const pagePath = path.join(
    '/path/to/project/web/src/pages/QuestsPage/QuestsPage.jsx',
  )

  function writeRoutes(route: string) {
    const routesContent = [
      "import { Router, Route } from '@cedarjs/router'",
      '',
      'const Routes = () => {',
      '  return (',
      '    <Router>',
      `      ${route}`,
      '      <Route notfound page={NotFoundPage} />',
      '    </Router>',
      '  )',
      '}',
      '',
      'export default Routes',
    ].join('\n')

    vol.fromJSON({ [routesPath]: routesContent, 'redwood.toml': '' }, '/')

    return routesContent
  }

  async function generateQuestsPage(options: {
    path: string
    force?: boolean
  }) {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    try {
      await page.handler({
        name: 'quests',
        force: false,
        tests: false,
        stories: false,
        ...options,
      })

      // Vitest runs the task list with a renderer that also logs. The message
      // comes after everything from the task list
      return String(log.mock.calls.at(-1)?.[0])
    } finally {
      log.mockRestore()
    }
  }

  beforeEach(() => {
    vol.reset()
  })

  test('same path and name', async () => {
    const routesContent = writeRoutes(
      '<Route path="/quests" page={QuestQuestsPage} name="quests" />',
    )

    const message = await generateQuestsPage({ path: '/quests' })

    expect(vol.existsSync(pagePath)).toBe(true)
    expect(vol.readFileSync(routesPath, 'utf-8')).toEqual(routesContent)
    expect(message).toContain('No route was added for QuestsPage')
    expect(message).toContain(
      '<Route path="/quests" page={QuestQuestsPage} name="quests" />',
    )
    expect(ensurePosixPath(message)).toContain(
      '(same path and name, web/src/Routes.js:6)',
    )
    expect(message).toContain('use page={QuestsPage} in the existing route')
    expect(message).toContain('add this one with another path and name')
  })

  test('same path', async () => {
    const routesContent = writeRoutes(
      '<Route path="/quests" page={QuestListPage} name="questList" />',
    )

    const message = await generateQuestsPage({ path: '/quests' })

    expect(vol.existsSync(pagePath)).toBe(true)
    expect(vol.readFileSync(routesPath, 'utf-8')).toEqual(routesContent)
    expect(ensurePosixPath(message)).toContain(
      '(same path, web/src/Routes.js:6)',
    )
    expect(message).toContain('use page={QuestsPage} in the existing route')
    expect(message).toContain('add this one with another path:')
  })

  test('same path with other parameters', async () => {
    writeRoutes('<Route path="/quests/{slug}" page={APage} name="a" />')

    const message = await generateQuestsPage({ path: '/quests/{id:Int}' })

    expect(message).toContain(
      'use path="/quests/{id:Int}" and page={QuestsPage} in the existing route',
    )
  })

  test('same path as a redirect', async () => {
    const routesContent = writeRoutes(
      '<Route path="/quests" redirect="/all-quests" />',
    )

    const message = await generateQuestsPage({ path: '/quests' })

    expect(vol.readFileSync(routesPath, 'utf-8')).toEqual(routesContent)
    expect(message).toContain('replace the existing route with the one below')
    expect(message).not.toContain('in the existing route')
  })

  test('same path when the router always has trailing slashes', async () => {
    const routesContent = writeRoutes(
      '<Route path="/quests/" page={QuestListPage} name="questList" />',
    ).replace('<Router>', '<Router trailingSlashes="always">')
    vol.writeFileSync(routesPath, routesContent)

    const message = await generateQuestsPage({ path: '/quests' })

    expect(vol.readFileSync(routesPath, 'utf-8')).toEqual(routesContent)
    expect(message).toContain('use page={QuestsPage} in the existing route')
    expect(message).toContain(
      '<Route path="/quests/" page={QuestsPage} name="quests" />',
    )
  })

  test('same name', async () => {
    const routesContent = writeRoutes(
      '<Route path="/all-quests" page={AllQuestsPage} name="quests" />',
    )

    const message = await generateQuestsPage({ path: '/quests' })

    expect(vol.existsSync(pagePath)).toBe(true)
    expect(vol.readFileSync(routesPath, 'utf-8')).toEqual(routesContent)
    expect(ensurePosixPath(message)).toContain(
      '(same name, web/src/Routes.js:6)',
    )
    expect(message).not.toContain('in the existing route')
    expect(message).toContain('add this one with another name:')
  })

  test('running the command again', async () => {
    writeRoutes('<Route path="/" page={HomePage} name="home" />')

    await generateQuestsPage({ path: '/quests' })
    const routesContent = vol.readFileSync(routesPath, 'utf-8')

    expect(routesContent).toContain(
      '<Route path="/quests" page={QuestsPage} name="quests" />',
    )

    const message = await generateQuestsPage({ path: '/quests', force: true })

    expect(vol.readFileSync(routesPath, 'utf-8')).toEqual(routesContent)
    expect(message).not.toContain('No route was added')
  })
})

describe('TS Files', async () => {
  const typescriptFiles = await pageHandler.files({
    name: 'TSFiles',
    typescript: true,
    tests: true,
    stories: true,
    ...pageHandler.paramVariants(pathName(undefined, 'typescript')),
  }) //?

  it('generates typescript pages', () => {
    expect(
      typescriptFiles[
        path.normalize(
          '/path/to/project/web/src/pages/TSFilesPage/TSFilesPage.tsx',
        )
      ],
    ).toMatchSnapshot()

    expect(
      typescriptFiles[
        path.normalize(
          '/path/to/project/web/src/pages/TSFilesPage/TSFilesPage.stories.tsx',
        )
      ],
    ).toMatchSnapshot()

    expect(
      typescriptFiles[
        path.normalize(
          '/path/to/project/web/src/pages/TSFilesPage/TSFilesPage.test.tsx',
        )
      ],
    ).toMatchSnapshot()
  })

  test('TS Params', async () => {
    const typescriptParamFiles = await pageHandler.files({
      name: 'TSParamFiles',
      typescript: true,
      tests: true,
      stories: true,
      ...pageHandler.paramVariants(pathName('{id}', 'typescript-param')),
    })

    expect(
      typescriptParamFiles[
        path.normalize(
          '/path/to/project/web/src/pages/TSParamFilesPage/TSParamFilesPage.tsx',
        )
      ],
    ).toMatchSnapshot()
  })

  test('TS Params with type', async () => {
    const typescriptParamTypeFiles = await pageHandler.files({
      name: 'TSParamTypeFiles',
      typescript: true,
      tests: false,
      stories: false,
      ...pageHandler.paramVariants(
        pathName('/bazinga-ts/{id:Int}', 'typescript-param-with-type'),
      ),
    })

    expect(
      typescriptParamTypeFiles[
        path.normalize(
          '/path/to/project/web/src/pages/TSParamTypeFilesPage/TSParamTypeFilesPage.tsx',
        )
      ],
    ).toMatchSnapshot()
  })
})

vi.mock('../../lib', () => ({
  transformTSToJS: (_path: string, data: string) => data,
}))

// mock Telemetry for CLI commands so they don't try to spawn a process
vi.mock('@cedarjs/telemetry', () => {
  return {
    errorTelemetry: () => vi.fn(),
    timedTelemetry: () => vi.fn(),
  }
})

vi.mock('../../lib/paths', () => {
  return {
    getPaths: vi.fn(),
  }
})

vi.mock('../../lib/project', async () => {
  const { getPaths } = await import('../../lib/paths.js')
  return {
    isTypeScriptProject: vi.fn(),
    getGraphqlPath: () => {
      return getPaths().api.graphql
    },
  }
})

vi.mock('node:fs', async () => {
  const memfs = await import('memfs')
  return {
    ...memfs.fs,
    default: memfs.fs,
  }
})

const mockedPathGenerator = (app: string, routes: string) => {
  const basedir = '/mock/setup/path'
  return {
    api: {
      functions: '',
      src: '',
      lib: '',
      directives: path.join(basedir, 'api/src/directives'),
      graphql: path.join(basedir, 'api/src/functions/graphql.ts'),
    },
    web: {
      src: path.join(basedir, 'web/src'),
      app: path.join(basedir, `web/src/${app}`),
      routes: path.join(basedir, `web/src/${routes}`),
    },
    base: path.join(basedir),
  }
}

import fs from 'node:fs'
import path from 'path'

import { vol } from 'memfs'
import {
  vi,
  afterAll,
  afterEach,
  beforeEach,
  describe,
  it,
  expect,
  test,
} from 'vitest'

import { getPaths } from '../../lib/paths.js'
import { isTypeScriptProject } from '../../lib/project.js'
import type { AuthGeneratorCtx } from '../authTasks.js'
import {
  addApiConfig,
  addConfigToWebApp,
  addConfigToRoutes,
  createWebAuth,
  hasAuthProvider,
  removeAuthProvider,
  replaceStubRequireAuthTestCase,
  replaceStubRequireAuthTestCase,
  updateRequireAuthTest,
  writesApiAuthLib,
} from '../authTasks.js'

import {
  auth0WebAuthTsTemplate,
  clerkWebAuthTsTemplate,
  customApolloAppTsx,
  customPropsRoutesTsx,
  explicitReturnAppTsx,
  graphqlTs,
  legacyApolloProviderAppTsx,
  legacyAuthWebAppTsx,
  legacyProviderAppTsx,
  nonStandardAuthDecoderGraphqlTs,
  routesTsx,
  useAuthRoutesTsx,
  webAppTsx,
  withAuthDecoderGraphqlTs,
  withoutApolloProviderAppTsx,
} from './mockFsFiles.js'

function platformPath(filePath: string) {
  return filePath.split('/').join(path.sep)
}

const original_CEDAR_CWD = process.env.CEDAR_CWD

afterAll(() => {
  process.env.CEDAR_CWD = original_CEDAR_CWD
})

beforeEach(() => {
  vi.restoreAllMocks()
  vi.mocked(isTypeScriptProject).mockReturnValue(true)
  vi.mocked(getPaths).mockReturnValue(
    // @ts-expect-error - We are not returning a full set of mock paths here
    mockedPathGenerator('App.tsx', 'Routes.tsx'),
  )

  process.env.CEDAR_CWD = getPaths().base

  vol.fromJSON({
    [path.join(getPaths().base, 'redwood.toml')]: '# redwood.toml',
    [path.join(
      getPaths().base,
      platformPath('/templates/web/auth.ts.template'),
    )]: '// web auth template',
    [getPaths().web.app]: webAppTsx,
    [getPaths().api.graphql]: graphqlTs,
    [getPaths().web.routes]: routesTsx,
  })
})

describe('authTasks', () => {
  it('Should update App.{jsx,tsx}, Routes.{jsx,tsx} and add auth.ts (Auth0)', () => {
    const templatePath = path.join(
      getPaths().base,
      platformPath('/templates/web/auth.ts.template'),
    )

    vol.fromJSON({
      ...vol.toJSON(),
      [templatePath]: auth0WebAuthTsTemplate,
    })

    const ctx: AuthGeneratorCtx = {
      provider: 'auth0',
      setupMode: 'FORCE',
      force: false,
    }

    addConfigToWebApp().task(ctx, {} as any)
    createWebAuth(getPaths().base, false).task(ctx)
    addConfigToRoutes().task()

    const authTsPath = path.join(getPaths().web.src, 'auth.ts')

    expect(fs.readFileSync(getPaths().web.app, 'utf-8')).toMatchSnapshot()
    expect(fs.readFileSync(authTsPath, 'utf-8')).toMatchSnapshot()
    expect(fs.readFileSync(getPaths().web.routes, 'utf-8')).toMatchSnapshot()
  })

  it('Should update App.{jsx,tsx}, Routes.{jsx,tsx} and add auth.ts (Clerk)', () => {
    const templatePath = path.join(
      getPaths().base,
      platformPath('/templates/web/auth.tsx.template'),
    )

    // NOTE: We reset here because we had to remove the `auth.ts.template`
    // file that would be here as a result of the `beforeEach` above.
    // The previous implementation of this test was mocking the `fs` module to
    // return only `auth.tsx.template` and not the `auth.ts.template` file even
    // though it was on the mock filesystem.
    vol.reset()
    vol.fromJSON({
      [path.join(getPaths().base, 'redwood.toml')]: '# redwood.toml',
      [getPaths().web.app]: webAppTsx,
      [getPaths().api.graphql]: graphqlTs,
      [getPaths().web.routes]: routesTsx,
      [templatePath]: clerkWebAuthTsTemplate,
    })

    const ctx: AuthGeneratorCtx = {
      provider: 'clerk',
      setupMode: 'FORCE',
      force: false,
    }

    addConfigToWebApp().task(ctx, {} as any)
    createWebAuth(getPaths().base, false).task(ctx)
    addConfigToRoutes().task()

    const authTsPath = path.join(getPaths().web.src, 'auth.tsx')

    expect(fs.readFileSync(getPaths().web.app, 'utf-8')).toMatchSnapshot()
    expect(fs.readFileSync(authTsPath, 'utf-8')).toMatchSnapshot()
    expect(fs.readFileSync(getPaths().web.routes, 'utf-8')).toMatchSnapshot()
  })

  it('Should update App.tsx for legacy apps', () => {
    vol.fromJSON({
      ...vol.toJSON(),
      [getPaths().web.app]: legacyAuthWebAppTsx,
    })

    const ctx: AuthGeneratorCtx = {
      provider: 'clerk',
      setupMode: 'FORCE',
      force: false,
    }

    addConfigToWebApp().task(ctx, {} as any)

    expect(fs.readFileSync(getPaths().web.app, 'utf-8')).toMatchSnapshot()
  })

  it('Should still add auth config for apps still using the deprecated RedwoodProvider name', () => {
    vol.fromJSON({
      ...vol.toJSON(),
      [getPaths().web.app]: legacyProviderAppTsx,
    })

    const ctx: AuthGeneratorCtx = {
      provider: 'clerk',
      setupMode: 'FORCE',
      force: false,
    }

    addConfigToWebApp().task(ctx, {} as any)

    const app = fs.readFileSync(getPaths().web.app, 'utf-8')
    expect(app).toContain(
      '<RedwoodProvider titleTemplate="%PageTitle | %AppTitle">',
    )
    expect(app).toContain('<AuthProvider>')
  })

  describe('Components with props', () => {
    it('Should add useAuth on the same line for single line components, and separate line for multiline components', () => {
      vol.fromJSON({
        ...vol.toJSON(),
        [getPaths().web.app]: customApolloAppTsx,
        [getPaths().web.routes]: customPropsRoutesTsx,
      })

      const ctx: AuthGeneratorCtx = {
        provider: 'clerk',
        setupMode: 'FORCE',
        force: false,
      }

      addConfigToWebApp().task(ctx, {} as any)
      addConfigToRoutes().task()

      expect(fs.readFileSync(getPaths().web.app, 'utf-8')).toMatchSnapshot()
      expect(fs.readFileSync(getPaths().web.routes, 'utf-8')).toMatchSnapshot()
    })

    it('Should not import useAuth again when the import has other names too', () => {
      const authImport = "import { useAuth, PreBuiltUI } from './auth.js'"
      vol.fromJSON({
        ...vol.toJSON(),
        [getPaths().web.routes]: `${authImport}\n${routesTsx}`,
      })

      addConfigToRoutes().task()

      const routes = fs.readFileSync(getPaths().web.routes, 'utf-8')
      expect(routes).toContain(authImport)
      expect(routes.match(/import .*useAuth/g)).toHaveLength(1)
    })

    it('Should not add useAuth if one already exists', () => {
      vol.fromJSON({
        ...vol.toJSON(),
        [getPaths().web.app]: customApolloAppTsx,
        [getPaths().web.routes]: useAuthRoutesTsx,
      })

      const ctx: AuthGeneratorCtx = {
        provider: 'clerk',
        setupMode: 'FORCE',
        force: false,
      }

      addConfigToWebApp().task(ctx, {} as any)
      addConfigToRoutes().task()

      expect(fs.readFileSync(getPaths().web.app, 'utf-8')).toMatchSnapshot()
      expect(fs.readFileSync(getPaths().web.routes, 'utf-8')).toMatchSnapshot()
    })
  })

  describe('Customized App.js', () => {
    it('Should add auth config when using explicit return', () => {
      vol.fromJSON({
        ...vol.toJSON(),
        [getPaths().web.app]: explicitReturnAppTsx,
      })

      const ctx: AuthGeneratorCtx = {
        provider: 'clerk',
        setupMode: 'FORCE',
        force: false,
      }

      addConfigToWebApp().task(ctx, {} as any)

      expect(fs.readFileSync(getPaths().web.app, 'utf-8')).toMatchSnapshot()
    })
  })

  describe('Swapped out GraphQL client', () => {
    it('Should add auth config when app is missing CedarApolloProvider', () => {
      vol.fromJSON({
        ...vol.toJSON(),
        [getPaths().web.app]: withoutApolloProviderAppTsx,
      })

      const ctx: AuthGeneratorCtx = {
        provider: 'clerk',
        setupMode: 'FORCE',
        force: false,
      }

      const task = { output: '' } as any
      addConfigToWebApp().task(ctx, task)

      expect(task.output).toMatch(/GraphQL.*useAuth/)
      expect(fs.readFileSync(getPaths().web.app, 'utf-8')).toMatchSnapshot()
    })

    it('Should still add auth config for apps still using the deprecated RedwoodApolloProvider name', () => {
      vol.fromJSON({
        ...vol.toJSON(),
        [getPaths().web.app]: legacyApolloProviderAppTsx,
      })

      const ctx: AuthGeneratorCtx = {
        provider: 'clerk',
        setupMode: 'FORCE',
        force: false,
      }

      const task = { output: '' } as any
      addConfigToWebApp().task(ctx, task)

      expect(task.output).toBe('')
      expect(fs.readFileSync(getPaths().web.app, 'utf-8')).toContain(
        '<RedwoodApolloProvider useAuth={useAuth}>',
      )
    })
  })

  describe('addApiConfig', () => {
    it('Adds authDecoder arg to default graphql.ts file', () => {
      addApiConfig({
        replaceExistingImport: true,
        authDecoderImport: "import { authDecoder } from 'test-auth-api'",
      })

      expect(fs.readFileSync(getPaths().api.graphql, 'utf-8')).toMatchSnapshot()
    })

    it("Doesn't add authDecoder arg if one already exists", () => {
      vol.fromJSON({
        ...vol.toJSON(),
        [getPaths().api.graphql]: withAuthDecoderGraphqlTs,
      })

      addApiConfig({
        replaceExistingImport: true,
        authDecoderImport: "import { authDecoder } from 'test-auth-api'",
      })

      expect(fs.readFileSync(getPaths().api.graphql, 'utf-8')).toMatchSnapshot()
    })

    it("Doesn't add authDecoder arg if one already exists, even with a non-standard import name and arg placement", () => {
      vol.fromJSON({
        ...vol.toJSON(),
        [getPaths().api.graphql]: nonStandardAuthDecoderGraphqlTs,
      })

      addApiConfig({
        replaceExistingImport: true,
        authDecoderImport: "import { authDecoder } from 'test-auth-api'",
      })

      expect(fs.readFileSync(getPaths().api.graphql, 'utf-8')).toMatchSnapshot()
    })
  })

  describe('hasAuthProvider', () => {
    test('Single line', () => {
      expect(hasAuthProvider('<AuthProvider')).toBeTruthy()
      expect(hasAuthProvider('<AuthProvider>')).toBeTruthy()
      expect(
        hasAuthProvider(
          '<AuthProvider client={netlifyIdentity} type="netlify">',
        ),
      ).toBeTruthy()
      expect(hasAuthProvider('<AuthProviderFoo')).toBeFalsy()
      expect(hasAuthProvider('</AuthProvider>')).toBeFalsy()
      expect(hasAuthProvider('<FooAuthProvider')).toBeFalsy()
      expect(hasAuthProvider('<FooAuthProvider>')).toBeFalsy()
    })

    test('Legacy auth single line', () => {
      const content = `
        const App = () => (
          <FatalErrorBoundary page={FatalErrorPage}>
            <RedwoodProvider titleTemplate="%PageTitle | %AppTitle">
              <AuthProvider client={netlifyIdentity} type="netlify">
                <CedarApolloProvider>
                  <Routes />
                </CedarApolloProvider>
              </AuthProvider>
            </RedwoodProvider>
          </FatalErrorBoundary>
        )
      `

      expect(hasAuthProvider(content)).toBeTruthy()
    })

    test('Legacy auth multi-line', () => {
      const content = `
        const App = () => (
          <FatalErrorBoundary page={FatalErrorPage}>
            <RedwoodProvider titleTemplate="%PageTitle | %AppTitle">
              <AuthProvider
                client={WebAuthnClient}
                type="dbAuth"
                config={{ fetchConfig: { credentials: 'include' } }}
              >
                <CedarApolloProvider
                  graphQLClientConfig={{
                    httpLinkConfig: { credentials: 'include' },
                  }}
                >
                  <Routes />
                </CedarApolloProvider>
              </AuthProvider>
            </RedwoodProvider>
          </FatalErrorBoundary>
        )
      `

      expect(hasAuthProvider(content)).toBeTruthy()
    })

    test('AuthProvider exists', () => {
      const content = `
        const App = () => (
          <FatalErrorBoundary page={FatalErrorPage}>
            <RedwoodProvider titleTemplate="%PageTitle | %AppTitle">
              <AuthProvider>
                <CedarApolloProvider useAuth={useAuth}>
                  <Routes />
                </CedarApolloProvider>
              </AuthProvider>
            </RedwoodProvider>
          </FatalErrorBoundary>
        )
      `

      expect(hasAuthProvider(content)).toBeTruthy()
    })

    test("AuthProvider doesn't exist", () => {
      const content = `
        const App = () => (
          <FatalErrorBoundary page={FatalErrorPage}>
            <RedwoodProvider titleTemplate="%PageTitle | %AppTitle">
              <CedarApolloProvider>
                <Routes />
              </CedarApolloProvider>
            </RedwoodProvider>
          </FatalErrorBoundary>
        )
      `

      expect(hasAuthProvider(content)).toBeFalsy()
    })
  })

  describe('removeAuthProvider', () => {
    test('Legacy auth single line', () => {
      const content = `
        const App = () => (
          <FatalErrorBoundary page={FatalErrorPage}>
            <RedwoodProvider titleTemplate="%PageTitle | %AppTitle">
              <AuthProvider client={netlifyIdentity} type="netlify">
                <CedarApolloProvider>
                  <Routes />
                </CedarApolloProvider>
              </AuthProvider>
            </RedwoodProvider>
          </FatalErrorBoundary>
        )
      `

      expect(removeAuthProvider(content)).toMatch(`
        const App = () => (
          <FatalErrorBoundary page={FatalErrorPage}>
            <RedwoodProvider titleTemplate="%PageTitle | %AppTitle">
              <CedarApolloProvider>
                <Routes />
              </CedarApolloProvider>
            </RedwoodProvider>
          </FatalErrorBoundary>
        )
      `)
    })

    test('Legacy auth single line CRLF', () => {
      const content = `
        const App = () => (
          <FatalErrorBoundary page={FatalErrorPage}>
            <RedwoodProvider titleTemplate="%PageTitle | %AppTitle">
              <AuthProvider client={netlifyIdentity} type="netlify">
                <CedarApolloProvider>
                  <Routes />
                </CedarApolloProvider>
              </AuthProvider>
            </RedwoodProvider>
          </FatalErrorBoundary>
        )
      `.replace(/\n/g, '\r\n')

      expect(removeAuthProvider(content)).toMatch(
        `
        const App = () => (
          <FatalErrorBoundary page={FatalErrorPage}>
            <RedwoodProvider titleTemplate="%PageTitle | %AppTitle">
              <CedarApolloProvider>
                <Routes />
              </CedarApolloProvider>
            </RedwoodProvider>
          </FatalErrorBoundary>
        )
      `.replace(/\n/g, '\r\n'),
      )
    })

    test('Legacy auth multi-line', () => {
      const content = `
        const App = () => (
          <FatalErrorBoundary page={FatalErrorPage}>
            <RedwoodProvider titleTemplate="%PageTitle | %AppTitle">
              <AuthProvider
                client={WebAuthnClient}
                type="dbAuth"
                config={{ fetchConfig: { credentials: 'include' } }}
              >
                <CedarApolloProvider
                  graphQLClientConfig={{
                    httpLinkConfig: { credentials: 'include' },
                  }}
                >
                  <Routes />
                </CedarApolloProvider>
              </AuthProvider>
            </RedwoodProvider>
          </FatalErrorBoundary>
        )
      `

      expect(removeAuthProvider(content)).toMatch(`
        const App = () => (
          <FatalErrorBoundary page={FatalErrorPage}>
            <RedwoodProvider titleTemplate="%PageTitle | %AppTitle">
              <CedarApolloProvider
                graphQLClientConfig={{
                  httpLinkConfig: { credentials: 'include' },
                }}
              >
                <Routes />
              </CedarApolloProvider>
            </RedwoodProvider>
          </FatalErrorBoundary>
        )
      `)
    })

    test('Legacy auth multi-line CRLF', () => {
      const content = `
        const App = () => (
          <FatalErrorBoundary page={FatalErrorPage}>
            <RedwoodProvider titleTemplate="%PageTitle | %AppTitle">
              <AuthProvider
                client={WebAuthnClient}
                type="dbAuth"
                config={{ fetchConfig: { credentials: 'include' } }}
              >
                <CedarApolloProvider
                  graphQLClientConfig={{
                    httpLinkConfig: { credentials: 'include' },
                  }}
                >
                  <Routes />
                </CedarApolloProvider>
              </AuthProvider>
            </RedwoodProvider>
          </FatalErrorBoundary>
        )
      `.replace(/\n/g, '\r\n')

      expect(removeAuthProvider(content)).toMatch(
        `
        const App = () => (
          <FatalErrorBoundary page={FatalErrorPage}>
            <RedwoodProvider titleTemplate="%PageTitle | %AppTitle">
              <CedarApolloProvider
                graphQLClientConfig={{
                  httpLinkConfig: { credentials: 'include' },
                }}
              >
                <Routes />
              </CedarApolloProvider>
            </RedwoodProvider>
          </FatalErrorBoundary>
        )
      `.replace(/\n/g, '\r\n'),
      )
    })

    test('AuthProvider exists', () => {
      const content = `
        const App = () => (
          <FatalErrorBoundary page={FatalErrorPage}>
            <RedwoodProvider titleTemplate="%PageTitle | %AppTitle">
              <AuthProvider>
                <CedarApolloProvider useAuth={useAuth}>
                  <Routes />
                </CedarApolloProvider>
              </AuthProvider>
            </RedwoodProvider>
          </FatalErrorBoundary>
        )
      `

      expect(removeAuthProvider(content)).toMatch(`
        const App = () => (
          <FatalErrorBoundary page={FatalErrorPage}>
            <RedwoodProvider titleTemplate="%PageTitle | %AppTitle">
              <CedarApolloProvider useAuth={useAuth}>
                <Routes />
              </CedarApolloProvider>
            </RedwoodProvider>
          </FatalErrorBoundary>
        )
      `)
    })

    test('AuthProvider exists CRLF', () => {
      const content = `
        const App = () => (
          <FatalErrorBoundary page={FatalErrorPage}>
            <RedwoodProvider titleTemplate="%PageTitle | %AppTitle">
              <AuthProvider>
                <CedarApolloProvider useAuth={useAuth}>
                  <Routes />
                </CedarApolloProvider>
              </AuthProvider>
            </RedwoodProvider>
          </FatalErrorBoundary>
        )
      `.replace(/\n/g, '\r\n')

      expect(removeAuthProvider(content)).toMatch(
        `
        const App = () => (
          <FatalErrorBoundary page={FatalErrorPage}>
            <RedwoodProvider titleTemplate="%PageTitle | %AppTitle">
              <CedarApolloProvider useAuth={useAuth}>
                <Routes />
              </CedarApolloProvider>
            </RedwoodProvider>
          </FatalErrorBoundary>
        )
      `.replace(/\n/g, '\r\n'),
      )
    })

    test("AuthProvider doesn't exist", () => {
      const content = `
        const App = () => (
          <FatalErrorBoundary page={FatalErrorPage}>
            <RedwoodProvider titleTemplate="%PageTitle | %AppTitle">
              <CedarApolloProvider>
                <Routes />
              </CedarApolloProvider>
            </RedwoodProvider>
          </FatalErrorBoundary>
        )
      `

      expect(removeAuthProvider(content)).toMatch(`
        const App = () => (
          <FatalErrorBoundary page={FatalErrorPage}>
            <RedwoodProvider titleTemplate="%PageTitle | %AppTitle">
              <CedarApolloProvider>
                <Routes />
              </CedarApolloProvider>
            </RedwoodProvider>
          </FatalErrorBoundary>
        )
      `)
    })
  })

  it('writes an auth.ts file for TS projects', () => {
    const ctx: AuthGeneratorCtx = {
      provider: 'auth0',
      setupMode: 'FORCE',
      force: false,
    }

    // NOTE: The current fs related mocking leaves this file around from previous tests so we
    // must delete it here. This should be fixed in a future refactoring of the entire test suite
    fs.rmSync(path.join(getPaths().base, 'templates/web/auth.tsx.template'))

    createWebAuth(getPaths().base, false).task(ctx)

    expect(
      fs.readFileSync(path.join(getPaths().web.src, 'auth.ts'), 'utf-8'),
    ).toMatchSnapshot()
  })

  it('writes an auth.js file for JS projects', async () => {
    vi.mocked(isTypeScriptProject).mockReturnValue(false)

    vol.fromJSON({
      ...vol.toJSON(),
      [getPaths().web.app]: webAppTsx,
    })

    const ctx: AuthGeneratorCtx = {
      provider: 'auth0',
      setupMode: 'FORCE',
      force: false,
    }
    await createWebAuth(getPaths().base, false).task(ctx)

    expect(
      fs.readFileSync(path.join(getPaths().web.src, 'auth.js'), 'utf-8'),
    ).toMatchSnapshot()
  })

  describe('updateRequireAuthTest', () => {
    const ctx: AuthGeneratorCtx = {
      provider: 'dbAuth',
      setupMode: 'FORCE',
      force: false,
      apiAuthLibWritten: true,
    }

    const createCedarAppTemplatesPath = path.resolve(
      import.meta.dirname,
      '../../../../create-cedar-app/templates',
    )

    async function readTemplateTest(lang: 'ts' | 'js') {
      const actualFs = await vi.importActual<typeof fs>('node:fs')

      return actualFs.readFileSync(
        path.join(
          createCedarAppTemplatesPath,
          lang,
          'api/src/directives/requireAuth',
          `requireAuth.test.${lang}`,
        ),
        'utf-8',
      )
    }

    function requireAuthTestPath(ext: 'ts' | 'js') {
      return path.join(
        getPaths().api.directives,
        'requireAuth',
        `requireAuth.test.${ext}`,
      )
    }

    function mockTask() {
      return { skip: vi.fn() }
    }

    // The mocked file system isn't reset between tests
    afterEach(() => {
      fs.rmSync(requireAuthTestPath('ts'), { force: true })
      fs.rmSync(requireAuthTestPath('js'), { force: true })
    })

    it.each(['ts', 'js'] as const)(
      'replaces the stub test case in the %s app template',
      async (lang) => {
        const testPath = requireAuthTestPath(lang)
        vol.fromJSON({
          ...vol.toJSON(),
          [testPath]: await readTemplateTest(lang),
        })

        const task = mockTask()
        // @ts-expect-error - Only the parts of the task wrapper that
        // updateRequireAuthTest uses are mocked
        updateRequireAuthTest().task(ctx, task)

        const content = fs.readFileSync(testPath, 'utf-8')

        expect(task.skip).not.toHaveBeenCalled()
        expect(content).not.toContain('stub implementation')
        expect(content).toMatchSnapshot()
      },
    )

    it('mocks a user with the type of id that the app uses', async () => {
      const stubTest = await readTemplateTest('ts')

      expect(replaceStubRequireAuthTestCase(stubTest)).toContain(
        "currentUser: { id: '1' }",
      )
      expect(replaceStubRequireAuthTestCase(stubTest, 'number')).toContain(
        'currentUser: { id: 1 }',
      )
    })

    it('leaves a customized test alone', async () => {
      const testPath = requireAuthTestPath('ts')
      const customizedTest = (await readTemplateTest('ts')).replace(
        '{ context: {} }',
        "{ context: { currentUser: { id: 1, email: 'a@b.com' } } }",
      )
      vol.fromJSON({ ...vol.toJSON(), [testPath]: customizedTest })

      const task = mockTask()
      // @ts-expect-error - Only the parts of the task wrapper that
      // updateRequireAuthTest uses are mocked
      updateRequireAuthTest().task(ctx, task)

      expect(fs.readFileSync(testPath, 'utf-8')).toEqual(customizedTest)
      expect(task.skip).toHaveBeenCalledWith(
        'Keeping the customized requireAuth directive test as is',
      )
    })

    it('leaves the stub test alone when the auth lib file is kept', async () => {
      const testPath = requireAuthTestPath('ts')
      const stubTest = await readTemplateTest('ts')
      vol.fromJSON({ ...vol.toJSON(), [testPath]: stubTest })

      const task = mockTask()
      // @ts-expect-error - Only the parts of the task wrapper that
      // updateRequireAuthTest uses are mocked
      updateRequireAuthTest().task({ ...ctx, apiAuthLibWritten: false }, task)

      expect(fs.readFileSync(testPath, 'utf-8')).toEqual(stubTest)
      expect(task.skip).toHaveBeenCalledWith(
        'Keeping the requireAuth directive test as is, because the existing ' +
          'requireAuth implementation is kept',
      )
    })

    it('skips when there is no requireAuth test', () => {
      const task = mockTask()
      // @ts-expect-error - Only the parts of the task wrapper that
      // updateRequireAuthTest uses are mocked
      updateRequireAuthTest().task(ctx, task)

      expect(task.skip).toHaveBeenCalledWith(
        'No requireAuth directive test found',
      )
    })

    describe('writesApiAuthLib', () => {
      const authLibPath = () => path.join(getPaths().api.src, 'lib', 'auth.ts')
      const otherPath = () =>
        path.join(getPaths().api.src, 'functions', 'auth.ts')

      afterEach(() => {
        fs.rmSync(authLibPath(), { force: true })
      })

      function filesRecord() {
        return { [authLibPath()]: 'auth lib', [otherPath()]: 'auth function' }
      }

      it('is false when the user declines overwriting an existing auth lib', () => {
        vol.fromJSON({ ...vol.toJSON(), [authLibPath()]: 'stub requireAuth' })

        expect(writesApiAuthLib(filesRecord(), 'SKIP')).toBe(false)
      })

      it('is true when overwriting an existing auth lib', () => {
        vol.fromJSON({ ...vol.toJSON(), [authLibPath()]: 'stub requireAuth' })

        expect(writesApiAuthLib(filesRecord(), 'OVERWRITE')).toBe(true)
      })

      it('is true when there is no existing auth lib', () => {
        expect(writesApiAuthLib(filesRecord(), 'SKIP')).toBe(true)
      })

      it('is false when the auth lib is written under a different name', () => {
        vol.fromJSON({ ...vol.toJSON(), [authLibPath()]: 'stub requireAuth' })
        const renamedRecord = {
          [path.join(getPaths().api.src, 'lib', 'dbAuthAuth.ts')]: 'auth lib',
        }

        expect(writesApiAuthLib(renamedRecord, 'FAIL')).toBe(false)
      })
    })

    it('keeps CRLF line endings', async () => {
      const stubTest = await readTemplateTest('ts')
      const crlfStubTest = stubTest.replaceAll('\n', '\r\n')

      const newContent = replaceStubRequireAuthTestCase(crlfStubTest)

      expect(newContent).toEqual(
        replaceStubRequireAuthTestCase(stubTest)?.replaceAll('\n', '\r\n'),
      )
    })
  })
})

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { getAllEntries } from '@universal-deploy/store'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { cedarUniversalDeployPlugin } from '../vite-plugin-cedar-universal-deploy.js'

describe('cedarUniversalDeployPlugin', () => {
  let projectPath: string

  function writeProjectFile(filePath: string, content: string) {
    const fullPath = path.join(projectPath, filePath)
    fs.mkdirSync(path.dirname(fullPath), { recursive: true })
    fs.writeFileSync(fullPath, content)
    return fullPath
  }

  function runConfigHook(apiRootPath?: string) {
    const { config } = cedarUniversalDeployPlugin({ apiRootPath })

    if (!config || typeof config === 'function') {
      throw new Error('Expected the config hook to be an object')
    }

    // The hook uses neither its context nor its arguments
    const handler = config.handler as unknown as () => void
    handler()
  }

  beforeEach(() => {
    projectPath = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'cedar-ud-plugin-')),
    )
    vi.stubEnv('CEDAR_CWD', projectPath)
    vi.stubEnv('LOG_LEVEL', 'silent')
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    fs.rmSync(projectPath, { recursive: true, force: true })
  })

  it('leaves apiRootPath out of event.path in the generated modules', async () => {
    const source =
      'export const handler = async (event) =>' +
      ' ({ statusCode: 200, body: event.path })\n'
    writeProjectFile('cedar.toml', '')
    writeProjectFile('package.json', '{ "type": "module" }')
    writeProjectFile('api/src/functions/auth.js', source)
    writeProjectFile('api/dist/functions/auth.js', source)

    // The generated module imports `@cedarjs/api` and `@cedarjs/context`
    fs.mkdirSync(path.join(projectPath, 'node_modules'))
    fs.symlinkSync(
      path.resolve(import.meta.dirname, '../../../../../node_modules/@cedarjs'),
      path.join(projectPath, 'node_modules/@cedarjs'),
      'junction',
    )

    const plugin = cedarUniversalDeployPlugin({
      apiRootPath: '/.api/functions',
    })
    // This is the only part of the plugin context that `load` uses
    const context = {
      environment: { name: 'ssr', config: { consumer: 'server' } },
    }
    // `load` is typed for Vite's full context and for hooks that are objects.
    // The plugin defines it as a plain function that returns a string here
    const load = plugin.load as unknown as (
      this: typeof context,
      id: string,
    ) => Promise<string>
    const code = await load.call(
      context,
      '\0virtual:cedar-api:fn:/.api/functions/auth',
    )

    const modulePath = writeProjectFile('generated.js', code)
    const { default: entry } = await import(pathToFileURL(modulePath).href)
    const response: Response = await entry.fetch(
      new Request('http://localhost/.api/functions/auth/signin'),
    )

    expect(await response.text()).toBe('/auth/signin')
  })

  it('registers the GraphQL function for the methods GraphQL is sent with', () => {
    writeProjectFile('cedar.toml', '')
    writeProjectFile('api/src/functions/graphql.js', '')
    vi.stubGlobal(Symbol.for('ud:store'), { entries: [] })

    runConfigHook('/.api/functions')

    expect(getAllEntries()).toContainEqual({
      id: 'virtual:cedar-api:fn:/.api/functions/graphql',
      route: ['/.api/functions/graphql', '/.api/functions/graphql/**'],
      method: ['GET', 'POST', 'QUERY', 'OPTIONS'],
    })
  })

  describe('SPA fallback', () => {
    const FALLBACK_ID = 'virtual:cedar-web:spa-fallback'

    async function loadFallback() {
      const plugin = cedarUniversalDeployPlugin({
        apiRootPath: '/.api/functions',
      })
      const context = {
        environment: { name: 'ssr', config: { consumer: 'server' } },
      }
      // Typed for Vite's full context and for hooks that are objects. The
      // plugin defines it as a plain function that returns a string here
      const load = plugin.load as unknown as (
        this: typeof context,
        id: string,
      ) => Promise<string>
      const code = await load.call(context, '\0' + FALLBACK_ID)
      const modulePath = writeProjectFile('fallback.mjs', code)
      const { default: entry } = await import(pathToFileURL(modulePath).href)

      return (pathname: string, init?: RequestInit): Promise<Response> =>
        entry.fetch(new Request('http://localhost' + pathname, init))
    }

    beforeEach(() => {
      writeProjectFile('cedar.toml', '')
      // The store is shared by everything in this process
      vi.stubGlobal(Symbol.for('ud:store'), {
        entries: [],
      })
    })

    it('is registered for all paths when there is an API prefix', () => {
      runConfigHook('/.api/functions')

      expect(getAllEntries()).toEqual([{ id: FALLBACK_ID, route: '/**' }])
    })

    it('is not registered without an API prefix', () => {
      runConfigHook()

      expect(getAllEntries()).toEqual([])
    })

    it('answers page loads with the HTML from the web build', async () => {
      const html = '<div id="cedar-app"></div><script>`${"\\n"}`</script>'
      writeProjectFile('web/dist/index.html', html)
      const request = await loadFallback()

      for (const pathname of ['/posts', '/posts/1?a=b', '/about.html']) {
        const response = await request(pathname)

        expect(response.status).toBe(200)
        expect(response.headers.get('content-type')).toBe(
          'text/html; charset=utf-8',
        )
        expect(await response.text()).toBe(html)
      }

      const headResponse = await request('/posts', { method: 'HEAD' })
      expect(headResponse.status).toBe(200)
      expect(await headResponse.text()).toBe('')
    })

    it('uses the HTML shell when the home page is prerendered', async () => {
      const html = '<div id="cedar-app"></div>'
      writeProjectFile('web/dist/200.html', html)
      writeProjectFile(
        'web/dist/index.html',
        '<div id="cedar-app"><h1>Home</h1></div>',
      )
      const request = await loadFallback()

      expect(await (await request('/posts')).text()).toBe(html)
    })

    it('answers everything else with a 404', async () => {
      writeProjectFile('web/dist/index.html', '<div id="cedar-app"></div>')
      const request = await loadFallback()

      const responses = await Promise.all([
        request('/.api/functions'),
        request('/.api/functions/unknown'),
        request('/assets/AboutPage-12ab34cd.js'),
        request('/posts', { method: 'POST' }),
      ])

      expect(responses.map((response) => response.status)).toEqual([
        404, 404, 404, 404,
      ])
    })

    it('answers with a 404 when the web side has not been built', async () => {
      const request = await loadFallback()

      expect((await request('/posts')).status).toBe(404)
    })
  })
})

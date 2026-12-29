import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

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

  beforeEach(() => {
    projectPath = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'cedar-ud-plugin-')),
    )
    vi.stubEnv('CEDAR_CWD', projectPath)
    vi.stubEnv('LOG_LEVEL', 'silent')
  })

  afterEach(() => {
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
})

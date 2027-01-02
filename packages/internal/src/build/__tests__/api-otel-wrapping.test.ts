import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { buildApi } from '../api.js'

const ORIGINAL_CEDAR_CWD = process.env.CEDAR_CWD

let projectDir: string

function writeProjectFile(filePath: string, content: string) {
  const fullPath = path.join(projectDir, filePath)
  fs.mkdirSync(path.dirname(fullPath), { recursive: true })
  fs.writeFileSync(fullPath, content)
}

async function buildProject(otelConfig = '') {
  writeProjectFile('cedar.toml', `[web]\n[api]\n${otelConfig}`)
  await buildApi()

  const readOutput = (file: string) => {
    return fs.readFileSync(path.join(projectDir, 'api/dist', file), 'utf-8')
  }

  return {
    lib: readOutput('lib/double.js'),
    graphql: readOutput('functions/graphql.js'),
  }
}

beforeEach(() => {
  // esbuild reports real paths, and the temp dir is a symlink on macOS
  const tmpDir = fs.realpathSync(os.tmpdir())
  projectDir = fs.mkdtempSync(path.join(tmpDir, 'cedar-otel-build-'))
  process.env.CEDAR_CWD = projectDir

  writeProjectFile('package.json', '{ "type": "module" }')
  writeProjectFile('api/package.json', '{ "type": "module" }')
  writeProjectFile('api/tsconfig.json', '{}')
  writeProjectFile(
    'api/src/lib/double.ts',
    'export const double = (value: number) => value * 2\n',
  )
  // graphql.ts is built by its own esbuild plugin
  writeProjectFile(
    'api/src/functions/graphql.ts',
    'export const extraExport = () => { return 1 }\n',
  )
})

afterEach(() => {
  if (ORIGINAL_CEDAR_CWD === undefined) {
    delete process.env.CEDAR_CWD
  } else {
    process.env.CEDAR_CWD = ORIGINAL_CEDAR_CWD
  }

  fs.rmSync(projectDir, { recursive: true, force: true })
})

describe('OpenTelemetry wrapping in buildApi()', () => {
  it('leaves the code alone when OpenTelemetry is not enabled', async () => {
    const { lib, graphql } = await buildProject()

    expect(lib).toContain('double')
    expect(lib).not.toMatch(/opentelemetry|OTEL_/)
    expect(graphql).toContain('extraExport')
    expect(graphql).not.toMatch(/opentelemetry|OTEL_/)
  })

  it('leaves the code alone when wrapApi is turned off', async () => {
    const { lib, graphql } = await buildProject(
      '[experimental.opentelemetry]\nenabled = true\nwrapApi = false\n',
    )

    expect(lib).not.toMatch(/opentelemetry|OTEL_/)
    expect(graphql).not.toMatch(/opentelemetry|OTEL_/)
  })

  it('wraps exported functions when OpenTelemetry is enabled', async () => {
    const { lib, graphql } = await buildProject(
      '[experimental.opentelemetry]\nenabled = true\n',
    )

    expect(lib).toContain('@opentelemetry/api')
    expect(lib).toMatch(/redwoodjs:api:.*:double/)
    expect(graphql).toMatch(/redwoodjs:api:.*:extraExport/)
  })
})

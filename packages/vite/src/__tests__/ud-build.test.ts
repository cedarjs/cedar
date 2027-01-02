import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, it, expect, beforeAll, vi } from 'vitest'

import type * as ProjectConfig from '@cedarjs/project-config'

const otel = vi.hoisted(() => ({ enabled: false }))

vi.mock('@cedarjs/project-config', async (importOriginal) => {
  const original = await importOriginal<typeof ProjectConfig>()

  return {
    ...original,
    getConfig: (configPath?: string) => {
      const config = original.getConfig(configPath)
      config.experimental.opentelemetry.enabled = otel.enabled

      return config
    },
  }
})

const __dirname = dirname(fileURLToPath(import.meta.url))
const fixtureDir = join(
  __dirname,
  '..',
  '..',
  '..',
  '..',
  '__fixtures__',
  'cedar-ud-app',
)

function readApiOutput() {
  const udDir = join(fixtureDir, 'api', 'dist', 'ud')

  return readdirSync(udDir, { recursive: true, encoding: 'utf-8' })
    .filter((file) => /\.m?js$/.test(file))
    .map((file) => readFileSync(join(udDir, file), 'utf-8'))
    .join('\n')
}

describe('UD build against fixture', () => {
  beforeAll(async () => {
    process.env.CEDAR_CWD = fixtureDir
    const { buildCedarApp } = await import('../buildApp.js')
    await buildCedarApp({ ud: true, verbose: false })
    // A full UD build takes a couple of seconds locally, but Windows CI
    // runners are slow enough, especially with other test files building in
    // parallel, that 30s wasn't enough headroom
  }, 90_000)

  it('produces api/dist/ud/index.js', () => {
    const outFile = join(fixtureDir, 'api', 'dist', 'ud', 'index.js')
    expect(existsSync(outFile)).toBe(true)
    const content = readFileSync(outFile, 'utf-8')
    expect(content.length).toBeGreaterThan(0)
  })

  it('produces api/dist/ud/package.json', () => {
    const pkg = join(fixtureDir, 'api', 'dist', 'ud', 'package.json')
    expect(existsSync(pkg)).toBe(true)
    expect(JSON.parse(readFileSync(pkg, 'utf-8'))).toEqual({ type: 'module' })
  })

  it('produces handler chunks in api/dist/ud/chunks/', () => {
    const chunksDir = join(fixtureDir, 'api', 'dist', 'ud', 'chunks')
    expect(existsSync(chunksDir)).toBe(true)
    const entries = readdirSync(chunksDir)
    expect(entries.length).toBeGreaterThan(0)
    expect(entries.every((f) => f.endsWith('.js') || f.endsWith('.mjs'))).toBe(
      true,
    )
  })

  it('does not wrap api functions in OpenTelemetry spans', () => {
    const output = readApiOutput()

    expect(output).toContain('hello from legacy handler')
    expect(output).not.toContain('redwoodjs:api:')
  })

  it('produces web/dist/index.html', () => {
    const htmlFile = join(fixtureDir, 'web', 'dist', 'index.html')
    expect(existsSync(htmlFile)).toBe(true)
    const content = readFileSync(htmlFile, 'utf-8')
    expect(content).toContain('id="cedar-app"')
  })
})

describe('UD build with OpenTelemetry enabled', () => {
  beforeAll(async () => {
    otel.enabled = true
    process.env.CEDAR_CWD = fixtureDir
    const { buildCedarApp } = await import('../buildApp.js')
    await buildCedarApp({ ud: true, verbose: false, workspace: ['api'] })
  }, 90_000)

  it('wraps api functions in OpenTelemetry spans', () => {
    expect(readApiOutput()).toContain('redwoodjs:api:functions:handler')
  })
})

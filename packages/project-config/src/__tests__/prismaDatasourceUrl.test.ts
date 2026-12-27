import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterAll, expect, test } from 'vitest'

import { getPrismaDatasourceUrlEnvVar } from '../prismaDatasourceUrl.js'

const root = path.resolve(__dirname, '../../../..')
const templates = 'packages/create-cedar-app'
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cedar-datasource-'))
const helpers = "import { defineConfig, env } from 'prisma/config'"

afterAll(() => {
  fs.rmSync(directory, { recursive: true, force: true })
})

function readConfig(source: string) {
  const file = path.join(directory, 'prisma.config.ts')
  fs.writeFileSync(file, source)
  return getPrismaDatasourceUrlEnvVar(file)
}

test.each([
  [`${templates}/templates/ts`, 'DATABASE_URL'],
  [`${templates}/templates/js`, 'DATABASE_URL'],
  [`${templates}/database-overlays/neon-postgres`, 'DIRECT_DATABASE_URL'],
  ['__fixtures__/test-project', 'DATABASE_URL'],
  ['__fixtures__/test-project-pnpm', 'DATABASE_URL'],
  ['__fixtures__/test-project-live', 'DIRECT_DATABASE_URL'],
  ['local-testing-project', 'DATABASE_URL'],
  ['local-testing-project-live', 'DIRECT_DATABASE_URL'],
])('reads the datasource from %s', (project, name) => {
  const file = path.join(root, project, 'api/prisma.config.cjs')
  expect(getPrismaDatasourceUrlEnvVar(file)).toBe(name)
})

test('reads the exported datasource, ignoring comments and other URLs', () => {
  expect(
    readConfig(`${helpers}
    const config = defineConfig({
      tables: { external: ['audit'] },
      other: { url: env('OTHER_URL') },
      datasource: {
        // url: env('DATABASE_URL'),
        'url': process.env.MY_DATABASE_URL, // Direct connection
      },
    })
    export default config`),
  ).toBe('MY_DATABASE_URL')
})

test.each(['CUSTOM_DB', 'PG_DSN', 'CONNECTION_STRING', 'PRISMA_DATABASE_URL'])(
  'reads a custom datasource variable %s',
  (name) => {
    expect(
      readConfig(`${helpers}
      export default defineConfig({ datasource: { url: env('${name}') } })`),
    ).toBe(name)
  },
)

test.each([
  "url: 'file:dev.db'",
  "url: env('')",
  "url: env('NODE_OPTIONS')",
  "url: env('CEDAR_APP_DATABASE_URL')",
  "url: env('BAD-KEY_URL')",
  "url: env('DIRECT_URL') || process.env.DATABASE_URL",
  "url: process.env.DIRECT_URL ?? 'file:dev.db'",
  'url: process.env[key]',
  "url: env('DIRECT_URL'), ...overrides",
  "url: env('DIRECT_URL'), 'url': process.env.DATABASE_URL",
  "url: env('DIRECT_URL'), [key]: 'other'",
  "url: env('DIRECT_URL'), other: patch(process.env)",
  "// url: env('DIRECT_URL')",
])('refuses an unknown or ambiguous datasource with %s', (fields) => {
  expect(
    readConfig(`${helpers}
    export default defineConfig({ datasource: { ${fields}
    } })`),
  ).toBeUndefined()
})

test.each([
  "import './override.js'",
  "import { env } from './custom.js'",
  "import { defineConfig as env } from 'prisma/config'",
  "const { defineConfig: env } = require('prisma/config')",
  'const env = () => process.env.DATABASE_URL',
  `${helpers}; process.env.DIRECT_URL = process.env.DATABASE_URL`,
  `${helpers}; if (prod) { process.env.DIRECT_URL = process.env.DATABASE_URL }`,
  `${helpers}; function startPglite() {}; startPglite()`,
])('refuses untrusted helpers and side effects in %s', (preamble) => {
  expect(
    readConfig(`${preamble}
    export default { datasource: { url: env('DIRECT_URL') } }`),
  ).toBeUndefined()
})

test.each([
  'if (prod) config.datasource.url = process.env.DATABASE_URL',
  'Object.assign(config.datasource, overrides)',
  'await startPglite(config.datasource?.url)',
])('refuses an intervening statement: %s', (statement) => {
  expect(
    readConfig(`${helpers}
    const config = defineConfig({ datasource: { url: env('DIRECT_URL') } })
    ${statement}
    export default config`),
  ).toBeUndefined()
})

test('refuses an executable PGlite config', () => {
  const file = path.join(
    root,
    templates,
    'database-overlays/pglite/api/prisma.config.mts',
  )
  expect(fs.existsSync(file)).toBe(true)
  expect(getPrismaDatasourceUrlEnvVar(file)).toBeUndefined()
})

test('refuses a missing or malformed config', () => {
  expect(
    getPrismaDatasourceUrlEnvVar(path.join(directory, 'missing')),
  ).toBeUndefined()
  expect(readConfig('export default {')).toBeUndefined()
})

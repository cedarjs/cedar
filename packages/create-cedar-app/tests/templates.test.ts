import fs from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import os from 'node:os'
import path from 'node:path'

import klawSync from 'klaw-sync'
import { test, expect } from 'vitest'

import { copyDatabaseOverlay } from '../src/database-overlay.ts'

const TEMPLATES_DIR = path.join(import.meta.dirname, '../templates')
const TS_TEMPLATE_DIR = path.join(TEMPLATES_DIR, 'ts')
const JS_TEMPLATE_DIR = path.join(TEMPLATES_DIR, 'js')
const DATABASE_OVERLAYS_DIR = path.join(
  import.meta.dirname,
  '../database-overlays',
)

// A database overlay's api/package.json replaces the one from the template, so
// it has to list everything the template does, except for the SQLite packages
test.each(fs.globSync('*/api/package.json', { cwd: DATABASE_OVERLAYS_DIR }))(
  'database-overlays/%s has the api dependencies of the templates',
  (overlayPkgPath) => {
    const overlayPkg = readJson(
      path.join(DATABASE_OVERLAYS_DIR, overlayPkgPath),
    )

    for (const templateDir of [TS_TEMPLATE_DIR, JS_TEMPLATE_DIR]) {
      const templatePkg = readJson(
        path.join(templateDir, 'api', 'package.json'),
      )
      const {
        'better-sqlite3': _betterSqlite3,
        '@prisma/adapter-better-sqlite3': _adapterBetterSqlite3,
        ...dependencies
      } = templatePkg.dependencies

      expect(overlayPkg.dependencies).toMatchObject(dependencies)
      expect(overlayPkg.devDependencies).toEqual(templatePkg.devDependencies)
    }
  },
)

// The files are renamed to .js in JavaScript apps
test.each(fs.globSync('**/*.ts', { cwd: DATABASE_OVERLAYS_DIR }))(
  'database-overlays/%s only contains JavaScript syntax',
  (file) => {
    const code = fs.readFileSync(
      path.join(DATABASE_OVERLAYS_DIR, file),
      'utf-8',
    )

    expect(stripTypeScriptTypes(code)).toEqual(code)
  },
)

test.each(
  fs.readdirSync(DATABASE_OVERLAYS_DIR).flatMap((database) => [
    { database, language: 'ts' },
    { database, language: 'js' },
  ]),
)(
  '$language apps with $database only have the db file for that database',
  async ({ database, language }) => {
    const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cedar-overlay-'))
    const overlayDir = path.join(DATABASE_OVERLAYS_DIR, database)

    try {
      fs.cpSync(path.join(TEMPLATES_DIR, language, 'api'), `${appDir}/api`, {
        recursive: true,
      })
      await copyDatabaseOverlay(overlayDir, appDir, {
        typescript: language === 'ts',
      })

      const dbFiles = fs.globSync('api/src/lib/db.*', { cwd: appDir })

      expect(dbFiles).toEqual([path.join('api/src/lib', `db.${language}`)])
      expect(fs.readFileSync(path.join(appDir, dbFiles[0]), 'utf-8')).toEqual(
        fs.readFileSync(path.join(overlayDir, 'api/src/lib/db.ts'), 'utf-8'),
      )
    } finally {
      fs.rmSync(appDir, { recursive: true, force: true })
    }
  },
)

test('files should not have changed unintentionally in TS template', () => {
  expect(getDirectoryStructure(TS_TEMPLATE_DIR)).toMatchInlineSnapshot(`
    [
      "/.editorconfig",
      "/.env",
      "/.env.defaults",
      "/.env.example",
      "/.vscode",
      "/.vscode/extensions.json",
      "/.vscode/launch.json",
      "/.vscode/settings.json",
      "/.vscode/tasks.json",
      "/README.md",
      "/api",
      "/api/db",
      "/api/db/schema.prisma",
      "/api/package.json",
      "/api/prisma.config.cjs",
      "/api/src",
      "/api/src/directives",
      "/api/src/directives/requireAuth",
      "/api/src/directives/requireAuth/requireAuth.test.ts",
      "/api/src/directives/requireAuth/requireAuth.ts",
      "/api/src/directives/skipAuth",
      "/api/src/directives/skipAuth/skipAuth.test.ts",
      "/api/src/directives/skipAuth/skipAuth.ts",
      "/api/src/functions",
      "/api/src/functions/graphql.ts",
      "/api/src/graphql",
      "/api/src/graphql/.keep",
      "/api/src/lib",
      "/api/src/lib/auth.ts",
      "/api/src/lib/db.ts",
      "/api/src/lib/logger.ts",
      "/api/src/services",
      "/api/src/services/.keep",
      "/api/tsconfig.json",
      "/api/vitest.config.ts",
      "/cedar.toml",
      "/eslint.config.js",
      "/gitignore.template",
      "/graphql.config.cjs",
      "/package.json",
      "/prettier.config.cjs",
      "/scripts",
      "/scripts/.keep",
      "/scripts/seed.ts",
      "/scripts/tsconfig.json",
      "/vitest.config.ts",
      "/web",
      "/web/index.html",
      "/web/package.json",
      "/web/public",
      "/web/public/README.md",
      "/web/public/favicon.png",
      "/web/public/robots.txt",
      "/web/src",
      "/web/src/App.tsx",
      "/web/src/Routes.tsx",
      "/web/src/components",
      "/web/src/components/.keep",
      "/web/src/entry.client.tsx",
      "/web/src/index.css",
      "/web/src/layouts",
      "/web/src/layouts/.keep",
      "/web/src/pages",
      "/web/src/pages/FatalErrorPage",
      "/web/src/pages/FatalErrorPage/FatalErrorPage.tsx",
      "/web/src/pages/NotFoundPage",
      "/web/src/pages/NotFoundPage/NotFoundPage.tsx",
      "/web/tsconfig.json",
      "/web/vite.config.ts",
      "/web/vitest.setup.ts",
    ]
  `)
})

test('files should not have changed unintentionally in JS template', () => {
  expect(getDirectoryStructure(JS_TEMPLATE_DIR)).toMatchInlineSnapshot(`
    [
      "/.editorconfig",
      "/.env",
      "/.env.defaults",
      "/.env.example",
      "/.vscode",
      "/.vscode/extensions.json",
      "/.vscode/launch.json",
      "/.vscode/settings.json",
      "/.vscode/tasks.json",
      "/README.md",
      "/api",
      "/api/db",
      "/api/db/schema.prisma",
      "/api/jsconfig.json",
      "/api/package.json",
      "/api/prisma.config.cjs",
      "/api/src",
      "/api/src/directives",
      "/api/src/directives/requireAuth",
      "/api/src/directives/requireAuth/requireAuth.js",
      "/api/src/directives/requireAuth/requireAuth.test.js",
      "/api/src/directives/skipAuth",
      "/api/src/directives/skipAuth/skipAuth.js",
      "/api/src/directives/skipAuth/skipAuth.test.js",
      "/api/src/functions",
      "/api/src/functions/graphql.js",
      "/api/src/graphql",
      "/api/src/graphql/.keep",
      "/api/src/lib",
      "/api/src/lib/auth.js",
      "/api/src/lib/db.js",
      "/api/src/lib/logger.js",
      "/api/src/services",
      "/api/src/services/.keep",
      "/api/vitest.config.js",
      "/cedar.toml",
      "/eslint.config.js",
      "/gitignore.template",
      "/graphql.config.cjs",
      "/package.json",
      "/prettier.config.cjs",
      "/scripts",
      "/scripts/.keep",
      "/scripts/jsconfig.json",
      "/scripts/seed.js",
      "/vitest.config.mjs",
      "/web",
      "/web/index.html",
      "/web/jsconfig.json",
      "/web/package.json",
      "/web/public",
      "/web/public/README.md",
      "/web/public/favicon.png",
      "/web/public/robots.txt",
      "/web/src",
      "/web/src/App.jsx",
      "/web/src/Routes.jsx",
      "/web/src/components",
      "/web/src/components/.keep",
      "/web/src/entry.client.jsx",
      "/web/src/index.css",
      "/web/src/layouts",
      "/web/src/layouts/.keep",
      "/web/src/pages",
      "/web/src/pages/FatalErrorPage",
      "/web/src/pages/FatalErrorPage/FatalErrorPage.jsx",
      "/web/src/pages/NotFoundPage",
      "/web/src/pages/NotFoundPage/NotFoundPage.jsx",
      "/web/vite.config.js",
      "/web/vitest.setup.js",
    ]
  `)
})

/**
 * Used to get the directory structure of the create-cedar-app templates for
 * snapshot testing.
 *
 * Between CI and our branch strategy, this function has to handle some edge
 * cases:
 *
 * - the yarn lint edge case
 *
 *   We run `yarn lint` before `yarn test` in CI.
 *   Running `yarn lint` leads to a call to `getPaths` from `@cedarjs/internal`
 *   which creates the `.cedar` directory.
 *   That directory and its contents aren't part of the template,
 *   but will be picked up by this test and lead to a false negative without
 *   this.
 *
 * - the yarn.lock edge case
 *
 *   When we release, we add lock files to the templates to speed up yarn
 *   install.
 *   We remove these lock files after releasing.
 *   But before we release, we run all our unit tests, so these test sees an
 *   extra file and fails.
 *   While this introduces a blind spot (if a lock file gets added, it won't be
 *   caught), that's the tradeoff we're making.
 */
function getDirectoryStructure(dir: string) {
  const fileStructure = klawSync(dir)

  const filePathsToIgnore = ['.cedar', 'yarn.lock']

  return fileStructure
    .filter(
      (file) =>
        !filePathsToIgnore.some((filePathToIgnore) =>
          file.path.includes(filePathToIgnore),
        ),
    )
    .map((file) =>
      file.path.replace(dir, '').split(path.sep).join(path.posix.sep),
    )
    .sort()
}

function readJson(filePath: string) {
  return JSON.parse(fs.readFileSync(filePath, 'utf-8'))
}

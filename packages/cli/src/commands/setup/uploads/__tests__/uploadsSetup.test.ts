import { dedent } from 'ts-dedent'
import { describe, expect, it } from 'vitest'

import { transformGitignore, UPLOADS_GITIGNORE_ENTRY } from '../gitignore.js'
import { addUploadModel, hasModel, UPLOAD_MODEL } from '../schemaPrisma.js'
import {
  addUploadsPlugin,
  detectServerAuth,
  hasBinding,
  hasUploadsPlugin,
  importedBindings,
  uploadsServerRegistration,
} from '../serverFile.js'
import { toTargetChoices } from '../uploads.js'

const SCHEMA = `datasource db {
  provider = "sqlite"
}

model User {
  id String @id
}
`

describe('addUploadModel', () => {
  it('appends the Upload model once', () => {
    const once = addUploadModel(SCHEMA)

    expect(once).toBe(`${SCHEMA.trimEnd()}\n\n${UPLOAD_MODEL}\n`)
    expect(hasModel(once, 'Upload')).toBe(true)
    expect(addUploadModel(once)).toBe(once)
  })

  it('leaves an existing Upload model alone', () => {
    const custom = `${SCHEMA}\nmodel Upload {\n  id String @id\n}\n`

    expect(addUploadModel(custom)).toBe(custom)
  })
})

const SERVER = `import { createServer } from '@cedarjs/api-server'

import { logger } from 'src/lib/logger'

async function main() {
  const server = await createServer({
    logger,
  })

  await server.start()
}

main()
`

describe('transformGitignore', () => {
  const GITIGNORE = dedent`
    .DS_Store
    .env*
    dev.db*
    dist
    node_modules\n
  `

  it('inserts the entry after dev.db* when present', () => {
    const result = transformGitignore(GITIGNORE)

    expect(result).toBe(dedent`
      .DS_Store
      .env*
      dev.db*
      ${UPLOADS_GITIGNORE_ENTRY}
      dist
      node_modules\n
    `)
  })

  it('appends at the end when dev.db* is absent', () => {
    const result = transformGitignore('dist\nnode_modules')

    expect(result).toBe(`dist\nnode_modules\n${UPLOADS_GITIGNORE_ENTRY}\n`)
  })

  it('writes just the entry for an empty .gitignore', () => {
    expect(transformGitignore('')).toBe(`${UPLOADS_GITIGNORE_ENTRY}\n`)
  })

  it('leaves .gitignore alone when the entry is already there', () => {
    const withEntry = `${GITIGNORE}${UPLOADS_GITIGNORE_ENTRY}\n`

    expect(transformGitignore(withEntry)).toBe(withEntry)
  })

  it('adds the entry when only a longer path is present', () => {
    const withLongerPath = `dev.db*\napi/.uploads-local\n`

    const result = transformGitignore(withLongerPath)

    expect(result).toBe(
      `dev.db*\n${UPLOADS_GITIGNORE_ENTRY}\napi/.uploads-local\n`,
    )
  })

  it('adds the entry when it only appears in a comment', () => {
    const withComment = `dev.db*\n# api/.uploads\n`

    const result = transformGitignore(withComment)

    expect(result).toBe(`dev.db*\n${UPLOADS_GITIGNORE_ENTRY}\n# api/.uploads\n`)
  })

  it('adds the entry when it only appears with leading whitespace', () => {
    const indented = `dev.db*\n  api/.uploads\n`

    const result = transformGitignore(indented)

    expect(result).toBe(`dev.db*\n${UPLOADS_GITIGNORE_ENTRY}\n  api/.uploads\n`)
  })
})

/** Everything in a server file before its `main()` function */
function importSection(source: string) {
  return source.slice(0, source.indexOf('async function main'))
}

describe('detectServerAuth', () => {
  it("recognizes dbAuth's decoder factory", () => {
    expect(
      detectServerAuth(
        "import { createAuthDecoder } from '@cedarjs/auth-dbauth-api'\n",
      ),
    ).toEqual({
      decoderPackage: '@cedarjs/auth-dbauth-api',
      usesFactory: true,
      usesSessions: false,
    })
  })

  it('recognizes that the decoder uses dbAuth sessions', () => {
    expect(
      detectServerAuth(
        "import { createAuthDecoder } from '@cedarjs/auth-dbauth-api'\n" +
          'const authDecoder = createAuthDecoder(cookieName, { sessions })\n',
      ),
    ).toEqual({
      decoderPackage: '@cedarjs/auth-dbauth-api',
      usesFactory: true,
      usesSessions: true,
    })
  })

  it('recognizes a ready-made decoder', () => {
    expect(
      detectServerAuth(
        "import { authDecoder } from '@cedarjs/auth-supabase-api'\n",
      ),
    ).toEqual({
      decoderPackage: '@cedarjs/auth-supabase-api',
      usesFactory: false,
      usesSessions: false,
    })
  })

  it('returns null without an auth decoder', () => {
    expect(detectServerAuth("import { db } from 'src/lib/db'\n")).toBeNull()
  })
})

describe('addUploadsPlugin', () => {
  it('adds the imports and registers the plugin before the server starts', () => {
    const result = addUploadsPlugin(SERVER)

    expect(result).toBe(`import { createServer } from '@cedarjs/api-server'
import { cedarUploadsPlugin } from '@cedarjs/uploads'

import { db } from 'src/lib/db'
import { logger } from 'src/lib/logger'
import { targets } from 'src/lib/uploads'

async function main() {
  const server = await createServer({
    logger,
  })

${uploadsServerRegistration(SERVER, null)}
  await server.start()
}

main()
`)
    expect(hasUploadsPlugin(result)).toBe(true)
    expect(addUploadsPlugin(result)).toBe(result)
  })

  it('wires the authenticator for a dbAuth app', () => {
    const result = addUploadsPlugin(SERVER, {
      auth: {
        decoderPackage: '@cedarjs/auth-dbauth-api',
        usesFactory: true,
        usesSessions: false,
      },
    })

    expect(result).toContain(
      "import { createAuthDecoder } from '@cedarjs/auth-dbauth-api'",
    )
    expect(result).toContain(
      "import { cedarUploadsPlugin, createUploadAuthenticator } from '@cedarjs/uploads'",
    )
    expect(result).toContain(
      "import { cookieName, getCurrentUser } from 'src/lib/auth'",
    )
    expect(result).toContain(
      'const authDecoder = createAuthDecoder(cookieName)',
    )
    expect(result).toContain(
      'authenticate: createUploadAuthenticator({ authDecoder, getCurrentUser }),',
    )
  })

  it('passes the sessions of a dbAuth app to the auth decoder', () => {
    const result = addUploadsPlugin(SERVER, {
      auth: {
        decoderPackage: '@cedarjs/auth-dbauth-api',
        usesFactory: true,
        usesSessions: true,
      },
    })

    expect(result).toContain(
      "import { cookieName, getCurrentUser, sessions } from 'src/lib/auth'",
    )
    expect(result).toContain(
      'const authDecoder = createAuthDecoder(cookieName, { sessions })',
    )
  })

  it('sorts the dbAuth imports into their groups', () => {
    const result = addUploadsPlugin(SERVER, {
      auth: {
        decoderPackage: '@cedarjs/auth-dbauth-api',
        usesFactory: true,
        usesSessions: false,
      },
    })

    expect(importSection(result))
      .toBe(`import { createServer } from '@cedarjs/api-server'
import { createAuthDecoder } from '@cedarjs/auth-dbauth-api'
import { cedarUploadsPlugin, createUploadAuthenticator } from '@cedarjs/uploads'

import { cookieName, getCurrentUser } from 'src/lib/auth'
import { db } from 'src/lib/db'
import { logger } from 'src/lib/logger'
import { targets } from 'src/lib/uploads'

`)
  })

  it('starts a src/ group in a server file with only package imports', () => {
    const packagesOnly = `import { createServer } from '@cedarjs/api-server'

async function main() {
  const server = await createServer()

  await server.start()
}
`

    expect(addUploadsPlugin(packagesOnly))
      .toBe(`import { createServer } from '@cedarjs/api-server'
import { cedarUploadsPlugin } from '@cedarjs/uploads'

import { db } from 'src/lib/db'
import { targets } from 'src/lib/uploads'

async function main() {
  const server = await createServer()

${uploadsServerRegistration(packagesOnly, null)}
  await server.start()
}
`)
  })

  it('places imports among builtins, packages, and multi-line imports', () => {
    const mixed = `import path from 'node:path'

import fastifyStatic from '@fastify/static'
import { z } from 'zod'

import {
  createServer,
  type Server,
} from '@cedarjs/api-server'
import { mailer } from '@cedarjs/mailer'

import { logger } from 'src/lib/logger'
import { tracer } from 'src/lib/tracer'

import { helper } from './helper'

async function main() {
  const server: Server = await createServer({ logger })

  await server.start()
}
`

    expect(importSection(addUploadsPlugin(mixed)))
      .toBe(`import path from 'node:path'

import fastifyStatic from '@fastify/static'
import { z } from 'zod'

import {
  createServer,
  type Server,
} from '@cedarjs/api-server'
import { mailer } from '@cedarjs/mailer'
import { cedarUploadsPlugin } from '@cedarjs/uploads'

import { db } from 'src/lib/db'
import { logger } from 'src/lib/logger'
import { tracer } from 'src/lib/tracer'
import { targets } from 'src/lib/uploads'

import { helper } from './helper'

`)
  })

  it('adds a package group when a server file imports only src/ modules', () => {
    const srcOnly = `import { db } from 'src/lib/db'
import { server } from 'src/lib/server'

async function main() {
  await server.start()
}
`

    expect(importSection(addUploadsPlugin(srcOnly)))
      .toBe(`import { cedarUploadsPlugin } from '@cedarjs/uploads'

import { db } from 'src/lib/db'
import { server } from 'src/lib/server'
import { targets } from 'src/lib/uploads'

`)
  })

  it('wires the authenticator for a provider that exports authDecoder', () => {
    const result = addUploadsPlugin(SERVER, {
      auth: {
        decoderPackage: '@cedarjs/auth-clerk-api',
        usesFactory: false,
        usesSessions: false,
      },
    })

    expect(result).toContain(
      "import { authDecoder } from '@cedarjs/auth-clerk-api'",
    )
    expect(result).toContain("import { getCurrentUser } from 'src/lib/auth'")
    expect(result).not.toContain('createAuthDecoder')
    expect(result).toContain(
      'authenticate: createUploadAuthenticator({ authDecoder, getCurrentUser }),',
    )
  })

  it('keeps bindings a custom server file already has', () => {
    const custom = `import { createServer } from '@cedarjs/api-server'
import { createAuthDecoder } from '@cedarjs/auth-dbauth-api'

import { cookieName, getCurrentUser } from 'src/lib/auth'
import { db } from 'src/lib/db'
import { logger } from 'src/lib/logger'

const authDecoder = createAuthDecoder(cookieName)

async function main() {
  const server = await createServer({ logger })

  await server.start()
}

main()
`

    const result = addUploadsPlugin(custom, {
      auth: {
        decoderPackage: '@cedarjs/auth-dbauth-api',
        usesFactory: true,
        usesSessions: false,
      },
    })

    expect(result).toBe(`import { createServer } from '@cedarjs/api-server'
import { createAuthDecoder } from '@cedarjs/auth-dbauth-api'
import { cedarUploadsPlugin, createUploadAuthenticator } from '@cedarjs/uploads'

import { cookieName, getCurrentUser } from 'src/lib/auth'
import { db } from 'src/lib/db'
import { logger } from 'src/lib/logger'
import { targets } from 'src/lib/uploads'

const authDecoder = createAuthDecoder(cookieName)

async function main() {
  const server = await createServer({ logger })

${uploadsServerRegistration(custom, {
  decoderPackage: '@cedarjs/auth-dbauth-api',
  usesFactory: true,
  usesSessions: false,
})}
  await server.start()
}

main()
`)
    expect(result).not.toContain(
      'const authDecoder = createAuthDecoder(cookieName)\n\n  await',
    )
    expect(result).toContain(
      "import { cedarUploadsPlugin, createUploadAuthenticator } from '@cedarjs/uploads'",
    )
    expect(result).toContain("import { targets } from 'src/lib/uploads'")
    expect(result).toContain(
      'authenticate: createUploadAuthenticator({ authDecoder, getCurrentUser }),',
    )
  })

  it('detects runtime bindings only', () => {
    expect(hasBinding("import { db } from 'src/lib/db'", 'db')).toBe(true)
    expect(hasBinding("import db from 'src/lib/db'", 'db')).toBe(true)
    expect(hasBinding("import * as db from 'src/lib/db'", 'db')).toBe(true)
    expect(hasBinding('const authDecoder = make()', 'authDecoder')).toBe(true)
    expect(hasBinding('export const db = make()', 'db')).toBe(true)

    // Type-only imports and aliases bind something else (or nothing)
    expect(hasBinding("import type { db } from 'x'", 'db')).toBe(false)
    expect(hasBinding("import { type db } from 'x'", 'db')).toBe(false)
    expect(
      hasBinding("import { authDecoder as decoder } from 'x'", 'authDecoder'),
    ).toBe(false)
    expect(
      hasBinding("import { authDecoder as decoder } from 'x'", 'decoder'),
    ).toBe(true)
    expect(hasBinding("import { dbx } from 'src/lib/db'", 'db')).toBe(false)
    expect(hasBinding('server.register(db)', 'db')).toBe(false)
    expect(hasBinding('  const db = 1', 'db')).toBe(false)

    expect([
      ...importedBindings(
        "import a, { b, c as d, type e } from 'x'\nimport type { f } from 'y'\nimport * as g from 'z'",
      ),
    ]).toEqual(['a', 'b', 'd', 'g'])
  })

  it('treats only a registration call as an existing plugin', () => {
    expect(
      hasUploadsPlugin('await server.register(cedarUploadsPlugin, {'),
    ).toBe(true)
    expect(hasUploadsPlugin('void server.register(cedarUploadsPlugin, {')).toBe(
      true,
    )
    expect(
      hasUploadsPlugin('const reg = server.register(cedarUploadsPlugin, {'),
    ).toBe(true)
    expect(hasUploadsPlugin('  app.register(cedarUploadsPlugin, {')).toBe(true)
    expect(hasUploadsPlugin('// TODO: add cedarUploadsPlugin')).toBe(false)
    expect(
      hasUploadsPlugin('  // await server.register(cedarUploadsPlugin, {})'),
    ).toBe(false)
    expect(
      hasUploadsPlugin(
        "const note = 'call server.register(cedarUploadsPlugin, ...)'",
      ),
    ).toBe(false)
    expect(
      hasUploadsPlugin("import { cedarUploadsPlugin } from '@cedarjs/uploads'"),
    ).toBe(false)
  })

  it('narrows and deduplicates target choices', () => {
    expect(toTargetChoices(['fs', 'fs', 'db', 'bogus'])).toEqual(['fs', 'db'])
    expect(toTargetChoices([])).toEqual([])
  })

  it('throws when there is no server.start() to anchor on', () => {
    expect(() => addUploadsPlugin('const nope = 1\n')).toThrow(
      'CEDAR_UPLOADS_ERR_NO_START',
    )
  })
})

import { describe, expect, it } from 'vitest'

import { createAuthImportTransformPlugin } from '../vite-plugin-create-auth-import-transform.js'

const MOCK_IMPORT =
  "import { createAuthentication as createAuth } from '@cedarjs/testing/auth'"

const { transform } = createAuthImportTransformPlugin() as {
  transform: (code: string, id: string) => string
}

describe('createAuthImportTransformPlugin', () => {
  it.each(['auth.ts', 'auth.tsx', 'auth.js', 'auth.jsx'])(
    'replaces the createAuth import in web/src/%s',
    (fileName) => {
      const code = `import { createDbAuthClient, createAuth } from '@cedarjs/auth-dbauth-web'

export const { AuthProvider, useAuth } = createAuth(createDbAuthClient())
`

      expect(transform(code, `/app/web/src/${fileName}`)).toBe(
        `${MOCK_IMPORT}
import { createDbAuthClient,  } from '@cedarjs/auth-dbauth-web'

export const { AuthProvider, useAuth } = createAuth(createDbAuthClient())
`,
      )
    },
  )

  it('mocks createAuthentication in a custom auth file', () => {
    const code = `import { createAuthentication } from '@cedarjs/auth'

function createAuth() {
  return createAuthentication(createAuthImplementation(client))
}

export const { AuthProvider, useAuth } = createAuth()
`

    expect(transform(code, '/app/web/src/auth.ts')).toBe(
      code.replace("'@cedarjs/auth'", "'@cedarjs/testing/auth'"),
    )
  })

  it('does not change other files', () => {
    const code = "import { createAuthentication } from '@cedarjs/auth'"

    expect(transform(code, '/app/web/src/lib/auth.ts')).toBe(code)
    expect(transform(code, '/app/web/src/authentication.ts')).toBe(code)
  })
})

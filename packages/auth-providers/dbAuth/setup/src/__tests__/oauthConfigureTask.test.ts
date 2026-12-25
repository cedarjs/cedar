import type fs from 'node:fs'
import path from 'node:path'

import { fs as memfs, vol } from 'memfs'
import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('node:fs', async () => ({ ...memfs, default: memfs }))

vi.mock('@cedarjs/cli-helpers/paths', () => {
  return {
    getPaths: () => ({
      base: '/cedar-app',
      api: {
        functions: '/cedar-app/api/src/functions',
        lib: '/cedar-app/api/src/lib',
      },
    }),
  }
})

vi.mock('@cedarjs/cli-helpers/project', () => {
  return {
    isTypeScriptProject: () => true,
    addEnvVarTask: () => {},
  }
})

vi.mock('@cedarjs/cli-helpers/colors', () => {
  return {
    colors: {
      error: (str: string) => str,
      warning: (str: string) => str,
      green: (str: string) => str,
      info: (str: string) => str,
      bold: (str: string) => str,
      underline: (str: string) => str,
    },
  }
})

import { configureOAuthProvidersTask } from '../oauth.setupData'

const authFunctionPath = '/cedar-app/api/src/functions/auth.ts'

// node:fs is mocked above, so read the real template content with the
// actual module -- this is the same pristine content `generateAuthApiFiles`
// would copy to `authFunctionPath` on every setup run, before
// `configureOAuthProvidersTask` prunes it in place.
const realFs = await vi.importActual<typeof fs>('node:fs')
const pristineTemplate = realFs.readFileSync(
  path.resolve(__dirname, '../templates/api/functions/auth.oauth.ts.template'),
  'utf-8',
)

describe('configureOAuthProvidersTask', () => {
  beforeEach(() => {
    vol.reset()
  })

  it('prunes the freshly generated auth function down to the selected providers', () => {
    vol.fromJSON({ [authFunctionPath]: pristineTemplate })

    configureOAuthProvidersTask(['google']).task()

    const content = memfs.readFileSync(authFunctionPath, 'utf-8').toString()
    expect(content).toContain('googleProvider')
    expect(content).not.toContain('githubProvider')
    expect(content).not.toContain('@oauth-provider')
  })

  it('is a no-op when the file has already been pruned', () => {
    vol.fromJSON({ [authFunctionPath]: pristineTemplate })

    configureOAuthProvidersTask(['google']).task()
    const afterFirstRun = memfs
      .readFileSync(authFunctionPath, 'utf-8')
      .toString()

    configureOAuthProvidersTask(['google']).task()
    const afterSecondRun = memfs
      .readFileSync(authFunctionPath, 'utf-8')
      .toString()

    expect(afterSecondRun).toEqual(afterFirstRun)
  })

  it('produces byte-identical output across two separate setup runs, each starting from a fresh template copy', () => {
    // Run 1: `generateAuthApiFiles` writes the pristine template, then the
    // task prunes it in place
    vol.fromJSON({ [authFunctionPath]: pristineTemplate })
    configureOAuthProvidersTask(['google', 'github']).task()
    const run1 = memfs.readFileSync(authFunctionPath, 'utf-8').toString()

    // Run 2: setup re-runs from scratch -- `generateAuthApiFiles` overwrites
    // the file with a fresh, unpruned copy of the same template again
    vol.fromJSON({ [authFunctionPath]: pristineTemplate })
    configureOAuthProvidersTask(['google', 'github']).task()
    const run2 = memfs.readFileSync(authFunctionPath, 'utf-8').toString()

    expect(run2).toEqual(run1)
  })

  describe('when the user keeps their existing auth function', () => {
    function setupExisting(providers: ('google' | 'github')[]) {
      vol.fromJSON({ [authFunctionPath]: pristineTemplate })
      configureOAuthProvidersTask(providers).task()

      return memfs.readFileSync(authFunctionPath, 'utf-8').toString()
    }

    it('says which providers are missing and which are still there', () => {
      const existing = setupExisting(['google'])
      const notes: string[] = []

      configureOAuthProvidersTask(['github'], notes).task()

      expect(memfs.readFileSync(authFunctionPath, 'utf-8').toString()).toEqual(
        existing,
      )
      expect(notes.join('\n')).toMatchInlineSnapshot(`
        "
        Your OAuth providers were not changed, because api/src/functions/auth.ts was not overwritten.
        Users can't log in with these yet: github
        Users can still log in with these: google
        Edit the providers in that file, or run the command again and overwrite it.
        Overwriting it also removes any changes you have made to it."
      `)
    })

    it('does not mention missing providers when there are only extra ones', () => {
      setupExisting(['google', 'github'])
      const notes: string[] = []

      configureOAuthProvidersTask(['google'], notes).task()

      expect(notes).toContain('Users can still log in with these: github')
      expect(notes.join('\n')).not.toContain("can't log in")
    })

    it('says so when the file has no OAuth support at all', () => {
      vol.fromJSON({ [authFunctionPath]: 'export const handler = () => {}' })
      const notes: string[] = []

      configureOAuthProvidersTask(['google', 'github'], notes).task()

      expect(notes).toContain(
        "Users can't log in with these yet: google, github",
      )
      expect(notes.join('\n')).not.toContain('can still log in')
    })

    it('finds providers that have been edited by hand', () => {
      vol.fromJSON({
        [authFunctionPath]: [
          'const providers = {',
          '  google: createOidcStrategy(GOOGLE_PRESET, credentials),',
          '  // github: githubProvider({}),',
          '}',
        ].join('\n'),
      })
      const notes: string[] = []

      configureOAuthProvidersTask(['github'], notes).task()

      expect(notes).toContain("Users can't log in with these yet: github")
      expect(notes).toContain('Users can still log in with these: google')
    })

    it('finds providers that are all on one line', () => {
      vol.fromJSON({
        [authFunctionPath]: 'const p = { google: a(), github: b() }',
      })
      const notes: string[] = []

      configureOAuthProvidersTask(['google', 'github'], notes).task()

      expect(notes).toEqual([])
    })

    it('says nothing when the file already has the selected providers', () => {
      setupExisting(['google', 'github'])
      const notes: string[] = []

      configureOAuthProvidersTask(['github', 'google'], notes).task()

      expect(notes).toEqual([])
    })
  })

  it('adds no notes when the auth function was just generated', () => {
    vol.fromJSON({ [authFunctionPath]: pristineTemplate })
    const notes: string[] = []

    configureOAuthProvidersTask(['github'], notes).task()

    expect(notes).toEqual([])
  })

  it('does nothing if the auth function has not been generated yet', () => {
    expect(() => configureOAuthProvidersTask(['google']).task()).not.toThrow()
    expect(memfs.existsSync(authFunctionPath)).toBe(false)
  })
})

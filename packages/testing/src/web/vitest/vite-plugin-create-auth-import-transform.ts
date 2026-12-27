import type { PluginOption } from 'vite'

export function createAuthImportTransformPlugin(): PluginOption {
  return {
    name: 'create-auth-import-transform',
    enforce: 'pre',
    transform(code: string, id: string) {
      if (/\/web\/src\/auth\.[jt]sx?$/.test(id)) {
        // Remove any existing import of `createAuth` without affecting anything
        // else.
        // This regex defines 4 capture groups, where the second is `createAuth`
        // and the third is an (optional) comma for subsequent named imports —
        // we want to remove those two.
        const codeWithoutCreateAuth = code.replace(
          /(^\s*import\s*{[^}]*?)(\bcreateAuth\b)(,?)([^}]*})/m,
          '$1$4',
        )

        if (codeWithoutCreateAuth !== code) {
          // Add import to mocked `createAuth` at the top of the file.
          code =
            "import { createAuthentication as createAuth } from '@cedarjs/testing/auth'\n" +
            codeWithoutCreateAuth
        }

        // `cedar setup auth custom` generates a file with its own `createAuth`
        // function, which calls `createAuthentication` from `@cedarjs/auth`.
        // `@cedarjs/testing/auth` has everything that `@cedarjs/auth` has, but
        // with a mocked `createAuthentication`.
        code = code.replace(
          /(\bfrom\s*['"])@cedarjs\/auth(['"])/g,
          '$1@cedarjs/testing/auth$2',
        )
      }
      return code
    },
  }
}

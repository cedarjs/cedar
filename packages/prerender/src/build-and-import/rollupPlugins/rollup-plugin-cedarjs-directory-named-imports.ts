import fs from 'node:fs'
import path from 'node:path'

import type { Plugin } from 'rollup'

import { resolveDirectoryModule } from '@cedarjs/project-config'

export function cedarjsDirectoryNamedImportPlugin(): Plugin {
  return {
    name: 'cedarjs-directory-named-import',

    resolveId(id: string, importer?: string) {
      // Skip if no importer (entry point) or if in node_modules
      if (!importer || importer.includes('/node_modules/')) {
        return null
      }

      // We only need this plugin when the module could not be found
      const resolvedPath = path.resolve(path.dirname(importer), id)
      if (fs.existsSync(resolvedPath)) {
        const stats = fs.statSync(resolvedPath)

        if (stats.isFile()) {
          return null
        }
      }

      return resolveDirectoryModule(resolvedPath)
    },
  }
}

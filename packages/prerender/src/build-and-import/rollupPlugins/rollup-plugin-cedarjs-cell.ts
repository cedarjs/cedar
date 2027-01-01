import type { Plugin } from 'rollup'

import { cedarCellTransform } from '@cedarjs/vite'

export function cellTransformPlugin(): Plugin {
  return cedarCellTransform({ prerender: true })
}

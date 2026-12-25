import { describe, expect, it, vi } from 'vitest'

import { applyGraphqlOptionsExtract } from '../../plugins/vite-plugin-cedar-graphql-options-extract.js'
import { applyLazyGraphqlHandler } from '../lazyGraphqlHandler.js'

function transform(code: string) {
  return applyLazyGraphqlHandler(applyGraphqlOptionsExtract(code)?.code ?? code)
}

describe('applyLazyGraphqlHandler', () => {
  it('creates the handler once, the first time it is called', () => {
    const code = transform(
      "import { createGraphQLHandler as create } from '@cedarjs/graphql-server'\n" +
        'export const handler = wrap(create({ services: 1 }))\n',
    )

    const create = vi.fn(() => (name: string) => `hello ${name}`)
    const runnable = code
      ?.replace(/^import.*$/m, '')
      .replaceAll('export const', 'const')
    // Runs the code that the transform returns for the source above
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const handler = new Function(
      'create',
      'wrap',
      `${runnable}; return handler`,
    )(create, (wrapped: unknown) => wrapped)

    expect(create).not.toHaveBeenCalled()
    expect(handler('a')).toBe('hello a')
    expect(handler('b')).toBe('hello b')
    expect(create).toHaveBeenCalledOnce()
    expect(create).toHaveBeenCalledWith({ services: 1 })
  })

  it('leaves code without extracted options alone', () => {
    expect(
      applyLazyGraphqlHandler('export const handler = createHandler(options)'),
    ).toBeNull()
  })
})

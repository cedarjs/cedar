import { describe, expect, it } from 'vitest'

import { applyGraphqlOptionsExtract } from '../../plugins/vite-plugin-cedar-graphql-options-extract.js'
import { applyLazyGraphqlHandler } from '../lazyGraphqlHandler.js'

function transform(code: string) {
  return applyLazyGraphqlHandler(applyGraphqlOptionsExtract(code)?.code ?? code)
}

describe('applyLazyGraphqlHandler', () => {
  it('creates the handler the first time it is called, and keeps it', () => {
    const code = transform(
      "import { createGraphQLHandler } from '@cedarjs/graphql-server'\n" +
        'export const handler = createGraphQLHandler({ services })\n',
    )

    expect(code).toBe(
      "import { createGraphQLHandler } from '@cedarjs/graphql-server'\n" +
        'export const __cedar_graphqlOptions = { services }\n' +
        'export const handler = ((handler) => (...args) => (handler ??= ' +
        'createGraphQLHandler(__cedar_graphqlOptions))(...args))()\n',
    )
  })

  it('handles an aliased import and a wrapped handler', () => {
    const code = transform(
      "import { createGraphQLHandler as create } from '@cedarjs/graphql-server'\n" +
        'export const handler = wrap(create({ services }))\n',
    )

    expect(code).toContain(
      'export const handler = wrap(((handler) => (...args) => (handler ??= ' +
        'create(__cedar_graphqlOptions))(...args))())\n',
    )
  })

  it('leaves code without extracted options alone', () => {
    expect(
      applyLazyGraphqlHandler('export const handler = createHandler(options)'),
    ).toBeNull()
  })
})

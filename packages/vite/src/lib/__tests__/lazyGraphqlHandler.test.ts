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
        'export const handler = ((cachedHandler) => (...handlerArgs) => ' +
        '(cachedHandler ??= createGraphQLHandler(__cedar_graphqlOptions))' +
        '(...handlerArgs))()\n',
    )
  })

  it('handles an aliased import and a wrapped handler', () => {
    const code = transform(
      "import { createGraphQLHandler as create } from '@cedarjs/graphql-server'\n" +
        'export const handler = wrap(create({ services }))\n',
    )

    expect(code).toContain(
      'export const handler = wrap(((cachedHandler) => (...handlerArgs) => ' +
        '(cachedHandler ??= create(__cedar_graphqlOptions))' +
        '(...handlerArgs))())\n',
    )
  })

  it('does not shadow names that the file uses', () => {
    const code = transform(
      "import { createGraphQLHandler as handlerArgs } from '@cedarjs/graphql-server'\n" +
        'const cachedHandler = 1\n' +
        'export const handler = handlerArgs({ services })\n',
    )

    expect(code).toContain(
      'export const handler = ((_cachedHandler) => (..._handlerArgs) => ' +
        '(_cachedHandler ??= handlerArgs(__cedar_graphqlOptions))' +
        '(..._handlerArgs))()\n',
    )
  })

  it('leaves code without extracted options alone', () => {
    expect(
      applyLazyGraphqlHandler('export const handler = createHandler(options)'),
    ).toBeNull()
  })
})

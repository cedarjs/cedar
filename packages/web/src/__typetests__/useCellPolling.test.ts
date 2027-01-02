import { parse } from 'graphql'
import { expect, test } from 'tstyche'

import type { TypedDocumentNode } from '@cedarjs/web'
import { useCellPolling } from '@cedarjs/web'

test('useCellPolling takes the variables of the supplied document', () => {
  const query: TypedDocumentNode<{ pending: boolean }, { slug: string }> =
    parse('query Status($slug: String!) { pending(slug: $slug) }')
  expect(useCellPolling({ while: true })).type.not.toRaiseError()
  expect(
    useCellPolling({ while: true, query, variables: { slug: 'files' } }),
  ).type.not.toRaiseError()
  expect(useCellPolling({ while: true, query })).type.toRaiseError()
  expect(
    useCellPolling({ while: true, query, variables: { slug: 1 } }),
  ).type.toRaiseError()
  expect(
    useCellPolling({ while: true, variables: { id: 1 } }),
  ).type.toRaiseError()
})

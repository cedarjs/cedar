import { makeExecutableSchema } from '@graphql-tools/schema'
import { trace } from '@opentelemetry/api'
import type { Attributes, SpanOptions } from '@opentelemetry/api'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import type { CedarOpenTelemetryConfig } from '../../types.js'
import { useCedarOpenTelemetry } from '../useCedarOpenTelemetry.js'

import { createTestkit } from './__fixtures__/envelop-testing.js'

const schema = makeExecutableSchema({
  typeDefs: /* GraphQL */ `
    type Query {
      forgotPassword(email: String!): Boolean
    }
  `,
  resolvers: { Query: { forgotPassword: () => true } },
})

let spans: Record<string, Attributes>

beforeEach(() => {
  spans = {}

  const tracer = trace.getTracer('test')

  vi.spyOn(trace, 'getTracer').mockReturnValue({
    startSpan: tracer.startSpan.bind(tracer),
    startActiveSpan: (name: string, options: SpanOptions, ...rest: any[]) => {
      const attributes = { ...options.attributes }
      spans[name] = attributes

      const span = tracer.startSpan(name)
      vi.spyOn(span, 'setAttribute').mockImplementation((key, value) => {
        attributes[key] = value
        return span
      })

      // The callback is the last argument, after an optional context
      return rest.at(-1)(span)
    },
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

async function runQuery(options: CedarOpenTelemetryConfig) {
  const testkit = createTestkit([useCedarOpenTelemetry(options)], schema)

  await testkit.execute(
    'query ForgotPassword($email: String!) { forgotPassword(email: $email) }',
    { email: 'kris@example.com' },
  )
}

test('resolver spans do not include the arguments by default', async () => {
  await runQuery({ resolvers: true })

  expect(spans['Query.forgotPassword']).toMatchObject({
    'graphql.resolver.fieldName': 'forgotPassword',
    'graphql.resolver.typeName': 'Query',
  })
  expect(JSON.stringify(spans)).not.toContain('kris@example.com')
})

test('resolver spans include the arguments with `resolverArgs`', async () => {
  await runQuery({ resolvers: true, resolverArgs: true })

  expect(spans['Query.forgotPassword']).toMatchObject({
    'graphql.resolver.args': JSON.stringify({ email: 'kris@example.com' }),
  })
})

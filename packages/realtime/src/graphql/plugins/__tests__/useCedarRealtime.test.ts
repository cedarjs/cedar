import { AsyncLocalStorage } from 'node:async_hooks'

import {
  createTestkit,
  createSpiedPlugin,
  assertStreamExecutionValue,
} from '@envelop/testing'
import { makeExecutableSchema } from '@graphql-tools/schema'
import type { Redis } from 'ioredis'
import { describe, it, expect } from 'vitest'

import {
  useCedarRealtime,
  InMemoryLiveQueryStore,
  liveQueryStore,
} from '../useCedarRealtime'
import type { CedarRealtimeOptions } from '../useCedarRealtime'

import { testQuery, testLiveQuery, testSchema } from './__fixtures__/common'

describe('useCedarRealtime', () => {
  it('should support a @live query directive', async () => {
    const testkit = createTestkit(
      [useCedarRealtime({ liveQueries: { store: 'in-memory' } })],
      testSchema,
    )

    const result = await testkit.execute(testLiveQuery, {}, {})

    assertStreamExecutionValue(result)
    const current = await result.next()
    expect(current.value).toMatchInlineSnapshot(`
      {
        "data": {
          "me": {
            "id": "1",
            "name": "Ba Zinga",
          },
        },
        "isLive": true,
      }
    `)
  })

  it('should update schema with live directive', () => {
    const spiedPlugin = createSpiedPlugin()

    // the original schema should not have the live directive before the useCedarRealtime plugin is applied
    expect(testSchema.getDirective('live')).toBeUndefined()

    createTestkit(
      [
        useCedarRealtime({ liveQueries: { store: 'in-memory' } }),
        spiedPlugin.plugin,
      ],
      testSchema,
    )

    // the replaced schema should have the live directive afterwards
    const replacedSchema =
      spiedPlugin.spies.onSchemaChange.mock.calls[0][0].schema

    const liveDirectiveOnSchema = replacedSchema.getDirective('live')

    expect(liveDirectiveOnSchema.name).toEqual('live')
    expect(replacedSchema.getDirective('live')).toMatchSnapshot()
  })

  it('with live directives, it should extend the graphQL context with a store', async () => {
    const spiedPlugin = createSpiedPlugin()

    const testkit = createTestkit(
      [
        useCedarRealtime({ liveQueries: { store: 'in-memory' } }),
        spiedPlugin.plugin,
      ],
      testSchema,
    )

    await testkit.execute(testQuery)

    expect(spiedPlugin.spies.beforeContextBuilding).toHaveBeenCalledTimes(1)
    expect(spiedPlugin.spies.beforeContextBuilding).toHaveBeenCalledWith({
      context: expect.any(Object),
      extendContext: expect.any(Function),
      breakContextBuilding: expect.any(Function),
    })

    expect(spiedPlugin.spies.afterContextBuilding).toHaveBeenCalledTimes(1)
    expect(spiedPlugin.spies.afterContextBuilding).toHaveBeenCalledWith({
      context: expect.objectContaining({
        liveQueryStore: expect.any(InMemoryLiveQueryStore),
      }),
      extendContext: expect.any(Function),
    })
  })

  it('with subscriptions, it should extend the GraphQL context with pubSub transport', async () => {
    const spiedPlugin = createSpiedPlugin()

    const testkit = createTestkit(
      [
        useCedarRealtime({
          subscriptions: { store: 'in-memory', subscriptions: [] },
        }),
        spiedPlugin.plugin,
      ],
      testSchema,
    )

    await testkit.execute(testQuery)

    expect(spiedPlugin.spies.beforeContextBuilding).toHaveBeenCalledTimes(1)
    expect(spiedPlugin.spies.beforeContextBuilding).toHaveBeenCalledWith({
      context: expect.any(Object),
      extendContext: expect.any(Function),
      breakContextBuilding: expect.any(Function),
    })

    expect(spiedPlugin.spies.afterContextBuilding).toHaveBeenCalledTimes(1)
    expect(spiedPlugin.spies.afterContextBuilding).toHaveBeenCalledWith({
      context: expect.objectContaining({
        pubSub: expect.objectContaining({
          publish: expect.any(Function),
          subscribe: expect.any(Function),
        }),
      }),
      extendContext: expect.any(Function),
    })
  })

  describe('the async context of a live query', () => {
    // The parts of a Redis client that the live query store uses
    function createRedisClient() {
      const listeners: ((channel: string, message: string) => void)[] = []

      const client = {
        subscribe: () => {},
        on: (_event: string, listener: (typeof listeners)[number]) => {
          listeners.push(listener)
        },
        publish: (channel: string, message: string) => {
          listeners.forEach((listener) => listener(channel, message))
        },
      }

      return client as unknown as Redis
    }

    const redis = createRedisClient()

    const stores: [
      string,
      NonNullable<CedarRealtimeOptions['liveQueries']>['store'],
    ][] = [
      ['in-memory', 'in-memory'],
      ['Redis', { redis: { publishClient: redis, subscribeClient: redis } }],
    ]

    it.each(stores)(
      'should be the one it was started in when it updates (%s store)',
      async (_name, store) => {
        const request = new AsyncLocalStorage<string>()
        const schema = makeExecutableSchema({
          typeDefs: 'type Query { request: String }',
          resolvers: { Query: { request: () => request.getStore() } },
        })
        const testkit = createTestkit(
          [useCedarRealtime({ liveQueries: { store } })],
          schema,
        )

        const result = await request.run('live query', () =>
          testkit.execute('query @live { request }', {}, {}),
        )

        assertStreamExecutionValue(result)
        const first = await result.next()
        expect(first.value.data).toEqual({ request: 'live query' })

        await request.run('mutation', () =>
          liveQueryStore?.invalidate('Query.request'),
        )

        const update = await result.next()
        expect(update.value.data).toEqual({ request: 'live query' })

        await result.return?.()
      },
    )
  })
})

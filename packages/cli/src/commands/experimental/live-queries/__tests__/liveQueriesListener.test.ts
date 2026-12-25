import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { beforeEach, describe, expect, it, vi } from 'vitest'

const TEMPLATE_PATH = path.resolve(
  import.meta.dirname,
  '..',
  'templates',
  'liveQueriesListener.ts.template',
)

const FIXTURE_PATH = path.resolve(
  import.meta.dirname,
  '..',
  '..',
  '..',
  '..',
  '..',
  '..',
  '..',
  '__fixtures__',
  'test-project-live',
  'api',
  'src',
  'lib',
  'liveQueriesListener.ts',
)

type NotificationHandler = (msg: { payload?: string }) => Promise<void> | void

const mocks: {
  invalidate: ReturnType<typeof vi.fn<(keys: string[]) => Promise<void>>>
  loggerError: ReturnType<typeof vi.fn>
  notificationHandler: NotificationHandler | undefined
} = vi.hoisted(() => ({
  invalidate: vi.fn<(keys: string[]) => Promise<void>>(),
  loggerError: vi.fn(),
  notificationHandler: undefined,
}))

vi.mock('pg', () => {
  class MockClient {
    on(event: string, handler: NotificationHandler) {
      if (event === 'notification') {
        mocks.notificationHandler = handler
      }
    }

    async connect() {}

    async query() {}

    removeAllListeners() {}

    async end() {}
  }

  return { Client: MockClient }
})

vi.mock('@cedarjs/project-config', () => ({
  getPaths: () => ({
    api: { prismaConfig: '/fake/prisma.config.ts' },
  }),
  loadPrismaConfig: vi.fn().mockResolvedValue({
    datasource: { url: 'postgresql://localhost:5432/cedar_test' },
  }),
}))

vi.mock('@cedarjs/realtime', () => ({
  liveQueryStore: {
    invalidate: mocks.invalidate,
  },
}))

vi.mock('src/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: mocks.loggerError,
  },
}))

function isListenerModule(
  value: unknown,
): value is { startLiveQueryListener: () => Promise<void> } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'startLiveQueryListener' in value &&
    typeof value.startLiveQueryListener === 'function'
  )
}

describe('liveQueriesListener template', () => {
  beforeEach(() => {
    mocks.invalidate.mockReset().mockResolvedValue(undefined)
    mocks.loggerError.mockReset()
    mocks.notificationHandler = undefined
    vi.resetModules()
  })

  it('invalidates lowercase Query fields and PascalCase GraphQL type record key', async () => {
    const listenerModule: unknown = await import(
      pathToFileURL(FIXTURE_PATH).href
    )

    if (!isListenerModule(listenerModule)) {
      throw new Error('Expected startLiveQueryListener export')
    }

    await listenerModule.startLiveQueryListener()
    const notify = mocks.notificationHandler
    expect(notify).toBeTypeOf('function')
    if (!notify) {
      throw new Error('Expected notification handler to be registered')
    }

    await notify({
      payload: JSON.stringify({
        table: 'User',
        operation: 'UPDATE',
        recordId: '1',
      }),
    })
    expect(mocks.invalidate).toHaveBeenLastCalledWith([
      'Query.user',
      'Query.users',
      'User:1',
    ])

    await notify({
      payload: JSON.stringify({
        table: 'BlogPost',
        operation: 'UPDATE',
        recordId: '42',
      }),
    })
    expect(mocks.invalidate).toHaveBeenLastCalledWith([
      'Query.blogPost',
      'Query.blogPosts',
      'BlogPost:42',
    ])

    await notify({
      payload: JSON.stringify({
        table: 'Category',
        operation: 'DELETE',
        recordId: 'abc',
      }),
    })
    expect(mocks.invalidate).toHaveBeenLastCalledWith([
      'Query.category',
      'Query.categories',
      'Category:abc',
    ])

    await notify({
      payload: JSON.stringify({
        table: 'Person',
        operation: 'INSERT',
        recordId: '7',
      }),
    })
    expect(mocks.invalidate).toHaveBeenLastCalledWith([
      'Query.person',
      'Query.people',
      'Person:7',
    ])

    expect(mocks.invalidate).toHaveBeenCalledTimes(4)
    expect(mocks.loggerError).not.toHaveBeenCalled()
  })

  it('keeps the test-project-live fixture in sync with the template', () => {
    const templateSource = fs.readFileSync(TEMPLATE_PATH, 'utf-8')
    const fixtureSource = fs.readFileSync(FIXTURE_PATH, 'utf-8')

    expect(fixtureSource).toBe(templateSource)
  })
})

import { describe, expect, it, vi } from 'vitest'

import { mockCurrentUser, mockedUserMeta } from '../../mockRequests.js'

// An app without permissions or cell mocks
vi.mock('../../../permissions/loadAppPermissions.js', () => ({
  loadAppPermissions: async () => undefined,
}))
vi.mock('../../findCellMocks.js', () => ({ findCellMocks: () => [] }))
vi.mock('@cedarjs/project-config', () => ({
  getPaths: () => ({ web: { base: '/app/web', src: '/app/web/src' } }),
}))

// Registers the hooks that run around every web test in an app
await import('../vitest-web.setup.js')

mockCurrentUser({ id: 1 })

describe('a user mocked at the top level of the test file', () => {
  it('can be replaced in a test', () => {
    expect(mockedUserMeta.currentUser).toEqual({ id: 1 })

    mockCurrentUser({ id: 2 })

    expect(mockedUserMeta.currentUser).toEqual({ id: 2 })
  })

  it('is the user again in the next test', () => {
    expect(mockedUserMeta.currentUser).toEqual({ id: 1 })
  })
})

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

describe('the mocked user', () => {
  it('is the user from mockCurrentUser()', () => {
    mockCurrentUser({ id: 1, roles: ['admin'] })

    expect(mockedUserMeta.currentUser).toEqual({ id: 1, roles: ['admin'] })
  })

  it('is logged out in the next test', () => {
    expect(mockedUserMeta.currentUser).toBeNull()
  })
})

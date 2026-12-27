import { vi, beforeEach, describe, it, expect } from 'vitest'

import { standardAuthHandler } from '@cedarjs/cli-helpers/auth/setupHelpers'

import { handler } from '../setup'

vi.mock('@cedarjs/cli-helpers/auth/setupHelpers', () => ({
  standardAuthBuilder: vi.fn(),
  standardAuthHandler: vi.fn(),
}))

beforeEach(() => {
  vi.mocked(standardAuthHandler).mockClear()
})

describe('azureActiveDirectory setup handler', () => {
  it.each([true, false, undefined])(
    'passes verbose: %s to standardAuthHandler',
    async (verbose) => {
      await handler({ force: false, verbose })

      expect(standardAuthHandler).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ provider: 'azureActiveDirectory', verbose }),
      )
    },
  )
})

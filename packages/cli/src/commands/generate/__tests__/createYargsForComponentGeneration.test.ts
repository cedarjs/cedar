// Setup test mocks
globalThis.__dirname = __dirname
import '../../../lib/test'

vi.mock('listr2')
import { Listr } from 'listr2'
import { vi, test, expect } from 'vitest'

import { createYargsForComponentGeneration } from '../yargsHandlerHelpers.js'

test('createYargsForComponentGeneration generates a yargs handler as expected', async () => {
  const result = createYargsForComponentGeneration({
    componentName: 'bazinga',
    filesFn: async () => ({}),
    includeAdditionalTasks: () => {
      return [
        {
          title: 'Cool beans, with rad sauce',
          task: vi.fn(),
          enabled: () => true,
        },
      ]
    },
  })

  expect(result.command).toBe('bazinga <name>')
  expect(result.description).toBe('Generate a bazinga component')

  // Now lets check that the tasks are being called correctly
  await result.handler({
    name: 'foo',
    tests: false,
    stories: false,
  })

  // Get the first argument, of the first call
  // This is when listr is initialised with new Listr(listrConfig)
  const listrConfig = vi.mocked(Listr).mock.calls[0][0]

  expect(listrConfig).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        title: 'Generating bazinga files...',
      }),
      expect.objectContaining({
        title: 'Cool beans, with rad sauce',
      }),
    ]),
  )
})

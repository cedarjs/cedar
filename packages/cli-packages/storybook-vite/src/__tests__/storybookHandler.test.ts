import fs from 'node:fs'
import path from 'node:path'

import execa from 'execa'
import { vi, describe, it, expect } from 'vitest'
import type { Mock } from 'vitest'

import { ensurePosixPath, getPaths } from '@cedarjs/project-config'

import { handler } from '../commands/storybookHandler'

vi.mock('node:fs')

vi.mock('@cedarjs/project-config', async (importOriginal) => {
  const actual: any = await importOriginal()
  return {
    ...actual,
    getPaths: vi.fn(() => {
      return {
        base: '/redwood-app',
        web: {
          base: '/redwood-app/web',
          storybook: '/redwood-app/web/src/storybook',
        },
        api: {
          base: '/redwood-app/api',
        },
        generated: {
          types: {
            includes: '/redwood-app/web/src/generated',
          },
        },
      }
    }),
  }
})

vi.mock('execa', () => {
  return {
    default: {
      command: vi.fn(() => {
        return {
          stdout: 42,
        }
      }),
    },
  }
})

describe('storybookHandler', () => {
  it('adds the config files', async () => {
    const redwoodProjectPath = '/redwood-app'
    process.env.CEDAR_CWD = redwoodProjectPath

    const options = {
      open: true,
      build: false,
      ci: false,
      port: 7910,
      buildDirectory: 'public/storybook',
      smokeTest: false,
    }
    await handler(options)

    // We check that we would have written out the two files to the correct
    // locations
    // Note: The `undefined` here is because the contents to the writeFileSync
    // are undefined during tests because we are also mocking the readFileSync
    // function and this means the templates are undefined.
    // Instead, we test the contents of the templates in a separate test (storybookConfigFixtures.test.ts).
    const storybookConfigPath = getPaths().web.storybook
    expect(fs.writeFileSync).toHaveBeenCalledTimes(2)

    // need to pull out the args from the mock calls
    // so that we can convert the paths to posix
    // so that the test passes on windows
    const firstCallArgs = (fs.writeFileSync as Mock).mock.calls[0]
    const secondCallArgs = (fs.writeFileSync as Mock).mock.calls[1]

    expect(ensurePosixPath(firstCallArgs[0])).toEqual(
      `${storybookConfigPath}/main.js`,
    )
    expect(ensurePosixPath(secondCallArgs[0])).toEqual(
      `${storybookConfigPath}/preview-body.html`,
    )
  })

  it.each(['public/storybook', 'custom/dir'])(
    'builds to %s in the web side',
    async (buildDirectory) => {
      await handler({
        open: false,
        build: true,
        ci: false,
        port: 7910,
        buildDirectory,
        smokeTest: false,
      })

      const outputDir = path.resolve('/redwood-app/web', buildDirectory)

      expect(execa.command).toHaveBeenLastCalledWith(
        expect.stringContaining(`--output-dir "${outputDir}"`),
        expect.anything(),
      )
    },
  )
})

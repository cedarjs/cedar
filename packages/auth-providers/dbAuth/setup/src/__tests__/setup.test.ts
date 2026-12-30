import type nodeFs from 'node:fs'
import path from 'node:path'

import { fs as memfs, vol } from 'memfs'
import prompts from 'prompts'
import {
  vi,
  beforeAll,
  beforeEach,
  afterAll,
  afterEach,
  describe,
  it,
  expect,
  assert,
} from 'vitest'

import { standardAuthHandler } from '@cedarjs/cli-helpers/auth/setupHelpers'
import type { AuthHandlerArgs } from '@cedarjs/cli-helpers/auth/setupHelpers'
vi.mock('node:fs', async () => ({ ...memfs, default: memfs }))

import { requireAuthDirectiveTask } from '../sessions.setupData'
import { createAuthDecoderFunction, handler } from '../setupHandler'

const CEDAR_CWD = process.env.CEDAR_CWD

const { cedarProjectPath } = vi.hoisted(() => {
  return { cedarProjectPath: '/cedar-app' }
})

const mockLoginPagePath = path.join(
  cedarProjectPath,
  'web/src/pages/LoginPage/LoginPage.tsx',
)

vi.mock('prompts', () => {
  return {
    __esModule: true,
    default: vi.fn(async (args: any) => {
      return {
        [args.name]: false,
      }
    }),
  }
})

vi.mock('../shared', () => ({
  hasModel: () => false,
  hasAuthPages: () => {
    return memfs.existsSync(mockLoginPagePath)
  },
  generateAuthPagesTask: () => undefined,
  getModelNames: () => ['ExampleUser'],
  getUserIdType: () => 'string',
  functionsPath: () => cedarProjectPath + '/api/src/functions',
  libPath: () => cedarProjectPath + '/api/src/lib',
}))

vi.mock('@cedarjs/cli-helpers/project', () => {
  return {
    getGraphqlPath: () => {
      return cedarProjectPath + '/api/src/functions/graphql.ts'
    },
    addEnvVarTask: () => undefined,
  }
})

vi.mock('@cedarjs/cli-helpers/paths', () => {
  return {
    getPaths: () => ({
      base: cedarProjectPath,
      api: {
        lib: path.join(cedarProjectPath, 'api/src/lib'),
        directives: path.join(cedarProjectPath, 'api/src/directives'),
      },
    }),
  }
})

vi.mock('@cedarjs/cli-helpers/colors', () => {
  return {
    colors: {
      error: (str: string) => str,
      warning: (str: string) => str,
      green: (str: string) => str,
      info: (str: string) => str,
      bold: (str: string) => str,
      underline: (str: string) => str,
    },
  }
})

vi.mock('@cedarjs/cli-helpers/tty', () => {
  return {
    // Real implementation is a no-op whenever stdin is a TTY, which it never
    // is under vitest, so this stub only needs to not block the prompts
    // these tests are asserting on.
    requireTTYOrExit: () => undefined,
  }
})

vi.mock('@cedarjs/cli-helpers/auth/setupHelpers', () => {
  return {
    // I wish I could have used something like
    // vi.requireActual(@cedarjs/cli-helpers) here, but I couldn't because
    // jest doesn't support ESM
    standardAuthHandler: vi.fn(async (args: AuthHandlerArgs) => {
      if (args.notes) {
        console.log(`\n   ${args.notes.join('\n   ')}\n`)
      }
    }),
  }
})

beforeAll(() => {
  process.env.CEDAR_CWD = cedarProjectPath
})

afterAll(() => {
  process.env.CEDAR_CWD = CEDAR_CWD
})

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  vi.mocked(console).log.mockRestore?.()
  vi.mocked(prompts).mockClear?.()
  vi.mocked(standardAuthHandler).mockClear()
})

describe('dbAuth setup command', () => {
  it('does not duplicate authDecoder creation', async () => {
    const packageJsonPath = path.resolve(__dirname, '../../package.json')
    const graphqlTsPath = 'api/src/functions/graphql.ts'

    vol.fromJSON(
      {
        [packageJsonPath]: '{ "version": "0.0.0" }',
        [graphqlTsPath]: `
import { createGraphQLHandler } from '@cedarjs/graphql-server'

import directives from 'src/directives/**/*.{js,ts}'
import sdls from 'src/graphql/**/*.sdl.{js,ts}'
import services from 'src/services/**/*.{js,ts}'

import { getCurrentUser } from 'src/lib/auth'
import { db } from 'src/lib/db'
import { logger } from 'src/lib/logger'

export const handler = createGraphQLHandler({
  getCurrentUser,
  loggerConfig: { logger, options: {} },
  directives,
  sdls,
  services,
  onException: () => {
    // Disconnect from your database with an unhandled exception.
    db.$disconnect()
  },
})
        `,
      },
      cedarProjectPath,
    )

    createAuthDecoderFunction.task()
    const updatedGraphqlTs =
      vol.toJSON()[cedarProjectPath + '/api/src/functions/graphql.ts']
    expect(updatedGraphqlTs).toMatch(/import { cookieName, getCurrentUser } fr/)
    expect(updatedGraphqlTs).toMatch(/const authDecoder = createAuthDecoder\(c/)
    expect(updatedGraphqlTs).toMatchSnapshot()

    // Running again shouldn't change anything in this case
    createAuthDecoderFunction.task()
    const updatedGraphqlTs2 =
      vol.toJSON()[cedarProjectPath + '/api/src/functions/graphql.ts']
    expect(updatedGraphqlTs).toEqual(updatedGraphqlTs2)
  })

  describe('createAuthDecoderFunction with sessions', () => {
    const graphqlTsPath = 'api/src/functions/graphql.ts'
    const libAuthTsPath = 'api/src/lib/auth.ts'
    const libAuthWithSessions =
      "export const cookieName = 'session_%port%'\n" +
      'export const sessions = createSessions({ db })\n'
    const expectedGraphqlTs = `import { cookieName, getCurrentUser, sessions } from 'src/lib/auth'

const authDecoder = createAuthDecoder(cookieName, { sessions })

export const handler = createGraphQLHandler({
  authDecoder,
  getCurrentUser,
})
`

    const runTask = (graphqlTs: string, libAuthTs: string) => {
      vol.fromJSON(
        { [graphqlTsPath]: graphqlTs, [libAuthTsPath]: libAuthTs },
        cedarProjectPath,
      )
      createAuthDecoderFunction.task()

      return vol.toJSON()[`${cedarProjectPath}/${graphqlTsPath}`] ?? ''
    }

    it('passes the sessions from lib/auth to the auth decoder', () => {
      const graphqlTs = `import { getCurrentUser } from 'src/lib/auth'

export const handler = createGraphQLHandler({
  authDecoder,
  getCurrentUser,
})
`

      const updated = runTask(graphqlTs, libAuthWithSessions)

      expect(updated).toEqual(expectedGraphqlTs)
      expect(runTask(updated, libAuthWithSessions)).toEqual(updated)
    })

    it('adds the sessions to an existing auth decoder', () => {
      const graphqlTs = expectedGraphqlTs
        .replace(', sessions }', ' }')
        .replace(', { sessions }', '')

      expect(runTask(graphqlTs, libAuthWithSessions)).toEqual(expectedGraphqlTs)
    })

    it('keeps other imports from lib/auth', () => {
      const graphqlTs = expectedGraphqlTs
        .replace(', sessions }', ', requireAuth }')
        .replace(', { sessions }', '')

      expect(runTask(graphqlTs, libAuthWithSessions)).toEqual(
        expectedGraphqlTs.replace(', sessions }', ', requireAuth, sessions }'),
      )
    })

    it('keeps an auth decoder that spans several lines', () => {
      const graphqlTs = expectedGraphqlTs.replace(
        '{ sessions })',
        '{\n  sessions,\n})',
      )

      expect(runTask(graphqlTs, libAuthWithSessions)).toEqual(graphqlTs)
    })

    it('does not use sessions that lib/auth does not export', () => {
      const graphqlTs = expectedGraphqlTs
        .replace(', sessions }', ' }')
        .replace(', { sessions }', '')
      const libAuthTs = "export const cookieName = 'session_%port%'\n"

      expect(runTask(graphqlTs, libAuthTs)).toEqual(graphqlTs)
    })
  })

  describe('requireAuthDirectiveTask', () => {
    const libAuthWithSessions = 'export const sessions = createSessions({ db })'

    // What `create-cedar-app` puts in new apps
    const readTemplate = async (ext: string) => {
      const fs = await vi.importActual<typeof nodeFs>('node:fs')

      return fs.readFileSync(
        path.resolve(
          __dirname,
          '../../../../../create-cedar-app/templates',
          ext,
          `api/src/directives/requireAuth/requireAuth.${ext}`,
        ),
        'utf-8',
      )
    }

    const runTask = (directive: string, libAuth: string, ext = 'ts') => {
      const directivePath = `api/src/directives/requireAuth/requireAuth.${ext}`
      const skip = vi.fn()

      vol.reset()
      vol.fromJSON(
        { [directivePath]: directive, [`api/src/lib/auth.${ext}`]: libAuth },
        cedarProjectPath,
      )
      requireAuthDirectiveTask.task(undefined, { skip })

      return {
        skip,
        updated: vol.toJSON()[`${cedarProjectPath}/${directivePath}`] ?? '',
      }
    }

    it.each(['ts', 'js'])(
      'checks the session of open subscriptions in new apps (%s)',
      async (ext) => {
        const template = await readTemplate(ext)
        const { updated, skip } = runTask(template, libAuthWithSessions, ext)

        expect(skip).not.toHaveBeenCalled()
        expect(updated).toMatchSnapshot()

        // Running setup again doesn't change it
        const second = runTask(updated, libAuthWithSessions, ext)
        expect(second.skip).toHaveBeenCalled()
        expect(second.updated).toEqual(updated)
      },
    )

    it('does not change the directive when lib/auth has no sessions', async () => {
      const template = await readTemplate('ts')
      const { updated, skip } = runTask(template, 'export const cookieName = 1')

      expect(skip).toHaveBeenCalled()
      expect(updated).toEqual(template)
    })

    it('does not change a customized directive', async () => {
      const customized = (await readTemplate('ts')).replace(
        'applicationRequireAuth({ roles })',
        'applicationRequireAuth({ roles, plan: "pro" })',
      )
      const { updated, skip } = runTask(customized, libAuthWithSessions)

      expect(skip).toHaveBeenCalledWith(
        expect.stringContaining('#subscriptions-and-live-queries'),
      )
      expect(updated).toEqual(customized)
    })
  })

  it('prompts to generate pages', async () => {
    const packageJsonPath = path.resolve(__dirname, '../../package.json')

    vol.fromJSON(
      {
        [packageJsonPath]: '{ "version": "0.0.0" }',
      },
      cedarProjectPath,
    )

    await handler({
      webauthn: false,
      oauth: null,
      createUserModel: false,
      generateAuthPages: null,
      force: false,
    })

    const promptsArg =
      vi.mocked<typeof prompts<'answer'>>(prompts).mock.calls[0][0]

    if (Array.isArray(promptsArg)) {
      assert.isNotArray(promptsArg, 'Expected a single prompt')
      return
    }

    expect(promptsArg.message).toMatch(/Generate auth pages/)
  })

  it('does not prompt to generate pages when pages already exist', async () => {
    const packageJsonPath = path.resolve(__dirname, '../../package.json')

    vol.fromJSON(
      {
        [packageJsonPath]: '{ "version": "0.0.0" }',
        [mockLoginPagePath]: 'export default () => <div>Login</div>',
      },
      cedarProjectPath,
    )

    await handler({
      webauthn: false,
      oauth: null,
      createUserModel: false,
      generateAuthPages: null,
      force: false,
    })

    expect(vi.mocked(prompts)).not.toHaveBeenCalled()
  })

  it.each([true, false, undefined])(
    'passes verbose: %s to standardAuthHandler',
    async (verbose) => {
      const packageJsonPath = path.resolve(__dirname, '../../package.json')

      vol.fromJSON(
        {
          [packageJsonPath]: '{ "version": "0.0.0" }',
        },
        cedarProjectPath,
      )

      await handler({
        webauthn: false,
        oauth: null,
        createUserModel: false,
        generateAuthPages: false,
        force: false,
        verbose,
      })

      expect(standardAuthHandler).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ provider: 'dbAuth', verbose }),
      )
    },
  )

  describe('email links', () => {
    const isTTY = process.stdin.isTTY

    afterEach(() => {
      process.stdin.isTTY = isTTY
    })

    it.each([
      { option: true, tty: true, answer: false, asks: false, expected: true },
      { option: false, tty: true, answer: true, asks: false, expected: false },
      { option: null, tty: true, answer: true, asks: true, expected: true },
      { option: null, tty: true, answer: false, asks: true, expected: false },
      { option: null, tty: false, answer: true, asks: false, expected: false },
    ])(
      'only asks when the option is left out and there is a terminal (%j)',
      async ({ option, tty, answer, asks, expected }) => {
        process.stdin.isTTY = tty
        vi.mocked(prompts).mockResolvedValueOnce({ answer })
        vol.fromJSON({
          [path.resolve(__dirname, '../../package.json')]:
            '{ "version": "0.0.0" }',
        })

        await handler({
          webauthn: false,
          emailLinks: option,
          createUserModel: false,
          generateAuthPages: false,
          force: false,
        })

        expect(prompts).toHaveBeenCalledTimes(asks ? 1 : 0)
        expect(standardAuthHandler).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ emailLinks: expected }),
        )
        vi.mocked(prompts).mockReset()
      },
    )
  })

  describe('One More Thing... message', () => {
    describe('page generation hint', () => {
      it('is not included if page generation was already done as part of the setup process', async () => {
        const packageJsonPath = path.resolve(__dirname, '../../package.json')

        vol.fromJSON(
          {
            [packageJsonPath]: '{ "version": "0.0.0" }',
          },
          cedarProjectPath,
        )

        await handler({
          webauthn: false,
          oauth: null,
          createUserModel: false,
          generateAuthPages: true,
          force: false,
        })

        expect(vi.mocked(console).log.mock.calls[0][0]).not.toContain(
          'yarn cedar generate dbAuth',
        )
      })

      it('is not included for WebAuthn if page generation was already done as part of the setup process', async () => {
        const packageJsonPath = path.resolve(__dirname, '../../package.json')

        vol.fromJSON(
          {
            [packageJsonPath]: '{ "version": "0.0.0" }',
          },
          cedarProjectPath,
        )

        await handler({
          webauthn: true,
          oauth: null,
          createUserModel: false,
          generateAuthPages: true,
          force: false,
        })

        expect(vi.mocked(console).log.mock.calls[0][0]).not.toContain(
          'yarn cedar generate dbAuth',
        )
      })

      it('is not included if page generation and model generation was already done as part of the setup process', async () => {
        const packageJsonPath = path.resolve(__dirname, '../../package.json')

        vol.fromJSON(
          {
            [packageJsonPath]: '{ "version": "0.0.0" }',
          },
          cedarProjectPath,
        )

        await handler({
          webauthn: false,
          oauth: null,
          createUserModel: true,
          generateAuthPages: true,
          force: false,
        })

        expect(vi.mocked(console).log.mock.calls[0][0]).not.toContain(
          'yarn cedar generate dbAuth',
        )
      })

      it('is not included for WebAuthn if page generation and model generation was already done as part of the setup process', async () => {
        const packageJsonPath = path.resolve(__dirname, '../../package.json')

        vol.fromJSON(
          {
            [packageJsonPath]: '{ "version": "0.0.0" }',
          },
          cedarProjectPath,
        )

        await handler({
          webauthn: true,
          oauth: null,
          createUserModel: true,
          generateAuthPages: true,
          force: false,
        })

        expect(vi.mocked(console).log.mock.calls[0][0]).not.toContain(
          'yarn cedar generate dbAuth',
        )
      })

      it('is included if page generation was not done as part of the setup process', async () => {
        const packageJsonPath = path.resolve(__dirname, '../../package.json')

        vol.fromJSON(
          {
            [packageJsonPath]: '{ "version": "0.0.0" }',
          },
          cedarProjectPath,
        )

        await handler({
          webauthn: false,
          oauth: null,
          createUserModel: false,
          generateAuthPages: false,
          force: false,
        })

        const logs: string[][] = [...vi.mocked(console).log.mock.calls]
        const oneMoreThingMessage = logs.find((log) => {
          return log[0].includes('Done! But you have a little more work to do')
        })?.[0]

        // Included exactly once
        expect(
          oneMoreThingMessage?.match(/yarn cedar generate dbAuth/g),
        ).toHaveLength(1)
      })

      it('is included for WebAuthn if page generation was not done as part of the setup process', async () => {
        const packageJsonPath = path.resolve(__dirname, '../../package.json')

        vol.fromJSON(
          {
            [packageJsonPath]: '{ "version": "0.0.0" }',
          },
          cedarProjectPath,
        )

        await handler({
          webauthn: true,
          oauth: null,
          createUserModel: false,
          generateAuthPages: false,
          force: false,
        })

        const firstLogMessage = vi.mocked(console).log.mock.calls[0][0]

        // Included exactly once
        expect(firstLogMessage.match(/pages with passkeys/g)).toHaveLength(1)
        expect(
          firstLogMessage.match(/yarn cedar generate dbAuth/g),
        ).toHaveLength(1)
      })
    })

    describe('db migration hint', () => {
      it('is not included if no db model was created', async () => {
        const packageJsonPath = path.resolve(__dirname, '../../package.json')

        vol.fromJSON(
          {
            [packageJsonPath]: '{ "version": "0.0.0" }',
          },
          cedarProjectPath,
        )

        await handler({
          webauthn: false,
          oauth: null,
          createUserModel: false,
          generateAuthPages: true,
          force: false,
        })

        expect(vi.mocked(console).log.mock.calls[0][0]).not.toContain(
          'yarn cedar prisma migrate dev',
        )
      })

      it('is not included for WebAuthn if no db model was created', async () => {
        const packageJsonPath = path.resolve(__dirname, '../../package.json')

        vol.fromJSON(
          {
            [packageJsonPath]: '{ "version": "0.0.0" }',
          },
          cedarProjectPath,
        )

        await handler({
          webauthn: true,
          oauth: null,
          createUserModel: false,
          generateAuthPages: true,
          force: false,
        })

        expect(vi.mocked(console).log.mock.calls[0][0]).not.toContain(
          'yarn cedar prisma migrate dev',
        )
      })

      it('is included if db model was created', async () => {
        const packageJsonPath = path.resolve(__dirname, '../../package.json')

        vol.fromJSON(
          {
            [packageJsonPath]: '{ "version": "0.0.0" }',
          },
          cedarProjectPath,
        )

        await handler({
          webauthn: false,
          oauth: null,
          createUserModel: true,
          generateAuthPages: true,
          force: false,
        })

        expect(vi.mocked(console).log.mock.calls[0][0]).toContain(
          'yarn cedar prisma migrate dev',
        )
      })

      it('is included if db model was created', async () => {
        const packageJsonPath = path.resolve(__dirname, '../../package.json')

        vol.fromJSON(
          {
            [packageJsonPath]: '{ "version": "0.0.0" }',
          },
          cedarProjectPath,
        )

        await handler({
          webauthn: false,
          oauth: null,
          createUserModel: true,
          generateAuthPages: true,
          force: false,
        })

        expect(vi.mocked(console).log.mock.calls[0][0]).toContain(
          'yarn cedar prisma migrate dev',
        )
      })
    })
  })
})

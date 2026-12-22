import type * as NodeFs from 'node:fs'
import fs from 'node:fs'
import path from 'node:path'

import Enquirer from 'enquirer'
import { vol } from 'memfs'
import { vi, describe, it, expect, afterEach, beforeEach } from 'vitest'

// Capture __dirname during hoisted mock setup phase
const testDir = vi.hoisted(() => import.meta.dirname)

globalThis.__dirname = testDir

// Mocks must be registered before importing modules that depend on mocked modules
vi.mock('node:fs')
vi.mock('execa')

// Load mocks BEFORE importing getPaths, which depends on the mocked setup
import '../../../../lib/test'

import { getPaths } from '../../../../lib/index.js'
import * as dbAuth from '../dbAuthHandler.js'

const actualFs = await vi.importActual<typeof NodeFs>('node:fs')

// Mock files needed for each test
const mockFiles: Record<string, string> = {}

const dbAuthTemplateFiles = [
  'changePassword.tsx.template',
  'forgotPassword.tsx.template',
  'login.tsx.template',
  'login.webAuthn.tsx.template',
  'login.oauth.tsx.template',
  'resetPassword.tsx.template',
  'signup.tsx.template',
  'signup.oauth.tsx.template',
]
dbAuthTemplateFiles.forEach((templateFilename) => {
  mockFiles[path.join(__dirname, `../templates/${templateFilename}`)] = actualFs
    .readFileSync(path.join(__dirname, `../templates/${templateFilename}`))
    .toString()
})

mockFiles[
  path.join(__dirname, `../../scaffold/templates/assets/scaffold.css.template`)
] = actualFs
  .readFileSync(
    path.join(
      __dirname,
      `../../scaffold/templates/assets/scaffold.css.template`,
    ),
  )
  .toString()

mockFiles[getPaths().web.routes] = actualFs
  .readFileSync(
    path.join(
      __dirname,
      `../../../../../../../__fixtures__/example-todo-main/web/src/Routes.js`,
    ),
  )
  .toString()

mockFiles[getPaths().web.app] = actualFs
  .readFileSync(
    path.join(
      __dirname,
      `../../../../../../../__fixtures__/example-todo-main/web/src/App.js`,
    ),
  )
  .toString()

describe('dbAuth', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vol.reset()
    vol.fromJSON(mockFiles)
  })

  afterEach(() => {
    vi.mocked(console).log.mockRestore?.()
  })

  it('creates a login page', async () => {
    expect(await dbAuth.files({})).toHaveProperty([
      path.normalize('/path/to/project/web/src/pages/LoginPage/LoginPage.jsx'),
    ])
  })

  it('creates a signup page', async () => {
    expect(await dbAuth.files({})).toHaveProperty([
      path.normalize(
        '/path/to/project/web/src/pages/SignupPage/SignupPage.jsx',
      ),
    ])
  })

  it('creates a change password page', async () => {
    expect(await dbAuth.files({ typescript: true })).toHaveProperty([
      path.normalize(
        '/path/to/project/web/src/pages/ChangePasswordPage/ChangePasswordPage.tsx',
      ),
    ])
  })

  it('skips the change password page with skipChange', async () => {
    expect(
      await dbAuth.files({ typescript: true, skipChange: true }),
    ).not.toHaveProperty([
      path.normalize(
        '/path/to/project/web/src/pages/ChangePasswordPage/ChangePasswordPage.tsx',
      ),
    ])
  })

  it('creates a change password page with a multi-word password label', async () => {
    const files = await dbAuth.files({
      typescript: true,
      usernameLabel: 'email',
      passwordLabel: 'secret phrase',
    })

    expect(
      files[
        path.normalize(
          '/path/to/project/web/src/pages/ChangePasswordPage/ChangePasswordPage.tsx',
        )
      ],
    ).toMatchSnapshot()
  })

  it('creates a scaffold CSS file', async () => {
    expect(await dbAuth.files({})).toHaveProperty([
      path.normalize('/path/to/project/web/src/scaffold.css'),
    ])
  })

  describe('handler', () => {
    describe('process.exit behavior', () => {
      beforeEach(() => {
        // The mock returns instead of exiting, so the test keeps running.
        // `never` is the return type of `process.exit`
        vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
        vi.spyOn(console, 'info').mockImplementation(() => {})
      })

      afterEach(() => {
        vi.mocked(process).exit.mockRestore?.()
        vi.mocked(console).info.mockRestore?.()
      })

      it('exits when all files are skipped', async () => {
        await dbAuth.handler({
          listr2: { silentRendererCondition: true },
          usernameLabel: 'email',
          passwordLabel: 'password',
          webauthn: false,
          skipChange: true,
          skipForgot: true,
          skipLogin: true,
          skipReset: true,
          skipSignup: true,
        })

        expect(vi.mocked(console).info.mock.calls[0]).toMatchSnapshot()
        expect(vi.mocked(process).exit).toHaveBeenCalledWith(0)
      })
    })

    it('prompts for username label', async () => {
      let correctPrompt = false

      const customEnquirer = new Enquirer({ show: false })
      customEnquirer.on('prompt', (prompt) => {
        if (prompt.state.message.includes('username label')) {
          correctPrompt = true
        }
        prompt.submit()
      })

      await dbAuth.handler({
        enquirer: customEnquirer,
        listr2: { silentRendererCondition: true },
      })
      expect(correctPrompt).toBe(true)
    })

    it('does not prompt for username label when flag is given', async () => {
      let correctPrompt = false

      const customEnquirer = new Enquirer({ show: false })
      customEnquirer.on('prompt', (prompt) => {
        if (prompt.state.message.includes('username label')) {
          correctPrompt = true
        }
        prompt.submit()
      })

      await dbAuth.handler({
        enquirer: customEnquirer,
        listr2: { silentRendererCondition: true },
        usernameLabel: 'email',
      })
      expect(correctPrompt).toBe(false)
    })

    it('prompts for password label', async () => {
      let correctPrompt = false

      const customEnquirer = new Enquirer({ show: false })
      customEnquirer.on('prompt', (prompt) => {
        if (prompt.state.message.includes('password label')) {
          correctPrompt = true
        }
        prompt.submit()
      })

      await dbAuth.handler({
        enquirer: customEnquirer,
        listr2: { silentRendererCondition: true },
      })
      expect(correctPrompt).toBe(true)
    })

    it('does not prompt for password label when flag is given', async () => {
      let correctPrompt = false

      const customEnquirer = new Enquirer({ show: false })
      customEnquirer.on('prompt', (prompt) => {
        if (prompt.state.message.includes('password label')) {
          correctPrompt = true
        }
        prompt.submit()
      })

      await dbAuth.handler({
        enquirer: customEnquirer,
        listr2: { silentRendererCondition: true },
        passwordLabel: 'secret',
      })
      expect(correctPrompt).toBe(false)
    })

    it('prompt for webauthn', async () => {
      let correctPrompt = false
      const mockConsoleLog = vi
        .spyOn(console, 'log')
        .mockImplementation(() => {})

      const customEnquirer = new Enquirer({ show: false })
      customEnquirer.on('prompt', (prompt) => {
        if (prompt.state.message.includes('Enable WebAuthn')) {
          correctPrompt = true
        }
        prompt.submit()
      })

      await dbAuth.handler({
        enquirer: customEnquirer,
        listr2: { silentRendererCondition: true },
      })
      expect(correctPrompt).toBe(true)

      // Verify that the final log message is not the webauthn one
      expect(mockConsoleLog.mock.calls.at(-1)?.[0]).toMatch(
        /Look in LoginPage, Sign/,
      )
      mockConsoleLog.mockRestore()
    })

    it('prints webauthn message when answering Yes', async () => {
      const mockConsoleLog = vi
        .spyOn(console, 'log')
        .mockImplementation(() => {})

      const customEnquirer = new Enquirer()
      customEnquirer.on('prompt', (prompt) => {
        if (prompt.state.message.includes('Enable WebAuthn')) {
          prompt.on('run', () => {
            return prompt.keypress('y')
          })
        } else {
          prompt.submit()
        }
      })

      await dbAuth.handler({
        enquirer: customEnquirer,
        listr2: { silentRendererCondition: true },
      })

      // Verify that the final log message is the webauthn one
      expect(mockConsoleLog.mock.calls.at(-1)?.[0]).toMatch(
        /In LoginPage, look for the `REDIRECT`/,
      )
      mockConsoleLog.mockRestore()
    })

    it('does not prompt for webauthn when flag is given', async () => {
      let correctPrompt = false

      const customEnquirer = new Enquirer({ show: false })
      customEnquirer.on('prompt', (prompt) => {
        if (prompt.state.message.includes('Enable WebAuthn')) {
          correctPrompt = true
        }
        prompt.submit()
      })

      await dbAuth.handler({
        enquirer: customEnquirer,
        listr2: { silentRendererCondition: true },
        webauthn: false,
      })
      expect(correctPrompt).toBe(false)
    })

    it('produces the correct files with default labels', async () => {
      const customEnquirer = new Enquirer()
      customEnquirer.on('prompt', (prompt) => {
        prompt.submit()
      })

      await dbAuth.handler({
        enquirer: customEnquirer,
        listr2: { silentRendererCondition: true },
      })

      const forgotPasswordPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/ForgotPasswordPage/ForgotPasswordPage.jsx',
          ),
        )
        .toString()
      expect(forgotPasswordPage).toMatchSnapshot()

      const loginPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/LoginPage/LoginPage.jsx',
          ),
        )
        .toString()
      expect(loginPage).toMatchSnapshot()

      const resetPasswordPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/ResetPasswordPage/ResetPasswordPage.jsx',
          ),
        )
        .toString()
      expect(resetPasswordPage).toMatchSnapshot()

      const changePasswordPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/ChangePasswordPage/ChangePasswordPage.jsx',
          ),
        )
        .toString()
      expect(changePasswordPage).toMatchSnapshot()

      const routes = fs.readFileSync(getPaths().web.routes).toString()
      expect(routes).toContain(
        '<Route path="/change-password" page={ChangePasswordPage} name="changePassword" />',
      )

      const signupPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/SignupPage/SignupPage.jsx',
          ),
        )
        .toString()
      expect(signupPage).toMatchSnapshot()
    })

    it('does not add routes for skipped pages', async () => {
      await dbAuth.handler({
        listr2: { silentRendererCondition: true },
        usernameLabel: 'email',
        passwordLabel: 'password',
        webauthn: false,
        skipChange: true,
        skipForgot: true,
      })

      const routes = fs.readFileSync(getPaths().web.routes).toString()
      expect(routes).toContain('name="login"')
      expect(routes).toContain('name="resetPassword"')
      expect(routes).not.toContain('name="changePassword"')
      expect(routes).not.toContain('name="forgotPassword"')
      expect(
        fs.existsSync(
          path.normalize(
            '/path/to/project/web/src/pages/ChangePasswordPage/ChangePasswordPage.jsx',
          ),
        ),
      ).toBe(false)
    })

    it('produces the correct files with custom username set via flag', async () => {
      const customEnquirer = new Enquirer()
      customEnquirer.on('prompt', (prompt) => {
        prompt.submit()
      })

      await dbAuth.handler({
        enquirer: customEnquirer,
        listr2: { silentRendererCondition: true },
        usernameLabel: 'Email',
      })

      const forgotPasswordPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/ForgotPasswordPage/ForgotPasswordPage.jsx',
          ),
        )
        .toString()
      expect(forgotPasswordPage).toMatchSnapshot()

      const loginPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/LoginPage/LoginPage.jsx',
          ),
        )
        .toString()
      expect(loginPage).toMatchSnapshot()

      const resetPasswordPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/ResetPasswordPage/ResetPasswordPage.jsx',
          ),
        )
        .toString()
      expect(resetPasswordPage).toMatchSnapshot()

      const signupPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/SignupPage/SignupPage.jsx',
          ),
        )
        .toString()
      expect(signupPage).toMatchSnapshot()
    })

    it('produces the correct files with custom username set via prompt', async () => {
      const customEnquirer = new Enquirer()
      customEnquirer.on('prompt', (prompt) => {
        if (prompt.state.message.includes('username label')) {
          prompt.value = 'Email'
        }
        prompt.submit()
      })

      await dbAuth.handler({
        enquirer: customEnquirer,
        listr2: { silentRendererCondition: true },
      })

      const forgotPasswordPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/ForgotPasswordPage/ForgotPasswordPage.jsx',
          ),
        )
        .toString()
      expect(forgotPasswordPage).toMatchSnapshot()

      const loginPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/LoginPage/LoginPage.jsx',
          ),
        )
        .toString()
      expect(loginPage).toMatchSnapshot()

      const resetPasswordPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/ResetPasswordPage/ResetPasswordPage.jsx',
          ),
        )
        .toString()
      expect(resetPasswordPage).toMatchSnapshot()

      const signupPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/SignupPage/SignupPage.jsx',
          ),
        )
        .toString()
      expect(signupPage).toMatchSnapshot()
    })

    it('produces the correct files with custom password set via flag', async () => {
      const customEnquirer = new Enquirer()
      customEnquirer.on('prompt', (prompt) => {
        prompt.submit()
      })

      await dbAuth.handler({
        enquirer: customEnquirer,
        listr2: { silentRendererCondition: true },
        passwordLabel: 'Secret',
      })

      const forgotPasswordPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/ForgotPasswordPage/ForgotPasswordPage.jsx',
          ),
        )
        .toString()
      expect(forgotPasswordPage).toMatchSnapshot()

      const loginPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/LoginPage/LoginPage.jsx',
          ),
        )
        .toString()
      expect(loginPage).toMatchSnapshot()

      const resetPasswordPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/ResetPasswordPage/ResetPasswordPage.jsx',
          ),
        )
        .toString()
      expect(resetPasswordPage).toMatchSnapshot()

      const signupPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/SignupPage/SignupPage.jsx',
          ),
        )
        .toString()
      expect(signupPage).toMatchSnapshot()
    })

    it('produces the correct files with custom password set via prompt', async () => {
      const customEnquirer = new Enquirer()
      customEnquirer.on('prompt', (prompt) => {
        if (prompt.state.message.includes('password label')) {
          prompt.value = 'Secret'
        }
        prompt.submit()
      })

      await dbAuth.handler({
        enquirer: customEnquirer,
        listr2: { silentRendererCondition: true },
      })

      const forgotPasswordPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/ForgotPasswordPage/ForgotPasswordPage.jsx',
          ),
        )
        .toString()
      expect(forgotPasswordPage).toMatchSnapshot()

      const loginPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/LoginPage/LoginPage.jsx',
          ),
        )
        .toString()
      expect(loginPage).toMatchSnapshot()

      const resetPasswordPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/ResetPasswordPage/ResetPasswordPage.jsx',
          ),
        )
        .toString()
      expect(resetPasswordPage).toMatchSnapshot()

      const signupPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/SignupPage/SignupPage.jsx',
          ),
        )
        .toString()
      expect(signupPage).toMatchSnapshot()
    })

    it('produces the correct files with custom username and password set via flag', async () => {
      const customEnquirer = new Enquirer()
      customEnquirer.on('prompt', (prompt) => {
        prompt.submit()
      })

      await dbAuth.handler({
        enquirer: customEnquirer,
        listr2: { silentRendererCondition: true },
        usernameLabel: 'Email',
        passwordLabel: 'Secret',
      })

      const forgotPasswordPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/ForgotPasswordPage/ForgotPasswordPage.jsx',
          ),
        )
        .toString()
      expect(forgotPasswordPage).toMatchSnapshot()

      const loginPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/LoginPage/LoginPage.jsx',
          ),
        )
        .toString()
      expect(loginPage).toMatchSnapshot()

      const resetPasswordPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/ResetPasswordPage/ResetPasswordPage.jsx',
          ),
        )
        .toString()
      expect(resetPasswordPage).toMatchSnapshot()

      const signupPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/SignupPage/SignupPage.jsx',
          ),
        )
        .toString()
      expect(signupPage).toMatchSnapshot()
    })

    it('produces the correct files with custom username and password set via prompt', async () => {
      const customEnquirer = new Enquirer()
      customEnquirer.on('prompt', (prompt) => {
        if (prompt.state.message.includes('username label')) {
          prompt.value = 'Email'
        }
        if (prompt.state.message.includes('password label')) {
          prompt.value = 'Secret'
        }
        prompt.submit()
      })

      await dbAuth.handler({
        enquirer: customEnquirer,
        listr2: { silentRendererCondition: true },
      })

      const forgotPasswordPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/ForgotPasswordPage/ForgotPasswordPage.jsx',
          ),
        )
        .toString()
      expect(forgotPasswordPage).toMatchSnapshot()

      const loginPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/LoginPage/LoginPage.jsx',
          ),
        )
        .toString()
      expect(loginPage).toMatchSnapshot()

      const resetPasswordPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/ResetPasswordPage/ResetPasswordPage.jsx',
          ),
        )
        .toString()
      expect(resetPasswordPage).toMatchSnapshot()

      const signupPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/SignupPage/SignupPage.jsx',
          ),
        )
        .toString()
      expect(signupPage).toMatchSnapshot()
    })

    it('produces the correct files with custom username and password set via prompt and with webauthn enabled via flag', async () => {
      const customEnquirer = new Enquirer()
      customEnquirer.on('prompt', (prompt) => {
        if (prompt.state.message.includes('username label')) {
          prompt.value = 'Email'
        }
        if (prompt.state.message.includes('password label')) {
          prompt.value = 'Secret'
        }
        prompt.submit()
      })

      await dbAuth.handler({
        enquirer: customEnquirer,
        listr2: { silentRendererCondition: true },
        webauthn: true,
      })

      const forgotPasswordPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/ForgotPasswordPage/ForgotPasswordPage.jsx',
          ),
        )
        .toString()
      expect(forgotPasswordPage).toMatchSnapshot()

      const loginPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/LoginPage/LoginPage.jsx',
          ),
        )
        .toString()
      expect(loginPage).toMatchSnapshot()

      const resetPasswordPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/ResetPasswordPage/ResetPasswordPage.jsx',
          ),
        )
        .toString()
      expect(resetPasswordPage).toMatchSnapshot()

      const signupPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/SignupPage/SignupPage.jsx',
          ),
        )
        .toString()
      expect(signupPage).toMatchSnapshot()
    })

    it('produces the correct files with custom username and password set via prompt and with webauthn enabled via prompt', async () => {
      const customEnquirer = new Enquirer()
      customEnquirer.on('prompt', (prompt) => {
        if (prompt.state.message.includes('Enable WebAuthn')) {
          prompt.on('run', () => {
            return prompt.keypress('y')
          })
        } else {
          if (prompt.state.message.includes('username label')) {
            prompt.value = 'Email'
          } else if (prompt.state.message.includes('password label')) {
            prompt.value = 'Secret'
          }

          prompt.submit()
        }
      })

      await dbAuth.handler({
        enquirer: customEnquirer,
        listr2: { silentRendererCondition: true },
      })

      const forgotPasswordPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/ForgotPasswordPage/ForgotPasswordPage.jsx',
          ),
        )
        .toString()
      expect(forgotPasswordPage).toMatchSnapshot()

      const loginPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/LoginPage/LoginPage.jsx',
          ),
        )
        .toString()
      expect(loginPage).toMatchSnapshot()

      const resetPasswordPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/ResetPasswordPage/ResetPasswordPage.jsx',
          ),
        )
        .toString()
      expect(resetPasswordPage).toMatchSnapshot()

      const signupPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/SignupPage/SignupPage.jsx',
          ),
        )
        .toString()
      expect(signupPage).toMatchSnapshot()
    })

    it('produces the correct files with oauth enabled (detected via api package.json)', async () => {
      const customEnquirer = new Enquirer()
      customEnquirer.on('prompt', (prompt) => {
        prompt.submit()
      })

      const localMockFiles = { ...mockFiles }
      localMockFiles[path.join(getPaths().base, 'api', 'package.json')] = `{
  "name": "api",
  "version": "0.0.0",
  "private": true,
  "dependencies": {
    "@cedarjs/auth-dbauth-oauth": "1.0.0"
  }
}
`

      vol.reset()
      vol.fromJSON(localMockFiles)

      await dbAuth.handler({
        enquirer: customEnquirer,
        listr2: { silentRendererCondition: true },
        webauthn: false,
      })

      const loginPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/LoginPage/LoginPage.jsx',
          ),
        )
        .toString()
      expect(loginPage).toContain('Continue with Google')
      expect(loginPage).toContain('Continue with GitHub')
      expect(loginPage).toContain('getOAuthUrl')
      expect(loginPage).toMatchSnapshot()

      const signupPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/SignupPage/SignupPage.jsx',
          ),
        )
        .toString()
      expect(signupPage).toContain('Continue with Google')
      expect(signupPage).toContain('Continue with GitHub')
      expect(signupPage).toMatchSnapshot()
    })

    it('does not include oauth buttons when the api package.json does not depend on @cedarjs/auth-dbauth-oauth', async () => {
      const customEnquirer = new Enquirer()
      customEnquirer.on('prompt', (prompt) => {
        prompt.submit()
      })

      const localMockFiles = { ...mockFiles }
      localMockFiles[path.join(getPaths().base, 'api', 'package.json')] = `{
  "name": "api",
  "version": "0.0.0",
  "private": true,
  "dependencies": {}
}
`

      vol.reset()
      vol.fromJSON(localMockFiles)

      await dbAuth.handler({
        enquirer: customEnquirer,
        listr2: { silentRendererCondition: true },
        webauthn: false,
      })

      const loginPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/LoginPage/LoginPage.jsx',
          ),
        )
        .toString()
      expect(loginPage).not.toContain('Continue with Google')

      const signupPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/SignupPage/SignupPage.jsx',
          ),
        )
        .toString()
      expect(signupPage).not.toContain('Continue with Google')
    })

    it('prefers the webAuthn login variant over the oauth variant when both are enabled, but still adds oauth buttons to the signup page', async () => {
      const customEnquirer = new Enquirer()
      customEnquirer.on('prompt', (prompt) => {
        prompt.submit()
      })

      const localMockFiles = { ...mockFiles }
      localMockFiles[path.join(getPaths().base, 'api', 'package.json')] = `{
  "name": "api",
  "version": "0.0.0",
  "private": true,
  "dependencies": {
    "@cedarjs/auth-dbauth-oauth": "1.0.0"
  }
}
`

      vol.reset()
      vol.fromJSON(localMockFiles)

      await dbAuth.handler({
        enquirer: customEnquirer,
        listr2: { silentRendererCondition: true },
        webauthn: true,
      })

      const loginPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/LoginPage/LoginPage.jsx',
          ),
        )
        .toString()
      expect(loginPage).toContain('WebAuthn')
      expect(loginPage).not.toContain('Continue with Google')

      const signupPage = fs
        .readFileSync(
          path.normalize(
            '/path/to/project/web/src/pages/SignupPage/SignupPage.jsx',
          ),
        )
        .toString()
      expect(signupPage).toContain('Continue with Google')
    })
  })
})

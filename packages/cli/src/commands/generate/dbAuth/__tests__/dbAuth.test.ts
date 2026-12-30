import type * as NodeFs from 'node:fs'
import fs from 'node:fs'
import path from 'node:path'

import Enquirer from 'enquirer'
import { vol } from 'memfs'
import { vi, describe, it, expect, afterEach, beforeEach } from 'vitest'
import yargs from 'yargs/yargs'

// Capture __dirname during hoisted mock setup phase
const testDir = vi.hoisted(() => import.meta.dirname)

globalThis.__dirname = testDir

// Mocks must be registered before importing modules that depend on mocked modules
vi.mock('node:fs')
vi.mock('execa')

// Load mocks BEFORE importing getPaths, which depends on the mocked setup
import '../../../../lib/test'

import { getPaths } from '../../../../lib/index.js'
import { builder } from '../dbAuth.js'
import * as dbAuth from '../dbAuthHandler.js'

const actualFs = await vi.importActual<typeof NodeFs>('node:fs')

// Mock files needed for each test
const mockFiles: Record<string, string> = {}

const dbAuthTemplateFiles = [
  'changePassword.tsx.template',
  'devices.tsx.template',
  'emailLink.tsx.template',
  'forgotPassword.tsx.template',
  'login.tsx.template',
  'passkeys.tsx.template',
  'resetPassword.tsx.template',
  'signup.tsx.template',
  'userSessions.sdl.ts.template',
  'userSessions.ts.template',
]
dbAuthTemplateFiles.forEach((templateFilename) => {
  mockFiles[path.join(__dirname, `../templates/${templateFilename}`)] = actualFs
    .readFileSync(path.join(__dirname, `../templates/${templateFilename}`))
    .toString()
})

const scaffoldCssTemplateFiles = [
  'scaffold.css.template',
  'scaffold.tailwind.css.template',
]
scaffoldCssTemplateFiles.forEach((templateFilename) => {
  const templatePath = path.join(
    __dirname,
    `../../scaffold/templates/assets/${templateFilename}`,
  )
  mockFiles[templatePath] = actualFs.readFileSync(templatePath, 'utf-8')
})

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

describe('the option for passkeys', () => {
  it.each([
    ['--passkeys', true],
    ['--webauthn', true],
    ['-w', true],
    ['--no-passkeys', false],
    ['--no-webauthn', false],
  ])('can be written as %s', (option, webauthn) => {
    expect(
      builder(yargs([option]))
        .strict()
        .parseSync(),
    ).toMatchObject({
      webauthn,
    })
  })
})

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

  describe('devices page', () => {
    const libAuth = 'export const sessions = createSessions({ db })\n'
    const devicesFiles = [
      '/path/to/project/web/src/pages/DevicesPage/DevicesPage.tsx',
      '/path/to/project/api/src/graphql/userSessions.sdl.ts',
      '/path/to/project/api/src/services/userSessions/userSessions.ts',
    ].map((file) => path.normalize(file))

    it('is created for JavaScript', async () => {
      vol.fromJSON({ [path.join(getPaths().api.lib, 'auth.js')]: libAuth })
      const files = await dbAuth.files({})

      devicesFiles
        .map((file) => file.replace(/\.ts(x?)$/, '.js$1'))
        .forEach((file) => {
          expect(files[file]).toBeTruthy()
          expect(files[file]).not.toContain('types/graphql')
        })
    })

    it.each([
      { savesSessions: true, skipDevices: false, hasPage: true },
      { savesSessions: true, skipDevices: true, hasPage: false },
      { savesSessions: false, skipDevices: false, hasPage: false },
    ])(
      'has files, a route and is mentioned only when it is created ($savesSessions, $skipDevices)',
      async ({ savesSessions, skipDevices, hasPage }) => {
        vol.fromJSON({
          [path.join(getPaths().api.lib, 'auth.ts')]: savesSessions
            ? libAuth
            : "export const cookieName = 'session'\n",
        })

        await dbAuth.handler({
          listr2: { silentRendererCondition: true },
          typescript: true,
          usernameLabel: 'email',
          passwordLabel: 'password',
          webauthn: false,
          skipDevices,
        })

        const routes = fs.readFileSync(getPaths().web.routes).toString()
        const route =
          '<Route path="/devices" page={DevicesPage} name="devices" />'
        const message = vi.mocked(console).log.mock.calls.at(-1)?.[0]

        expect(devicesFiles.map((file) => fs.existsSync(file))).toEqual(
          devicesFiles.map(() => hasPage),
        )
        expect(routes.includes(route)).toBe(hasPage)
        expect(message.includes('DevicesPage')).toBe(hasPage)
      },
    )
  })

  describe('passkeys page', () => {
    const passkeysPagePath = path.normalize(
      '/path/to/project/web/src/pages/PasskeysPage/PasskeysPage.tsx',
    )

    it('is created with WebAuthn support', async () => {
      const files = await dbAuth.files({ typescript: true, webauthn: true })

      expect(files[passkeysPagePath]).toMatchSnapshot()
      expect(files[passkeysPagePath]).not.toContain('getOAuthUrl')
    })

    it('lets users confirm with an OAuth provider in apps that use OAuth', async () => {
      const files = await dbAuth.files({
        typescript: true,
        webauthn: true,
        oauth: true,
      })

      expect(files[passkeysPagePath]).toMatchSnapshot()
      expect(files[passkeysPagePath]).toContain('returnTo: routes.passkeys()')
    })

    it('uses the password label', async () => {
      const files = await dbAuth.files({
        typescript: true,
        webauthn: true,
        passwordLabel: 'secret phrase',
      })

      expect(files[passkeysPagePath]).toContain('name="secretPhrase"')
      expect(files[passkeysPagePath]).toContain('data.secretPhrase')
      expect(files[passkeysPagePath]).toContain('Confirm with secret phrase')
    })

    it('is not created without WebAuthn support', async () => {
      const files = await dbAuth.files({ typescript: true, webauthn: false })

      expect(files).not.toHaveProperty([passkeysPagePath])
    })

    it('is not created with skipPasskeys', async () => {
      const files = await dbAuth.files({
        typescript: true,
        webauthn: true,
        skipPasskeys: true,
      })

      expect(files).not.toHaveProperty([passkeysPagePath])
    })

    it.each([
      { webauthn: true, skipPasskeys: false, hasPage: true },
      { webauthn: true, skipPasskeys: true, hasPage: false },
      { webauthn: false, skipPasskeys: false, hasPage: false },
    ])(
      'has a route and is mentioned only when it is created ($webauthn, $skipPasskeys)',
      async ({ webauthn, skipPasskeys, hasPage }) => {
        await dbAuth.handler({
          listr2: { silentRendererCondition: true },
          usernameLabel: 'email',
          passwordLabel: 'password',
          webauthn,
          skipPasskeys,
        })

        const routes = fs.readFileSync(getPaths().web.routes).toString()
        const route =
          '<Route path="/passkeys" page={PasskeysPage} name="passkeys" />'
        const message = vi.mocked(console).log.mock.calls.at(-1)?.[0]

        expect(routes.includes(route)).toBe(hasPage)
        expect(message.includes('PasskeysPage')).toBe(hasPage)
      },
    )
  })

  describe('when passwords are turned off', () => {
    const authFunctionPath = path.join(getPaths().api.functions, 'auth.ts')
    const webPackageJsonPath = path.join(getPaths().web.base, 'package.json')
    const apiPackageJsonPath = path.join(getPaths().base, 'api', 'package.json')

    const generate = async ({ webauthn = false, oauth = false }) => {
      vol.fromJSON({
        [authFunctionPath]:
          'const authHandler = new DbAuthHandler(event, context, {\n' +
          '  passwords: { enabled: false },\n' +
          '})\n',
        [webPackageJsonPath]: '{}',
        [apiPackageJsonPath]: oauth
          ? '{ "dependencies": { "@cedarjs/auth-dbauth-oauth": "1.0.0" } }'
          : '{}',
      })

      await dbAuth.handler({
        typescript: true,
        usernameLabel: 'email',
        webauthn,
        listr2: { silentRendererCondition: true },
      })
    }

    const readPage = (name: string) => {
      const file = path.join(getPaths().web.pages, `${name}/${name}.tsx`)
      return fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : undefined
    }

    const readPages = () =>
      ['LoginPage', 'SignupPage', 'PasskeysPage'].map(readPage)

    const lastMessage = () =>
      String(vi.mocked(console).log.mock.calls.at(-1)?.[0])

    it.each([
      { webauthn: true, oauth: false },
      { webauthn: false, oauth: true },
      { webauthn: true, oauth: true },
    ])('creates pages without password fields for %j', async (options) => {
      await generate(options)

      const pages = readPages()
      expect(pages).toMatchSnapshot()
      expect(pages.join('')).not.toMatch(/PasswordField|routes.forgotPassword/)

      const routes = fs.readFileSync(getPaths().web.routes, 'utf-8')
      expect(routes).toContain('LoginPage')
      expect(routes).toContain('SignupPage')

      for (const name of ['Forgot', 'Reset', 'Change']) {
        expect(readPage(`${name}PasswordPage`)).toBeUndefined()
        expect(routes).not.toContain(`${name}PasswordPage`)
        expect(lastMessage()).not.toContain(`${name}PasswordPage`)
      }
    })

    it('creates no pages when there is no other way to log in', async () => {
      await generate({})

      expect(lastMessage()).toMatch('no other way to log in')
      expect(readPages()).toEqual([undefined, undefined, undefined])
    })

    it('ignores other options that are turned off, and comments', async () => {
      vol.fromJSON({
        [authFunctionPath]:
          '// passwords: { enabled: false },\n' +
          'passwords: { enabled: true },\n' +
          'signup: { enabled: false },\n',
      })

      await dbAuth.handler({
        typescript: true,
        usernameLabel: 'email',
        passwordLabel: 'password',
        webauthn: false,
        listr2: { silentRendererCondition: true },
      })

      expect(readPage('LoginPage')).toContain('PasswordField')
      expect(readPage('ForgotPasswordPage')).toBeDefined()
    })
  })

  describe('when the app uses email links', () => {
    const pages = ['LoginPage', 'SignupPage', 'EmailLinkPage', 'PasskeysPage']

    const readPage = (name: string) => {
      const file = path.join(getPaths().web.pages, `${name}/${name}.tsx`)
      return fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : ''
    }

    const generate = async (options: {
      passwords: boolean
      webauthn: boolean
      emailLink?: string
      skipEmailLink?: boolean
    }) => {
      const { passwords, emailLink = 'emailLink: emailLinkOptions,' } = options

      vol.fromJSON({
        [path.join(getPaths().api.functions, 'auth.ts')]:
          `  ${emailLink}\n  passwords: { enabled: ${passwords} },\n`,
      })

      await dbAuth.handler({
        typescript: true,
        usernameLabel: 'epostadress',
        passwordLabel: 'password',
        webauthn: options.webauthn,
        skipEmailLink: options.skipEmailLink,
        listr2: { silentRendererCondition: true },
      })
    }

    it.each([
      { passwords: true, webauthn: true },
      { passwords: false, webauthn: false },
    ])('creates pages that use them for %j', async (options) => {
      await generate(options)

      expect(pages.map(readPage)).toMatchSnapshot()
      expect(fs.readFileSync(getPaths().web.routes, 'utf-8')).toContain(
        '<Route path="/email-link" page={EmailLinkPage} name="emailLink" />',
      )
      expect(vi.mocked(console).log.mock.calls.at(-1)?.[0]).toContain(
        'EmailLinkPage',
      )
    })

    it.each([
      { passwords: true, webauthn: true },
      { passwords: true, webauthn: false },
      { passwords: false, webauthn: true },
      { passwords: false, webauthn: false },
    ])('only has the fields and buttons that work for %j', async (options) => {
      const { passwords, webauthn } = options
      await generate(options)

      const [login, signup, emailLink, passkeys] = pages.map(readPage)

      // The links are sent to the username, whatever its label is
      expect(login).toContain('<EmailField')
      expect(login).toContain('sendEmailLink(email)')
      expect(login.includes('<PasswordField')).toBe(passwords)
      expect(login.includes('Sign in with a passkey')).toBe(webauthn)

      // The api refuses other signups
      expect(signup).toContain('sendEmailLink(email)')
      expect(signup).not.toMatch(/signUp|PasswordField|passkey/)

      // Users who don't want a password have to be able to use a passkey instead
      expect(emailLink.includes('<PasswordField')).toBe(passwords)
      expect(emailLink.includes('Sign up with a passkey instead')).toBe(
        passwords && webauthn,
      )
      expect(emailLink.includes('Add a passkey')).toBe(webauthn)

      expect(passkeys.includes('sendEmailLink(email)')).toBe(webauthn)
    })

    it('skips the page for the link with skipEmailLink', async () => {
      await generate({ passwords: true, webauthn: false, skipEmailLink: true })

      expect(readPage('EmailLinkPage')).toBe('')
      expect(fs.readFileSync(getPaths().web.routes, 'utf-8')).not.toContain(
        'EmailLinkPage',
      )
    })

    it.each([
      '// emailLink: emailLinkOptions,',
      'emailLink: { enabled: false },',
    ])('does not use them when the option is %s', async (emailLink) => {
      await generate({ passwords: true, webauthn: false, emailLink })

      expect(readPage('EmailLinkPage')).toBe('')
      expect(readPage('LoginPage')).not.toContain('sendEmailLink')
    })
  })

  describe('username and password fields', () => {
    const variants = [
      { variant: 'default', options: { webauthn: false, oauth: false } },
      { variant: 'WebAuthn', options: { webauthn: true, oauth: false } },
      { variant: 'OAuth', options: { webauthn: false, oauth: true } },
      {
        variant: 'WebAuthn and OAuth',
        options: { webauthn: true, oauth: true },
      },
    ]

    async function generatePages(options: dbAuth.DbAuthFilesOptions) {
      const files = await dbAuth.files({ typescript: true, ...options })
      const getPage = (name: string) =>
        files[
          path.normalize(`/path/to/project/web/src/pages/${name}/${name}.tsx`)
        ]

      return {
        login: getPage('LoginPage'),
        signup: getPage('SignupPage'),
        forgotPassword: getPage('ForgotPasswordPage'),
      }
    }

    // Returns the opening tag of the field with the given name
    function getField(page: string, name: string) {
      return page.match(new RegExp(`<\\w+Field\\s+name="${name}"[^>]*>`))?.[0]
    }

    it.each(variants)(
      'uses an email field for an email label ($variant)',
      async ({ options }) => {
        const pages = await generatePages({
          ...options,
          usernameLabel: 'Email',
        })

        for (const page of Object.values(pages)) {
          const field = getField(page, 'email')
          expect(field).toMatch(/^<EmailField\s/)
          expect(field).toMatch(/autoComplete="username( webauthn)?"/)
          expect(page).not.toContain('TextField')
        }
      },
    )

    it.each(variants)(
      'uses a text field for a non-email label ($variant)',
      async ({ options }) => {
        const pages = await generatePages({
          ...options,
          usernameLabel: 'Nickname',
        })

        for (const page of Object.values(pages)) {
          const field = getField(page, 'nickname')
          expect(field).toMatch(/^<TextField\s/)
          expect(field).toMatch(/autoComplete="username( webauthn)?"/)
          expect(page).not.toContain('EmailField')
        }
      },
    )

    it.each(variants)(
      'asks for the current password on login and a new one on signup ($variant)',
      async ({ options }) => {
        const { login, signup } = await generatePages(options)

        expect(getField(login, 'password')).toContain(
          'autoComplete="current-password"',
        )
        expect(getField(signup, 'password')).toContain(
          'autoComplete="new-password"',
        )
      },
    )

    it('lets the browser offer passkeys only on the WebAuthn login page', async () => {
      const passkeys = 'autoComplete="username webauthn"'
      const { login, signup, forgotPassword } = await generatePages({
        webauthn: true,
      })
      const { login: passwordLogin } = await generatePages({ webauthn: false })

      expect(login).toContain(passkeys)
      expect(signup).not.toContain(passkeys)
      expect(forgotPassword).not.toContain(passkeys)
      expect(passwordLogin).not.toContain(passkeys)
    })

    it.each(variants)(
      'only has the ways to log in and sign up that are enabled ($variant)',
      async ({ options }) => {
        const { login, signup } = await generatePages(options)

        expect(login.includes('Sign in with a passkey')).toBe(options.webauthn)
        expect(signup.includes('Sign up with a passkey')).toBe(options.webauthn)

        for (const page of [login, signup]) {
          expect(page.includes('Continue with Google')).toBe(options.oauth)
          expect(page.includes('Continue with GitHub')).toBe(options.oauth)
        }

        expect(login.includes('getOAuthError(')).toBe(options.oauth)
      },
    )

    it.each(['email', 'E-mail', 'Email address', 'emailAddress'])(
      'treats "%s" as an email label',
      async (usernameLabel) => {
        const { login } = await generatePages({ usernameLabel })

        expect(login).toContain('<EmailField')
      },
    )

    it.each(['Username or email', 'Email or username', 'Email/phone'])(
      'does not treat "%s" as an email label',
      async (usernameLabel) => {
        const { login } = await generatePages({ usernameLabel })

        expect(login).not.toContain('EmailField')
      },
    )
  })

  describe('imports', () => {
    const booleans = [false, true]
    const variants = booleans.flatMap((passwords) =>
      booleans.flatMap((webauthn) =>
        booleans.flatMap((oauth) =>
          booleans.map((emailLinks) => ({
            passwords,
            webauthn,
            oauth,
            emailLinks,
          })),
        ),
      ),
    )

    it.each(
      // There has to be some way to log in
      variants.filter((variant) => Object.values(variant).some(Boolean)),
    )('from Cedar are sorted and in one group for %j', async (options) => {
      const files = await dbAuth.files({ typescript: true, ...options })
      const pages = Object.entries(files).filter(([file]) =>
        file.endsWith('Page.tsx'),
      )

      expect(pages.length).toBeGreaterThan(0)

      for (const [file, content] of pages) {
        const cedarGroups = content
          .split('\n\n')
          .filter((group) => group.includes("from '@cedarjs/"))
        const sources = Array.from(
          content.matchAll(/from '(@cedarjs\/.*)'/g),
          (match) => match[1],
        )

        expect(cedarGroups, file).toHaveLength(1)
        expect(sources, file).toEqual([...sources].sort())
      }
    })
  })

  describe('the scaffold CSS file', () => {
    const scaffoldCssPath = path.normalize(
      '/path/to/project/web/src/scaffold.css',
    )

    it('is plain CSS in apps without Tailwind', async () => {
      const files = await dbAuth.files({})

      expect(files[scaffoldCssPath]).toContain('.rw-scaffold')
      expect(files[scaffoldCssPath]).not.toContain('@apply')
    })

    it('uses Tailwind in apps that have it', async () => {
      fs.writeFileSync(
        path.join(getPaths().web.base, 'package.json'),
        JSON.stringify({ devDependencies: { tailwindcss: '^4.3.3' } }),
      )

      const files = await dbAuth.files({})

      expect(files[scaffoldCssPath]).toContain('.rw-scaffold')
      expect(files[scaffoldCssPath]).toContain('@apply')
    })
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
        if (prompt.state.message.includes('with passkeys')) {
          correctPrompt = true
        }
        prompt.submit()
      })

      await dbAuth.handler({
        enquirer: customEnquirer,
        listr2: { silentRendererCondition: true },
      })
      expect(correctPrompt).toBe(true)

      const loginPage = fs.readFileSync(
        path.normalize(
          '/path/to/project/web/src/pages/LoginPage/LoginPage.jsx',
        ),
        'utf-8',
      )
      expect(loginPage).not.toContain('Sign in with a passkey')
      mockConsoleLog.mockRestore()
    })

    it('generates a login page with passkeys when answering Yes', async () => {
      const mockConsoleLog = vi
        .spyOn(console, 'log')
        .mockImplementation(() => {})

      const customEnquirer = new Enquirer()
      customEnquirer.on('prompt', (prompt) => {
        if (prompt.state.message.includes('with passkeys')) {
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

      const loginPage = fs.readFileSync(
        path.normalize(
          '/path/to/project/web/src/pages/LoginPage/LoginPage.jsx',
        ),
        'utf-8',
      )
      expect(loginPage).toContain('Sign in with a passkey')
      mockConsoleLog.mockRestore()
    })

    it('does not prompt for webauthn when flag is given', async () => {
      let correctPrompt = false

      const customEnquirer = new Enquirer({ show: false })
      customEnquirer.on('prompt', (prompt) => {
        if (prompt.state.message.includes('with passkeys')) {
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
        if (prompt.state.message.includes('with passkeys')) {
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

    it('produces the correct files with both webAuthn and oauth enabled', async () => {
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
      expect(loginPage).toContain('Sign in with a passkey')
      expect(loginPage).toContain('Continue with Google')
      expect(loginPage).toMatchSnapshot()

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

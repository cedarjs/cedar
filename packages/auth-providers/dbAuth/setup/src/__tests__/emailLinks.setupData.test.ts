import type fs from 'node:fs'
import path from 'node:path'

import { fs as memfs, vol } from 'memfs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('node:fs', async () => ({ ...memfs, default: memfs }))

vi.mock('@cedarjs/cli-helpers/paths', () => ({
  getPaths: () => ({ api: { functions: '/cedar-app/api/src/functions' } }),
}))

vi.mock('@cedarjs/cli-helpers/colors', () => ({
  colors: { warning: (str: string) => str },
}))

vi.mock('../shared', () => ({ addModels: vi.fn(), hasModel: vi.fn() }))

import { renderAuthTemplate } from '../../../../../cli-helpers/src/auth/authFiles.js'
import { createEmailLinkModelTask } from '../emailLinks.setupData'
import { addModels, hasModel } from '../shared'

const actualFs = await vi.importActual<typeof fs>('node:fs')
const authFunctionPath = '/cedar-app/api/src/functions/auth.ts'

function render(file: string, flags: { webAuthn: boolean; oauth: boolean }) {
  const template = path.resolve(__dirname, '../templates/api', file)

  return renderAuthTemplate(actualFs.readFileSync(template, 'utf-8'), {
    ...flags,
    emailLinks: true,
  })
}

describe('generated auth function with email links', () => {
  it('matches snapshot', () => {
    expect(
      render('functions/auth.ts.template', { webAuthn: false, oauth: false }),
    ).toMatchSnapshot()
  })

  it('gets the address of the site from getSiteUrl() everywhere', () => {
    const content = render('functions/auth.ts.template', {
      webAuthn: true,
      oauth: true,
    })

    expect(content).toContain("import { getSiteUrl } from '@cedarjs/api'")
    expect(content).toContain('`${getSiteUrl()}/reset-password?')
    expect(content).toContain('`${getSiteUrl()}/email-link?')
    expect(content).toContain('`${getSiteUrl()}/.api/functions`')
    expect(content).toContain('domain: new URL(getSiteUrl()).hostname,')
    expect(content).toContain('origin: getSiteUrl(),')
    expect(content).not.toContain('server.com')
    expect(content).not.toContain('localhost:8910')
  })

  it('has no passkey in signup.handler(), because signup needs a link', () => {
    const content = render('functions/auth.ts.template', {
      webAuthn: true,
      oauth: true,
    })

    expect(content).toContain("emailLinkModelAccessor: 'emailLink'")
    expect(content).toContain("credentialModelAccessor: 'userCredential'")
    expect(content).toContain('OAuthHandler')
    expect(content).not.toContain('passkey?.credential')
  })

  it('makes the email address available to the passkeys page', () => {
    expect(
      render('lib/auth.ts.template', { webAuthn: false, oauth: false }),
    ).toContain('select: { id: true, email: true }')
  })
})

describe('createEmailLinkModelTask', () => {
  const run = async () => {
    const notes: string[] = []
    await createEmailLinkModelTask(notes).task()
    return notes.join('\n')
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vol.reset()
    vol.fromJSON({
      [authFunctionPath]: render('functions/auth.ts.template', {
        webAuthn: false,
        oauth: false,
      }),
    })
  })

  it('adds the model, in a file of its own if the schema is a directory', async () => {
    vi.mocked(hasModel).mockResolvedValue(false)

    const notes = await run()

    expect(addModels).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('model EmailLink {'),
      'emailLink.prisma',
    )
    expect(notes).toContain('yarn cedar prisma migrate dev')
    expect(notes).toContain('emailLinkOptions.handler()')
  })

  it('keeps a model that is already there', async () => {
    vi.mocked(hasModel).mockResolvedValue(true)

    const notes = await run()

    expect(addModels).not.toHaveBeenCalled()
    expect(notes).not.toContain('prisma migrate')
  })

  it.each([
    'new DbAuthHandler(event, context, { db })',
    'const options = {\n  emailLink: { enabled: false },\n}',
  ])('tells users to turn on email links in: %s', async (authFunction) => {
    vol.fromJSON({ [authFunctionPath]: authFunction })

    expect(await run()).toContain('Your auth function was not overwritten')
  })
})

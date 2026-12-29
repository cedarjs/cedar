import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'

import { loginAsTestUser, signUpTestUser } from '../../shared/common.js'

const testUser = {
  email: 'testuser@bazinga.com',
  password: 'test-password-123',
  fullName: 'Test User',
}

test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage()

  await signUpTestUser({ page, ...testUser })

  await page.close()
})

test('useAuth hook, auth redirects checks', async ({ page }) => {
  await page.goto('/profile')

  // To check redirects to the login page
  await expect(page).toHaveURL(
    `http://127.0.0.1:8910/login?redirectTo=/profile`,
  )

  await loginAsTestUser({ page, ...testUser })

  await page.goto('/profile')

  const usernameRow = await page.waitForSelector('*css=tr >> text=EMAIL')
  expect(await usernameRow.innerHTML()).toBe(
    '<td>EMAIL</td><td>testuser@bazinga.com</td>',
  )

  const isAuthenticatedRow = await page.waitForSelector(
    '*css=tr >> text=isAuthenticated',
  )
  expect(await isAuthenticatedRow.innerHTML()).toBe(
    '<td>isAuthenticated</td><td>true</td>',
  )

  const isAdminRow = await page.waitForSelector('*css=tr >> text=Is Admin')
  expect(await isAdminRow.innerHTML()).toBe('<td>Is Admin</td><td>false</td>')

  await page.goto('/')
  await page.getByText('Log Out').click()
  await expect(page.getByText('Log In')).toBeVisible()
})

// The pages that `cedar generate dbAuth` creates for signed-out users
const signedOutPages = [
  { path: '/login', field: 'Username' },
  { path: '/signup', field: 'Username' },
  { path: '/forgot-password', field: 'Username' },
  { path: '/reset-password?resetToken=abc', field: 'New Password' },
]

for (const { path, field } of signedOutPages) {
  test(`${path} sends a signed-in user home without showing the form`, async ({
    page,
  }) => {
    await loginAsTestUser({ page, ...testUser })

    // Without a delay the session is known before React shows the page, so
    // there would be no time for a form to appear in
    await page.route(/method=getToken/, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1000))
      await route.continue()
    })

    // Notices a form that's only in the document for a moment. The redirect
    // happens in the browser, so what's recorded here is still there after it
    await page.addInitScript(() => {
      new MutationObserver(() => {
        if (document.querySelector('form')) {
          document.documentElement.dataset.formSeen = 'true'
        }
      }).observe(document, { childList: true, subtree: true })
    })

    await page.goto(path)
    await page.waitForURL('/')

    await expect(page.getByText('Log Out')).toBeVisible()
    await expect(page.locator('html')).not.toHaveAttribute('data-form-seen')
  })

  test(`${path} focuses the form's first field for a signed-out user`, async ({
    page,
  }) => {
    // The reset password page disables its field if the token isn't valid, and
    // a disabled field can't have focus
    await page.route(/\/auth$/, async (route) => {
      if (route.request().postDataJSON()?.method === 'validateResetToken') {
        await route.fulfill({ json: {} })
      } else {
        await route.continue()
      }
    })

    await page.goto(path)

    await expect(page.getByLabel(field)).toBeFocused()
  })
}

const unauthenticatedFunctions = [
  { name: 'hello', route: '/.api/functions/hello', data: 'hello from cedar' },
  {
    name: 'legacyHello',
    route: '/.api/functions/legacyHello',
    data: 'hello from legacy handler',
  },
]

for (const fn of unauthenticatedFunctions) {
  test(`${fn.name} ignores an auth-provider header with no token`, async ({
    request,
  }) => {
    const response = await request.get(fn.route, {
      headers: { 'auth-provider': 'dbAuth' },
    })

    expect(response.status()).toBe(200)
    expect((await response.json()).data).toBe(fn.data)
  })

  test(`${fn.name} ignores an API key sent with no auth scheme`, async ({
    request,
  }) => {
    const response = await request.get(fn.route, {
      headers: {
        'auth-provider': 'dbAuth',
        // Not `<scheme> <token>`, so it can't be parsed as an auth header
        authorization: 'some-raw-api-key',
      },
    })

    expect(response.status()).toBe(200)
    expect((await response.json()).data).toBe(fn.data)
  })
}

const post = {
  title: 'Hello world! Soft kittens are the best.',
  body: 'Bazinga, bazinga, bazinga',
  authorId: '5d4e5f9f-3c2b-5e6d-9d8e-0f1a2b3c4d5e',
}

test('requireAuth graphql checks', async ({ page }) => {
  // Try to create a post as an anonymous user.
  await createNewPost({ page })

  await expect(
    page
      .locator('.rw-form-error-title')
      .locator("text=You don't have permission to do that"),
  ).toBeVisible()

  await page.goto('/')

  await expect(page.getByText(post.title)).not.toBeVisible()

  // Now log in and try again.
  await loginAsTestUser({ page, ...testUser })

  await createNewPost({ page })

  await page.goto('/')

  await expect(page.getByText(post.title)).toBeVisible()

  // Delete the post to keep this test idempotent.
  // Clicking "Delete" opens a confirmation dialog that we have to accept.
  await page.goto('/posts')

  page.once('dialog', (dialog) => dialog.accept())

  await page
    .getByRole('row')
    .filter({ has: page.getByText(post.title) })
    .getByRole('button', { name: 'Delete' })
    .click()
})

async function createNewPost({ page }: { page: Page }) {
  await page.goto('/posts/new')

  await page.getByLabel('Title').fill(post.title)
  await page.getByLabel('Body').fill(post.body)
  await page.getByLabel('Author id').fill(post.authorId)

  await page.getByRole('button', { name: 'Save' }).click()
}

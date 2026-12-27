import { expect } from '@playwright/test'
import type { PlaywrightTestArgs, Request } from '@playwright/test'

export async function smokeTest({ page }: PlaywrightTestArgs) {
  await page.goto('/')

  // Check that the blog posts load. We're deliberately not checking their titles because we edit them in other tests.
  await expect(
    page.getByText(
      'Meh waistcoat succulents umami asymmetrical, hoodie post-ironic paleo chillwave ',
    ),
  ).toBeVisible()
  await expect(
    page.getByText(
      'Raclette shoreditch before they sold out lyft. Ethical bicycle rights meh prism ',
    ),
  ).toBeVisible()
  await expect(
    page.getByText(
      "I'm baby single- origin coffee kickstarter lo - fi paleo skateboard.Tumblr hasht",
    ),
  ).toBeVisible()

  // CSS checks. We saw this break when we switched bundlers, so while it's not comprehensive, it's at least something.
  // While playwright recommends against using locators that are too-closely tied to the DOM, `#cedar-app` is a stable ID.
  const bgBlue700 = 'oklch(0.488 0.243 264.376)'
  await expect(page.locator('#cedar-app > header')).toHaveCSS(
    'background-color',
    bgBlue700,
  )

  const textBlue400 = 'oklch(0.707 0.165 254.624)'
  await expect(page.getByRole('link', { name: 'Cedar Blog' })).toHaveCSS(
    'color',
    textBlue400,
  )

  // Check the about page.
  await page.getByRole('link', { name: 'About', exact: true }).click()
  expect(page.url()).toBe('http://127.0.0.1:8910/about')
  await expect(
    page.getByText(
      'This site was created to demonstrate my mastery of Cedar: Look on my works, ye',
    ),
  ).toBeVisible()

  // Check the contact us page.
  await page.getByRole('link', { name: 'Contact Us' }).click()
  expect(page.url()).toBe('http://127.0.0.1:8910/contact')

  // Check the admin page.
  await page.getByRole('link', { name: 'Admin' }).click()
  expect(page.url()).toBe('http://127.0.0.1:8910/posts')
}

interface AuthUtilsParams {
  email?: string
  password?: string
  fullName?: string
  page: PlaywrightTestArgs['page']
  redirectUrl?: string
}

export const signUpTestUser = async ({
  page,
  email = 'testuser@bazinga.com',
  password = 'test-password-123',
  fullName = 'Test User',
}: AuthUtilsParams) => {
  await page.goto('/signup')

  await page.getByLabel('Username').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByLabel('Full Name').fill(fullName)

  await page.getByRole('button', { name: 'Sign Up' }).click()

  // Wait for either...
  // - signup to succeed and redirect to the home page
  // - an error message to appear in a toast
  await Promise.race([
    page.waitForURL('/'),
    expect(
      page.getByText(`Username \`${email}\` already in use`),
    ).toBeVisible(),
  ])
}

export const loginAsTestUser = async ({
  page,
  email = 'testuser@bazinga.com',
  password = 'test-password-123',
  redirectUrl = '/',
}: AuthUtilsParams) => {
  await page.goto('/login')

  await page.getByLabel('Username').fill(email)
  await page.getByLabel('Password').fill(password)

  await page.waitForTimeout(300)

  // A failed request to the auth function (like a response body the browser
  // can't decode) leaves the login page stuck, so it's reported right away
  // rather than as a `waitForURL` timeout
  let rejectOnAuthFailure: (request: Request) => void = () => {}
  const authRequestFailure = new Promise<never>((_resolve, reject) => {
    rejectOnAuthFailure = (request) => {
      if (new URL(request.url()).pathname.endsWith('/auth')) {
        reject(
          new Error(
            `Login failed. ${request.method()} ${request.url()} failed: ` +
              (request.failure()?.errorText ?? 'unknown error'),
          ),
        )
      }
    }
  })
  // Marks the rejection as handled, for a failure that happens before the
  // race below is awaited
  authRequestFailure.catch(() => {})
  page.on('requestfailed', rejectOnAuthFailure)

  try {
    await page.getByRole('button', { name: 'Login' }).click()
    await Promise.race([page.waitForURL(redirectUrl), authRequestFailure])
  } finally {
    page.off('requestfailed', rejectOnAuthFailure)
  }
}

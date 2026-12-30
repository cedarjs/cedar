import { test, expect } from '@playwright/test'

test('Scaffolded edit forms start with fresh data', async ({ page }) => {
  const title = page.getByLabel('Title')
  const editLink = page.getByTitle('Edit post 1', { exact: true })

  // Render the form once, to get the post into the Apollo cache
  await page.goto('/posts')
  await editLink.click()
  await expect(title).toHaveValue(/.+/)

  await page.getByRole('link', { name: 'Posts', exact: true }).click()
  await expect(page).toHaveURL('/posts')

  // Answer as if someone else has changed the title. The database is left as it
  // is, because other smoke tests check the titles of its posts
  await page.route('**/graphql', async (route) => {
    if (route.request().postDataJSON()?.operationName !== 'EditPostById') {
      return route.fallback()
    }

    const response = await route.fetch()
    const json = await response.json()
    json.data.post.title = 'Changed by someone else'

    return route.fulfill({ response, json })
  })

  const freshAnswer = page.waitForResponse(
    (response) =>
      response.request().postDataJSON()?.operationName === 'EditPostById',
  )
  await editLink.click()
  await freshAnswer

  await expect(title).toHaveValue('Changed by someone else')
})

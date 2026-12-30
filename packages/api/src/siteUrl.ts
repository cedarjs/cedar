/**
 * Returns the public address of the web side, like `https://example.com`.
 * Use it for links in emails, and everywhere else the api side needs to know
 * where the site is.
 *
 * The address is always an origin, with no path or slash at the end. It comes
 * from the first of these that applies:
 *
 * 1. The `SITE_URL` environment variable
 * 2. `http://localhost:8910` in development and in tests
 * 3. What Netlify and Vercel say the address is
 *
 * The request isn't used, because its headers are sent by the client. With an
 * address from there, anyone could make your app send emails with links to
 * their own site.
 *
 * @throws If the address isn't known, or isn't valid
 */
export function getSiteUrl(): string {
  if (process.env.SITE_URL) {
    return toOrigin(process.env.SITE_URL, 'SITE_URL')
  }

  if (
    process.env.NODE_ENV === 'development' ||
    process.env.NODE_ENV === 'test'
  ) {
    return 'http://localhost:8910'
  }

  const siteUrl = getNetlifySiteUrl() ?? getVercelSiteUrl()

  if (siteUrl) {
    return siteUrl
  }

  throw new Error(
    "The address of your site isn't known. Set the SITE_URL environment " +
      'variable to it, for example SITE_URL=https://example.com. See ' +
      'https://cedarjs.com/docs/deploy/introduction#the-address-of-your-site',
  )
}

/**
 * `URL` is the address of the main site, also in Deploy Previews. Functions don't
 * get the address of the preview.
 */
function getNetlifySiteUrl() {
  // `URL` could be anything on other hosts. `SITE_ID` is the only other variable
  // in functions that tells that it's Netlify
  if (!process.env.SITE_ID || !process.env.URL) {
    return undefined
  }

  return toOrigin(process.env.URL, 'URL')
}

/** Vercel's variables have no protocol. Sites are always served with https */
function getVercelSiteUrl() {
  const name =
    process.env.VERCEL_ENV === 'production'
      ? 'VERCEL_PROJECT_PRODUCTION_URL'
      : process.env.VERCEL_BRANCH_URL
        ? 'VERCEL_BRANCH_URL'
        : 'VERCEL_URL'
  const domain = process.env[name]

  return domain ? toOrigin(`https://${domain}`, name) : undefined
}

function toOrigin(value: string, name: string) {
  const url = URL.canParse(value) ? new URL(value) : undefined

  // `href` has everything that's in the value, also a path or a password
  if (
    !url ||
    !['http:', 'https:'].includes(url.protocol) ||
    url.href !== `${url.origin}/`
  ) {
    throw new Error(
      `The ${name} environment variable has to be an address with http:// or ` +
        'https:// and no path, like https://example.com',
    )
  }

  return url.origin
}

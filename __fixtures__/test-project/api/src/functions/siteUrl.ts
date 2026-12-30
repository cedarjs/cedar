import { getSiteUrl } from '@cedarjs/api'

/** The Netlify and Vercel e2e tests compare this with the site's real address */
export async function handleRequest() {
  return Response.json({ siteUrl: getSiteUrl() })
}

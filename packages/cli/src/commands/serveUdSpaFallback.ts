import path from 'node:path'

/**
 * Creates the last middleware in the `cedar serve --ud` web server chain. It
 * handles every request that didn't match a file in web/dist or the API
 * prefix.
 *
 * Requests for a path under `/assets/` that has a file extension get a 404.
 * Those are requests for build output (like `/assets/AboutPage-12ab34cd.js`)
 * that isn't part of the current build, typically made by a browser that
 * holds HTML from a previous deploy. Answering with the SPA shell would give
 * the browser HTML where it expects a script or a stylesheet.
 *
 * All other requests get the SPA shell so client-side routing can take over.
 * That includes paths with an extension outside of `/assets/`, like
 * `/about.html`.
 *
 * This is a best guess. A client-side route under `/assets/` with an
 * extension in its path gets a 404 instead of the SPA shell.
 *
 * The Fastify web server (`@cedarjs/fastify-web`) applies the same rule.
 */
export function createSpaFallback(spaHtml: string) {
  return (req: Request) => {
    const { pathname } = new URL(req.url, 'http://localhost')
    const requestHasExtension = !!path.extname(pathname)

    if (requestHasExtension && pathname.startsWith('/assets/')) {
      return new Response('Not Found', { status: 404 })
    }

    const headers = { 'Content-Type': 'text/html' }
    return new Response(spaHtml, { headers })
  }
}

import { describe, it, expect } from 'vitest'

import { createSpaFallback } from '../serveUdSpaFallback.ts'

const spaHtml = '<!DOCTYPE html><html><body><div id="app"></div></body></html>'

function request(pathAndQuery: string) {
  const spaFallback = createSpaFallback(spaHtml)
  return spaFallback(new Request('http://localhost:8910' + pathAndQuery))
}

async function expectSpaShell(response: Response) {
  expect(response.status).toBe(200)
  expect(response.headers.get('Content-Type')).toBe('text/html')
  expect(await response.text()).toBe(spaHtml)
}

describe('createSpaFallback', () => {
  it('returns 404 for a missing file in /assets/', async () => {
    const response = request('/assets/AboutPage-abc12345.js')

    expect(response.status).toBe(404)
    expect(await response.text()).toBe('Not Found')
  })

  it('returns 404 for a missing file in a subdirectory of /assets/', () => {
    expect(request('/assets/fonts/inter-abc12345.woff2').status).toBe(404)
  })

  it('ignores the query string when looking for an extension', async () => {
    expect(request('/assets/index-abc12345.css?v=1').status).toBe(404)
    await expectSpaShell(request('/assets/client-side-route?file=a.js'))
  })

  it('returns the SPA shell for /assets/ paths without an extension', async () => {
    await expectSpaShell(request('/assets/client-side-route'))
  })

  it('returns the SPA shell for client-side routes', async () => {
    await expectSpaShell(request('/'))
    await expectSpaShell(request('/about'))
    await expectSpaShell(request('/posts/123'))
  })

  it('returns the SPA shell for paths with an extension outside of /assets/', async () => {
    await expectSpaShell(request('/about.html'))
    await expectSpaShell(request('/images/missing.png'))
    await expectSpaShell(request('/my/assets/missing.js'))
  })
})

import { beforeAll, describe, expect, it } from 'vitest'
import { $ } from 'zx'

import {
  autoStop,
  cedar,
  buildFixture,
  pollForReady,
  reservePort,
  sleep,
} from './vitest.setup.mjs'

async function fetchJson(url: string, init?: RequestInit) {
  const res = await fetch(url, init)
  const text = await res.text()
  try {
    return { status: res.status, body: JSON.parse(text) }
  } catch {
    return { status: res.status, body: text }
  }
}

describe('cedar serve api --ud', () => {
  // Build the fixture once before all tests so the build time is not counted
  // against the per-test timeout budget. On a cold CI runner the build can
  // take 60–90 s by itself.
  beforeAll(async () => {
    await buildFixture()
  }, 180_000)

  it('serves API functions, legacy handlers, and GraphQL', async () => {
    // Ports are reserved per test rather than hardcoded, so a server that
    // outlives another test can't stop this one from binding.
    const API_PORT = await reservePort()
    const WEB_PORT = await reservePort()

    // NOTE: `cedar serve --ud` does not exist yet, so we start the API and
    // web servers separately. When both-side UD serving lands, simplify this
    // to a single command.
    // 1. Start the UD API server, keeping its output for steps 8 and 9. The
    // server inherits NODE_ENV=test from Vitest, where Cedar's logger is
    // silent, so LOG_LEVEL turns error and request logs back on
    const apiServer = autoStop(
      $({
        env: { ...process.env, LOG_LEVEL: 'info' },
      })`yarn node ${cedar} serve api --ud --port ${API_PORT}`,
    )
    let apiOutput = ''
    apiServer.stdout.on('data', (chunk: Buffer) => {
      apiOutput += chunk.toString()
    })

    // 2. Start the web server
    autoStop($`yarn node ${cedar} serve web --port ${WEB_PORT}`)

    // 3. Wait for both servers to be ready
    await pollForReady(`http://localhost:${API_PORT}/hello`)
    await pollForReady(`http://localhost:${WEB_PORT}/`)

    // 4. Native handleRequest function (direct API port)
    const helloRes = await fetchJson(`http://localhost:${API_PORT}/hello`)
    expect(helloRes.status).toEqual(200)
    expect(helloRes.body).toEqual({ data: 'hello from cedar' })

    // 5. Legacy handler function (direct API port)
    const legacyRes = await fetchJson(
      `http://localhost:${API_PORT}/legacyHello`,
    )
    expect(legacyRes.status).toEqual(200)
    expect(legacyRes.body).toEqual({ data: 'hello from legacy handler' })

    // 6. GraphQL endpoint (direct API port)
    const gqlRes = await fetchJson(`http://localhost:${API_PORT}/graphql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: '{ hello }' }),
    })
    expect(gqlRes.status).toEqual(200)
    expect(gqlRes.body).toMatchObject({
      data: { hello: 'Hello from Cedar GraphQL' },
    })

    // 6b. GraphQL with an auth-provider cookie, on a fixture that has no auth
    // set up. A stale cookie left on localhost by another project is enough to
    // send this. Auth state then has to be resolved after the body has been
    // read, which used to fail with `Exception in getAuthenticationContext:
    // unusable`
    const gqlAuthProviderRes = await fetchJson(
      `http://localhost:${API_PORT}/graphql`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          cookie: 'auth-provider=dbAuth',
        },
        body: JSON.stringify({ query: '{ hello }' }),
      },
    )
    expect(gqlAuthProviderRes.status).toEqual(200)
    expect(gqlAuthProviderRes.body).toMatchObject({
      data: { hello: 'Hello from Cedar GraphQL' },
    })

    // 7. Web route should return the SPA shell
    const webRes = await fetch(`http://localhost:${WEB_PORT}/`)
    expect(webRes.status).toEqual(200)
    const webText = await webRes.text()
    expect(webText).toContain('<div id="cedar-app">')
    expect(webText).toContain('<script type="module"')

    // 8. A function that throws gets an empty 500, and the error is logged as
    // JSON with the method, the path with query-string values redacted, and a
    // request id
    const boomRes = await fetch(
      `http://localhost:${API_PORT}/boom?token=secret-token`,
    )
    expect(boomRes.status).toEqual(500)
    expect(await boomRes.text()).toEqual('')

    // Only complete lines are parsed. The last element after splitting is
    // either empty or a line the server is still writing
    const logEntries = () =>
      apiOutput
        .split('\n')
        .slice(0, -1)
        .filter((line) => line.startsWith('{'))
        .map((line) => JSON.parse(line))
    const findBoomLog = () =>
      logEntries().find(
        (entry) => entry.err?.message === 'boom from the fixture',
      )
    const findRequestLog = (url: string) =>
      logEntries().find(
        (entry) => entry.msg === 'request completed' && entry.req?.url === url,
      )

    const start = Date.now()
    while (
      !(findBoomLog() && findRequestLog('/boom?token=[Redacted]')) &&
      Date.now() - start < 5_000
    ) {
      await sleep(100)
    }

    const boomLog = findBoomLog()
    expect(boomLog).toMatchObject({
      level: 50,
      msg: 'Unhandled error while handling a request',
      req: { method: 'GET', url: '/boom?token=[Redacted]' },
    })
    expect(boomLog.reqId).toEqual(expect.any(String))
    expect(apiOutput).not.toContain('secret-token')

    // 9. Every request is logged with its status and response time. The
    // request that threw is logged as a 500, with the same request id as its
    // error
    expect(findRequestLog('/boom?token=[Redacted]')).toMatchObject({
      level: 30,
      req: { method: 'GET' },
      res: { statusCode: 500 },
      responseTime: expect.any(Number),
      reqId: boomLog.reqId,
    })
    expect(findRequestLog('/legacyHello')).toMatchObject({
      res: { statusCode: 200 },
    })
    expect(findRequestLog('/graphql')).toMatchObject({
      req: { method: 'POST' },
      res: { statusCode: 200 },
    })
  }, 90_000)
})

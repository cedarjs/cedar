import http from 'node:http'
import type { AddressInfo } from 'node:net'

import express from 'express'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { StatusError } from '../../lib/StatusError.js'
import { createRscRequestHandler } from '../rscRequestHandler.js'

const mocks = vi.hoisted(() => ({
  decodeReply: vi.fn(),
  decodeReplyFromBusboy: vi.fn(),
  renderRscToStream: vi.fn(),
  resolveServerAction: vi.fn(),
}))

vi.mock('../../bundled/react-server-dom-webpack.server.js', () => ({
  decodeReply: mocks.decodeReply,
  decodeReplyFromBusboy: mocks.decodeReplyFromBusboy,
}))
vi.mock('../rscRenderer.js', () => ({
  renderRscToStream: mocks.renderRscToStream,
}))
vi.mock('../rscServerActions.js', () => ({
  resolveServerAction: mocks.resolveServerAction,
}))
vi.mock('../rscStudioHandlers.js', () => ({ sendRscFlightToStudio: vi.fn() }))

let server: http.Server
let baseUrl: string

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {})

  const app = express()
  app.use(
    '/rw-rsc',
    await createRscRequestHandler({
      // Without a router there's no middleware to invoke
      getMiddlewareRouter: vi.fn().mockResolvedValue(undefined),
    }),
  )

  server = http.createServer(app)
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  // The address is only a string for servers listening on a pipe or socket
  const { port } = server.address() as AddressInfo
  baseUrl = `http://127.0.0.1:${port}/rw-rsc/`
})

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve))
  vi.restoreAllMocks()
  Object.values(mocks).forEach((mock) => mock.mockReset())
})

function callAction(rscId: string, body: BodyInit) {
  const url = baseUrl + rscId + '?action_id=' + encodeURIComponent('/a.js#b')
  return fetch(url, { method: 'POST', headers: { 'rw-rsc': '1' }, body })
}

it.each(['_', '__cedarjs__Routes'])(
  'rejects unknown actions without parsing the body (rscId: %s)',
  async (rscId) => {
    mocks.resolveServerAction.mockRejectedValue(
      new StatusError('Server action not found', 404),
    )

    const responses = [
      await callAction(rscId, '["arg"]'),
      await callAction(rscId, new FormData()),
    ]

    expect(responses.map((response) => response.status)).toEqual([404, 404])
    expect(mocks.resolveServerAction).toHaveBeenCalledWith('/a.js#b')
    expect(mocks.decodeReply).not.toHaveBeenCalled()
    expect(mocks.decodeReplyFromBusboy).not.toHaveBeenCalled()
    expect(mocks.renderRscToStream).not.toHaveBeenCalled()
  },
)

it('executes known actions with the decoded arguments', async () => {
  mocks.resolveServerAction.mockResolvedValue(() => {})
  mocks.decodeReply.mockResolvedValue(['arg'])
  mocks.renderRscToStream.mockResolvedValue(new Response('flight').body)

  const response = await callAction('_', '["arg"]')

  expect(response.status).toBe(200)
  expect(await response.text()).toBe('flight')
  expect(mocks.renderRscToStream).toHaveBeenCalledWith({
    rscId: undefined,
    rsaId: '/a.js#b',
    args: ['arg'],
  })
})

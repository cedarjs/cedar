import fs from 'node:fs'
import path from 'path'
import { pathToFileURL } from 'url'

import type { FastifyInstance, FastifyServerOptions } from 'fastify'
import Fastify from 'fastify'

import type { GlobalContext } from '@cedarjs/context'
import { getAsyncStoreInstance } from '@cedarjs/context/dist/store'
import { serializeRequest } from '@cedarjs/fastify-web/dist/serializeRequest.js'
import { getPaths, getConfig } from '@cedarjs/project-config'

import type { FastifySideConfigFn } from './types.js'

// Exported for testing.
export const DEFAULT_OPTIONS = {
  logger: {
    level: process.env.NODE_ENV === 'development' ? 'debug' : 'info',
    serializers: { req: serializeRequest },
  },
}

let isServerConfigLoaded = false
let loadedServerConfigPath: string | undefined
let serverConfigFile: {
  config: FastifyServerOptions
  configureFastify: FastifySideConfigFn
} = {
  config: DEFAULT_OPTIONS,
  configureFastify: async (fastify, options) => {
    fastify.log.trace(
      options,
      `In configureFastify hook for side: ${options?.side}`,
    )
    return fastify
  },
}

export async function loadFastifyConfig() {
  // @TODO use require.resolve to find the config file
  // do we need to babel first?
  const serverConfigPath = path.join(
    getPaths().base,
    getConfig().api.serverConfig,
  )

  // If a server.config.js is not found, use the default
  // options set in packages/api-server/src/app.ts
  if (!fs.existsSync(serverConfigPath)) {
    return serverConfigFile
  }

  if (loadedServerConfigPath !== serverConfigPath) {
    isServerConfigLoaded = false
  }

  if (!isServerConfigLoaded) {
    console.log(`Loading server config from ${serverConfigPath}`)
    console.log(`Loading server config from URL file://${serverConfigPath}`)
    console.log(
      `Loading server config from URL ${pathToFileURL(serverConfigPath).href}`,
    )
    const config = await import(pathToFileURL(serverConfigPath).href)
    serverConfigFile = { ...config.default }
    loadedServerConfigPath = serverConfigPath
    isServerConfigLoaded = true
  }

  return serverConfigFile
}

export const createFastifyInstance = async (
  options?: FastifyServerOptions,
): Promise<FastifyInstance> => {
  const { config } = await loadFastifyConfig()

  const fastify = Fastify(options || config || DEFAULT_OPTIONS)

  // Ensure that each request has a unique global context
  fastify.addHook('onRequest', (_req, _reply, done) => {
    getAsyncStoreInstance().run(new Map<string, GlobalContext>(), done)
  })

  return fastify
}

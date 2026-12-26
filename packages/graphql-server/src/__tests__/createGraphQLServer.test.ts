import { vi, describe, expect, it } from 'vitest'

import { createLogger } from '@cedarjs/api/logger'

import { createGraphQLServer } from '../createGraphQLServer.js'

vi.mock('@cedarjs/realtime', () => ({
  useCedarRealtime: vi.fn(() => ({ name: 'useCedarRealtime' })),
}))

describe('createGraphQLServer smoke-test', () => {
  it('Should only require required parameters', async () => {
    const { logger, yoga } = await createGraphQLServer({
      loggerConfig: { logger: createLogger({}) },
      sdls: {},
      services: {},
    })

    expect(logger).toBeTruthy()
    expect(yoga).toBeTruthy()
  })

  it('should load the cedar realtime plugin when realtime options are given', async () => {
    const { useCedarRealtime } = await import('@cedarjs/realtime')

    const { logger, yoga } = await createGraphQLServer({
      loggerConfig: { logger: createLogger({}) },
      sdls: {},
      services: {},
      realtime: { subscriptions: {} },
    })

    expect(useCedarRealtime).toHaveBeenCalledWith({ subscriptions: {} })
    expect(logger).toBeTruthy()
    expect(yoga).toBeTruthy()
  })
})

describe('createGraphQLServer with an error in the schema', () => {
  const options = {
    loggerConfig: { logger: createLogger({ options: { level: 'silent' } }) },
    sdls: {},
    services: {},
    schemaOptions: { typeDefs: 'type Query { broken: NoSuchType }' },
  }

  it('exits the process', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`process.exit(${code})`)
    })

    await expect(createGraphQLServer(options)).rejects.toThrow(
      'process.exit(1)',
    )

    exit.mockRestore()
  })

  it('throws the error when exitOnSchemaError is false', async () => {
    await expect(
      createGraphQLServer({ ...options, exitOnSchemaError: false }),
    ).rejects.toThrow('NoSuchType')
  })
})

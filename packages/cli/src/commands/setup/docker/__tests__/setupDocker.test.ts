import { vi, test, describe, expect } from 'vitest'
import yargs from 'yargs'

import { recordTelemetryAttributes } from '@cedarjs/cli-helpers/telemetry'

import { command, description, builder, handler } from '../docker.js'

vi.mock('../dockerHandler.js')

vi.mock('@cedarjs/cli-helpers/colors', () => {
  return {
    colors: Object.fromEntries(
      [
        'error',
        'warning',
        'highlight',
        'success',
        'info',
        'bold',
        'underline',
        'note',
        'tip',
        'important',
        'caution',
        'link',
      ].map((k) => [k, (s: string) => s]),
    ),
  }
})

vi.mock('@cedarjs/cli-helpers/telemetry', () => {
  return {
    recordTelemetryAttributes: vi.fn(),
  }
})

describe('setupDocker', () => {
  test("command didn't change unintentionally", () => {
    expect(command).toMatchInlineSnapshot(`"docker"`)
  })

  test("description didn't change unintentionally", () => {
    expect(description).toMatchInlineSnapshot(
      `"Setup the default Cedar Dockerfile"`,
    )
  })

  test('builder configures command options force and verbose ', () => {
    const argv = yargs([])
    const optionSpy = vi.spyOn(argv, 'option')

    builder(argv)

    expect(optionSpy).toHaveBeenNthCalledWith(1, 'force', {
      alias: 'f',
      default: false,
      description: 'Overwrite existing configuration',
      type: 'boolean',
    })
  })

  test('the handler calls recordTelemetryAttributes', async () => {
    await handler({ force: false })

    expect(recordTelemetryAttributes).toHaveBeenCalledWith({
      command: 'setup docker',
      force: false,
      verbose: undefined,
    })
  })
})

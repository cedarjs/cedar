import { describe, expect, it } from 'vitest'
import yargs from 'yargs/yargs'

import { builder } from '../setup'

async function parse(...args: string[]) {
  const parser = yargs(args)
  builder(parser)

  return parser
    .exitProcess(false)
    .fail((message, error) => {
      throw error ?? new Error(message)
    })
    .parseAsync()
}

describe('dbAuth setup builder', () => {
  it('requires a value for `--oauth`', async () => {
    await expect(parse('--oauth')).rejects.toThrow(
      'Not enough arguments following: oauth',
    )
    await expect(parse('--oauth', '--force')).rejects.toThrow(
      'Not enough arguments following: oauth',
    )
  })

  it.each([
    [['--oauth', 'google,github'], 'google,github'],
    [
      ['--oauth', 'google', '--oauth', 'github'],
      ['google', 'github'],
    ],
    [['--no-oauth'], false],
    [[], null],
  ])('parses %j', async (args, oauth) => {
    expect(await parse(...args)).toMatchObject({ oauth })
  })
})

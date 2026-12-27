import { describe, expect, it } from 'vitest'

import { describeThrown } from '../describeThrown.js'

describe('describeThrown', () => {
  it("uses an Error's message", () => {
    expect(describeThrown(new Error('boom'), 'fn')).toBe('boom')
  })

  it('uses a thrown string', () => {
    expect(describeThrown('database offline', 'fn')).toBe('database offline')
  })

  it("uses an object's string message", () => {
    expect(describeThrown({ message: 'database offline' }, 'fn')).toBe(
      'database offline',
    )
  })

  it.each([
    ['an object without a message', { code: 42 }],
    ['an object with a message that is not a string', { message: 42 }],
    ['null', null],
    ['a number', 42],
  ])('names the function for %s', (_, thrown) => {
    expect(describeThrown(thrown, 'fn')).toBe(
      'Function "fn" threw a value that is not an Error',
    )
  })
})

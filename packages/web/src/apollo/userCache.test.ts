import { describe, expect, test } from 'vitest'

import { getUserKey } from './userCache.js'

const keyOf = (currentUser: object | null) =>
  getUserKey({ loading: false, isAuthenticated: true, currentUser })

describe('getUserKey', () => {
  test('is unknown until auth has loaded', () => {
    expect(
      getUserKey({ loading: true, isAuthenticated: false, currentUser: null }),
    ).toBeUndefined()
  })

  test('tells users and visitors apart', () => {
    const visitor = getUserKey({
      loading: false,
      isAuthenticated: false,
      currentUser: null,
    })

    expect(new Set([visitor, keyOf({ id: 1 }), keyOf({ id: 2 })]).size).toBe(3)
    expect(keyOf({ id: 1 })).not.toBe(keyOf({ id: '1' }))
    expect(keyOf(null)).not.toBe(visitor)
  })

  test('keeps the key while the same user is loading again', () => {
    expect(
      getUserKey({
        loading: true,
        isAuthenticated: true,
        currentUser: { id: 1 },
      }),
    ).toBe(keyOf({ id: 1 }))
  })

  test('uses only the id, so that a changed profile is still the same user', () => {
    expect(keyOf({ id: 1, name: 'Anna' })).toBe(keyOf({ id: 1, name: 'Ann' }))
  })

  test('uses `sub` for a decoded JWT without an id', () => {
    expect(keyOf({ sub: 'a', exp: 1 })).toBe(keyOf({ sub: 'a', exp: 2 }))
    expect(keyOf({ sub: 'a' })).not.toBe(keyOf({ sub: 'b' }))
  })

  test('compares everything for a user without an id or `sub`', () => {
    expect(keyOf({ email: 'a@example.com' })).toBe(
      keyOf({ email: 'a@example.com' }),
    )
    expect(keyOf({ email: 'a@example.com' })).not.toBe(
      keyOf({ email: 'b@example.com' }),
    )
  })
})

import { describe, expect, it } from 'vitest'

import { redactQueryString } from '../redactQueryString.js'

describe('redactQueryString', () => {
  it('returns URLs without a query string unchanged', () => {
    expect(redactQueryString('/graphql')).toEqual('/graphql')
    expect(redactQueryString('/')).toEqual('/')
  })

  it('redacts the value and keeps the key', () => {
    expect(redactQueryString('/marketingUnsubscribe?token=abc123')).toEqual(
      '/marketingUnsubscribe?token=[Redacted]',
    )
  })

  it('redacts every value when there are multiple parameters', () => {
    expect(redactQueryString('/reset?email=a@b.com&resetToken=xyz')).toEqual(
      '/reset?email=[Redacted]&resetToken=[Redacted]',
    )
  })

  it('redacts every value of a repeated key', () => {
    expect(redactQueryString('/items?id=1&id=2')).toEqual(
      '/items?id=[Redacted]&id=[Redacted]',
    )
  })

  it('redacts encoded values', () => {
    expect(redactQueryString('/reset?email=a%40b.com&next=%2Fhome')).toEqual(
      '/reset?email=[Redacted]&next=[Redacted]',
    )
  })

  it('redacts values that contain `=`', () => {
    expect(redactQueryString('/verify?signature=a=b==')).toEqual(
      '/verify?signature=[Redacted]',
    )
  })

  it('redacts empty values', () => {
    expect(redactQueryString('/search?q=')).toEqual('/search?q=[Redacted]')
  })

  it('keeps keys that have no value', () => {
    expect(redactQueryString('/items?draft&page=2')).toEqual(
      '/items?draft&page=[Redacted]',
    )
  })

  it('keeps a trailing `?`', () => {
    expect(redactQueryString('/items?')).toEqual('/items?')
  })

  it('only treats the first `?` as the start of the query string', () => {
    expect(redactQueryString('/items?next=/a?b=c')).toEqual(
      '/items?next=[Redacted]',
    )
  })
})

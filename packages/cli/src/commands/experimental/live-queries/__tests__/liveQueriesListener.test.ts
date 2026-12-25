import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

const TEMPLATE_PATH = path.resolve(
  import.meta.dirname,
  '..',
  'templates',
  'liveQueriesListener.ts.template',
)

const FIXTURE_PATH = path.resolve(
  import.meta.dirname,
  '..',
  '..',
  '..',
  '..',
  '..',
  '..',
  '..',
  '__fixtures__',
  'test-project-live',
  'api',
  'src',
  'lib',
  'liveQueriesListener.ts',
)

function loadGetKeysToInvalidate(source: string) {
  const match = source.match(
    /function getKeysToInvalidate\(\{\s*table,\s*recordId,?\s*\}(?::\s*\w+)?\)\s*\{([\s\S]*?)\n\}/,
  )
  if (!match) {
    throw new Error('Could not find getKeysToInvalidate in template source')
  }

  const pluralizeStub = (word: string) => {
    if (word.endsWith('y')) {
      return `${word.slice(0, -1)}ies`
    }
    return `${word}s`
  }

  const fn = new Function(
    'pluralize',
    'args',
    `const { table, recordId } = args;\n${match[1]}`,
  )
  return (args: { table: string; recordId: string }) =>
    fn(pluralizeStub, args) as string[]
}

describe('liveQueriesListener template', () => {
  it('invalidates lowercase Query fields and PascalCase GraphQL type record key', () => {
    const templateSource = fs.readFileSync(TEMPLATE_PATH, 'utf-8')
    const getKeysToInvalidate = loadGetKeysToInvalidate(templateSource)

    expect(getKeysToInvalidate({ table: 'User', recordId: '1' })).toEqual([
      'Query.user',
      'Query.users',
      'User:1',
    ])

    expect(getKeysToInvalidate({ table: 'BlogPost', recordId: '42' })).toEqual([
      'Query.blogPost',
      'Query.blogPosts',
      'BlogPost:42',
    ])

    expect(getKeysToInvalidate({ table: 'Category', recordId: 'abc' })).toEqual(
      ['Query.category', 'Query.categories', 'Category:abc'],
    )
  })

  it('keeps the test-project-live fixture in sync with the template', () => {
    const templateSource = fs.readFileSync(TEMPLATE_PATH, 'utf-8')
    const fixtureSource = fs.readFileSync(FIXTURE_PATH, 'utf-8')

    expect(fixtureSource).toBe(templateSource)
  })
})

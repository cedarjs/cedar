import path from 'node:path'

import { vi, describe, it, expect, beforeEach } from 'vitest'

const { getPrismaDatasourceProvider } = vi.hoisted(() => ({
  getPrismaDatasourceProvider: vi.fn(),
}))

vi.mock('@cedarjs/project-config', () => ({
  getPaths: () => ({ generated: { base: '/app/.cedar' } }),
  getPrismaDatasourceProvider,
}))

import {
  checkTestDatabaseIdentity,
  checkTestDatabaseUrlMatchesProvider,
  redactDatabaseUrl,
  resolveTestDatabaseUrl,
} from '../checkTestDatabase.js'

describe('redactDatabaseUrl', () => {
  it('masks the password in a connection string', () => {
    expect(redactDatabaseUrl('postgres://user:secret@host:5432/db')).toBe(
      'postgres://user:***@host:5432/db',
    )
  })

  it('leaves URLs without credentials unchanged', () => {
    expect(redactDatabaseUrl('file:./test.db')).toBe('file:./test.db')
  })

  it('masks semicolon-delimited passwords in SQL Server connection strings', () => {
    expect(
      redactDatabaseUrl(
        'sqlserver://host:1433;database=db;user=sa;password=secret;encrypt=true',
      ),
    ).toBe(
      'sqlserver://host:1433;database=db;user=sa;password=***;encrypt=true',
    )
  })
})

describe('checkTestDatabaseUrlMatchesProvider', () => {
  beforeEach(() => {
    getPrismaDatasourceProvider.mockReset()
  })

  it('does not throw when the URL scheme matches the provider', async () => {
    getPrismaDatasourceProvider.mockResolvedValue('postgresql')

    await expect(
      checkTestDatabaseUrlMatchesProvider(
        'postgres://user:pass@host:5432/db',
        false,
      ),
    ).resolves.toBeUndefined()
  })

  it('does not throw for sqlite file: URLs', async () => {
    getPrismaDatasourceProvider.mockResolvedValue('sqlite')

    await expect(
      checkTestDatabaseUrlMatchesProvider('file:./test.db', true),
    ).resolves.toBeUndefined()
  })

  it('throws an actionable error when the URL scheme does not match the provider', async () => {
    getPrismaDatasourceProvider.mockResolvedValue('postgresql')

    await expect(
      checkTestDatabaseUrlMatchesProvider('file:./test.db', true),
    ).rejects.toThrow(/does not match your Prisma schema's provider/)
  })

  it('redacts credentials in the thrown error message', async () => {
    getPrismaDatasourceProvider.mockResolvedValue('mysql')

    await expect(
      checkTestDatabaseUrlMatchesProvider(
        'postgres://user:secret@host:5432/db',
        false,
      ),
    ).rejects.toThrow(/user:\*\*\*@host/)
  })

  it('is a no-op when the provider cannot be determined', async () => {
    getPrismaDatasourceProvider.mockRejectedValue(
      new Error('schema.prisma not found'),
    )

    await expect(
      checkTestDatabaseUrlMatchesProvider('file:./test.db', true),
    ).resolves.toBeUndefined()
  })

  it('is a no-op for unknown/unmapped providers', async () => {
    getPrismaDatasourceProvider.mockResolvedValue('some-future-provider')

    await expect(
      checkTestDatabaseUrlMatchesProvider('file:./test.db', true),
    ).resolves.toBeUndefined()
  })
})

describe('checkTestDatabaseIdentity', () => {
  it('does not throw when the sqlite fallback was used, even with no DATABASE_URL', () => {
    expect(() =>
      checkTestDatabaseIdentity('file:./.cedar/test.db', undefined, true),
    ).not.toThrow()
  })

  it('throws when the sqlite fallback resolves to the same file as DATABASE_URL', () => {
    expect(() =>
      checkTestDatabaseIdentity(
        'file:./.cedar/test.db',
        'file:./.cedar/test.db',
        true,
      ),
    ).toThrow(/points at the same database as DATABASE_URL/)
  })

  it('fails closed when there is no DATABASE_URL to compare an explicit TEST_DATABASE_URL against', () => {
    expect(() =>
      checkTestDatabaseIdentity(
        'postgres://host:5432/myapp_test',
        undefined,
        false,
      ),
    ).toThrow(/there's no DATABASE_URL to confirm/)
  })

  it('does not throw when the test and main databases differ', () => {
    expect(() =>
      checkTestDatabaseIdentity(
        'postgres://host:5432/myapp_test',
        'postgres://host:5432/myapp',
        false,
      ),
    ).not.toThrow()
  })

  it('compares the whole name of a database with an encoded slash in it', () => {
    expect(() =>
      checkTestDatabaseIdentity(
        'postgres://host:5432/team%2Fapp_test',
        'postgres://host:5432/team%2Fapp',
        false,
      ),
    ).not.toThrow()
  })

  it('throws when the test URL is byte-identical to DATABASE_URL', () => {
    expect(() =>
      checkTestDatabaseIdentity(
        'postgres://host:5432/myapp_test',
        'postgres://host:5432/myapp_test',
        false,
      ),
    ).toThrow(/points at the same database as DATABASE_URL/)
  })

  it('throws when the test URL resolves to the same host/port/database as DATABASE_URL, even with different credentials', () => {
    expect(() =>
      checkTestDatabaseIdentity(
        'postgres://tester:pw@host:5432/myapp?schema=public',
        'postgres://admin:secret@host:5432/myapp',
        false,
      ),
    ).toThrow(/points at the same database as DATABASE_URL/)
  })

  it('treats postgres: and postgresql: as the same provider when comparing identity', () => {
    expect(() =>
      checkTestDatabaseIdentity(
        'postgresql://host:5432/myapp',
        'postgres://host:5432/myapp',
        false,
      ),
    ).toThrow(/points at the same database as DATABASE_URL/)
  })

  it('treats an explicit default port as identical to an omitted one', () => {
    expect(() =>
      checkTestDatabaseIdentity(
        'postgres://host:5432/myapp',
        'postgres://host/myapp',
        false,
      ),
    ).toThrow(/points at the same database as DATABASE_URL/)
  })

  it('treats a trailing dot in the hostname as equivalent to none', () => {
    expect(() =>
      checkTestDatabaseIdentity(
        'postgres://host.example.com./myapp',
        'postgres://host.example.com/myapp',
        false,
      ),
    ).toThrow(/points at the same database as DATABASE_URL/)
  })

  it('does not throw when only the port differs', () => {
    expect(() =>
      checkTestDatabaseIdentity(
        'postgres://host:5433/myapp',
        'postgres://host:5432/myapp',
        false,
      ),
    ).not.toThrow()
  })

  it('does not throw when only the host differs (e.g. a separate Neon branch or Supabase project sharing a database name)', () => {
    expect(() =>
      checkTestDatabaseIdentity(
        'postgres://user:pw@ep-test-branch.us-east-2.aws.neon.tech/neondb',
        'postgres://user:pw@ep-main-branch.us-east-2.aws.neon.tech/neondb',
        false,
      ),
    ).not.toThrow()
  })

  it('treats `database` and `Initial Catalog` as the same SQL Server identity field', () => {
    expect(() =>
      checkTestDatabaseIdentity(
        'sqlserver://host:1433;database=myapp',
        'sqlserver://host:1433;Initial Catalog=myapp',
        false,
      ),
    ).toThrow(/points at the same database as DATABASE_URL/)
  })

  it('throws when two sqlite URLs resolve to the same file', () => {
    expect(() =>
      checkTestDatabaseIdentity('file:./db/dev.db', 'file:./db/dev.db', false),
    ).toThrow(/points at the same database as DATABASE_URL/)
  })

  it('does not throw for two different sqlite files', () => {
    expect(() =>
      checkTestDatabaseIdentity('file:./db/test.db', 'file:./db/dev.db', false),
    ).not.toThrow()
  })

  it('redacts credentials in the thrown error message', () => {
    expect(() =>
      checkTestDatabaseIdentity(
        'postgres://user:secret@host:5432/myapp',
        'postgres://user:secret@host:5432/myapp',
        false,
      ),
    ).toThrow(/user:\*\*\*@host/)
  })
})

describe('resolveTestDatabaseUrl', () => {
  function resolve(url: string) {
    return resolveTestDatabaseUrl({ TEST_DATABASE_URL: url }).url
  }

  it('uses sslmode=verify-full for Neon databases', () => {
    expect(
      resolve('postgres://u:p@ep-a.eu.aws.neon.tech/db?sslmode=require'),
    ).toBe('postgres://u:p@ep-a.eu.aws.neon.tech/db?sslmode=verify-full')
    expect(
      resolve('postgres://u:p@ep-a.neon.tech/db?sslmode=require&a=b'),
    ).toBe('postgres://u:p@ep-a.neon.tech/db?sslmode=verify-full&a=b')
  })

  it.each([
    'postgres://u:p@localhost/db?sslmode=require',
    'postgres://u:p@neon.tech.example.com/db?sslmode=require',
    'postgres://u:p@ep-a.neon.tech/db?sslmode=disable',
    'postgres://u:p@ep-a.neon.tech/db?uselibpqcompat=true&sslmode=require',
    'postgres://u:p@ep-a.neon.tech/db',
    'file:./test.db',
  ])('leaves %s unchanged', (url) => {
    expect(resolve(url)).toBe(url)
  })

  it.each([
    ['postgresql://me@localhost:5432/blog', '/blog_test'],
    ['postgres://me:p%40ss@127.0.0.1/blog', '/blog_test'],
    ['postgresql://me@[::1]:5433/blog', '/blog_test'],
    ['postgresql://me@LOCALHOST/blog?schema=app', '/blog_test?schema=app'],
    // 58 characters, so 63 with `_test`
    [`postgresql://localhost/${'a'.repeat(58)}`, `/${'a'.repeat(58)}_test`],
  ])('picks a test database next to %s', (appUrl, expectedPath) => {
    const { url, usedFallback, isAutomatic } = resolveTestDatabaseUrl({
      DATABASE_URL: appUrl,
    })

    expect(url).toBe(appUrl.slice(0, appUrl.lastIndexOf('/')) + expectedPath)
    expect({ usedFallback, isAutomatic }).toEqual({
      usedFallback: false,
      isAutomatic: true,
    })
  })

  it.each([
    'postgresql://me@db.example.com/blog',
    'postgresql://me@localhost.example.com/blog',
    'postgresql://me@localhost@db.example.com/blog',
    'postgresql://localhost/blog?host=db.example.com',
    'postgresql://localhost/blog?hostaddr=203.0.113.1',
    'postgresql://localhost:5432,db.example.com:5432/blog',
    'postgresql://localhost',
    'postgresql://localhost/',
    // Postgres would cut off the end of `_test`
    `postgresql://localhost/${'a'.repeat(59)}`,
    `postgresql://localhost/${'å'.repeat(30)}`,
    `postgresql://localhost/team%2F${'a'.repeat(54)}`,
    'mysql://localhost/blog',
    'file:./dev.db',
    'not a url',
    '',
    undefined,
  ])('does not pick a Postgres test database for %s', (appUrl) => {
    expect(resolveTestDatabaseUrl({ DATABASE_URL: appUrl })).toEqual({
      url: `file:${path.join('/app/.cedar', 'test.db')}`,
      usedFallback: true,
      isAutomatic: false,
    })
  })

  it('uses TEST_DATABASE_URL when it is set', () => {
    expect(
      resolveTestDatabaseUrl({
        DATABASE_URL: 'postgresql://localhost/blog',
        TEST_DATABASE_URL: 'postgresql://localhost/other',
      }),
    ).toMatchObject({ url: 'postgresql://localhost/other', isAutomatic: false })
  })

  it("goes by the app's own address when cedar test has replaced DATABASE_URL", () => {
    const DATABASE_URL = 'postgresql://localhost/replaced'

    expect(
      resolveTestDatabaseUrl({
        DATABASE_URL,
        CEDAR_APP_DATABASE_URL: 'postgresql://localhost/blog',
      }).url,
    ).toBe('postgresql://localhost/blog_test')
    expect(
      resolveTestDatabaseUrl({ DATABASE_URL, CEDAR_APP_DATABASE_URL: '' })
        .usedFallback,
    ).toBe(true)
  })
})

import fs from 'node:fs'
import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'

import { getPaths } from '@cedarjs/project-config'

import { redactDatabaseUrl } from '../checkTestDatabase.js'

import { joinOutput, runPrisma } from './runPrisma.js'

/**
 * The comment Cedar puts on the test databases it creates. It's stored in
 * Postgres, on the database itself, so it's the same for every checkout of a
 * project, and it's still there after Prisma has reset the database.
 */
const DATABASE_COMMENT = 'Created by CedarJS for tests. Can be reset anytime.'

const NOT_CREATED_BY_CEDAR = 'CEDAR_TEST_DATABASE_NOT_CREATED_BY_CEDAR'

// `prisma db execute` can't return any rows, so the answer is an error
const CHECK_SQL = `DO $$
BEGIN
  IF (
    SELECT shobj_description(oid, 'pg_database')
    FROM pg_database
    WHERE datname = current_database()
  ) IS DISTINCT FROM '${DATABASE_COMMENT}' THEN
    RAISE EXCEPTION '${NOT_CREATED_BY_CEDAR}';
  END IF;
END $$;
`

const MARK_SQL = `DO $$
BEGIN
  EXECUTE format(
    'COMMENT ON DATABASE %I IS %L',
    current_database(),
    '${DATABASE_COMMENT}'
  );
END $$;
`

async function executeSql(sql: string, env: NodeJS.ProcessEnv) {
  const dir = getPaths().generated.base
  const file = path.join(dir, `testDatabase-${process.pid}.sql`)

  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(file, sql)

  try {
    const result = await runPrisma(['db', 'execute', '--file', file], env)

    return {
      failed: result.failed,
      output:
        joinOutput(result.stdout, result.stderr) ||
        (result instanceof Error ? result.message : ''),
    }
  } finally {
    fs.rmSync(file, { force: true })
  }
}

/**
 * Makes sure that a test database whose address Cedar came up with itself (see
 * `resolveTestDatabaseUrl()`) is one that Cedar has created, and throws if it
 * isn't. The tests delete everything in their database, and the address alone
 * doesn't tell what's in it: someone can have created a database with that
 * name, `localhost` can be a tunnel to another computer, and a PGlite server
 * gives you the app's own database no matter which name you ask for.
 *
 * The question is asked through Prisma, with the environment the reset runs
 * with, so the answer is about the database that would be reset.
 */
export async function checkCreatedByCedar(
  testDatabaseUrl: string,
  env: NodeJS.ProcessEnv,
): Promise<'exists' | 'missing'> {
  const { failed, output } = await executeSql(CHECK_SQL, env)

  if (!failed) {
    return 'exists'
  }

  const url = redactDatabaseUrl(testDatabaseUrl)

  if (output.includes(NOT_CREATED_BY_CEDAR)) {
    throw new Error(
      `TEST_DATABASE_URL is not set, and Cedar can't use ${url} for the ` +
        `tests, because it already exists and wasn't created by Cedar. The ` +
        `tests delete everything in their database.\n\n` +
        `Set TEST_DATABASE_URL in .env to a database that is only used for ` +
        `tests. Prisma creates it if it doesn't exist. Only use the one above ` +
        `if you're sure that nothing in it is worth keeping. With PGlite, ` +
        `the tests need a server of their own, because a PGlite server has ` +
        `the same database for every name.`,
    )
  }

  // Prisma's error for a database that doesn't exist. Only that line counts,
  // because the output also has the path of the project, which can have the same
  // code in it.
  if (/^Error: P1003\b/m.test(stripVTControlCharacters(output))) {
    return 'missing'
  }

  throw new Error(
    `TEST_DATABASE_URL is not set, and Cedar couldn't check if ${url} can be ` +
      `used for the tests. Make sure your database server is running, or set ` +
      `TEST_DATABASE_URL in .env to a database that is only used for ` +
      `tests.\n\nOutput:\n${output}`,
  )
}

/** Marks a test database as created by Cedar, so that later runs can use it */
export async function markCreatedByCedar(env: NodeJS.ProcessEnv) {
  const { failed, output } = await executeSql(MARK_SQL, env)

  if (failed) {
    throw new Error(
      `Failed to mark the test database as created by Cedar.\n\n` +
        `Output:\n${output}`,
    )
  }
}

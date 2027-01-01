import fs from 'node:fs'
import path from 'node:path'

import {
  afterAll,
  beforeEach,
  it,
  describe,
  vi,
  beforeAll,
  inject,
} from 'vitest'

import type { CurrentUser } from '@cedarjs/auth'
import { getPaths } from '@cedarjs/project-config'

import { loadAppPermissions } from '../../permissions/loadAppPermissions.js'
import {
  setMockPermissionDefinitions,
  withMockPermissions,
} from '../../permissions/mockPermissions.js'
// Every api test file loads this file, so it imports the module it needs
// rather than `@cedarjs/testing/api`, which also loads the GraphQL server
import { defineScenario } from '../scenario.js'
import type { DefineScenario } from '../scenario.js'

import {
  emptyTablesInWorkingOrder,
  toSinglePostgresStatement,
} from './teardown.js'
import { readTestDatabaseSchema } from './testDatabaseSchema.js'
import type { TestDatabaseSchema } from './testDatabaseSchema.js'
import {
  isTestDatabaseMarkedInUse,
  markTestDatabaseInUse,
  removeTestDatabaseInUseMarker,
  removeTestDatabaseStamp,
} from './testDatabaseStamp.js'

// Attempt to emulate the request context isolation behavior
// This is a little more complicated than it would necessarily need to be
// but we're following the same pattern as in `@cedarjs/context`
const mockContextStore = vi.hoisted(() => new Map<string, any>())
const mockContext = vi.hoisted(
  () =>
    new Proxy(
      {},
      {
        get: (_target, prop) => {
          // Handle toJSON() calls, i.e. JSON.stringify(context)
          if (prop === 'toJSON') {
            return () => mockContextStore.get('context')
          }

          return mockContextStore.get('context')[prop]
        },
        set: (_target, prop, value) => {
          const ctx = mockContextStore.get('context')
          ctx[prop] = value

          return true
        },
      },
    ),
)

vi.mock('@cedarjs/context', () => {
  return {
    context: mockContext,
    setContext: (newContext: unknown) => {
      mockContextStore.set('context', newContext)
    },
  }
})

beforeEach(() => {
  mockContextStore.set('context', {})
})

declare module 'vitest' {
  interface ProvidedContext {
    /**
     * Why the api project's global setup couldn't reset the test database
     * before a watch mode rerun, or an empty string when it is ready.
     */
    cedarTestDatabaseError: string
    /**
     * What emptying the test database needs to know about the Prisma schema,
     * or `undefined` when the global setup couldn't read the schema.
     */
    cedarTestDatabaseSchema: TestDatabaseSchema | undefined
  }
}

declare global {
  // eslint-disable-next-line no-var
  var mockCurrentUser: (currentUser: Partial<CurrentUser>) => void
}

// In an app with permissions (`cedar setup permissions`), a mocked user with
// `roles` gets the `permissions` the app's definitions give them, as
// `getCurrentUser` does
setMockPermissionDefinitions(await loadAppPermissions(getPaths().api.base))

globalThis.mockCurrentUser = (currentUser: Partial<CurrentUser>) => {
  mockContextStore.set('context', {
    currentUser: withMockPermissions(currentUser),
  })
}

// ====================================
// Scenario support
// ====================================

declare global {
  // eslint-disable-next-line no-var
  var defineScenario: DefineScenario
  // eslint-disable-next-line no-var
  var __cedarjs_db_imported__: boolean
}

globalThis.defineScenario = defineScenario

// A setup file of the project's own that runs before this one may already
// have imported the database, so the value it left is kept
let dbImported = Boolean(globalThis.__cedarjs_db_imported__)

if (dbImported && process.env.CEDAR_SKIP_DB_PUSH !== '1') {
  markTestDatabaseInUse()
}

// The code injected into the project's `src/lib/db` sets this global when a
// test file imports the database, however late in the file that happens.
// Marking the test database as in use at that moment, before the file can
// write a single row, is what lets a later file or run know about rows a
// file left behind because it ended before its cleanup.
Object.defineProperty(globalThis, '__cedarjs_db_imported__', {
  configurable: true,
  get() {
    return dbImported
  },
  set(value: boolean) {
    dbImported = value

    if (value && process.env.CEDAR_SKIP_DB_PUSH !== '1') {
      markTestDatabaseInUse()
    }
  },
})

const cedarPaths = getPaths()

const TEARDOWN_CACHE_PATH = path.join(
  cedarPaths.generated.base,
  'scenarioTeardown.json',
)
const DEFAULT_SCENARIO = 'standard'
let teardownOrder: string[] = []
let originalTeardownOrder: string[] = []

type It = typeof it | typeof it.only
type Describe = typeof describe | typeof describe.only
type TestFunc = (scenarioData: any) => any
type DescribeBlock = (getScenario: () => any) => any

/**
 * Wraps "it" or "test", to seed and teardown the scenario after each test
 * This one passes scenario data to the test function
 */
function buildScenario(itFunc: It) {
  return (
    ...args:
      | [scenarioName: string, testName: string, testFunc: TestFunc]
      | [testName: string, testFunc: TestFunc]
  ) => {
    let scenarioName: string
    let testName: string
    let testFunc: TestFunc

    if (args.length === 3) {
      ;[scenarioName, testName, testFunc] = args
    } else if (args.length === 2) {
      scenarioName = DEFAULT_SCENARIO
      ;[testName, testFunc] = args
    } else {
      throw new Error('scenario() requires 2 or 3 arguments')
    }

    return itFunc(testName, async ({ task }) => {
      const testPath = task.file.filepath
      const { scenario } = await loadScenarios(testPath, scenarioName)

      const scenarioData = await seedScenario(scenario)
      try {
        const result = await testFunc(scenarioData)

        return result
      } finally {
        // Make sure to cleanup, even if test fails
        await teardown()
      }
    })
  }
}

/**
 * This creates a describe() block that will seed the scenario ONCE before all tests in the block
 * Note that you need to use the getScenario() function to get the data.
 */
function buildDescribeScenario(describeFunc: Describe) {
  return (
    ...args: [string, string, DescribeBlock] | [string, DescribeBlock]
  ) => {
    let scenarioName: string
    let describeBlockName: string
    let describeBlock: DescribeBlock

    if (args.length === 3) {
      ;[scenarioName, describeBlockName, describeBlock] = args
    } else if (args.length === 2) {
      scenarioName = DEFAULT_SCENARIO
      ;[describeBlockName, describeBlock] = args
    } else {
      throw new Error('describeScenario() requires 2 or 3 arguments')
    }

    return describeFunc(describeBlockName, () => {
      let scenarioData: Record<string, any>

      // In Vitest 4 hook listeners receive the fixture context first and the
      // suite second, and the first parameter must use a destructuring pattern
      // eslint-disable-next-line no-empty-pattern
      beforeAll(async ({}, suite) => {
        const testPath = suite.file.filepath
        const { scenario } = await loadScenarios(testPath, scenarioName)
        scenarioData = await seedScenario(scenario)
      })

      afterAll(async () => {
        await teardown()
      })

      const getScenario = () => scenarioData

      describeBlock(getScenario)
    })
  }
}

async function configureTeardown() {
  if (!wasDbImported()) {
    return
  }

  const { tables } = await getTestDatabaseSchema()

  // check if pre-defined delete order already exists and if so, use it to start
  if (fs.existsSync(TEARDOWN_CACHE_PATH)) {
    teardownOrder = JSON.parse(fs.readFileSync(TEARDOWN_CACHE_PATH).toString())
  }

  // The cached order is only usable while it names exactly the schema's
  // models. A model that was added, removed or renamed since the cache was
  // built means starting over from the schema's own order.
  const cacheMatchesSchema =
    teardownOrder.length === tables.length &&
    tables.every((table) => teardownOrder.includes(table))

  if (!cacheMatchesSchema) {
    teardownOrder = tables
  }

  // keep a copy of the original order to compare against
  originalTeardownOrder = deepCopy(teardownOrder)
}

beforeAll(async () => {
  // In watch mode the global setup resets the test database before a rerun
  // when the schema changed. It can't fail the rerun itself without ending
  // the watch process, so it passes the reason on for each test file to fail
  // with.
  const testDatabaseError = inject('cedarTestDatabaseError')

  if (testDatabaseError) {
    throw new Error(testDatabaseError)
  }

  // The marker is present when an earlier file or run opened the test
  // database and ended before emptying it. Those rows have to be gone before
  // this file's first query, which for a file that only imports the database
  // inside a test is later than this hook. Importing the database here makes
  // the cleanup below run for such a file too.
  if (
    !wasDbImported() &&
    process.env.CEDAR_SKIP_DB_PUSH !== '1' &&
    isTestDatabaseMarkedInUse()
  ) {
    await getProjectDb()
  }

  await configureTeardown()
  await emptyTables()
})

afterAll(async () => {
  // A file that only imports the database inside a test hadn't imported it
  // yet when `beforeAll` ran, so the order to empty the tables in still has
  // to be worked out. Emptying the tables here keeps that file's rows out of
  // the next file.
  //
  // After a failed reset the database is in an unknown state, and the file
  // has already failed with the reason, so there is nothing to empty.
  if (!inject('cedarTestDatabaseError')) {
    if (teardownOrder.length === 0) {
      await configureTeardown()
    }

    const tablesWereEmptied = await emptyTables()

    // Every row this file wrote is gone. When nothing was emptied (the
    // database is mocked, or left alone with `--no-db-push`), rows an
    // earlier file left behind may still be there, so the marker stays.
    if (tablesWereEmptied) {
      removeTestDatabaseInUseMarker()
    }
  }

  // afterAll runs after all the tests in a single test file, and then for the
  // next test file the code that's injected in src/lib/db.ts in the user's
  // project will set this to `true` again if it's imported
  globalThis.__cedarjs_db_imported__ = false
})

/**
 * Empties every table of the Prisma schema's models before and after each
 * test file that uses the database, whatever its tests, earlier files or
 * earlier runs left behind (a test that creates rows without a scenario, or
 * a run that was interrupted before its scenario teardown). This is what
 * lets the test database's structure be kept from one file to the next, and
 * from one run to the next, rather than rebuilt.
 *
 * With `--no-db-push` the test database is left entirely to the developer,
 * who may not even have one running, so nothing is emptied.
 */
async function emptyTables() {
  if (process.env.CEDAR_SKIP_DB_PUSH === '1') {
    return false
  }

  try {
    return await teardown()
  } catch (e) {
    // A table that can't be emptied usually means the test database is not
    // the one the stored fingerprint describes: it was dropped, recreated or
    // changed outside of Cedar. Removing the stamp makes the next run reset
    // it.
    removeTestDatabaseStamp()

    const message = e instanceof Error ? e.message : String(e)

    throw new Error(
      'Could not empty the test database. It may be out of sync with your ' +
        'Prisma schema. Run the tests again to reset it.\n\n' +
        message,
      { cause: e },
    )
  }
}

/**
 * Returns whether the tables were emptied, which only happens when the test
 * file imported the project's database.
 */
async function teardown() {
  if (!wasDbImported()) {
    return false
  }

  const { provider } = await getTestDatabaseSchema()
  const projectDb = await getProjectDb()

  const quote = provider === 'mysql' ? '`' : '"'
  const deleteFrom = (table: string) => `DELETE FROM ${quote}${table}${quote}`

  if (provider === 'postgresql') {
    try {
      await projectDb.$executeRawUnsafe(
        toSinglePostgresStatement(teardownOrder.map(deleteFrom)),
      )

      return true
    } catch {
      // Most likely a foreign key that needs another order. Nothing was
      // deleted. Emptying one table at a time finds the order that works, or
      // the table that can't be emptied.
    }
  }

  teardownOrder = await emptyTablesInWorkingOrder(teardownOrder, (table) =>
    projectDb.$executeRawUnsafe(deleteFrom(table)),
  )

  // if the order of delete changed, write out the cached file again
  if (!isIdenticalArray(teardownOrder, originalTeardownOrder)) {
    originalTeardownOrder = deepCopy(teardownOrder)
    fs.writeFileSync(TEARDOWN_CACHE_PATH, JSON.stringify(teardownOrder))
  }

  return true
}

const seedScenario = async (scenario: Record<string, any>) => {
  if (scenario) {
    const scenarios: Record<string, any> = {}

    const projectDb = await getProjectDb()

    for (const [model, namedFixtures] of Object.entries(scenario)) {
      scenarios[model] = {}

      for (const [name, createArgs] of Object.entries(namedFixtures)) {
        if (typeof createArgs === 'function') {
          scenarios[model][name] = await projectDb[model].create(
            createArgs(scenarios),
          )
        } else {
          scenarios[model][name] = await projectDb[model].create(createArgs)
        }
      }
    }

    return scenarios
  } else {
    return {}
  }
}

async function loadScenarios(testPath: string, scenarioName: string) {
  const testFileDir = path.parse(testPath)
  // e.g. ['comments', 'test'] or ['signup', 'state', 'machine', 'test']
  const testFileNameParts = testFileDir.name.split('.')
  const testFilePath = `${testFileDir.dir}/${testFileNameParts
    .slice(0, testFileNameParts.length - 1)
    .join('.')}.scenarios`
  let allScenarios: Record<string, any> | undefined
  let scenario: any

  try {
    allScenarios = await import(testFilePath)
  } catch (e) {
    // ignore error if scenario file not found, otherwise re-throw
    if (isErrorWithCode(e)) {
      if (e instanceof Error) {
        throw e
      } else {
        console.error('unexpected error type', e)
        throw e
      }
    }
  }

  if (allScenarios) {
    if (allScenarios[scenarioName]) {
      scenario = allScenarios[scenarioName]
    } else {
      throw new Error(
        `UndefinedScenario: There is no scenario named "${scenarioName}" in ` +
          `${testFilePath}.{js,ts}`,
      )
    }
  }
  return { scenario }
}

/**
 * All these hooks run in the VM/Context that the test runs in since we're using
 * "setupAfterEnv".
 * There's a new context for each test-suite i.e. each test file
 *
 * Doing this means if the db isn't used in the current test context, no need to
 * do any of the teardown logic - allowing simple tests to run faster
 * At the same time, if the db is used, disconnecting it in this context
 * prevents connection limit errors.
 * Just disconnecting db in the test setup is not enough, because the Prisma client
 * is created in a different context.
 */
const wasDbImported = () => {
  return Boolean(globalThis.__cedarjs_db_imported__)
}

let testDatabaseSchema: TestDatabaseSchema | undefined

async function getTestDatabaseSchema() {
  // Reading the schema here when the global setup couldn't makes the test files
  // that use the database fail with the reason, and only those
  testDatabaseSchema ??=
    inject('cedarTestDatabaseSchema') ?? (await readTestDatabaseSchema())

  return testDatabaseSchema
}

/**
 * The project's `db`, without the scoping that `@cedarjs/tenancy` or
 * `@cedarjs/ownership` adds to it. Scenario seeding and teardown write rows for
 * every organization and user, and use raw SQL, neither of which a scoped client
 * allows. They are fixture setup rather than request handling, which is what
 * `$withoutTenant()` and `$forAllUsers()` exist for.
 */
async function getProjectDb() {
  const { db } = await import(`${cedarPaths.api.lib}/db`)

  if (typeof db?.$withoutTenant === 'function') {
    return db.$withoutTenant()
  }

  return typeof db?.$forAllUsers === 'function' ? db.$forAllUsers() : db
}

function isIdenticalArray(a: unknown[], b: unknown[]) {
  return JSON.stringify(a) === JSON.stringify(b)
}

function deepCopy(obj: unknown[]) {
  return JSON.parse(JSON.stringify(obj))
}

function isErrorWithCode(e: unknown): e is { code: string } {
  return (
    !!e && typeof e === 'object' && 'code' in e && typeof e.code === 'string'
  )
}

// These types are still in `global.d.ts` to work with Jest
//
// interface GlobalScenario {
//   (...args: [string, string, TestFunc] | [string, TestFunc]): ReturnType<It>
//   only?: (
//     ...args: [string, string, TestFunc] | [string, TestFunc]
//   ) => ReturnType<It>
// }

// interface DescribeScenario {
//   (
//     ...args: [string, string, DescribeBlock] | [string, DescribeBlock]
//   ): ReturnType<Describe>
//   only?: (
//     ...args: [string, string, DescribeBlock] | [string, DescribeBlock]
//   ) => ReturnType<Describe>
// }

// declare global {
//   // eslint-disable-next-line no-var
//   var scenario: GlobalScenario
//   // eslint-disable-next-line no-var
//   var describeScenario: DescribeScenario
// }

globalThis.scenario = buildScenario(it)
globalThis.scenario.only = buildScenario(it.only)
globalThis.describeScenario = buildDescribeScenario(describe)
globalThis.describeScenario.only = buildDescribeScenario(describe.only)

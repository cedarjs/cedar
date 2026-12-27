# Smoke tests

These smoke tests run against the test project fixture at
[../../\_\_fixtures\_\_/test-project](../../__fixtures__/test-project).
They're a critical part of Cedar's CI.

## Running a smoke test

First, you'll need a test project to run smoke tests against:

```
yarn build:test-project --link <test project path>
```

Then, set the `CEDAR_TEST_PROJECT_PATH` env var to the path of your test
project:

```
CEDAR_TEST_PROJECT_PATH=<test project path>
```

Cedar has a mini CLI for running the smoke tests:

```
yarn smoke-tests [options] [smoke-test..]
```

If you don't specify any smoke tests to run, it'll prompt you.

Smoke tests are written using [Playwright](https://playwright.dev/).
You can pass options to the underlying Playwright test command (`npx playwright
test`) using `--playwrightOptions`.
Some common ones are `--debug` (to step through a test), `--headed` (to see
what's happening), and `--ui` (to run tests in an interactive UI):

```
yarn smoke-tests --playwrightOptions="--debug"
yarn smoke-tests --playwrightOptions="--headed"
yarn smoke-tests --playwrightOptions="--ui"
```

See `yarn smoke-tests --help` for more.

If you want to skip the CLI all together, you can `cd` into the directory of the
smoke test you want to run and run `npx playwright test` directly:

```
cd ./tasks/smoke-tests/dev
npx playwright test
```

Just remember to set `CEDAR_TEST_PROJECT_PATH`, and to run
`yarn cfw project:tarsync` in your test project if you want to test against
framework changes.

### Live smoke tests

The `live` smoke test verifies the `@live` GraphQL directive by running against
the `test-project-live` fixture, which uses PostgreSQL with `pg_notify` triggers
for live query invalidation.

It requires the `test-project-live` fixture instead of the default `test-project`:

```
CEDAR_TEST_PROJECT_PATH=__fixtures__/test-project-live yarn smoke-tests live
```

The live test provisions its own ephemeral Neon database on each run, so no
external database setup is needed.

### Gotchas

There's a few gotchas to be aware of:

- Not all smoke tests are idempotent

  This means you may need to reset the test project's database
  (`yarn cedar prisma migrate reset --force`) between runs or remove files that
  were written or undo file changes. (For this reason, you may find it helpful
  to initialize a git repo in the test project before running smoke tests.)

- `yarn cfw project:tarsync` needs to be run in the test project after every
  framework change you want to test

  Creating the test project with `--link` does this for the framework code you
  have at that point. Use `yarn cfw project:tarsync --watch` to sync on every
  change.

- Some smoke tests, like prerender or serve, need the test project to be built
  (`yarn cedar build`)

The CLI tries to warn you about these. The exceptions are the first one, which
has to be fixed by refactoring the tests, and framework changes made after the
last `project:tarsync`. It only checks that the framework has been synced at
least once.

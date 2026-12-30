# Introduction to Testing

Let's run the test suite to make sure everything is working as expected (you can keep the dev server running and start this in a new terminal window):

```bash
yarn cedar test
```

The `test` command starts a persistent process which watches for file changes and automatically runs any tests associated with the changed file(s) (changing a component _or_ its tests will trigger a test run).

Since we just started the suite, and we haven't changed any files yet, it may not actually run any tests at all. Hit `a` to tell it run **a**ll tests and we should get something like this:

![tests_running](https://user-images.githubusercontent.com/46945607/165376937-89ed9254-0d8e-4945-a0d9-17178764a4b0.png)

If you cloned the example repo during the intermission and followed along with the Storybook tutorial in this chapter, the test run should finish and you will see something like this:

![suite_finished](https://user-images.githubusercontent.com/46945607/165378519-2859dd0d-d46a-448f-a62e-0b8f91c55a87.png)

:::info

If you decided to keep your codebase from the first part of the tutorial, and your `DATABASE_URL` is for a hosted Postgres database, then you'll get this error after running `yarn cedar test`:

```bash
Error: Test database URL does not match your Prisma schema's provider.
```

To clear the error and to proceed with running the test suite, you need a second database that's only used for tests. Head over to your `.env` file and add its URL:

```bash
TEST_DATABASE_URL=<the url of a database that's only used for tests>
```

It can't be the same URL as `DATABASE_URL`, because the tests delete everything in their database. If Postgres runs on your own computer you don't have to do any of this: Cedar creates a test database for you.

:::

Note that the summary on the bottom indicates that there was 1 test that failed. If you feel curious, you can scroll up in your terminal and see more details on the test that failed. We'll also take a look at that failed test shortly.

If you continued with your own repo from chapters 1-4, you may see some other failures here or none at all: we made a lot of changes to the pages, components and cells we generated, but didn't update the tests to reflect the changes we made. (Another reason to start with the [example repo](../intermission.md#using-the-example-repo-recommended)!)

To switch back to the default mode where test are **only** run for changed files, press `o` now (or quit and restart `yarn cedar test`).

What we want to aim for is all green in that left column and no failed tests. In fact best practices tell us you should not even commit any code to your repo unless the test suite passes locally. Not everyone adheres to this policy quite as strictly as others..._&lt;cough, cough&gt;_

We've got an excellent document on [Testing](../../testing.md) which you should definitely read if you're brand new to testing, especially the [Terminology](../../testing.md#terminology) and [Cedar and Testing](../../testing.md#cedar-and-testing) sections. For now though, proceed to the next section and we'll go over our approach to getting that last failed test passing.

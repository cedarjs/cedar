# Contributing to the Framewoek Packages (Reference Doc)

Love Cedar and want to get involved? You're in the right place! A perfect place to get started would be to update this document. It's currently outdated and points to Redwood resources.

> ⚡️ **Quick Links**
>
> There are several contributing docs and references, each covering specific topics:
>
> 1. 🧭 [Overview and Orientation](https://cedarjs.com/docs/contributing)
> 2. 📓 **Reference: Contributing to the Framework Packages** (👈 you are here)
> 3. 🪜 [Step-by-step Walkthrough](https://cedarjs.com/docs/contributing-walkthrough) (including Video Recording)
> 4. 📈 [Current Project Boards](https://github.com/orgs/redwoodjs/projects)
> 5. 🤔 What should I work on?
>    - ["Help Wanted" v1 Triage Board](https://redwoodjs.com/good-first-issue)
>    - [Discovery Process and Open Issues](https://cedarjs.com/docs/contributing#what-should-i-work-on)

## Table of Contents

- [Code Organization: Project and Framework](#code-organization-project-and-framework)
- [Local Development Setup](#local-development-setup)
  - [Cedar Framework](#cedar-framework)
  - [Cedar Project: Setup Options](#cedar-project-setup-options)
    - [Cedar Functional Test Project](#cedar-functional-test-project)
  - [Testing the Framework in Your Project](#testing-the-framework-in-your-project)
  - [Testing the CLI in Your Project](#testing-the-cli-in-your-project)
- [Cloud Developer Environment](#cloud-developer-environment)
- [Local QA and Integration Tests](#local-qa-and-integration-tests)
  - [Build, Lint, Test, and Check](#build-lint-test-and-check)
  - [E2E Integration Tests](#e2e-integration-tests)
- [Troubleshooting Dependencies](#troubleshooting-dependencies)
- [Yarn v3: Tips and Troubleshooting](#yarn-v3-tips-and-troubleshooting)
- [Creating a Reproduction to Include with Issues](#creating-a-reproduction-to-include-with-issues)
- [Release Publishing](#release-publishing)

Before proposing a new feature's design, read
[`docs/design-principles.md`](docs/design-principles.md) — it captures
cross-cutting design principles (e.g. ambient context with fail-closed
defaults) that new features should be measured against.

## Code Organization: Project and Framework

As a Cedar developer, you're already familiar with the codebase created by `yarn create cedar-app`. In this document, we'll refer to that codebase as a **Cedar Project**.

As a contributor, you'll have to familiarize yourself with one more codebase: the **Cedar Framework**. The Cedar Framework lives in the monorepo [cedarjs/cedar](https://github.com/cedarjs/cedar) (which is where you're probably reading this). It contains all the packages that make Cedar Projects work the way they do. In a Cedar Project, you can find the Cedar Framework in `node_modules/@cedarjs`.

Here we'll assume your local copy of the Cedar Framework is in a directory called `cedar` and your Cedar Project is in a directory called `cedar-project`.

Chances are that you'll have more than a few VS Codes open when you're contributing—one with the Cedar Framework and one with a Cedar Project at least. An easy way to tell which-is-which is by looking for a red bar at the bottom. The one with a red bar is the Cedar Framework:

![image](https://user-images.githubusercontent.com/32992335/130697522-313317f8-21e5-4f71-8b8e-9690dbad412a.png)

## Local Development Setup

### Cedar Framework

To submit PRs, you will need to Fork the cedarjs/cedar codebase. You can [do this from GitHub.com or by using GitHub Desktop.](https://docs.github.com/en/desktop/adding-and-cloning-repositories/cloning-and-forking-repositories-from-github-desktop#forking-a-repository) Use `git clone` on your fork to get a local copy of the Cedar Framework. If you've already got a local copy, make sure you've got the `main` branch's latest changes using `git pull`. Then run `yarn install` in the root directory to install the dependencies:

Replace `your-username` with your GitHub username below:

```terminal
git clone https://github.com/your-username/cedar.git
cd cedar
npm install --global corepack
yarn install
```

### Cedar Project: Setup Options

You'll almost always want to test the functionality of your changes to the Cedar Framework in a Cedar Project. When it comes to getting a Cedar Project to test your changes out in, you have several options:

- [_**Recommended for 90% of cases**_] Create a functional test project. See section below for steps.
- Run `yarn create cedar-app <project directory>`
- `git clone` the [Cedar Tutorial Blog](https://github.com/cedarjs/cedar-tutorial)
- Use a project you've already created

**Using the functional test project might be the fastest and easiest way to test your changes.**

#### Cedar Functional Test Project

Run `yarn run build:test-project ../cedar-project` from the root of your local copy of the Cedar Framework to create a functional test project. In just a few minutes, this will create a Cedar Project on the current canary (optionally: `latest` stable) that contains a lot of functionality. For example, here's a brief overview of all the things `yarn run build:test-project <project directory>` does:

1. It installs using the `create-cedar-app` template in the current branch of your Cedar Framework
2. It uses the current `canary` version of Cedar Packages (with the option to use the `latest` stable version)
3. It has a TypeScript language target (with the option for JavaScript)
4. It applies code mods from the [Redwood tutorial](https://redwoodjs.com/tutorial) to add functionality and styling
5. It initializes a Prisma DB migration for SQLite

Unless you've already got a project with a lot of functionality, it'd take quite some effort to add all of this yourself. Moreover, testing your changes in a project that has a lot of functionality will increase your confidence in the changes you're making.

But how do you actually test your changes in the Cedar Framework in your Cedar Project? With another command, this time in the root of your Cedar Project: `yarn cfw`.

**Test Project CLI Options:**

> Besides `<project directory>`, `build:test-project` takes a few other options as well:
>
> | Arguments & Options   | Description                                                                          |
> | --------------------- | ------------------------------------------------------------------------------------ |
> | `<project directory>` | Directory to build test project [default: "./blog-test-project"]                     |
> | `--link`              | Copy Framework dependencies and packages into Test-project [default: false]          |
> | `--verbose`           | Verbose output [default: false]                                                      |
> | `--clean`             | Delete existing directory and recreate Test-project [default: false]                 |
> | `--canary`            | Upgrade project to latest canary version; NOT compatible with --link [default: true] |
> | `--help `             | Show help                                                                            |
>
> **Example:**
>
> ```terminal
> cd cedar/
> yarn run build:test-project ~/my-repos/cedar-project --link
> ```

### Testing the Framework in Your Project

As you make changes to the Cedar Framework, you'll want to see your changes reflected "live" in a Cedar Project. Since we're always looking for ways to make contributing to Cedar easier, there are a few workflows we've come up with. The one you'll want to use is `yarn cfw`.

> `cfw` is short for Cedar Framework.

The command requires an env var `CFW_PATH`. Unless you add the env var and value to your shell, the command structure will be `CFW_PATH=<framework directory> yarn cfw [option]`.

> Note: On Windows, use `yarn cross-env CFW_PATH=<framework directory> cfw [option]`

Navigate to your Cedar Project and run the following, replacing `~/cedar` to match your local path:

```terminal
cd cedar-project
CFW_PATH=~/cedar yarn cfw project:tarsync
```

Where `~/cedar` is the path to your local copy of the Cedar Framework. Once provided to `cfw`, it'll remember it and you shouldn't have to provide it again unless you move it.

`project:tarsync` does the following, in order:

1. builds the framework and packs every package into a tarball
2. copies the tarballs to a `tarballs` directory in your project
3. points your project's dependencies at the tarballs
4. runs your project's package manager's install command

That's one sync. Run the command again when you've made more changes to the framework, or keep it running and have it sync on every change by adding `--watch`:

```terminal
yarn cfw project:tarsync --watch
```

Step three changes files in your project. With Yarn it adds a `resolutions` entry for every Cedar package to your project's root `package.json`. With npm it adds `overrides` there and also updates the workspaces' `package.json` files. With pnpm it adds `overrides` to `pnpm-workspace.yaml` and a few dependencies to the `api` and `web` `package.json` files. To go back to the published packages, undo the changes to your `package.json` files, `pnpm-workspace.yaml` and lockfile, delete the `tarballs` directory, and install again.

Congratulations, you're all setup! Your Cedar Project now runs your local copy of the Cedar Framework.

### Testing the CLI in Your Project

While you can test the CLI using `yarn cfw`, there's an easier way.

If you've made build or design time changes to Cedar—that is, if you've modified one of the following packages:

- api-server
- cli
- core
- eslint-config
- internal
- prerender
- structure
- testing

You can run a development version of the CLI directly from your local copy of the Cedar Framework. You don't even have to sync any dependencies or files!

> For all the packages above, the entry point is the CLI. They're what we consider "build time" and "design time" packages, rather than "run-time" packages (which are web, auth, api, and forms).

To do that, use the `--cwd` option to set the current working directory to your Cedar Project:

```terminal
cd cedar
yarn build
cd packages/cli
yarn dev <cli command> --cwd <project directory>
```

`yarn dev` runs the CLI and `--cwd` makes the command run in your Cedar Project. If you make a change to the code, remember to rebuild the packages!

> Tips:
>
> - You can use `yarn build:watch` to automatically build the framework whilst you're making changes.
> - `--cwd` is optional, it will reference the `__fixtures__/example-todo-main` project in the framework.

## Cloud Developer Environment

You can use the button below to start a developer environment in the cloud and access it through your browser or favourite IDE locally!

This generates a functional test project and links it with the Cedar Framework code in `main`, giving you an easy playground to try out your fixes and contributions.

> Note: if you make changes to the framework, you will need to sync your changes to the test project. You can either:
>
> - Run `yarn cfw project:tarsync` in the terminal, or
> - Use the **"Sync Framework Changes"** task directly from the Ona dashboard

[![Open in Ona](https://gitpod.io/button/open-in-gitpod.svg)](https://gitpod.io/#https://github.com/cedarjs/cedar)

## Local QA and Integration Tests

All of these checks are included in Cedar's GitHub PR Continuous Integration (CI) automation. But it's good practice to understand what they do by using them locally too. The E2E tests aren't something we use every time anymore (because it takes a while), but you should learn how to use it because it comes in handy when your code is failing tests on GitHub and you need to diagnose.

### Build, Lint, Test, and Check

Within your Framework directory, use the following tools and commands to test your code:

1. **Build the packages**: `yarn build`
   - to delete all previous build directories: `yarn build:clean`
2. **Syntax and Formatting**: `yarn lint`
   - to fix errors or warnings: `yarn lint:fix`
3. **Run unit tests for each package**: `yarn test`
4. **Check Yarn resolutions and package.json format**: `yarn check`
   - includes yarn dedupe, constraints, and package.json formatter

### E2E Integration Tests

We use Playwright to test the steps in the [tutorial](https://cedarjs.com/docs/tutorial). You can run this end-to-end (e2e) test locally by running the following in your local copy of the Cedar Framework:

The test runs in Playwright's Chromium. Install it once before the first run:

```terminal
npx playwright install chromium
```

Then run:

```terminal
yarn e2e
```

This builds the framework, creates a new JavaScript project using `create-cedar-app` in a temporary directory, copies your local framework packages into it, starts the dev server, and runs the Playwright tutorial test in `tasks/e2e/` against it.

To create the project in a specific directory, provide its path:

```terminal
yarn e2e <project directory>
```

The tutorial test changes the project it runs against, so use a fresh project for every run. To run the test against a project whose dev server is already running (for example to debug it with Playwright's UI mode), run Playwright directly:

```terminal
cd tasks/e2e
CEDAR_TEST_PROJECT_PATH=<project directory> npx playwright test --ui
```

> **Windows Not Supported:** The command for this is written in bash and will not work on Windows.

## Troubleshooting Dependencies

Most of the time your contribution to Cedar won't involve adding any new dependencies. But of course it also sometimes will, and there's some gotchas in our CI checks that you should be aware of:

- we have a yarn constraint that fails if it sees a caret in a version (e.g. something like `^2.5.4` isn't allowed)
  - the solution to this is simple: pin the version (e.g. `2.5.4`, without the caret—`yarn constraints --fix` may do this for you)
- we check for duplicate dependencies and fail if we find any
  - the solution to this is also simple: run `yarn dedupe`
- we check that all of our `package.json`s are sorted
  - if you happen to accidentally "unsort" a package.json, fixing this should be easy: run `yarn dlx sort-package-json` in the unsorted workspace

### Shared dependency versions

A dependency used by two or more workspaces gets its version from the [Yarn catalog](https://yarnpkg.com/features/catalogs) in `.yarnrc.yml`. The workspaces' `package.json` files say `"catalog:"` instead of a version. Prisma packages use the `prisma` catalog (`"catalog:prisma"`) and all have the same version.

- To bump a shared dependency, change its version in `.yarnrc.yml`, run `yarn constraints --fix` (peer dependencies spell their version out, and this updates them), then run `yarn install`
- To add a dependency that another workspace already uses, add it with `"catalog:"` as the version. `yarn constraints` fails if a shared dependency isn't in the catalog
- The create-cedar-app templates aren't workspaces, so they spell their versions out

## Yarn v3: Tips and Troubleshooting

### Yarn Commands and Utilities

**`yarn add --interactive`**
Reuse the specified package from other workspaces in the project. Example:

```
yarn workspace create-cedar-app add -i rimraf
```

> Note: Interactivity is enabled by default

For example, if we're using `yarn add` to add a dependency to a workspace (say `packages/codemods`), and we already have that dependency in another workspace (say `packages/api-server`), yarn will ask us if we want to use the same version:

```
cedar/packages/codemods$ yarn add yargs
? Which range do you want to use? …
❯ Reuse yargs@16.2.0 (originally used by @cedarjs/api-server@0.37.2 and 2 others)
  Use yargs@^17.2.1 (resolved from latest)
```

**`yarn workspaces foreach ...`**
This is a command from the workspaces plugin. Runs the command across all workspaces. Example:

```
yarn workspaces foreach -i  -v some-package
```

-v: outputs the package name the command is currently running against

### Added to CI: dedupe and constraints

**`yarn dedupe --check`**

> Duplicates are defined as descriptors with overlapping ranges being resolved and
> locked to different locators. They are a natural consequence of Yarn's
> deterministic installs, but they can sometimes pile up and unnecessarily
> increase the size of your project.
> This command dedupes dependencies in the current project using different
> strategies (only one is implemented at the moment).

**`yarn constraints`**
See new file `constraints.pro` for repo config

- [Yarn Constraints](https://yarnpkg.com/features/constraints)
- Reference from Babel project: https://github.com/babel/babel/blob/main/constraints.pro

#### New Files

Yarn `v3` keeps more of itself in the repo than before.
For example, yarn `v3` isn't installed globally, but on a per-project basis.

Here's a quick overview of some of the new yarn-related files in this repo:

| File             | Description                                                          |
| :--------------- | :------------------------------------------------------------------- |
| `.yarnrc.yml`    | Yarn's configuration file                                            |
| `.yarn/plugins`  | Where installed [plugins](https://yarnpkg.com/features/plugins) live |
| `.yarn/releases` | The `yarn v3` binaries themselves                                    |

#### Advanced Cases

If needed, there's more information in [this PR #3154 comment](https://github.com/redwoodjs/redwood/pull/3154#issue-957115489) about special cases:

- "Binary hoisting" is no longer allowed
- Specifying Yarn v1 binary (when necessary)
- `yarn dlx`
- Set `YARN_IGNORE_PATH=1` to ignore local yarn version settings
- how "postinstall" script works

# Creating a Reproduction to Include with Issues

Are you about to open an issue? Including a reproduction, either as a series of steps, as a public GitHub repo, or as an Ona snapshot, will definitely let us help you faster!

## Option 1: Create an Ona Snapshot

This is a great option when the issue you're reporting is cross-platform. I.e., it isn't a Windows-specific issue. You can create a snapshot of the [Redwood starter repo](https://github.com/redwoodjs/starter) using Ona's cloud development environment.

https://user-images.githubusercontent.com/1521877/176033049-d3c57b92-3ee6-4c60-918b-fdbcfa83fd0f.mp4

## Option 2: Fork the Starter Repo

You can always fork the [Redwood starter repo](https://github.com/redwoodjs/starter) which is a brand new project with the latest stable version of Redwood.
Once you make your changes in your fork, include the link to your repo in your issue. This'll make it much easier for us to understand what's going on.

# Release Publishing

## Canary publishing

Every time a commit is added to the `main` branch, a `canary` release is automatically published to npm. The most recent `canary` packages can be used in Cedar Project via the following command:

```
yarn rw upgrade --tag canary
```

## Release Candidate publishing

For testing and QA purposes, Release Candidates (RCs) will be published prior to a GA release. The process is (will be) automated:

1. A release branch is created from `main`, e.g. `release/minor/v1.2.0`
2. Once published, any commits to the release branch will trigger automatic publishing of an RC, e.g. `v1.2.0-rc.1`

The most recent RC packages can be used in Cedar Projects via the following command:

```
yarn rw upgrade --tag rc
```

## Publishing New Versions: `@latest`

See https://github.com/cedarjs/release-tooling.

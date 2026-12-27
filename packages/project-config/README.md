# Project Config

`@cedarjs/project-config` knows where things are in a Cedar project, and how the
project is configured. Cedar's other packages use it, and so do Cedar apps.

```ts
import { getConfig, getPaths } from '@cedarjs/project-config'

// The absolute path to the project's `api/src/lib` directory
getPaths().api.lib

// The value from `cedar.toml`, or Cedar's default if it isn't set there
getConfig().web.port
```

It finds the project by looking for `cedar.toml` (or `redwood.toml`) in the
current directory and its parents. Set `CEDAR_CWD` to start from another
directory. `getPaths()` and `getConfig()` throw an error if there's no such
file.

The package reads from the file system, so it only works in Node.js, not in the
browser.

## What's in it

| Area            | Functions                                                                         |
| --------------- | --------------------------------------------------------------------------------- |
| Config          | `getConfig`, `getRawConfig`, `getConfigPath`                                      |
| Paths           | `getPaths`, `getBaseDir`, `getGeneratedDataDirPath`                               |
| Finding files   | `resolveFile`, `resolveImportPath`, `resolveDirectoryModule`, `findUp`            |
| Path formats    | `importStatementPath`, `ensurePosixPath`                                          |
| Prisma          | `loadPrismaConfig`, `getSchemaPath`, `getMigrationsPath`, `getDataMigrationsPath` |
| Env variables   | `readEnvVar`, `parsePort`                                                         |
| OpenTelemetry   | `getOTelSetupFileUrl`, `getOTelImportArgs`                                        |
| Running servers | `writeApiProcessMeta`                                                             |

These are the main ones. See [`src/index.ts`](./src/index.ts) for the rest.

Two areas have their own import paths:

- `@cedarjs/project-config/packageManager` has `getPackageManager`, which tells
  you if the project uses Yarn, npm or pnpm
- `@cedarjs/project-config/workspaces` has `getNonApiWebWorkspaces`, which
  returns the project's workspace entries other than `api` and `web`, for
  example `packages/*`

## Using it in an app

New Cedar apps have this package in their root `package.json`, and use
`getPaths()` in `api/src/lib/db.ts` and `graphql.config.cjs`. Use `getPaths()`
and `getConfig()` in your own code too, when you need a path or a setting on the
api side or in a script.

The other functions are mainly there for Cedar's own packages.

## `project-config` or `structure`?

`@cedarjs/project-config` never parses the app's source code. It reads config
files and the Prisma schema, and checks which files exist.

To find out what's in the code, like the app's routes, pages, cells and
services, use [`@cedarjs/structure`](../structure/README.md). It's built on top
of this package, and is only for development and build tools.

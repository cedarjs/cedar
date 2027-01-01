---
description: A comprehensive reference of Cedar's CLI
---

# Command Line Interface

The following is a comprehensive reference of the Cedar CLI. You can get a glimpse of all the commands by scrolling the aside to the right.

The Cedar CLI has two entry-point commands:

1. **redwood** (alias `rw`), which is for developing an application, and
2. **redwood-tools** (alias `rwt`), which is for contributing to the framework.

This document covers the `redwood` command . For `redwood-tools`, see [Contributing](https://github.com/cedarjs/cedar/blob/main/CONTRIBUTING.md#cli-reference-redwood-tools) in the Cedar repo.

**A Quick Note on Syntax**

We use [yargs](http://yargs.js.org/) and borrow its syntax here:

```
yarn cedar generate page <name> [path] --option
```

- `redwood generate page` is the command.
- `<name>` and `[path]` are positional arguments.
  - `<>` denotes a required argument.
  - `[]` denotes an optional argument.
- `--option` is an option.

Every argument and option has a type. Here `<name>` and `[path]` are strings and `--option` is a boolean.

You'll also sometimes see arguments with trailing `..` like:

```
yarn cedar build [side..]
```

The `..` operator indicates that the argument accepts an array of values. See [Variadic Positional Arguments](https://github.com/yargs/yargs/blob/master/docs/advanced.md#variadic-positional-arguments).

## create cedar-app

Create a Cedar project using the yarn create command:

```
yarn create cedar-app <project directory> [option]
```

| Arguments & Options    | Description                                                                                                                                           |
| :--------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `project directory`    | Specify the project directory [Required]                                                                                                              |
| `--yarn-install`       | Enables the yarn install step and version-requirement checks. You can pass `--no-yarn-install` to disable this behavior                               |
| `--typescript`, `--ts` | Generate a TypeScript project. JavaScript by default                                                                                                  |
| `--overwrite`          | Create the project even if the specified project directory isn't empty                                                                                |
| `--no-telemetry`       | Disable telemetry for this create command. Set `CEDAR_DISABLE_TELEMETRY=1` to turn it off for Cedar CLI commands too. See [Telemetry](./telemetry.md) |
| `--yarn1`              | Use yarn 1 instead of yarn 3                                                                                                                          |
| `--git-init`, `--git`  | Initialize a git repo during the install process, disabled by default                                                                                 |

If you run into trouble during the yarn install step, which may happen if you're developing on an external drive and in other miscellaneous scenarios, try the `--yarn1` flag:

```
yarn create cedar-app my-redwood-project --yarn1
```

## build

Build for production.

```bash
yarn cedar build [side..]
```

We use Babel to transpile the api side into `./api/dist` and Vite to package the web side into `./web/dist`.

| Arguments & Options | Description                                                                      |
| :------------------ | :------------------------------------------------------------------------------- |
| `side`              | Which side(s) to build. Choices are `api` and `web`. Defaults to `api` and `web` |
| `--verbose, -v`     | Print more information while building                                            |

#### Usage

See [Builds](builds.md).

#### Example

Running `yarn cedar build` without any arguments generates the Prisma client and builds both sides of your project:

```bash
~/cedar-app$ yarn cedar build
yarn run v1.22.4
$ /cedar-app/node_modules/.bin/cedar build
✔ Generating the Prisma client...
✔ Building "api"...
✔ Building "web"...
Done in 17.37s.
```

Files are output to each side's `dist` directory:

```plaintext {2,6}
├── api
│   ├── dist
│   ├── prisma
│   └── src
└── web
    ├── dist
    ├── public
    └── src
```

## check (alias diagnostics)

Get structural diagnostics for a Cedar project (experimental).

```
yarn cedar check
```

#### Example

```bash
~/cedar-app$ yarn cedar check
yarn run v1.22.4
web/src/Routes.js:14:5: error: You must specify a 'notfound' page
web/src/Routes.js:14:19: error: Duplicate Path
web/src/Routes.js:15:19: error: Duplicate Path
web/src/Routes.js:17:40: error: Page component not found
web/src/Routes.js:17:19: error (INVALID_ROUTE_PATH_SYNTAX): Error: Route path contains duplicate parameter: "/{id}/{id}"
```

## console (alias c)

Launch an interactive Cedar shell (experimental):

- This has not yet been tested on Windows.
- The Prisma Client must be generated _prior_ to running this command, e.g. `yarn cedar prisma generate`. This is a known issue.

```
yarn cedar console
```

Right now, you can only use the Cedar console to interact with your database (always with `await`):

#### Example

```bash
~/cedar-app$ yarn cedar console
yarn run v1.22.4
> await db.user.findMany()
> [ { id: 1, email: 'tom@cedarjs.com', name: 'Tom'  } ]
```

## data-migrate

Data migration tools.

```bash
yarn cedar data-migrate <command>
```

| Command   | Description                                                                                 |
| :-------- | :------------------------------------------------------------------------------------------ |
| `install` | Appends `DataMigration` model to `schema.prisma`, creates `api/db/dataMigrations` directory |
| `up`      | Executes outstanding data migrations                                                        |

### data-migrate install

- Appends a `DataMigration` model to `schema.prisma` for tracking which data migrations have already run.
- Creates a DB migration using `yarn cedar prisma migrate dev --create-only create_data_migrations`.
- Creates `api/db/dataMigrations` directory to contain data migration scripts

```bash
yarn cedar data-migrate install
```

### data-migrate up

Executes outstanding data migrations against the database. Compares the list of files in `api/db/dataMigrations` to the records in the `DataMigration` table in the database and executes any files not present.

If an error occurs during script execution, any remaining scripts are skipped and console output will let you know the error and how many subsequent scripts were skipped.

```bash
yarn cedar data-migrate up
```

## dev

Start development servers for api and web.

```bash
yarn cedar dev [side..]
```

`yarn cedar dev api` starts the Cedar dev server and `yarn cedar dev web` starts the Vite dev server with Cedar's config.

| Argument           | Description                                                                            |
| :----------------- | :------------------------------------------------------------------------------------- |
| `side`             | Which dev server(s) to start. Choices are `api` and `web`. Defaults to `api` and `web` |
| `--forward, --fwd` | String of one or more Vite Dev Server config options. See example usage below          |

#### Usage

If you're only working on your sdl and services, you can run just the api server to get GraphQL Playground on port 8911:

```bash
~/cedar-app$ yarn cedar dev api
yarn run v1.22.4
$ /cedar-app/node_modules/.bin/cedar dev api
$ /cedar-app/node_modules/.bin/dev-server
15:04:51 api | Listening on http://localhost:8911
15:04:51 api | Watching /home/dominic/projects/cedar/cedar-app/api
15:04:51 api \
  | 15:04:51 api | Now serving
15:04:51 api \
  | 15:04:51 api | ► http://localhost:8911/graphql/
```

Using `--forward` (alias `--fwd`), you can pass one or more Vite Dev Server [config options](https://vitejs.dev/guide/cli#vite). The following will run the dev server, set the port to `1234`, and disable automatic browser opening.

```bash
~/cedar-app$ yarn cedar dev --fwd="--port=1234 --open=false"
```

When there's no interactive terminal attached (CI, AI coding agents, etc.), the dev server defaults to `--open=false` automatically, so you don't need to pass it explicitly in those environments.

You may need to access your dev application from a different host, like your mobile device or an SSH tunnel. To resolve the “Invalid Host Header” message, run the following:

```bash
~/cedar-app$ yarn cedar dev --fwd="--allowed-hosts all"
```

For the full list of Vite Dev Server settings, see [this documentation](https://vitejs.dev/guide/cli#vite).

For the full list of Server Configuration settings, see [this documentation](app-configuration-cedar-toml.md#api).

## deploy

Deploy your redwood project to a hosting provider target.

**Netlify, Vercel, and Render**

For hosting providers that auto deploy from Git, the deploy command runs the set of steps to build, apply production DB changes, and apply data migrations. In this context, it is often referred to as a Build Command. _Note: for Render, which uses traditional infrastructure, the command also starts Cedar's api server._

**AWS**

This command runs the steps to both build your project _and_ deploy it to AWS.

```
yarn cedar deploy <target>
```

| Commands                      | Description                              |
| :---------------------------- | :--------------------------------------- |
| `serverless`                  | Deploy to AWS using Serverless framework |
| `netlify [...commands]`       | Build command for Netlify deploy         |
| `render <side> [...commands]` | Build command for Render deploy          |
| `vercel [...commands]`        | Build command for Vercel deploy          |

### deploy serverless

Deploy to AWS CloudFront and Lambda using [Serverless](https://www.serverless.com/) framework

```
yarn cedar deploy serverless
```

| Options & Arguments | Description                                                                                                                                 |
| :------------------ | :------------------------------------------------------------------------------------------------------------------------------------------ |
| `--side`            | which Side(s)to deploy [choices: "api", "web"] [default: "web","api"]                                                                       |
| `--stage`           | serverless stage, see [serverless stage docs](https://www.serverless.com/blog/stages-and-environments) [default: "production"]              |
| `--pack-only`       | Only package the build for deployment                                                                                                       |
| `--first-run`       | Use this flag the first time you deploy. The first deploy wizard will walk you through configuring your web side to connect to the api side |

### deploy netlify

Build command for Netlify deploy

```
yarn cedar deploy netlify
```

| Options                | Description                                         |
| :--------------------- | :-------------------------------------------------- |
| `--build`              | Build for production [default: "true"]              |
| `--prisma`             | Apply database migrations [default: "true"]         |
| `--data-migrate, --dm` | Migrate the data in your database [default: "true"] |

#### Example

The following command will build, apply Prisma DB migrations, and skip data migrations.

```
yarn cedar deploy netlify --no-data-migrate
```

:::warning
While you may be tempted to use the [Netlify CLI](https://cli.netlify.com) commands to [build](https://cli.netlify.com/commands/build) and [deploy](https://cli.netlify.com/commands/deploy) your project directly from you local project directory, doing so **will lead to errors when deploying and/or when running functions**. I.e. errors in the function needed for the GraphQL server, but also other serverless functions.

The main reason for this is that these Netlify CLI commands simply build and deploy -- they build your project locally and then push the dist folder. That means that when building a CedarJS project, the [Prisma client is generated with binaries matching the operating system at build time](https://cli.netlify.com/commands/link) -- and not the [OS compatible](https://www.prisma.io/docs/reference/api-reference/prisma-schema-reference#binarytargets-options) with running functions on Netlify. Your Prisma client engine may be `darwin` for OSX or `windows` for Windows, but it needs to be `debian-openssl-1.1.x` or `rhel-openssl-1.1.x`. If the client is incompatible, your functions will fail.

Therefore, please follow the [instructions in the Tutorial](tutorial/chapter4/deployment.md#netlify) to sync your GitHub (or other compatible source control service) repository with Netlify and allow their build and deploy system to manage deployments.

The [Netlify CLI](https://cli.netlify.com) still works well for [linking your project to your site](https://cli.netlify.com/commands/link), testing local builds and also using their [dev](https://cli.netlify.com/commands/dev) or [dev --live](https://cli.netlify.com/commands/dev) to share your local dev server via a tunnel.
:::

### deploy render

Build (web) and Start (api) command for Render deploy. (For usage instructions, see the Render [Deploy Cedar](https://render.com/docs/deploy-redwood) doc.)

```
yarn cedar deploy render <side>
```

| Options & Arguments    | Description                                         |
| :--------------------- | :-------------------------------------------------- |
| `side`                 | select side to build [choices: "api", "web"]        |
| `--prisma`             | Apply database migrations [default: "true"]         |
| `--data-migrate, --dm` | Migrate the data in your database [default: "true"] |
| `--serve`              | Run server for api in production [default: "true"]  |

#### Example

The following command will build the Web side for static-site CDN deployment.

```
yarn cedar deploy render web
```

The following command will apply Prisma DB migrations, run data migrations, and start the api server.

```
yarn cedar deploy render api
```

### deploy vercel

Build command for Vercel deploy

```
yarn cedar deploy vercel
```

| Options                | Description                                         |
| :--------------------- | :-------------------------------------------------- |
| `--build`              | Build for production [default: "true"]              |
| `--prisma`             | Apply database migrations [default: "true"]         |
| `--data-migrate, --dm` | Migrate the data in your database [default: "true"] |

#### Example

The following command will build, apply Prisma DB migrations, and skip data migrations.

```
yarn cedar deploy vercel --no-data-migrate
```

## destroy (alias d)

Rollback changes made by the generate command.

```
yarn cedar destroy <type>
```

| Command              | Description                                                                     |
| :------------------- | :------------------------------------------------------------------------------ |
| `cell <name>`        | Destroy a cell component                                                        |
| `component <name>`   | Destroy a component                                                             |
| `function <name>`    | Destroy a Function                                                              |
| `layout <name>`      | Destroy a layout component                                                      |
| `page <name> [path]` | Destroy a page and route component                                              |
| `scaffold <model>`   | Destroy pages, SDL, and Services files based on a given DB schema Model         |
| `sdl <model>`        | Destroy a GraphQL schema and service component based on a given DB schema Model |
| `service <name>`     | Destroy a service component                                                     |
| `directive <name>`   | Destroy a directive                                                             |

## exec

Execute scripts generated by [`yarn cedar generate script <name>`](#generate-script) to run one-off operations, long-running jobs, or utility scripts.

#### Usage

You can pass any flags to the command and use them within your script. A literal `--` before your script's own flags is optional and passed through the same way (e.g. `yarn cedar exec syncStripeProducts -- foo --firstParam 'hello'`):

```
❯ yarn cedar exec syncStripeProducts foo --firstParam 'hello' --two 'world'

[18:13:56] Generating Prisma client [started]
[18:13:57] Generating Prisma client [completed]
[18:13:57] Running script [started]
:: Executing script with args ::
{ _: [ 'exec', 'foo' ], firstParam: 'hello', two: 'world', '$0': 'rw' }
[18:13:58] Running script [completed]
✨  Done in 4.37s.
```

**Examples of CLI scripts:**

- One-off scripts—such as syncing your Stripe products to your database
- A background worker you can off-load long running tasks
- Custom seed scripts for your application during development

See [this how to](how-to/background-worker.md) for an example of using exec to run a background worker.

## experimental (alias exp)

Set up and run experimental features.

Some caveats:

- these features do not follow SemVer (may be breaking changes in minor and patch releases)
- these features may be deprecated or removed (anytime)
- your feedback is wanted and necessary!

For more information, including details about specific features, see this Cedar Forum category:
[Experimental Features](https://community.redwoodjs.com/c/experimental-features/25)

**Available Experimental Features**
View all that can be _set up_:

```
yarn cedar experimental --help
```

## generate (alias g)

Save time by generating boilerplate code.

```
yarn cedar generate <type>
```

Some generators require that their argument be a model in your `schema.prisma`. When they do, their argument is named `<model>`.

| Command                | Description                                                                                           |
| ---------------------- | ----------------------------------------------------------------------------------------------------- |
| `cell <name>`          | Generate a cell component                                                                             |
| `component <name>`     | Generate a component component                                                                        |
| `dataMigration <name>` | Generate a data migration component                                                                   |
| `dbAuth`               | Generate sign in, sign up and password reset pages for dbAuth                                         |
| `deploy <provider>`    | Generate a deployment configuration                                                                   |
| `function <name>`      | Generate a Function                                                                                   |
| `job <name>`           | Generate a background job                                                                             |
| `layout <name>`        | Generate a layout component                                                                           |
| `page <name> [path]`   | Generate a page component                                                                             |
| `scaffold <model>`     | Generate Pages, SDL, and Services files based on a given DB schema Model. Also accepts `<path/model>` |
| `sdl <model>`          | Generate a GraphQL schema and service object                                                          |
| `secret`               | Generate a secret key using a cryptographically-secure source of entropy                              |
| `service <name>`       | Generate a service component                                                                          |
| `types`                | Generate types and supplementary code                                                                 |
| `script <name>`        | Generate a script that can use your services/libs to execute with `redwood exec script <name>`        |

### TypeScript generators

If your project is configured for TypeScript (see the [TypeScript docs](typescript)), the generators will automatically detect and generate `.ts`/`.tsx` files for you

**Undoing a Generator with a Destroyer**

Most generate commands (i.e., everything but `yarn cedar generate dataMigration`) can be undone by their corresponding destroy command. For example, `yarn cedar generate cell` can be undone with `yarn cedar destroy cell`.

### generate cell

Generate a cell component.

```bash
yarn cedar generate cell <name>
```

Cells are signature to Cedar. We think they provide a simpler and more declarative approach to data fetching.

| Arguments & Options  | Description                                                                                                                                                      |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`               | Name of the cell                                                                                                                                                 |
| `--force, -f`        | Overwrite existing files                                                                                                                                         |
| `--typescript, --ts` | Generate TypeScript files Enabled by default if we detect your project is TypeScript                                                                             |
| `--query`            | Use this flag to specify a specific name for the GraphQL query. The query name must be unique                                                                    |
| `--list`             | Use this flag to generate a list cell. This flag is needed when dealing with irregular words whose plural and singular is identical such as equipment or pokemon |
| `--before-query`     | Include a typed `beforeQuery` stub for configuring the query (e.g. variables, fetch policy)                                                                      |
| `--after-query`      | Include a typed `afterQuery` stub for sanitizing data returned from the query                                                                                    |
| `--is-empty`         | Include a typed `isEmpty` stub for overriding the default check for the Empty component                                                                          |
| `--tests`            | Generate test files [default: true]                                                                                                                              |
| `--stories`          | Generate Storybook files [default: true]                                                                                                                         |
| `--rollback`         | Rollback changes if an error occurs [default: true]                                                                                                              |

#### Usage

The cell generator supports both single items and lists. See the [Single Item Cell vs List Cell](cells.md#single-item-cell-vs-list-cell) section of the Cell documentation.

See the [Cells](tutorial/chapter2/cells.md) section of the Tutorial for usage examples.

**Destroying**

```
yarn cedar destroy cell <name>
```

#### Example

Generating a user cell:

```bash
~/cedar-app$ yarn cedar generate cell user
yarn run v1.22.4
$ /cedar-app/node_modules/.bin/cedar g cell user
✔ Generating cell files...
✔ Writing $(./web/src/components/UserCell/UserCell.test.js)...
✔ Writing $(./web/src/components/UserCell/UserCell.js)...
Done in 1.00s.
```

A cell defines and exports four constants: `QUERY`, `Loading`, `Empty`, `Failure`, and `Success`:

```jsx title="./web/src/components/UserCell/UserCell.js"
export const QUERY = gql`
  query {
    user {
      id
    }
  }
`

export const Loading = () => <div>Loading...</div>

export const Empty = () => <div>Empty</div>

export const Failure = ({ error }) => <div>Error: {error.message}</div>

export const Success = ({ user }) => {
  return JSON.stringify(user)
}
```

### generate component

Generate a component.

```bash
yarn cedar generate component <name>
```

Cedar loves function components and makes extensive use of React Hooks, which are only enabled in function components.

| Arguments & Options  | Description                                                                          |
| -------------------- | ------------------------------------------------------------------------------------ |
| `name`               | Name of the component                                                                |
| `--force, -f`        | Overwrite existing files                                                             |
| `--typescript, --ts` | Generate TypeScript files Enabled by default if we detect your project is TypeScript |
| `--tests`            | Generate test files [default: true]                                                  |
| `--stories`          | Generate Storybook files [default: true]                                             |
| `--rollback`         | Rollback changes if an error occurs [default: true]                                  |

**Destroying**

```
yarn cedar destroy component <name>
```

#### Example

Generating a user component:

```bash
~/cedar-app$ yarn cedar generate component user
yarn run v1.22.4
$ /cedar-app/node_modules/.bin/cedar g component user
✔ Generating component files...
✔ Writing $(./web/src/components/User/User.test.js)...
✔ Writing $(./web/src/components/User/User.js)...
Done in 1.02s.
```

The component will export some jsx telling you where to find it.

```jsx title="./web/src/components/User/User.js"
const User = () => {
  return (
    <div>
      <h2>{'User'}</h2>
      <p>{'Find me in ./web/src/components/User/User.js'}</p>
    </div>
  )
}

export default User
```

### generate dataMigration

Generate a data migration script.

```
yarn cedar generate dataMigration <name>
```

Creates a data migration script in `api/db/dataMigrations`.

| Arguments & Options | Description                                                              |
| :------------------ | :----------------------------------------------------------------------- |
| `name`              | Name of the data migration, prefixed with a timestamp at generation time |
| `--rollback`        | Rollback changes if an error occurs [default: true]                      |

#### Usage

See the [Data Migration](data-migrations.md) docs.

#### Usage

See the [Deploy](/docs/deploy/introduction) docs.

### generate dbAuth

Generate log in, sign up, forgot password, password reset, change password, devices, passkeys and email link pages for dbAuth

```
yarn cedar generate dbAuth
```

| Arguments & Options | Description                                                                                                                                                     |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--username-label`  | The label to give the username field on the auth forms, e.g. "Email". Defaults to "Username". If not specified you will be prompted                             |
| `--password-label`  | The label to give the password field on the auth forms, e.g. "Secret". Defaults to "Password". If not specified you will be prompted                            |
| `--passkeys, -w`    | Whether or not to add passkeys to the log in and sign up pages, and generate a Passkeys page. If not specified you will be prompted. `--webauthn` does the same |
| `--skip-change`     | Skip generating the Change Password page                                                                                                                        |
| `--skip-devices`    | Skip generating the Devices page. It's only generated if your app saves sessions                                                                                |
| `--skip-email-link` | Skip generating the Email Link page. It's only generated if your app uses email links                                                                           |
| `--skip-forgot`     | Skip generating the Forgot Password page                                                                                                                        |
| `--skip-login`      | Skip generating the log in page                                                                                                                                 |
| `--skip-passkeys`   | Skip generating the Passkeys page. It's only generated if your app uses passkeys                                                                                |
| `--skip-reset`      | Skip generating the Reset Password page                                                                                                                         |
| `--skip-signup`     | Skip generating the sign up page                                                                                                                                |
| `--rollback`        | Rollback changes if an error occurs [default: true]                                                                                                             |

If you don't want to create your own log in, sign up, forgot password, password
reset and change password pages from scratch you can use this generator. The
pages will be available at /login, /signup, /forgot-password, /reset-password
and /change-password. If your app
[saves sessions](./auth/dbauth.md#ending-sessions) there's also a page at /devices,
where logged in users log out their other devices. With passkeys there's one
at /passkeys, where they manage their passkeys. If your app uses
[email links](./auth/dbauth.md#email-links), the page that they go to is at /email-link,
and the log in and sign up pages can send them. Check the post-install
instructions for one change you need to make to those pages: where to redirect the
user to once their log in/sign up is successful.

If you have [turned off passwords](./auth/dbauth.md#passwordsenabled), the pages have
no password fields, and the forgot password, password reset and change password pages
aren't generated.

With a username label that means "email", like "Email", "E-mail" or "Email
address", the username field is an `<EmailField>`, and browsers only submit the
form when the value is a valid email address. With any other label it's a
`<TextField>`.

If you'd rather create your own, you might want to start from the generated
pages anyway as they'll contain the other code you need to actually submit the
log in credentials or sign up fields to the server for processing.

:::important
This `generate dbAuth` command simply adds the pages. You must add the necessary dbAuth functions and
app setup by running `yarn cedar setup auth dbAuth` to fully use dbAuth.
:::

### generate directive

Generate a directive.

```bash
yarn cedar generate directive <name>
```

| Arguments & Options  | Description                                                           |
| -------------------- | --------------------------------------------------------------------- |
| `name`               | Name of the directive                                                 |
| `--force, -f`        | Overwrite existing files                                              |
| `--typescript, --ts` | Generate TypeScript files (defaults to your projects language target) |
| `--type`             | Directive type [Choices: "validator", "transformer"]                  |
| `--rollback`         | Rollback changes if an error occurs [default: true]                   |

#### Usage

See [Cedar Directives](directives.md).

**Destroying**

```
yarn cedar destroy directive <name>
```

#### Example

Generating a `myDirective` directive using the interactive command:

```bash
yarn cedar g directive myDirective

? What type of directive would you like to generate? › - Use arrow-keys. Return to submit.
❯ Validator - Implement a validation: throw an error if criteria not met to stop execution
Transformer - Modify values of fields or query responses
```

### generate function

Generate a Function.

```
yarn cedar generate function <name>
```

Not to be confused with Javascript functions, Capital-F Functions are meant to be deployed to serverless endpoints like AWS Lambda.

| Arguments & Options  | Description                                                                          |
| -------------------- | ------------------------------------------------------------------------------------ |
| `name`               | Name of the function                                                                 |
| `--force, -f`        | Overwrite existing files                                                             |
| `--typescript, --ts` | Generate TypeScript files Enabled by default if we detect your project is TypeScript |
| `--rollback`         | Rollback changes if an error occurs [default: true]                                  |

#### Usage

See the [Custom Function](how-to/custom-function.md) how to.

**Destroying**

```
yarn cedar destroy function <name>
```

#### Example

Generating a user function:

```bash
~/cedar-app$ yarn cedar generate function user
yarn run v1.22.4
$ /cedar-app/node_modules/.bin/cedar g function user
✔ Generating function files...
✔ Writing $(./api/src/functions/user.js)...
Done in 16.04s.
```

Functions get passed `context` which provides access to things like the current user:

```jsx title="./api/src/functions/user.js"
export const handler = async (event, context) => {
  return {
    statusCode: 200,
    body: `user function`,
  }
}
```

Now if we run `yarn cedar dev api`:

```plaintext {11}
~/cedar-app$ yarn cedar dev api
yarn run v1.22.4
$ /cedar-app/node_modules/.bin/cedar dev api
$ /cedar-app/node_modules/.bin/dev-server
17:21:49 api | Listening on http://localhost:8911
17:21:49 api | Watching /home/dominic/projects/cedar/cedar-app/api
17:21:49 api |
17:21:49 api | Now serving
17:21:49 api |
17:21:49 api | ► http://localhost:8911/graphql/
17:21:49 api | ► http://localhost:8911/user/
```

### generate job

Generate a background job file (and optional tests) in `api/src/jobs`.

```bash
yarn cedar generate job <name>
```

| Arguments & Options  | Description                                                                           |
| -------------------- | ------------------------------------------------------------------------------------- |
| `name`               | Name of the job ("Job" suffix is optional)                                            |
| `--force, -f`        | Overwrite existing files                                                              |
| `--typescript, --ts` | Generate TypeScript files. Enabled by default if we detect your project is TypeScript |
| `--tests`            | Generate test files [default: true]                                                   |

#### Example

```bash
yarn cedar generate job WelcomeEmail
# or
yarn cedar g job WelcomeEmail
```

:::info[Job naming]
By convention a job filename and exported code ends in `Job` and the generate command enforces this. If you don't include "Job" at the end of the name, the generator will add it. For example, with the above command, the file generated would be `api/src/jobs/WelcomeEmailJob/WelcomeEmailJob.{js|ts}`.
:::

Learn more about jobs in the [Background Jobs docs](background-jobs).

### generate layout

Generate a layout component.

```bash
yarn cedar generate layout <name>
```

Layouts wrap pages and help you stay DRY.

| Arguments & Options  | Description                                                                          |
| -------------------- | ------------------------------------------------------------------------------------ |
| `name`               | Name of the layout                                                                   |
| `--force, -f`        | Overwrite existing files                                                             |
| `--typescript, --ts` | Generate TypeScript files Enabled by default if we detect your project is TypeScript |
| `--tests`            | Generate test files [default: true]                                                  |
| `--stories`          | Generate Storybook files [default: true]                                             |
| `--skipLink`         | Generate a layout with a skip link [default: false]                                  |
| `--rollback`         | Rollback changes if an error occurs [default: true]                                  |

#### Usage

See the [Layouts](tutorial/chapter1/layouts.md) section of the tutorial.

**Destroying**

```
yarn cedar destroy layout <name>
```

#### Example

Generating a user layout:

```bash
~/cedar-app$ yarn cedar generate layout user
yarn run v1.22.4
$ /cedar-app/node_modules/.bin/cedar g layout user
✔ Generating layout files...
✔ Writing $(./web/src/layouts/UserLayout/UserLayout.test.js)...
✔ Writing $(./web/src/layouts/UserLayout/UserLayout.js)...
Done in 1.00s.
```

A layout will just export its children:

```jsx title="./web/src/layouts/UserLayout/UserLayout.test.js"
const UserLayout = ({ children }) => {
  return <>{children}</>
}

export default UserLayout
```

### generate model

Generate a RedwoodRecord model.

```bash
yarn cedar generate model <name>
```

| Arguments & Options | Description                                         |
| ------------------- | --------------------------------------------------- |
| `name`              | Name of the model (in schema.prisma)                |
| `--force, -f`       | Overwrite existing files                            |
| `--rollback`        | Rollback changes if an error occurs [default: true] |

#### Usage

See the [RedwoodRecord docs](redwoodrecord.md).

#### Example

```bash
~/cedar-app$ yarn cedar generate model User
yarn run v1.22.4
$ /cedar-app/node_modules/.bin/cedar g model User
✔ Generating model file...
✔ Successfully wrote file $(./api/src/models/User.js)
✔ Parsing datamodel, generating api/src/models/index.js...

Wrote /Users/rob/Sites/cedarjs/cedar_record/.cedar/datamodel.json
Wrote /Users/rob/Sites/cedarjs/cedar_record/api/src/models/index.js

✨ Done in 3.74s.
```

Generating a model automatically runs `yarn cedar record init` as well.

### generate page

Generates a page component and updates the routes.

```bash
yarn cedar generate page < name > [path]
```

`path` can include a route parameter which will be passed to the generated
page. The syntax for that is `/path/to/page/{routeParam}/more/path`. You can
also specify the type of the route parameter if needed: `{routeParam:Int}`. If
`path` isn't specified, or if it's just a route parameter, it will be derived
from `name` and the route parameter, if specified, will be added to the end.

This also updates `Routes.js` in `./web/src`.

If `Routes.js` already has a route with the same path or the same name, for
example from a scaffold, the page is created but no route is added. The command
prints the existing route, and what you can do to show your new page. Route
parameters don't make paths different, so `/quote/{id}` and `/quote/{id:Int}` are
the same path.

| Arguments & Options  | Description                                                                          |
| -------------------- | ------------------------------------------------------------------------------------ |
| `name`               | Name of the page                                                                     |
| `path`               | URL path to the page. Defaults to `name`                                             |
| `--force, -f`        | Overwrite existing files                                                             |
| `--typescript, --ts` | Generate TypeScript files Enabled by default if we detect your project is TypeScript |
| `--tests`            | Generate test files [default: true]                                                  |
| `--stories`          | Generate Storybook files [default: true]                                             |
| `--rollback`         | Rollback changes if an error occurs [default: true]                                  |

**Destroying**

```
yarn cedar destroy page <name> [path]
```

**Examples**

Generating a home page:

```plaintext
~/cedar-app$ yarn cedar generate page home /
yarn run v1.22.4
$ /cedar-app/node_modules/.bin/cedar g page home /
  ✔ Generating page files...
    ✔ Writing `./web/src/pages/HomePage/HomePage.test.js`...
    ✔ Writing `./web/src/pages/HomePage/HomePage.js`...
  ✔ Updating routes file...
Done in 1.02s.
```

The page returns jsx telling you where to find it:

```jsx title="./web/src/pages/HomePage/HomePage.js"
const HomePage = () => {
  return (
    <div>
      <h1>HomePage</h1>
      <p>Find me in ./web/src/pages/HomePage/HomePage.js</p>
    </div>
  )
}

export default HomePage
```

And the route is added to `Routes.js`:

```jsx {6} title="./web/src/Routes.js"
const Routes = () => {
  return (
    <Router>
      <Route path="/" page={HomePage} name="home" />
      <Route notfound page={NotFoundPage} />
    </Router>
  )
}
```

Generating a page to show quotes:

```plaintext
~/cedar-app$ yarn cedar generate page quote {id}
yarn run v1.22.4
$ /cedar-app/node_modules/.bin/cedar g page quote {id}
  ✔ Generating page files...
    ✔ Writing `./web/src/pages/QuotePage/QuotePage.stories.js`...
    ✔ Writing `./web/src/pages/QuotePage/QuotePage.test.js`...
    ✔ Writing `./web/src/pages/QuotePage/QuotePage.js`...
  ✔ Updating routes file...
Done in 1.02s.
```

The generated page will get the route parameter as a prop:

```jsx {5,12,14} title="./web/src/pages/QuotePage/QuotePage.js"
import { Link, routes } from '@cedarjs/router'

const QuotePage = ({ id }) => {
  return (
    <>
      <h1>QuotePage</h1>
      <p>Find me in "./web/src/pages/QuotePage/QuotePage.js"</p>
      {/*
        My default route is named "quote", link to me with `
        <Link to={routes.quote({ id: 42 })}>Quote 42</Link>`
        The parameter passed to me is {id}
      */}
    </>
  )
}

export default QuotePage
```

And the route is added to `Routes.js`, with the route parameter added:

```jsx {6} title="./web/src/Routes.js"
const Routes = () => {
  return (
    <Router>
      <Route path="/quote/{id}" page={QuotePage} name="quote" />
      <Route notfound page={NotFoundPage} />
    </Router>
  )
}
```

### generate realtime

Generate a boilerplate subscription or live query used with CedarJS Realtime.

```bash
yarn cedar generate realtime <name>
```

| Arguments & Options | Description                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------ |
| `name`              | Name of the realtime event to setup.post`                                                        |
| `-t, --type`        | Choices: `liveQuery`, `subscription`. Optional. If not provided, you will be prompted to select. |
| `--force, -f`       | Overwrite existing files                                                                         |

#### Usage

See Realtime for more information on how to [setup CedarJS Realtime](#setup-realtime) and use Live Queries, and Subscriptions.

**Examples**

Generate a live query.

```bash
~/cedar-app$ yarn cedar g realtime NewLiveQuery
? What type of realtime event would you like to create? › - Use arrow-keys. Return to submit.
❯ Live Query
Create a Live Query to watch for changes in data
Subscription

✔ What type of realtime event would you like to create? › Live Query
✔ Checking for realtime environment prerequisites ...
✔ Adding newlivequery example live query ...
✔ Generating types ...
```

Generate a subscription.

```bash
~/cedar-app$ yarn cedar g realtime NewSub
? What type of realtime event would you like to create? › - Use arrow-keys. Return to submit.
Live Query
❯ Subscription - Create a Subscription to watch for events

✔ What type of realtime event would you like to create? › Subscription
✔ Checking for realtime environment prerequisites ...
✔ Adding newsub example subscription ...
✔ Generating types ...
```

### generate scaffold

Generate Pages, SDL, and Services files based on a given DB schema Model. Also accepts `<path/model>`.

```bash
yarn cedar generate scaffold <model>
```

A scaffold quickly creates a CRUD for a model by generating the following files and corresponding routes:

- sdl
- service
- layout
- pages
- cells
- components

The content of the generated components is different from what you'd get by running them individually.

The scaffold generates two layouts. `ScaffoldLayout` is shared by all scaffolds, and renders the page heading, the link back to the list page and the "New" button. It takes the heading and the route names to link to as props. The second layout is specific to the model, like `PostsScaffoldLayout` for `post`. It renders `ScaffoldLayout` with the props for posts, and it's the layout the scaffold's routes are wrapped in:

<Tabs groupId="js-ts">
<TabItem value="js" label="JavaScript">

```jsx title="./web/src/layouts/PostsScaffoldLayout/PostsScaffoldLayout.jsx"
import ScaffoldLayout from 'src/layouts/ScaffoldLayout'

function PostsScaffoldLayout({ children }) {
  return (
    <ScaffoldLayout
      title="Posts"
      titleTo="posts"
      buttonLabel="New Post"
      buttonTo="newPost"
    >
      {children}
    </ScaffoldLayout>
  )
}

export default PostsScaffoldLayout
```

```jsx title="./web/src/Routes.jsx"
<Set wrap={PostsScaffoldLayout}>
  <Route path="/posts/new" page={PostNewPostPage} name="newPost" />
  {/* ... */}
</Set>
```

</TabItem>
<TabItem value="ts" label="TypeScript">

```tsx title="./web/src/layouts/PostsScaffoldLayout/PostsScaffoldLayout.tsx"
import type { WrapperProps } from '@cedarjs/router'

import ScaffoldLayout from 'src/layouts/ScaffoldLayout'

function PostsScaffoldLayout({ children }: WrapperProps) {
  return (
    <ScaffoldLayout
      title="Posts"
      titleTo="posts"
      buttonLabel="New Post"
      buttonTo="newPost"
    >
      {children}
    </ScaffoldLayout>
  )
}

export default PostsScaffoldLayout
```

```tsx title="./web/src/Routes.tsx"
<Set wrap={PostsScaffoldLayout}>
  <Route path="/posts/new" page={PostNewPostPage} name="newPost" />
  {/* ... */}
</Set>
```

</TabItem>
</Tabs>

Like [generate sdl](#generate-sdl), the scaffold generator never includes dbAuth's sensitive fields (`hashedPassword`, `salt`, `resetToken`, `resetTokenExpiresAt`, `passkeyChallenge`, `passkeyUserHandle`) in the generated SDL, forms, cells or display pages. As with `generate sdl`, `salt` is only excluded when the model has at least one of the other auth fields too — a standalone `salt` field is kept.

Also like `generate sdl`, if the model has relations to models that don't have
SDL files of their own yet, stub SDLs (and services) are generated for those
models too, so GraphQL type generation doesn't fail with an `Unknown type` error.
Most fields in a stub are commented out. Uncomment the ones you want to use, or
replace the stub by running `generate sdl` (SDL + service only) or
`generate scaffold` (adds pages, cells, and forms too) for that model; unedited
stubs are overwritten without needing `--force`. See
[Troubleshooting Generators](./schema-relations#troubleshooting-generators) for
details.

| Arguments & Options  | Description                                                                                                                                                                                           |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `model`              | Model to scaffold. You can also use `<path/model>` to nest files by type at the given path directory (or directories). For example, `redwood g scaffold admin/post`                                   |
| `--docs`             | Use or set to `true` to generated comments in SDL to use in self-documentating your app's GraphQL API. See: [Self-Documenting GraphQL API](./graphql.md#self-documenting-graphql-api) [default:false] |
| `--force, -f`        | Overwrite existing files                                                                                                                                                                              |
| `--tailwind`         | Generate TailwindCSS version of scaffold.css (automatically set to `true` if the web side depends on `tailwindcss`)                                                                                   |
| `--typescript, --ts` | Generate TypeScript files Enabled by default if we detect your project is TypeScript                                                                                                                  |
| `--rollback`         | Rollback changes if an error occurs [default: true]                                                                                                                                                   |

#### Usage

See [Creating a Post Editor](tutorial/chapter2/getting-dynamic.md#creating-a-post-editor).

**Styles and Formatters**

All scaffolds, and the pages from [`generate dbAuth`](#generate-dbauth), share the styles in `web/src/scaffold.css`. The scaffolds also share the functions in `web/src/lib/formatters.tsx`, which format values like dates and long texts.

Both files are yours to change. The generators only write them when they don't exist, even with `--force`. To get the styles and formatters of the Cedar version you're using, delete the two files and the formatters' test, `web/src/lib/formatters.test.tsx`, and generate a scaffold for a new model. For a model that already has a scaffold you need `--force`, which also replaces the other files in that scaffold. In JavaScript projects, the formatters and their test end in `.jsx`.

Lists show one line of text per cell, and only the end of ids from functions like `cuid()` and `uuid()`. The full value is in the cell's `title`, and on the details page. Dates have seconds on the details page, but not in lists.

**Nesting of Components and Pages**

By default, redwood will nest the components and pages in a directory named as per the model. For example (where `post` is the model):
`yarn cedar g scaffold post`
will output the following files, with the components and pages nested in a `Post` directory:

```plaintext {10-21}
  √ Generating scaffold files...
    √ Successfully wrote file `./api/src/graphql/posts.sdl.js`
    √ Successfully wrote file `./api/src/services/posts/posts.js`
    √ Successfully wrote file `./api/src/services/posts/posts.scenarios.js`
    √ Successfully wrote file `./api/src/services/posts/posts.test.js`
    √ Successfully wrote file `./web/src/layouts/ScaffoldLayout/ScaffoldLayout.js`
    √ Successfully wrote file `./web/src/layouts/PostsScaffoldLayout/PostsScaffoldLayout.js`
    √ Successfully wrote file `./web/src/pages/Post/EditPostPage/EditPostPage.js`
    √ Successfully wrote file `./web/src/pages/Post/PostPage/PostPage.js`
    √ Successfully wrote file `./web/src/pages/Post/PostsPage/PostsPage.js`
    √ Successfully wrote file `./web/src/pages/Post/NewPostPage/NewPostPage.js`
    √ Successfully wrote file `./web/src/components/Post/EditPostCell/EditPostCell.js`
    √ Successfully wrote file `./web/src/components/Post/Post/Post.js`
    √ Successfully wrote file `./web/src/components/Post/PostCell/PostCell.js`
    √ Successfully wrote file `./web/src/components/Post/PostForm/PostForm.js`
    √ Successfully wrote file `./web/src/components/Post/Posts/Posts.js`
    √ Successfully wrote file `./web/src/components/Post/PostsCell/PostsCell.js`
    √ Successfully wrote file `./web/src/components/Post/NewPost/NewPost.js`
  √ Adding scaffold routes...
  √ Adding scaffold asset imports...
```

If it is not desired to nest the components and pages, then Cedar provides an option that you can set to disable this for your project.
Add the following in your `cedar.toml` file to disable the nesting of components and pages.

```
[generate]
  nestScaffoldByModel = false
```

Setting the `nestScaffoldByModel = true` will retain the default behavior, but is not required.

Notes:

1. The nesting directory is always set to be PascalCase.

**Namespacing Scaffolds**

You can namespace your scaffolds by providing `<path/model>`. The layout, pages, cells, and components will be nested in newly created dir(s). In addition, the nesting folder, based upon the model name, is still applied after the path for components and pages, unless turned off in the `cedar.toml` as described above. For example, given a model `user`, running `yarn cedar generate scaffold admin/user` will nest the layout, pages, and components in a newly created `Admin` directory created for each of the `layouts`, `pages`, and `components` folders:

```plaintext {9-20}
~/cedar-app$ yarn cedar generate scaffold admin/user
yarn run v1.22.4
$ /cedar-app/node_modules/.bin/cedar g scaffold admin/user
  ✔ Generating scaffold files...
    ✔ Successfully wrote file `./api/src/graphql/users.sdl.js`
    ✔ Successfully wrote file `./api/src/services/users/users.js`
    ✔ Successfully wrote file `./api/src/services/users/users.scenarios.js`
    ✔ Successfully wrote file `./api/src/services/users/users.test.js`
    ✔ Successfully wrote file `./web/src/layouts/ScaffoldLayout/ScaffoldLayout.js`
    ✔ Successfully wrote file `./web/src/layouts/Admin/UsersScaffoldLayout/UsersScaffoldLayout.js`
    ✔ Successfully wrote file `./web/src/pages/Admin/User/EditUserPage/EditUserPage.js`
    ✔ Successfully wrote file `./web/src/pages/Admin/User/UserPage/UserPage.js`
    ✔ Successfully wrote file `./web/src/pages/Admin/User/UsersPage/UsersPage.js`
    ✔ Successfully wrote file `./web/src/pages/Admin/User/NewUserPage/NewUserPage.js`
    ✔ Successfully wrote file `./web/src/components/Admin/User/EditUserCell/EditUserCell.js`
    ✔ Successfully wrote file `./web/src/components/Admin/User/User/User.js`
    ✔ Successfully wrote file `./web/src/components/Admin/User/UserCell/UserCell.js`
    ✔ Successfully wrote file `./web/src/components/Admin/User/UserForm/UserForm.js`
    ✔ Successfully wrote file `./web/src/components/Admin/User/Users/Users.js`
    ✔ Successfully wrote file `./web/src/components/Admin/User/UsersCell/UsersCell.js`
    ✔ Successfully wrote file `./web/src/components/Admin/User/NewUser/NewUser.js`
  ✔ Adding scaffold routes...
  ✔ Adding scaffold asset imports...
Done in 1.21s.
```

The routes wrapped in the [`Set`](router.md#sets-of-routes) component with the generated layout will be nested too. The layout for `admin/user` is in `web/src/layouts/Admin/UsersScaffoldLayout/`. Routes imports it as `AdminUsersScaffoldLayout`, so it doesn't clash with the layout of a `user` scaffold. Pages get the same `Admin` prefix, like `AdminUserUsersPage`:

<Tabs groupId="js-ts">
<TabItem value="js" label="JavaScript">

<!-- prettier-ignore -->
```jsx {5-8} title="./web/src/Routes.jsx"
const Routes = () => {
  return (
    <Router>
      <Set wrap={AdminUsersScaffoldLayout}>
        <Route path="/admin/users/new" page={AdminUserNewUserPage} name="adminNewUser" />
        <Route path="/admin/users/{id:Int}/edit" page={AdminUserEditUserPage} name="adminEditUser" />
        <Route path="/admin/users/{id:Int}" page={AdminUserUserPage} name="adminUser" />
        <Route path="/admin/users" page={AdminUserUsersPage} name="adminUsers" />
      </Set>
      <Route notfound page={NotFoundPage} />
    </Router>
  )
}
```

</TabItem>
<TabItem value="ts" label="TypeScript">

<!-- prettier-ignore -->
```tsx {5-8} title="./web/src/Routes.tsx"
const Routes = () => {
  return (
    <Router>
      <Set wrap={AdminUsersScaffoldLayout}>
        <Route path="/admin/users/new" page={AdminUserNewUserPage} name="adminNewUser" />
        <Route path="/admin/users/{id:Int}/edit" page={AdminUserEditUserPage} name="adminEditUser" />
        <Route path="/admin/users/{id:Int}" page={AdminUserUserPage} name="adminUser" />
        <Route path="/admin/users" page={AdminUserUsersPage} name="adminUsers" />
      </Set>
      <Route notfound page={NotFoundPage} />
    </Router>
  )
}
```

</TabItem>
</Tabs>

Notes:

1. Each directory in the scaffolded path is always set to be PascalCase.
2. The scaffold path may be multiple directories deep.

**Destroying**

```
yarn cedar destroy scaffold <model>
```

Notes:

1. You can also use `<path/model>` to destroy files that were generated under a scaffold path. For example, `cedar d scaffold admin/post`
2. The destroy command will remove empty folders along the path, provided they are lower than the folder level of component, layout, page, etc.
3. The destroy scaffold command will also follow the `nestScaffoldbyModel` setting in the `cedar.toml` file. For example, if you have an existing scaffold that you wish to destroy, that does not have the pages and components nested by the model name, you can destroy the scaffold by temporarily setting:

```
[generate]
  nestScaffoldByModel = false
```

**Troubleshooting**

As described above, `generate scaffold` generates stub SDLs for any
related models that don't have one yet, before type generation runs, so in the
common case you won't run into `Error: Unknown type: ...`. If you do hit
it — for example after destroying an SDL that another stub still relies on,
or with an implicit many-to-many relation, which isn't stubbed — see
[Troubleshooting Generators](./schema-relations#troubleshooting-generators)
for help.

### generate script

Generates an arbitrary Node.js script in `./scripts/<name>` that can be used with `redwood execute` command later.

| Arguments & Options  | Description                                                                          |
| -------------------- | ------------------------------------------------------------------------------------ |
| `name`               | Name of the service                                                                  |
| `--typescript, --ts` | Generate TypeScript files Enabled by default if we detect your project is TypeScript |
| `--rollback`         | Rollback changes if an error occurs [default: true]                                  |

Scripts have access to services and libraries used in your project. Some examples of how this can be useful:

- create special database seed scripts for different scenarios
- sync products and prices from your payment provider
- running cleanup jobs on a regular basis e.g. delete stale/expired data
- sync data between platforms e.g. email from your db to your email marketing platform

#### Usage

```
❯ yarn cedar g script syncStripeProducts

  ✔ Generating script file...
    ✔ Successfully wrote file `./scripts/syncStripeProducts.ts`
  ✔ Next steps...

    After modifying your script, you can invoke it like:

      yarn cedar exec syncStripeProducts

      yarn cedar exec syncStripeProducts --param1 true
```

### generate sdl

Generate a GraphQL schema and service object.

```bash
yarn cedar generate sdl <model>
```

The sdl will inspect your `schema.prisma` and will do its best with relations. Schema to generators isn't one-to-one yet (and might never be).

If the model has relations to models that don't have SDL files of their own yet, stub SDLs (and services) are generated for those models too — without them, GraphQL type generation would fail with an `Unknown type` error. Only the `id` can be read through a stub (or another unique field, for a model without an `id`). The other fields are commented out, so that you can choose which ones to expose. Uncomment the ones you want to use, or replace the stub by running `generate sdl` for that model; unedited stubs are overwritten without needing `--force`. See [Troubleshooting Generators](./schema-relations#troubleshooting-generators) for details.

Fields that Cedar's [dbAuth](auth/dbauth.md) setup uses for authentication (`hashedPassword`, `salt`, `resetToken`, `resetTokenExpiresAt`, `passkeyChallenge` and `passkeyUserHandle`) are never included in the generated SDL — they should not be queryable or settable through your GraphQL API. (Since `salt` is a generic word that can be totally benign on other models, it's only excluded when the model has at least one of the other auth fields too.) The generator prints a note naming any fields it excluded. If you really do want one of them exposed, add it to the generated SDL file manually. Relations to the models that dbAuth uses internally (`UserSession`, `UserCredential`, `OAuth` and `EmailLink`) are left out too.

Only users with the role `ADMIN` can use the queries and mutations you generate for the `User` model that dbAuth uses, or for the models it uses internally. The SDL file has `@requireAuth(roles: "ADMIN")` for them, and you can change the role there. A `create` mutation is left out if it can't set a required field, like `hashedPassword`. For `generate scaffold`, that means there is no page for creating users. See [What Other Users Can See](auth/dbauth.md#what-other-users-can-see) for how to show users to each other.

| Arguments & Options  | Description                                                                                                                                                                                            |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `model`              | Model to generate the sdl for                                                                                                                                                                          |
| `--crud`             | Set to `false`, or use `--no-crud`, if you do not want to generate mutations                                                                                                                           |
| `--docs`             | Use or set to `true` to generated comments in SDL to use in self-documentating your app's GraphQL API. See: [Self-Documenting GraphQL API](./graphql.md#self-documenting-graphql-api) [default: false] |
| `--force, -f`        | Overwrite existing files                                                                                                                                                                               |
| `--tests`            | Generate service test and scenario [default: true]                                                                                                                                                     |
| `--typescript, --ts` | Generate TypeScript files Enabled by default if we detect your project is TypeScript                                                                                                                   |
| `--rollback`         | Rollback changes if an error occurs [default: true]                                                                                                                                                    |

> **Note:** The generated sdl will include the `@requireAuth` directive by default to ensure queries and mutations are secure. If your app's queries and mutations are all public, you can set up a custom SDL generator template to apply `@skipAuth` (or a custom validator directive) to suit you application's needs.

**Regenerating the SDL**

Often, as you iterate on your data model, you may add, remove, or rename fields. You still want Cedar to update the generated SDL and service files for those updates because it saves time not having to make those changes manually.

But, since the `generate` command prevents you from overwriting files accidentally, you use the `--force` option -- but a `force` will reset any test and scenarios you may have written which you don't want to lose.

In that case, you can run the following to "regenerate" **just** the SDL file and leave your tests and scenarios intact and not lose your hard work.

```
yarn cedar g sdl <model> --force --no-tests
```

#### Example

```bash
~/cedar-app$ yarn cedar generate sdl user --force --no-tests
yarn run v1.22.4
$ /cedar-app/node_modules/.bin/cedar g sdl user
✔ Generating SDL files...
✔ Writing $(./api/src/graphql/users.sdl.js)...
✔ Writing $(./api/src/services/users/users.js)...
Done in 1.04s.
```

**Destroying**

```
yarn cedar destroy sdl <model>
```

#### Example

Generating a user sdl:

```bash
~/cedar-app$ yarn cedar generate sdl user
yarn run v1.22.4
$ /cedar-app/node_modules/.bin/cedar g sdl user
✔ Generating SDL files...
✔ Writing $(./api/src/graphql/users.sdl.js)...
✔ Writing $(./api/src/services/users/users.scenarios.js)...
✔ Writing $(./api/src/services/users/users.test.js)...
✔ Writing $(./api/src/services/users/users.js)...
Done in 1.04s.
```

The generated sdl defines a corresponding type, query, create/update inputs, and any mutations. To prevent defining mutations, add the `--no-crud` option.

```jsx title="./api/src/graphql/users.sdl.js"
export const schema = gql`
  type User {
    id: Int!
    email: String!
    name: String
  }

  type Query {
    users: [User!]! @requireAuth
  }

  input CreateUserInput {
    email: String!
    name: String
  }

  input UpdateUserInput {
    email: String
    name: String
  }

  type Mutation {
    createUser(input: CreateUserInput!): User! @requireAuth
    updateUser(id: Int!, input: UpdateUserInput!): User! @requireAuth
    deleteUser(id: Int!): User! @requireAuth
  }
`
```

The services file fulfills the query. If the `--no-crud` option is added, this file will be less complex.

```jsx title="./api/src/services/users/users.js"
import { db } from 'src/lib/db'

export const users = () => {
  return db.user.findMany()
}
```

For a model with a relation, the field will be listed in the sdl:

```jsx {8} title="./api/src/graphql/users.sdl.js"
export const schema = gql`
  type User {
    id: Int!
    email: String!
    name: String
    profile: Profile
  }

  type Query {
    users: [User!]! @requireAuth
  }

  input CreateUserInput {
    email: String!
    name: String
  }

  input UpdateUserInput {
    email: String
    name: String
  }

  type Mutation {
    createUser(input: CreateUserInput!): User! @requireAuth
    updateUser(id: Int!, input: UpdateUserInput!): User! @requireAuth
    deleteUser(id: Int!): User! @requireAuth
  }
`
```

And the service will export an object with the relation as a property:

```jsx {9-13} title="./api/src/services/users/users.js"
import { db } from 'src/lib/db'

export const users = () => {
  return db.user.findMany()
}

export const User = {
  profile: (_obj, { root }) => {
    db.user.findUnique({ where: { id: root.id } }).profile(),
  }
}
```

**Troubleshooting**

As described above, `generate sdl` generates stub SDLs for any
related models that don't have one yet, before type generation runs, so in
the common case you won't run into `Error: Unknown type: ...`. If you do hit
it — for example after destroying an SDL that another stub still relies on,
or with an implicit many-to-many relation, which isn't stubbed — see
[Troubleshooting Generators](./schema-relations#troubleshooting-generators) for help.

### generate secret

Generate a secret key using a cryptographically-secure source of entropy. Commonly used when setting up dbAuth.

| Arguments & Options | Description                                        |
| :------------------ | :------------------------------------------------- |
| `--raw`             | Print just the key, without any informational text |

#### Usage

Using the `--raw` option you can easily append a secret key to your .env file, like so:

```
# yarn v1
echo "SESSION_SECRET=$(yarn --silent cedar g secret --raw)" >> .env

# yarn v3
echo "SESSION_SECRET=$(yarn cedar g secret --raw)" >> .env
```

### generate service

Generate a service component.

```bash
yarn cedar generate service <name>
```

Services are where Cedar puts its business logic. They can be used by your GraphQL API or any other place in your backend code. See [How Cedar Works with Data](tutorial/chapter2/side-quest.md).

| Arguments & Options  | Description                                                                          |
| -------------------- | ------------------------------------------------------------------------------------ |
| `name`               | Name of the service                                                                  |
| `--force, -f`        | Overwrite existing files                                                             |
| `--typescript, --ts` | Generate TypeScript files Enabled by default if we detect your project is TypeScript |
| `--tests`            | Generate test and scenario files [default: true]                                     |
| `--rollback`         | Rollback changes if an error occurs [default: true]                                  |

**Destroying**

```
yarn cedar destroy service <name>
```

#### Example

Generating a user service:

```bash
~/cedar-app$ yarn cedar generate service user
yarn run v1.22.4
$ /cedar-app/node_modules/.bin/cedar g service user
✔ Generating service files...
✔ Writing $(./api/src/services/users/users.scenarios.js)...
✔ Writing $(./api/src/services/users/users.test.js)...
✔ Writing $(./api/src/services/users/users.js)...
Done in 1.02s.
```

The generated service component will export a `findMany` query:

```jsx title="./api/src/services/users/users.js"
import { db } from 'src/lib/db'

export const users = () => {
  return db.user.findMany()
}
```

### generate types

Generates supplementary code (project types)

```bash
yarn cedar generate types
```

#### Usage

```
~/cedar-app$ yarn cedar generate types
yarn run v1.22.10
$ /cedar-app/node_modules/.bin/cedar g types
$ /cedar-app/node_modules/.bin/cedar-gen

Generating...

- .cedar/schema.graphql
- .cedar/types/mirror/api/src/services/posts/index.d.ts
- .cedar/types/mirror/web/src/components/BlogPost/index.d.ts
- .cedar/types/mirror/web/src/layouts/BlogLayout/index.d.ts
...
- .cedar/types/mirror/web/src/components/Post/PostsCell/index.d.ts
- .cedar/types/includes/web-routesPages.d.ts
- .cedar/types/includes/all-currentUser.d.ts
- .cedar/types/includes/web-routerRoutes.d.ts
- .cedar/types/includes/api-globImports.d.ts
- .cedar/types/includes/api-globalContext.d.ts
- .cedar/types/includes/api-scenarios.d.ts
- api/types/graphql.d.ts
- web/types/graphql.d.ts

... and done.
```

## info

Print your system environment information.

```bash
yarn cedar info
```

This command's primarily intended for getting information others might need to know to help you debug:

```bash
~/cedar-app$ yarn cedar info
yarn run v1.22.4
$ /cedar-app/node_modules/.bin/cedar info

  System:
    OS: Linux 5.4 Ubuntu 20.04 LTS (Focal Fossa)
    Shell: 5.0.16 - /usr/bin/bash
  Binaries:
    Node: 13.12.0 - /tmp/yarn--1589998865777-0.9683603763419713/node
    Yarn: 1.22.4 - /tmp/yarn--1589998865777-0.9683603763419713/yarn
  Browsers:
    Chrome: 78.0.3904.108
    Firefox: 76.0.1
  npmPackages:
    @cedarjs/core: ^0.7.0-rc.3 => 0.7.0-rc.3

Done in 1.98s.
```

## lint

Lint your files.

```bash
yarn cedar lint
```

[Our ESLint configuration](https://github.com/cedarjs/cedar/blob/master/packages/eslint-config/shared.mjs) is a mix of [ESLint's recommended rules](https://eslint.org/docs/rules/), [React's recommended rules](https://www.npmjs.com/package/eslint-plugin-react#list-of-supported-rules), and a bit of our own stylistic flair:

- no semicolons
- comma dangle when multiline
- single quotes
- always use parenthesis around arrow functions
- enforced import sorting

It also lints the `gql` documents in `web/src` against your GraphQL schema:
every selection of an object type that has an `id` must select `id`, so
Apollo's cache can normalize it. The schema is `.cedar/schema.graphql`, which
`yarn cedar lint` generates from your SDL files when it's missing.

In an app with the permissions package that `yarn cedar setup permissions` or
`yarn cedar setup tenancy` adds,
it also checks the SDL files in `api/src`: every
`@requirePermission(permission: "...")` must name a permission listed in
`packages/permissions/src/index.ts`, so a typo fails the lint instead of
throwing the first time the field is requested. Apps without that package
are not checked.

| Option  | Description       |
| :------ | :---------------- |
| `--fix` | Try to fix errors |

## prisma

Run Prisma CLI within the context of a Cedar project.

```
yarn cedar prisma
```

Cedar's `prisma` command is a lightweight wrapper around the Prisma CLI. It's the primary way you interact with your database.

> **What do you mean it's a lightweight wrapper?**
>
> By lightweight wrapper, we mean that we're handling some flags under the hood for you.
> You can use the Prisma CLI directly (`yarn prisma`), but letting Cedar act as a proxy (`yarn cedar prisma`) saves you a lot of keystrokes.
> For example, Cedar adds the `--config=api/prisma.config.cjs` flag automatically.
>
> If you want to know exactly what `yarn cedar prisma <command>` runs, which flags it's passing, etc., it's right at the top:
>
> ```sh{3}
> $ yarn cedar prisma migrate dev
> yarn run v1.22.10
> $ ~/cedar-app/node_modules/.bin/cedar prisma migrate dev
> Running prisma cli:
> yarn prisma migrate dev --config "~/cedar-app/api/prisma.config.cjs"
> ...
> ```

Since `yarn cedar prisma` is just an entry point into all the database commands that the Prisma CLI has to offer, we won't try to provide an exhaustive reference of everything you can do with it here. Instead what we'll do is focus on some of the most common commands; those that you'll be running on a regular basis, and how they fit into Cedar's workflows.

For the complete list of commands, see the [Prisma CLI Reference](https://www.prisma.io/docs/reference/api-reference/command-reference). It's the authority.

Along with the CLI reference, bookmark Prisma's [Migration Flows](https://www.prisma.io/docs/concepts/components/prisma-migrate/prisma-migrate-flows) doc&mdash;it'll prove to be an invaluable resource for understanding `yarn cedar prisma migrate`.

| Command             | Description                                                  |
| :------------------ | :----------------------------------------------------------- |
| `db <command>`      | Manage your database schema and lifecycle during development |
| `generate`          | Generate artifacts (e.g. Prisma Client)                      |
| `migrate <command>` | Update the database schema with migrations                   |

### prisma db

Manage your database schema and lifecycle during development.

```
yarn cedar prisma db <command>
```

The `prisma db` namespace contains commands that operate directly against the database.

#### prisma db pull

Pull the schema from an existing database, updating the Prisma schema.

> 👉 Quick link to the [Prisma CLI Reference](https://www.prisma.io/docs/reference/api-reference/command-reference#db-pull).

```
yarn cedar prisma db pull
```

This command, formerly `introspect`, connects to your database and adds Prisma models to your Prisma schema that reflect the current database schema.

> Warning: The command will Overwrite the current schema.prisma file with the new schema. Any manual changes or customization will be lost. Be sure to back up your current schema.prisma file before running `db pull` if it contains important modifications.

#### prisma db push

Push the state from your Prisma schema to your database.

> 👉 Quick link to the [Prisma CLI Reference](https://www.prisma.io/docs/reference/api-reference/command-reference#db-push).

```
yarn cedar prisma db push
```

This is your go-to command for prototyping changes to your Prisma schema (`schema.prisma`).
Prior to to `yarn cedar prisma db push`, there wasn't a great way to try out changes to your Prisma schema without creating a migration.
This command fills the void by "pushing" your `schema.prisma` file to your database without creating a migration. You don't even have to run `yarn cedar prisma generate` afterward&mdash;it's all taken care of for you, making it ideal for iterative development.

#### prisma db seed

Seed your database.

> 👉 Quick link to the [Prisma CLI Reference](https://www.prisma.io/docs/reference/api-reference/command-reference#db-seed-preview).

```
yarn cedar prisma db seed
```

This command seeds your database by running your project's `seed.{js,ts}` file which you can find in your `scripts` directory.

Prisma's got a great [seeding guide](https://www.prisma.io/docs/guides/prisma-guides/seed-database) that covers both the concepts and the nuts and bolts.

> **Important:** This is the only command that seeds your database. `yarn cedar prisma migrate dev` and `yarn cedar prisma migrate reset` don't, so run it after them when you need the data.

While having a great seed might not be all that important at the start, as soon as you start collaborating with others, it becomes vital.

**How does seeding actually work?**

If you look at your Prisma config file at `prisma.config.cjs`, you'll notice a
`seed` definition:

```js
module.exports = defineConfig({
  // ...
  migrations: {
    path: 'db/migrations',
    seed: 'yarn cedar exec seed',
  },
  // ...
```

Prisma runs any command found in the `seed` setting when you run `yarn cedar prisma db seed`.
Here we're using the Cedar [`exec` cli command](#exec) that runs a script.

If you wanted to seed your database using a different method (like `psql` and an `.sql` script), you can do so by changing the "seed" script command.

**More About Seeding**

In addition, you can [code along with Ryan Chenkie](https://www.youtube.com/watch?v=2LwTUIqjbPo), and learn how libraries like [faker](https://www.npmjs.com/package/faker) can help you create a large, realistic database fast, especially in tandem with Prisma's [createMany](https://www.prisma.io/docs/reference/api-reference/prisma-client-reference#createmany).

**Log Formatting**

If you use the Cedar Logger as part of your seed script, you can pipe the command to the LogFormatter to output prettified logs.

For example, if your `scripts.seed.js` imports the `logger`:

```jsx title="scripts/seed.js"
import { db } from 'api/src/lib/db'
import { logger } from 'api/src/lib/logger'

export default async () => {
  try {
    const posts = [
      {
        title: 'Welcome to the blog!',
        body: "I'm baby single- origin coffee kickstarter lo.",
      },
      {
        title: 'A little more about me',
        body: 'Raclette shoreditch before they sold out lyft.',
      },
      {
        title: 'What is the meaning of life?',
        body: 'Meh waistcoat succulents umami asymmetrical, hoodie post-ironic paleo chillwave tote bag.',
      },
    ]

    Promise.all(
      posts.map(async (post) => {
        const newPost = await db.post.create({
          data: { title: post.title, body: post.body },
        })

        logger.debug({ data: newPost }, 'Added post')
      })
    )
  } catch (error) {
    logger.error(error)
  }
}
```

You can pipe the script output to the formatter:

```bash
yarn cedar prisma db seed | yarn cedar-log-formatter
```

> Note: Just be sure to set `data` attribute, so the formatter recognizes the content.
> For example: `logger.debug({ data: newPost }, 'Added post')`

### prisma migrate

Update the database schema with migrations.

> 👉 Quick link to the [Prisma Concepts](https://www.prisma.io/docs/concepts/components/prisma-migrate).

```
yarn cedar prisma migrate <command>
```

As a database toolkit, Prisma strives to be as holistic as possible. Prisma Migrate lets you use Prisma schema to make changes to your database declaratively, all while keeping things deterministic and fully customizable by generating the migration steps in a simple, familiar format: SQL.

Since migrate generates plain SQL files, you can edit those SQL files before applying the migration using `yarn cedar prisma migrate --create-only`. This creates the migration based on the changes in the Prisma schema, but doesn't apply it, giving you the chance to go in and make any modifications you want. [Daniel Norman's tour of Prisma Migrate](https://www.youtube.com/watch?v=0LKhksstrfg) demonstrates this and more to great effect.

Prisma Migrate has separate commands for applying migrations based on whether you're in dev or in production. The Prisma [Migration flows](https://www.prisma.io/docs/concepts/components/prisma-migrate/prisma-migrate-flows) goes over the difference between these workflows in more detail.

#### prisma migrate dev

Create a migration from changes in Prisma schema, apply it to the database, trigger generators (e.g. Prisma Client).

> 👉 Quick link to the [Prisma CLI Reference](https://www.prisma.io/docs/reference/api-reference/command-reference#migrate-dev).

```
yarn cedar prisma migrate dev
```

#### prisma migrate deploy

Apply pending migrations to update the database schema in production/staging.

> 👉 Quick link to the [Prisma CLI Reference](https://www.prisma.io/docs/reference/api-reference/command-reference#migrate-deploy).

```
yarn cedar prisma migrate deploy
```

#### prisma migrate reset

This command deletes and recreates the database, or performs a "soft reset" by removing all data, tables, indexes, and other artifacts.

It doesn't seed your database. To do that, run [prisma db seed](#prisma-db-seed) afterwards.

> **_Important:_** For use in development environments only

## record

> This command is experimental and its behavior may change.

Commands for working with RedwoodRecord.

### record init

Parses `schema.prisma` and caches the datamodel as JSON. Reads relationships between models and adds some configuration in `api/src/models/index.js`.

```
yarn cedar record init
```

## redwood-tools (alias rwt)

Cedar's companion CLI development tool. You'll be using this if you're contributing to Cedar. See [Contributing](https://github.com/cedarjs/cedar/blob/main/CONTRIBUTING.md#cli-reference-redwood-tools) in the Cedar repo.

## setup

Initialize configuration and integrate third-party libraries effortlessly.

```
yarn cedar setup <category>
```

| Commands           | Description                                                                              |
| ------------------ | ---------------------------------------------------------------------------------------- |
| `auth`             | Set up auth configuration for a provider                                                 |
| `cache`            | Set up cache configuration for memcached or redis                                        |
| `custom-web-index` | Set up an `index.js` file, so you can customize how Cedar web is mounted in your browser |
| `deploy`           | Set up a deployment configuration for a provider                                         |
| `generator`        | Copy default Cedar generator templates locally for customization                         |
| `i18n`             | Set up i18n                                                                              |
| `jobs`             | Set up background job creation and processing                                            |
| `package`          | Peform setup actions by running a third-party npm package                                |
| `ui`               | Set up a UI design or style library                                                      |

### setup auth

Integrate an auth provider.

```
yarn cedar setup auth <provider>
```

| Arguments & Options | Description                                                                                                                                                                   |
| :------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `provider`          | Auth provider to configure. Choices are `auth0`, `azureActiveDirectory`, `clerk`, `dbAuth`, `ethereum`, `firebase`, `goTrue`, `magicLink`, `netlify`, `nhost`, and `supabase` |
| `--force, -f`       | Overwrite existing configuration                                                                                                                                              |
| `--verbose, -v`     | Log each setup step on its own line as it starts and finishes                                                                                                                 |

`dbAuth` takes these additional options. You'll be prompted for the ones that apply to your project if you leave them out, except for `--oauth`. The question about email links is only asked in a terminal, so scripts have to use `--email-links` to get them.

| Options                   | Description                                                                                                                                                      |
| :------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--passkeys, -w`          | Let users log in with [passkeys](auth/dbauth.md#passkeys) (TouchID/FaceID). `--webauthn` does the same                                                           |
| `--oauth, -o`             | Include [OAuth](auth/dbauth.md#oauth) support for the given comma-separated providers. Choices are `google` and `github`. Without this option OAuth isn't set up |
| `--email-links`           | Let users log in and sign up with a link that you send by [email](auth/dbauth.md#email-links)                                                                    |
| `--createUserModel, -u`   | Create a `User` database model                                                                                                                                   |
| `--generateAuthPages, -g` | Generate auth pages (login, signup, etc.)                                                                                                                        |

For example, to set up dbAuth with Google and GitHub login:

```bash
yarn cedar setup auth dbAuth --oauth google,github
```

#### Usage

See [Authentication](authentication.md).

### setup cache

This command creates a setup file in `api/src/lib/cache.{ts|js}` for connecting to a Memcached or Redis server and allows caching in services. See the [**Caching** section of the Services docs](/docs/services#caching) for usage.

```
yarn cedar setup cache <client>
```

| Arguments & Options | Description                                             |
| :------------------ | :------------------------------------------------------ |
| `client`            | Name of the client to configure, `memcached` or `redis` |
| `--force, -f`       | Overwrite existing files                                |

### setup generator

Copies a given generator's template files to your local app for customization. The next time you generate that type again, it will use your custom template instead of Cedar's default.

```
yarn cedar setup generator <name>
```

| Arguments & Options | Description                                                   |
| :------------------ | :------------------------------------------------------------ |
| `name`              | Name of the generator template(s) to copy (see help for list) |
| `--force, -f`       | Overwrite existing copied template files                      |

#### Usage

If you wanted to customize the page generator template, run the command:

```
yarn cedar setup generator page
```

And then check `generatorTemplates/web/page` for the page, storybook and test template files. You don't need to keep all of these templates—you could customize just `page.tsx.template` and delete the others and they would still be generated, but using the default Cedar templates.

The only exception to this rule is the scaffold templates. You'll get four directories, `assets`, `components`, `layouts` and `pages`. If you want to customize any one of the templates in those directories, you will need to keep all the other files inside of that same directory, even if you make no changes besides the one you care about. (This is due to the way the scaffold looks up its template files.) For example, if you wanted to customize only the index page of the scaffold (the one that lists all available records in the database) you would edit `generatorTemplates/web/scaffold/pages/NamesPage.tsx.template` and keep the other pages in that directory. You _could_ delete the other three directories (`assets`, `components`, `layouts`) if you don't need to customize them.

**Name Variants**

Your template will receive the provided `name` in a number of different variations.

For example, given the name `fooBar` your template will receive the following _variables_ with the given _values_

| Variable               | Value      |
| :--------------------- | :--------- |
| `pascalName`           | `FooBar`   |
| `camelName`            | `fooBar`   |
| `singularPascalName`   | `FooBar`   |
| `pluralPascalName`     | `FooBars`  |
| `singularCamelName`    | `fooBar`   |
| `pluralCamelName`      | `fooBars`  |
| `singularParamName`    | `foo-bar`  |
| `pluralParamName`      | `foo-bars` |
| `singularConstantName` | `FOO_BAR`  |
| `pluralConstantName`   | `FOO_BARS` |

#### Example

Copying the cell generator templates:

```bash
~/cedar-app$ yarn cedar setup generator cell
yarn run v1.22.4
$ /cedar-app/node_modules/.bin/cedar setup generator cell
✔ Copying generator templates...
✔ Wrote templates to /generatorTemplates/web/cell
✨ Done in 2.33s.
```

### setup deploy (config)

Set up a deployment configuration.

```
yarn cedar setup deploy <provider>
```

| Arguments & Options | Description                                                                                                                                                    |
| :------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `provider`          | Deploy provider to configure. Choices are `baremetal`, `coherence`, `edgio`, `flightcontrol`, `netlify`, `render`, `vercel`, or `aws-serverless [deprecated]`, |
| `--database, -d`    | Database deployment for Render only [choices: "none", "postgresql", "sqlite"] [default: "postgresql"]                                                          |
| `--monitor`         | Process monitor to generate config for, Baremetal only [choices: "pm2", "systemd-user", "systemd-system"]. Asks when not given                                 |
| `--force, -f`       | Overwrite existing configuration [default: false]                                                                                                              |

#### setup deploy netlify

When configuring Netlify deployment, the `setup deploy netlify` command generates a `netlify.toml` [configuration file](https://docs.netlify.com/configure-builds/file-based-configuration/) with the defaults needed to build and deploy a CedarJS site on Netlify.

The `netlify.toml` file is a configuration file that specifies how Netlify builds and deploys your site — including redirects, branch and context-specific settings, and more.

This configuration file also defines the settings needed for [Netlify Dev](https://docs.netlify.com/configure-builds/file-based-configuration/#netlify-dev) to detect that your site uses the CedarJS framework. Netlify Dev serves your CedarJS app as if it runs on the Netlify platform and can serve functions, handle Netlify [headers](https://docs.netlify.com/configure-builds/file-based-configuration/#headers) and [redirects](https://docs.netlify.com/configure-builds/file-based-configuration/#redirects).

Netlify Dev can also create a tunnel from your local development server that allows you to share and collaborate with others using `netlify dev --live`.

```
// See: netlify.toml
// ...
[dev]
  # To use [Netlify Dev](https://www.netlify.com/products/dev/),
  # install netlify-cli from https://docs.netlify.com/cli/get-started/#installation
  # and then use netlify link https://docs.netlify.com/cli/get-started/#link-and-unlink-sites
  # to connect your local project to a site already on Netlify
  # then run netlify dev and our app will be accessible on the port specified below
  framework = "redwoodjs"
  # Set targetPort to the [web] side port as defined in cedar.toml
  targetPort = 8910
  # Point your browser to this port to access your CedarJS app
  port = 8888
```

In order to use [Netlify Dev](https://www.netlify.com/products/dev/) you need to:

- install the latest [netlify-cli](https://docs.netlify.com/cli/get-started/#installation)
- use [netlify link](https://docs.netlify.com/cli/get-started/#link-and-unlink-sites) to connect to your Netlify site
- ensure that the `targetPort` matches the [web] side port in `cedar.toml`
- run `netlify dev` and your site will be served on the specified `port` (e.g., 8888)
- if you wish to share your local server with others, you can run `netlify dev --live`

> Note: To detect the CedarJS framework, please use netlify-cli v3.34.0 or greater.

### setup jobs

This command adds the necessary packages and files defining the configuration for Cedar's [Background Jobs](background-jobs) processing.

```
yarn cedar setup jobs
```

| Arguments & Options | Description              |
| :------------------ | :----------------------- |
| `--force, -f`       | Overwrite existing files |

### setup mailer

This command adds the necessary packages and files to get started using the CedarJS mailer. By default it also creates an example mail template which can be skipped with the `--skip-examples` flag.

```
yarn cedar setup mailer
```

| Arguments & Options | Description                                                    |
| :------------------ | :------------------------------------------------------------- |
| `--force, -f`       | Overwrite existing files                                       |
| `--skip-examples`   | Do not include example content, such as a React email template |

### setup ownership

Set up [user-owned data](ownership.md): a Prisma client extension that makes
queries only reach the signed-in user's rows. It finds out who owns the rows of
each model from your Prisma schema.

Requires a `User` model with a [string id](tenancy.md#string-user-ids).

```
yarn cedar setup ownership
```

### setup package

This command takes a published npm package that you specify, performs some compatibility checks, and then executes its bin script. This allows you to use third-party packages that can provide you with an easy-to-use setup command for the particular functionality they provide.

This command behaves similarly to `yarn dlx` but will attempt to confirm compatibility between the package you are attempting to run and the current version of Cedar you are running. You can bypass this check by passing the `--force` flag if you feel you understand any potential compatibility issues.

```
yarn cedar setup package <npm-package>
```

| Arguments & Options | Description                |
| :------------------ | :------------------------- |
| `--force, -f`       | Forgo compatibility checks |

#### Usage

Run the made up `@cedarjs/setup-example` package:

```bash
~/cedar-app$ yarn cedar setup package @cedarjs/setup-example
```

Run the same package but using a particular npm tag and avoiding any compatibility checks:

```bash
~/cedar-app$ yarn cedar setup package @cedarjs/setup-example@beta --force
```

**Compatibility Checks**

We perform a simple compatibility check in an attempt to make you aware of potential compatibility issues with setup packages you might wish to run. This works by examining the version of `@cedarjs/core` you are using within your root `package.json`. We compare this value with a compatibility range the npm package specifies in the `engines.redwoodjs` field of its own `package.json`. If the version of `@cedarjs/core` you are using falls outside of the compatibility range specified by the package you are attempting to run, we will warn you and ask you to confirm that you wish to continue.

It's the author of the npm package's responsibility to specify the correct compatibility range, so **you should always research the packages you use with this command**. Especially since they will be executing code on your machine!

### setup graphql

This command creates the necessary files to support GraphQL features like fragments and trusted documents.

#### Usage

Run `yarn cedar setup graphql <feature>`

#### setup graphql fragments

This command creates the necessary configuration to start using [GraphQL Fragments](./graphql/fragments.md).

```
yarn cedar setup graphql fragments
```

| Arguments & Options | Description                              |
| :------------------ | :--------------------------------------- |
| `--force, -f`       | Overwrite existing files and skip checks |

#### Usage

Run `yarn cedar setup graphql fragments`

#### Example

```bash
~/cedar-app$ yarn cedar setup graphql fragments
✔ Update Cedar Project Configuration to enable GraphQL Fragments
✔ Generate possibleTypes.ts
✔ Import possibleTypes in App.tsx
✔ Add possibleTypes to the GraphQL cache config
```

#### setup graphql trusted-documents

This command creates the necessary configuration to start using [GraphQL Trusted Documents](./graphql/trusted-documents.md).

```
yarn cedar setup graphql trusted-documents
```

#### Usage

Run `yarn cedar setup graphql trusted-documents`

#### Example

```bash
~/cedar-app$ yarn cedar setup graphql trusted-documents
✔ Update Cedar Project Configuration to enable GraphQL Trusted Documents ...
✔ Generating Trusted Documents store ...
✔ Configuring the GraphQL Handler to use a Trusted Documents store ...
```

If you have not setup the CedarJS server file, it will be setup:

```bash
✔ Adding the experimental server file...
✔ Adding config to cedar.toml...
✔ Adding required api packages...
```

### setup realtime

This command creates the necessary files, installs the required packages, and provides examples to setup CedarJS Realtime from GraphQL live queries and subscriptions. See the Realtime docs for more information.

```
yarn cedar setup realtime
```

| Arguments & Options                 | Description                                                                        |
| :---------------------------------- | :--------------------------------------------------------------------------------- |
| `-e, --includeExamples, --examples` | Include examples of how to implement liveQueries and subscriptions. Default: true. |
| `--force, -f`                       | Forgo compatibility checks                                                         |

:::note

If the CedarJS Server is not setup, it will be installed as well.

:::

#### Usage

Run `yarn cedar setup realtime`

#### Example

```bash
~/cedar-app$ yarn cedar setup realtime
✔ Checking for realtime environment prerequisites ...
✔ Adding required api packages...
✔ Adding the realtime api lib ...
✔ Adding Countdown example subscription ...
✔ Adding NewMessage example subscription ...
✔ Adding Auctions example live query ...
✔ Generating types ...
```

If you have not setup the CedarJS server file, it will be setup:

```bash
✔ Adding the experimental server file...
✔ Adding config to cedar.toml...
✔ Adding required api packages...
```

### setup ui

Set up a UI design or style library. Right now the choices are [TailwindCSS](https://tailwindcss.com/), [Chakra UI](https://chakra-ui.com/), and [Mantine UI](https://ui.mantine.dev/).

```
yarn cedar setup ui <library>
```

| Arguments & Options | Description                                                                 |
| :------------------ | :-------------------------------------------------------------------------- |
| `library`           | Library to configure. Choices are `chakra-ui`, `tailwindcss`, and `mantine` |
| `--force, -f`       | Overwrite existing configuration                                            |

### setup permissions

Set up permissions for an app without tenancy: a map in `packages/permissions`
of what each role may do, the `@requirePermission` directive,
`hasPermission`/`requirePermission` in `api/src/lib/permissions`, and
`withPermissions` in `getCurrentUser`, so `useAuth().hasPermission()` and
`<PrivateSet permission>` work on the web. Each role the app's role lists name
gets an entry with no permissions yet. See [Permissions](permissions.md).

```
yarn cedar setup permissions
```

| Arguments & Options | Description                      |
| :------------------ | :------------------------------- |
| `--force, -f`       | Overwrite existing configuration |

### setup tenancy

Set up multi-tenancy: organizations, memberships, a tenant-scoped Prisma client
extension, and the services, directives and web components an app needs to scope
data by organization. See the [multi-tenancy how-to](how-to/multi-tenancy.md)
for the full walkthrough.

Requires a `User` model with a [string id](tenancy.md#string-user-ids).

```
yarn cedar setup tenancy
```

| Arguments & Options     | Description                                                              |
| :---------------------- | :----------------------------------------------------------------------- |
| `--tenant-field <name>` | Column name used to scope tenant-owned models. Default: `organizationId` |
| `--force, -f`           | Overwrite existing configuration                                         |

## storybook

Starts Storybook locally

```bash
yarn cedar storybook
```

[Storybook](https://storybook.js.org/docs/6/get-started/install) is a tool for UI development that allows you to develop your components in isolation, away from all the conflated cruft of your real app.

> "Props in, views out! Make it simple to reason about."

CedarJS supports Storybook by creating stories when generating cells, components, layouts and pages. You can then use these to describe how to render that UI component with representative data.

| Arguments & Options | Description                                                                                        |
| :------------------ | :------------------------------------------------------------------------------------------------- |
| `--open`            | Open Storybook in your browser on start [default: true]. Pass `--no-open` to disable this behavior |
| `--build`           | Build Storybook                                                                                    |
| `--build-directory` | Directory in `web/` to build Storybook to [default: public/storybook]                              |
| `--port`            | Which port to run Storybook on [default: 7910]                                                     |

:::warning[The default build directory is published with your site]

Everything in `web/public` is copied to `web/dist` when the web side is built. So if there is a Storybook build in `web/public/storybook` when you run `yarn cedar build`, it's published with your site, at `/storybook`. If you don't want that, delete `web/public/storybook` and build Storybook to a directory outside `web/public`. This one builds to `web/storybook-static`:

```bash
yarn cedar storybook --build --build-directory storybook-static
```

:::

## test

Run Vitest tests for api and web.

```bash
yarn cedar test [side..]
```

| Arguments & Options | Description                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sides or filter`   | Which side(s) to test, and/or a regular expression to match against your test files to filter by                                                                                                                                                                                                                                                                                         |
| `--help`            | Show help                                                                                                                                                                                                                                                                                                                                                                                |
| `--version`         | Show version number                                                                                                                                                                                                                                                                                                                                                                      |
| `--watch`           | Run tests related to changed files based on hg/git (uncommitted files). Specify the name or path to a file to focus on a specific set of tests [default: true]                                                                                                                                                                                                                           |
| `--watchAll`        | Run all tests                                                                                                                                                                                                                                                                                                                                                                            |
| `--collectCoverage` | Show test coverage summary and output info to `coverage` directory in project root. See this directory for an .html coverage report                                                                                                                                                                                                                                                      |
| `--db-push`         | Syncs the test database with your Prisma schema without requiring a migration. It creates a test database if it doesn't already exist. By default this only happens when your schema changed since the last sync. Pass `--db-push` to always sync, or `--no-db-push` to never sync. This flag is ignored if your project doesn't have an `api` side. [👉 More details](#prisma-db-push). |

> **Note** all other flags are passed onto the vitest cli. So for example if you wanted to update your snapshots you can pass the `-u` flag

## type-check (alias tsc or tc)

Runs a TypeScript compiler check on both the api and the web sides.

```bash
yarn cedar type-check [side]
```

| Arguments & Options | Description                                                                    |
| ------------------- | ------------------------------------------------------------------------------ |
| `side`              | Which side(s) to run. Choices are `api` and `web`. Defaults to `api` and `web` |

#### Usage

See [Running Type Checks](typescript/introduction.md#running-type-checks).

## serve

Runs a server that serves both the api and the web sides.

```bash
yarn cedar serve [side]
```

> You should run `yarn cedar build` before running this command to make sure all the static assets that will be served have been built.

`yarn cedar serve` is useful for debugging locally or for self-hosting—deploying a single server into a serverful environment. Since both the api and the web sides run in the same server, CORS isn't a problem.

| Arguments & Options | Description                                                                    |
| ------------------- | ------------------------------------------------------------------------------ |
| `side`              | Which side(s) to run. Choices are `api` and `web`. Defaults to `api` and `web` |
| `--port`            | What port should the server run on [default: 8911]                             |
| `--socket`          | The socket the server should run. This takes precedence over port              |

### serve api

Runs a server that only serves the api side.

```
yarn cedar serve api
```

This command uses `apiUrl` in your `cedar.toml`. Use this command if you want to run just the api side on a server (e.g. running on Render).

| Arguments & Options | Description                                                       |
| ------------------- | ----------------------------------------------------------------- |
| `--port`            | What port should the server run on [default: 8911]                |
| `--socket`          | The socket the server should run. This takes precedence over port |
| `--apiRootPath`     | The root path where your api functions are served                 |

For the full list of Server Configuration settings, see [this documentation](app-configuration-cedar-toml.md#api).
If you want to format your log output, you can pipe the command to the Cedar LogFormatter:

```
yarn cedar serve api | yarn cedar-log-formatter
```

### serve web

Runs a server that only serves the web side.

```
yarn cedar serve web
```

This command serves the contents in `web/dist`. Use this command if you're debugging (e.g. great for debugging prerender) or if you want to run your api and web sides on separate servers, which is often considered a best practice for scalability (since your api side likely has much higher scaling requirements).

> **But shouldn't I use nginx and/or equivalent technology to serve static files?**
>
> Probably, but it can be a challenge to setup when you just want something running quickly!

| Arguments & Options | Description                                                                         |
| ------------------- | ----------------------------------------------------------------------------------- |
| `--port`            | What port should the server run on [default: 8911]                                  |
| `--socket`          | The socket the server should run. This takes precedence over port                   |
| `--apiHost`         | Forwards requests from the `apiUrl` (defined in `cedar.toml`) to the specified host |

If you want to format your log output, you can pipe the command to the Cedar LogFormatter:

```
yarn cedar serve web | yarn cedar-log-formatter
```

## upgrade

Upgrade all `@cedarjs` packages via an interactive CLI.

```bash
yarn cedar upgrade
```

This command does all the heavy-lifting of upgrading to a new release for you.

Besides upgrading to a new stable release, you can use this command to upgrade to either of our unstable releases, `canary` and `rc`, or you can upgrade to a specific release version.

A canary release is published to npm every time a PR is merged to the `main` branch, and when we're getting close to a new release, we publish release candidates.

| Option          | Description                                                                                                                                                                                                                                                                                |
| :-------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--dry-run, -d` | Check for outdated packages without upgrading                                                                                                                                                                                                                                              |
| `--tag, -t`     | Choices are "rc", "canary", "latest", "next", "experimental", or a specific version (e.g. "0.19.3"). WARNING: Unstable releases in the case of "canary", "rc", "next", and "experimental". And "canary" releases include breaking changes often requiring codemods if upgrading a project. |

#### Example

Upgrade to the most recent canary:

```bash
yarn cedar upgrade -t canary
```

Upgrade to a specific version:

```bash
yarn cedar upgrade -t 0.19.3
```

## Background checks

The CLI can check for things in the background, like new versions of the framework, while you dev.

Right now it can only check for new versions.
If you'd like it to do so, set `notifications.versionUpdates` in the `cedar.toml` file to include an array of the tags you're interested in hearing about.
(The former has priority.)

By default, the CLI won't check for upgrades—you have to opt into it.

You'll see this notification once a day at most. And the CLI will check for it once a day at most. So, nothing heavy-handed going on here.

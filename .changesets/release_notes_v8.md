## Apollo Client 4

`@cedarjs/web` now uses Apollo Client 4. Cells, the hooks re-exported from
`@cedarjs/web`, and `<FormError>` keep working unchanged, but app code that
imports from `@apollo/client` directly needs to be updated for Apollo
Client 4:

- React hooks and components now live in `@apollo/client/react`
- `ApolloError` is replaced by `CombinedGraphQLErrors` (GraphQL errors are in
  `error.errors`, not `error.graphQLErrors`) and network errors are no longer
  wrapped. This also applies to the `error` prop Cells pass to `Failure`
  components
- Custom Apollo links are rxjs-based now

See Apollo's migration guide for the full list:
https://www.apollographql.com/docs/react/migration/3.x-to-4.x

### `skip` is deprecated in favor of `skipToken`

Apollo Client 4.3 deprecates the `skip` option on `useQuery` and
`useSubscription`. `skip` still works, but `skipToken` is more type-safe:
passing it as the whole options argument, instead of
`{ skip: true, variables: {...} }`, keeps required variables type-safe without
a non-null assertion like `id!` or a placeholder value.

```tsx
import { skipToken } from '@apollo/client/react'
import { useQuery } from '@cedarjs/web'

const { data } = useQuery(query, id ? { variables: { id } } : skipToken)
```

`@cedarjs/web` doesn't re-export `skipToken`, so import it from
`@apollo/client/react`. Cells accept `skipToken` from `beforeQuery` too. See
Apollo's
[`skipToken` docs](https://www.apollographql.com/docs/react/api/react/skipToken)
for the full API.

## ESM-only projects

Cedar projects are ESM-only. Every side's `package.json` must have
`"type": "module"`, `create-cedar-app` always generates an ESM project (the
`--esm` flag is gone), and the framework no longer detects or branches on a
project's module format.

This also means:

- `yarn cedar test` always runs Vitest. The Jest presets
  (`@cedarjs/testing/config/jest/*`), the `jest` bin and the
  `jest.config.js` project files are no longer supported.
- Packages generated with `yarn cedar g package` always get a
  `vitest.config.ts`.
- The API side is always built as ESM, and generated realtime subscriptions
  use `import { gql } from 'graphql-tag'`.

If your project is still CJS, follow the ESM migration steps in the v6 upgrade
guide before upgrading.

## All framework packages are ESM-only

`@cedarjs/prerender`, `@cedarjs/testing` and `@cedarjs/project-config` no
longer ship a CommonJS build, so every `@cedarjs/*` package is ESM-only. Node
24 handles `require()`-ing an ESM module, so config files like
`graphql.config.cjs` (`require('@cedarjs/project-config')`) keep working. The
only breaking case is compiling your own TypeScript straight to CommonJS with
`tsc` and statically importing one of these packages; use a dynamic `import()`
there.

## `yarn cedar setup tsconfig` removed

The `setup tsconfig` CLI command, which added `tsconfig.json` files to an
existing JavaScript project so it could start using TypeScript, has been
removed. Choose TypeScript up front with `yarn create cedar-app --typescript`,
or convert an existing JavaScript project manually—see
[Converting a JavaScript Project to TypeScript](https://cedarjs.com/docs/typescript/introduction#converting-a-javascript-project-to-typescript).

## `yarn cedar ts-to-js` removed

The deprecated `ts-to-js` CLI command, which converted a TypeScript project to
JavaScript, has been removed. Cedar has no built-in way to convert a project
from TypeScript to JavaScript. If you need a JavaScript project, generate one
with `yarn create cedar-app --no-typescript`.

## JSX is only compiled in `.jsx` and `.tsx` files

Vite compiles JSX only in files with a `.jsx` or `.tsx` extension. A `.js`
file on the web side that contains JSX fails `yarn cedar build web` with a
parse error (`Expression expected`) pointing at the first JSX tag. Rename such
files to `.jsx`. The pre-upgrade check run by `yarn cedar upgrade` lists every
`.js` file it finds JSX in.

## Nodemailer 9

`@cedarjs/mailer-handler-nodemailer` uses Nodemailer 9. The handler API is
unchanged, but Nodemailer now validates TLS certificates when it fetches
remote content over HTTPS: attachments with an `href` or `path` URL, OAuth2
token endpoints and HTTP proxy `CONNECT` requests. Fetching from a host with a
self-signed, expired or hostname-mismatched certificate fails where it used to
succeed. Opt out per transport with `tls: { rejectUnauthorized: false }` in
the transport options, or per attachment with the attachment's `tls` option.

## MJML mailer renderer uses MJML 5

`@cedarjs/mailer-renderer-mjml-react` renders with MJML 5 and
`@faire/mjml-react` 4. Rendering is asynchronous, which `Mailer.send` handles
transparently; only code that calls `MJMLReactRenderer.render()` directly
needs to `await` the result. MJML 5 minifies with htmlnano and cssnano,
generates the `<body>` tag from `mj-body` (the `class` attribute lands on
`<body>`, `background-color` only on the inner `div`), ignores `mj-include`
unless `includePath` is configured, and accepts any string for
`border-radius`. Expect small differences in the generated HTML if you
compare rendered output byte for byte.

## Middleware route `params` is a null-prototype object

`@cedarjs/vite` matches `registerMiddleware()` route patterns with
`find-my-way` v9. The `params` object passed to middleware as
`options.params` has no `Object.prototype` on its chain. Reading keys,
spreading, `Object.keys()`, the `in` operator and `JSON.stringify()` all work
as expected, but calling `options.params.hasOwnProperty(...)` or
`options.params.toString()` throws a `TypeError`. Use
`Object.hasOwn(options.params, key)` for ownership checks.

## `api/babel.config.js` needs Babel installed in the api workspace

`@cedarjs/babel-config` lists `@babel/core` and `@babel/preset-typescript` as
optional peer dependencies and resolves them from the project's api workspace
when `api/babel.config.js` exists. Projects without a custom api-side Babel
config are unaffected. Projects that have an `api/babel.config.js` must
install the two packages themselves, or the api build fails with an error
pointing to this command:

```shell
yarn workspace api add -D @babel/core@^7 @babel/preset-typescript@^7
```

## dbAuth requires a `changePassword` option

`DbAuthHandler` has a change password flow for users who are already logged
in, and its `changePassword` option is required, like `login`, `signup`,
`forgotPassword` and `resetPassword`. A TypeScript auth function without it
fails type-check. The pre-upgrade check run by `yarn cedar upgrade` lists the
files that need it and prints the code to add.

To keep the flow turned off, add this to the options passed to
`new DbAuthHandler(...)` in `api/src/functions/auth`:

```ts
changePassword: { enabled: false },
```

To offer it, pass the full options instead (see the
[dbAuth docs](https://cedarjs.com/docs/auth/dbauth#changepassword)) and
generate the page with
`yarn cedar g dbAuth --skip-forgot --skip-login --skip-reset --skip-signup`.

## dbAuth can turn off everything that uses a password

If your users only log in with passkeys or OAuth, pass this to `DbAuthHandler`,
and to `OAuthHandler` if you use it:

```ts
passwords: { enabled: false },
```

It turns off login and signup with a password, forgot, reset and change password,
and confirming who you are with a password. You can leave out the
`forgotPassword`, `resetPassword` and `changePassword` options.

This replaces `login.enabled`, which only turned off logging in with a password.
dbAuth throws an error if `login.enabled` is `false`. If you have it, use
`passwords` instead, and make sure that `login` has a `handler()` and `expires`.
They are used for the other ways to log in, and are always required. The upgrade
script lists the files that need this.

`yarn cedar g dbAuth` generates pages without password fields for apps that have
turned off passwords.

See [`passwords.enabled`](https://cedarjs.com/docs/auth/dbauth#passwordsenabled)
in the dbAuth docs.

## dbAuth hashes passwords with stronger settings

dbAuth hashes passwords with scrypt, using settings that
[OWASP recommends](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#scrypt):
`N=2^14, r=8, p=5`. This makes it five times as much work to guess a password from
a leaked database as with the settings in CedarJS 7.

Existing passwords keep working. When a user logs in with their password, dbAuth
hashes it again with the new settings and saves it. You don't have to change your
database.

Hashing takes about five times as long, which is around 0.1 seconds on a fast
computer. Your API server can handle other requests in the meantime.

### Upgrading

`hashPassword()` from `@cedarjs/auth-dbauth-api` is async. If you call it, in a seed
script for example, add `await`:

```diff
- const [hashedPassword, salt] = hashPassword(user.password)
+ const [hashedPassword, salt] = await hashPassword(user.password)
```

`yarn cedar upgrade` lists the files where you need to do this.

## dbAuth reads the auth method from one place

`DbAuthHandler` reads the auth method from the query string for `GET` requests
and from the JSON body for `POST` requests. A method given anywhere else is
ignored, and a request without a valid method in the right place gets a 404.
An app that wraps the handler to rate limit or log certain methods can read
the method the same way and act on the one dbAuth runs.

Cedar's web client sends requests this way, so apps that only use `useAuth()`
aren't affected. If you have your own client, a script or a test that calls the
auth function with a `POST` method in the query string, move it to the body:

```diff
- await fetch('/auth?method=login', {
+ await fetch('/auth', {
    method: 'POST',
-   body: JSON.stringify({ username, password }),
+   body: JSON.stringify({ method: 'login', username, password }),
  })
```

`GET` methods, like `getToken` and `passkeyAuthOptions`, are only read from the
query string, where `method` can only be given once.

## The GraphQL server rejects requests from untrusted origins

A page on another site can try to make a visitor's browser send a mutation to
your app with the visitor's session cookie. The GraphQL server protects against
this by checking the `Origin` header of requests with cookies, like dbAuth does
for its own endpoint. A request from an origin that isn't trusted gets a 403
response with the error code `UNTRUSTED_ORIGIN`, and the server logs a warning.

The api side's own origin and the origins listed in `cors.origin` are trusted, so
most apps don't have to change anything.

### Upgrading

You need to make a change if your browser requests have cookies and one of these
is true:

- **`cors.origin` is `true` or `'*'`.** List the origins you want to accept
  requests from instead
- **Requests come from an origin that isn't in `cors.origin`**, for example a
  mobile app with a web view. Add it to the new `trustedOrigins` option in
  `api/src/functions/graphql`:

  ```ts
  export const handler = createGraphQLHandler({
    // ...
    trustedOrigins: ['capacitor://localhost'],
  })
  ```

If a proxy in front of your api side changes the `Host` header, make it pass on
the original one, or set `X-Forwarded-Host` and `X-Forwarded-Proto`. Current
browsers say when a request is same-origin, but older ones don't.

`GET` requests, and requests without cookies or without an `Origin` header, aren't
checked. See the
[CSRF docs](https://cedarjs.com/docs/graphql#csrf-prevention) for more.

## `logIn` doesn't set `loading`

`loading` from `useAuth()` means one thing: it isn't known yet whether the
user is authenticated. Calling `logIn` leaves the auth state as it is until
the login succeeds and the new user has been fetched, which means that:

- A login page can wait for the session with `if (loading) return null`
  without unmounting its form on submit
- Calling `logIn` while signed in keeps `isAuthenticated` and `currentUser`,
  so a `<PrivateSet>` stays mounted, and `whileLoadingAuth` isn't rendered
- When `logIn` rejects, the auth state doesn't change

With auth providers that set `loadWhileReauthenticating`, like Clerk,
`loading` is still `true` while the user is fetched after the login.

### Upgrading

If you use `loading` to show a spinner or disable a button while a login is
in progress, keep that in local state instead:

```tsx
const { logIn } = useAuth()
const [isSubmitting, setIsSubmitting] = useState(false)

const onSubmit = async (data: LoginFormData) => {
  setIsSubmitting(true)

  try {
    await logIn({ username: data.username, password: data.password })
  } finally {
    setIsSubmitting(false)
  }
}
```

Login pages generated by `yarn cedar g dbAuth` with `--webauthn` define
their `PasswordForm` component inside `LoginPage`, which clears the form's
fields every time the page re-renders, for example on a failed login. To keep
what the user typed, change `return <PasswordForm />` to
`return PasswordForm()` in `formToRender`.

## Tailwind CSS v4

`yarn cedar setup ui tailwindcss` sets up Tailwind CSS v4 with Tailwind's
Vite plugin, `@tailwindcss/vite`. Tailwind is configured in CSS, with
`@import 'tailwindcss';` at the top of `web/src/index.css`; there is no
`tailwind.config.cjs` or PostCSS config. The Tailwind version of
`scaffold.css` generated by `yarn cedar g scaffold` uses v4 syntax
(`@reference './index.css'`) and doesn't compile with Tailwind v3.

Projects on Tailwind v3 need to migrate. `yarn cedar upgrade` detects them
and prints the steps, which start with Tailwind's upgrade tool:

```shell
npx @tailwindcss/upgrade --config ./web/config/tailwind.config.cjs
```

See Tailwind's [upgrade guide](https://tailwindcss.com/docs/upgrade-guide) for
the changes v4 makes to utilities and configuration.

## TypeScript strict mode in new projects

New TypeScript projects created with `yarn create cedar-app` have TypeScript's
`strict` mode turned on in `web/tsconfig.json`, `api/tsconfig.json` and
`scripts/tsconfig.json`. The code Cedar's generators and setup commands write
type-checks with `strict` on.

It's recommended to turn strict mode on in your existing project by adding
`"strict": true` to `compilerOptions` in each of your tsconfig files. Then run
`yarn cedar g types` and `yarn cedar type-check`. Code generated before v8 may
need a few changes; see
[TypeScript Strict Mode](https://cedarjs.com/docs/typescript/strict-mode) for
the common ones.

Strict mode relies on the types described in "More precise generated types"
below. The SDL generator also writes Prisma scalar and enum lists with
non-nullable items (`tags: [String!]!`), because Prisma lists never contain
`null`.

## More precise generated types

To better support TypeScript's strict mode a few of the types Cedar generates
and exports are made more precise.

- `QueryResolvers` and `MutationResolvers` fields are required properties, so
  service functions typed with them (`QueryResolvers['posts']`) aren't
  possibly `undefined` when you call them in tests
- On the api side, `JSON` and `JSONObject` inputs are typed as Prisma's
  `InputJsonValue` and `InputJsonObject`, the types Prisma accepts for `Json`
  fields
- `@cedarjs/auth` exports a new `LoggedInUser` type: the user
  `getCurrentUser` returns when someone is logged in. `CurrentUser` is
  `LoggedInUser | null`, matching what `getCurrentUser` returns.

### Upgrading

- Where your code uses `CurrentUser` for a user that's known to be logged in,
  use `LoggedInUser` instead. Without strict mode TypeScript ignores `null`, so
  this only matters in projects with `strict` (or `strictNullChecks`) on
- If you extend `CurrentUser` with `declare module '@cedarjs/auth'`, extend
  `LoggedInUser` instead. `CurrentUser` is a type alias and can't be extended

## GraphQL Code Generator 8

Cedar generates its GraphQL types with GraphQL Code Generator 8, and the types
for your queries, mutations and fragments match what the server actually
sends:

- Nullable fields are typed `T | null` instead of being optional. The server
  always includes every selected field, so you don't need to handle an
  `undefined` that can't happen. Fields with `@skip`, `@include` or `@defer`
  are still optional
- Variables and inputs use plain TypeScript types (`id: number`) instead of
  wrappers like `Scalars['Int']['input']` and `InputMaybe`, which keeps
  editor hovers and type errors readable
- Operation and fragment types don't include `__typename`, unless you select
  it

This version of the code generator is also what makes GraphQL 17 support
possible, including fragment arguments later on.

The types for your schema, like `Post`, have the same shape as before, with
one exception: a custom scalar you define yourself and don't map to a
TypeScript type is typed `unknown` instead of `any`, on both the api and web
sides. Cedar's built-in scalars, like `DateTime` and `JSON`, are mapped and
not affected.

### Upgrading

Run `yarn cedar generate types` and type check your project. Data your app
gets from the server has the right shape already. Errors show up where your
code builds an object typed with a generated query or fragment type, most
often test data, mocks and story args, but also Apollo `optimisticResponse`
and cache write data:

- Remove `__typename` from those objects
- Add `field: null` for nullable fields an object leaves out. The real server
  always sends them, so this makes your mocks match real responses
- If a component's props come from a query type (for example
  `interface Props extends FindPostQuery {}`), components rendered without a
  nullable prop need it passed explicitly, like `<BlogPost blogPost={null} />`
- Code that reads `__typename`, for example to tell the members of a union
  apart, needs `__typename` added to the query or fragment's selection. Apollo
  adds it to every response at runtime, but the generated types only include
  it when you select it
- Code that uses a value of an unmapped custom scalar fails type checking
  where it relied on `any`. Map the scalar to a type with `scalars` in your
  `codegen.yml` (see
  [Generated Types](https://cedarjs.com/docs/typescript/generated-types)), or
  narrow the value where you use it

If your app uses trusted documents, document IDs are `sha256:`-prefixed
SHA-256 hashes, the format the GraphQL-over-HTTP persisted documents spec
defines. Browser tabs still running a bundle built before the upgrade send
IDs the server doesn't recognize until they're reloaded.

The operation types in `web/src/graphql/`, which hooks like `useQuery` take
their result types from when you use trusted documents, use the same scalar
mappings as `web/types/graphql.d.ts`, including the `scalars` from your
`codegen.yml`. Fields of Cedar's built-in scalars there are typed as, for
example, `string` for `DateTime` and `Prisma.JsonValue` for `JSON`, instead of
`any`, and unmapped custom scalars are typed `unknown`. Type checking can find
new errors where your code uses these values.

## `<Set>` wrappers only get `children`

`<Set>`, `<PrivateSet>` and `<Private>` render the components in `wrap` with
the wrapped routes as `children`, and no other props, so props meant for the
wrappers are a type error on a Set. `Set`, `PrivateSet` and `Private` take no
type argument. `@cedarjs/router` exports `WrapperProps`, the props a component
in `wrap` gets (`children`), and `WrapperType`, the type of such a component,
without a type argument.

`yarn cedar g scaffold post` generates a `PostsScaffoldLayout` that renders the
shared `ScaffoldLayout` with the title and links for posts, and wraps the
routes in `<Set wrap={PostsScaffoldLayout}>`. The layout's props, like
`titleTo`, are type checked against your route names, also with TypeScript's
`strict` mode turned on. `yarn cedar d scaffold post` removes the layout again.

The pre-upgrade check run by `yarn cedar upgrade` lists every Set that has
props for its wrappers, with its file, line, wrappers and props, and stops the
upgrade until they're fixed. For each of them, create a layout component that
renders the wrapper with those props, and use it in `wrap`:

```tsx title="web/src/layouts/PostsScaffoldLayout/PostsScaffoldLayout.tsx"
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

```diff title="web/src/Routes.tsx"
-import ScaffoldLayout from 'src/layouts/ScaffoldLayout'
+import PostsScaffoldLayout from 'src/layouts/PostsScaffoldLayout'

-<Set wrap={ScaffoldLayout} title="Posts" titleTo="posts" buttonLabel="New Post" buttonTo="newPost">
+<Set wrap={PostsScaffoldLayout}>
```

`WrapperProps` is available in Cedar v7.x too, so you can make this change
before upgrading.

## `<PrivateSet>` redirects: `unauthorized` and route params

`<PrivateSet>` takes an `unauthorized` route, for users who are signed in but
don't have the set's `roles`. Without it, they're redirected to
`unauthenticated` as before.

```tsx
<PrivateSet unauthenticated="login" unauthorized="forbidden" roles="admin">
```

The `unauthenticated` and `unauthorized` routes can have path params, as long
as the route the user tried to visit has params with the same names: the
router fills them in from it. Before, a redirect to a route with params threw
"would require route parameters, which currently is not supported". It still
throws, with a clearer message, if a param is missing.

Also, `$&`, `$1` and similar in a route param value, such as
`routes.post({ slug: 'a$&b' })`, stay as they are. They used to be expanded
like replacement patterns.

## `removeNulls` is typed and only changes top-level fields

`removeNulls` from `@cedarjs/api` returns a copy of its input where every
top-level `null` is `undefined`, typed as `RemoveNulls<T>`. TypeScript checks
`db.post.update({ data: removeNulls(input) })` against Prisma's types, also in
strict mode, so a field with the wrong type is a type error.

Nested objects and arrays are passed through as they are, so `null`s inside a
`Json` field value are kept. The input object is left unchanged. If your code
relies on `removeNulls` also converting `null`s in nested objects, call
`removeNulls` on those objects yourself.

## `currentUser` is typed as exactly what `getCurrentUser` returns

`CurrentUser` and `LoggedInUser` from `@cedarjs/auth` have exactly the fields
of your `getCurrentUser` return type, with no extra `[key: string]: unknown`
fields. Misspelled fields like `currentUser.emial` are type errors, and an
`interface` you use as the return type of `getCurrentUser` is accepted
anywhere a `CurrentUser` is expected.

Reading a field that `getCurrentUser` doesn't return is a type error:

```
Property 'organizationId' does not exist on type 'LoggedInUser'.
```

To fix it, add the field to what `getCurrentUser` returns (for example to
the `select` in your `db.user.findUnique` call), or stop reading it. The same
applies to `mockCurrentUser()` in tests: the object you pass must match the
`getCurrentUser` return type.

## Your app owns its copy of Prisma

Cedar uses the `prisma` and `@prisma/client` your app installs instead of
installing its own copies, so every app has exactly one copy of each. Your
app needs:

- `prisma` in the `devDependencies` of the root `package.json`
- `@prisma/client` in the `dependencies` of `api/package.json`

Both must be on the version Cedar supports, which `@cedarjs/cli` declares as
its `prisma` peer dependency. Apps created before these entries were part of
the app template, including apps migrated from Redwood, often don't have
them yet.

When either is missing, `yarn cedar upgrade` stops before changing anything
and lists what to add, with the Prisma version to use. Add them and run the
upgrade again. From then on, every `yarn cedar upgrade` sets `prisma`,
`@prisma/client` and any `@prisma/adapter-*` packages to the version Cedar
supports, and adds `prisma` and `@prisma/client` if they go missing. If you
upgrade your Cedar packages without `yarn cedar upgrade`, add them yourself.

## Lint rule: GraphQL selections must include `id`

`@cedarjs/eslint-config` lints the `gql` documents in `web/src` against your
app's GraphQL schema, with
[`@graphql-eslint/require-selections`](https://the-guild.dev/graphql/eslint/rules/require-selections)
as an error: every selection of an object type that has an `id` field must
select `id`.

Apollo's cache can only normalize an object when the query selects its
`id`. When one query selects `currentOrganization { timezone }` and another
selects `currentOrganization { id features }`, the two copies replace each
other in the cache and the queries refetch each other. Apollo stops the loop
on its own and logs "Cache data may be lost when replacing the … field" in
development, but GraphQL validation, type generation and tests all accept
the queries.

Fragment spreads are checked too: a spread of a fragment that doesn't select
`id`, a fragment Cell's `FRAGMENT` for example, is reported where it's
spread.

The schema the rule reads is `.cedar/schema.graphql`, which
`yarn cedar generate types` and `yarn cedar dev` write. `yarn cedar lint`
generates it when it's missing, so the rule runs in CI too. ESLint on its
own (an editor, or `yarn eslint`) skips the rule until the file exists.

### Upgrading

If your app already set up `@graphql-eslint` in `eslint.config.mjs`, remove
that setup first: the plugin, its processor and its parser. Cedar's config
now registers the plugin itself, and ESLint stops with
`Cannot redefine plugin "@graphql-eslint"` when it's registered twice.
`@cedarjs/eslint-config` depends on `@graphql-eslint/eslint-plugin`, so you
can remove it from your `package.json` too, unless something else imports it.
To keep other `@graphql-eslint` rules, set them in a block after Cedar's
config, with `files: ['web/src/**/*.graphql']` and no `plugins`, like the one
at the end of this section.

Run `yarn cedar lint` and add `id` where it's reported. The Cells Cedar generates already select `id`, so most of
what's reported is in hand-written or since-extended queries. After adding
the ids:

- Run `yarn cedar generate types` again. The generated types now include
  `id`, so test data and mocks typed with them need an `id` too
- Give mocked responses (`mockGraphQLQuery`, Cell `.mock` files) the newly
  selected `id`s. Apollo treats a result that's missing a selected field as
  incomplete and fetches it again, which shows up in tests that count
  requests

To keep the rule as a warning while you work through the list, add this
after Cedar's config in `eslint.config.mjs`:

```js
{
  files: ['web/src/**/*.graphql'],
  rules: {
    '@graphql-eslint/require-selections': 'warn',
  },
},
```

## Baremetal pm2 config is `ecosystem.config.cjs`

`yarn cedar setup deploy baremetal` writes the pm2 config to
`ecosystem.config.cjs`, and `yarn cedar deploy baremetal --first-run` starts
pm2 from `current/ecosystem.config.cjs`. Cedar projects are ES modules, so
Node loads an `ecosystem.config.js` as an ES module, where the generated
`module.exports` exports nothing and pm2 finds no apps.

If your project has an `ecosystem.config.js`, rename it and commit the change:

```bash
git mv ecosystem.config.js ecosystem.config.cjs
```

Processes pm2 is already running keep running. Deploys without `--first-run`
restart them by name and don't read the file. The upgrade script reports an
`ecosystem.config.js` that uses `module.exports`.

## Clerk Core 3

Cedar's Clerk integration uses Clerk's Core 3 packages: `@clerk/react` v6 on
the web side and `@clerk/backend` v3 on the api side. Clerk has deprecated
`@clerk/clerk-react`, and refuses sign-in with it for newly created Clerk
applications.

### Upgrading

If your project uses Clerk, replace `@clerk/clerk-react` on the web side:

```bash
yarn workspace web remove @clerk/clerk-react
yarn workspace web add @clerk/react@^6
```

Then change the import in `web/src/auth.tsx`, and everywhere else you import
from `@clerk/clerk-react`:

```diff
- import { ClerkProvider, useUser } from '@clerk/clerk-react'
+ import { ClerkProvider, useUser } from '@clerk/react'
```

The rest of the generated `web/src/auth.tsx` stays the same. If you use more
of Clerk's SDK, run Clerk's codemod with `yarn dlx @clerk/upgrade`. It
replaces `SignedIn`, `SignedOut` and `Protect` with `Show`, for example. See
Clerk's
[Core 3 upgrade guide](https://clerk.com/docs/guides/development/upgrading/upgrade-guides/core-3)
for all the changes. The upgrade script reports projects that use
`@clerk/clerk-react`.

The api side needs no code changes. `CLERK_JWT_KEY` works with RSA keys of any
size, including the 3072-bit keys new Clerk applications get. The auth decoder
only accepts Clerk's session tokens and tokens created from a JWT template. It
rejects other tokens Clerk issues, like OAuth access tokens and OIDC ID
tokens. If your tests sign their own session tokens, add
`cat: 'cl_B7d4PD111AAA'` to the token header.

## Streaming SSR middleware is imported from `@cedarjs/web/ssr-middleware`

The classes and types for middleware registered with `registerMiddleware()` in
`entry.server.tsx` (`Middleware`, `MiddlewareClass`, `MiddlewareRequest`,
`MiddlewareResponse`, `MiddlewareInvokeOptions`, ...) are exported from
`@cedarjs/web/ssr-middleware`. This middleware only runs with experimental
streaming SSR, and the export name says so.

```ts
import { MiddlewareResponse } from '@cedarjs/web/ssr-middleware'
import type { Middleware } from '@cedarjs/web/ssr-middleware'
```

`@cedarjs/web/middleware` and `@cedarjs/web/dist/server/middleware` are not
exports of `@cedarjs/web`. The upgrade script lists the files in `web/src` and
`api/src` that import either of them.

## dbAuth logins with passkeys don't need a username

Users can log in with any passkey they have for your site, without typing a
username. It also works in browsers where they have never logged in. The login
page that `yarn cedar g dbAuth --passkeys` generates has a "Sign in with a
passkey" button. You can add one to your own login page with `logIn()`:

```tsx
const { logIn } = useAuth()

const response = await logIn({ passkey: true })
```

The generated page also lets the browser offer the user's passkeys in the
autofill of the username field, next to their saved passwords. See
[Passkeys in the Browser's Autofill](https://cedarjs.com/docs/auth/dbauth#passkeys-in-the-browsers-autofill)
for how to add that to your own page.

The option for passkeys is called `--passkeys`, both in
`yarn cedar setup auth dbAuth` and in `yarn cedar g dbAuth`. `--webauthn` and `-w`
do the same, so scripts that use them keep working.

For passkey logins to work the browser has to be able to find the credential by
itself. Such a credential is called discoverable, or a passkey, and it's the only
kind that dbAuth registers (`residentKey: 'required'`).

See
[Signing In with a Passkey](https://cedarjs.com/docs/auth/dbauth#signing-in-with-a-passkey)
in the dbAuth docs.

### Upgrading

There's no schema change, but dbAuth has no `webAuthn` cookie. It told the login
page that the user had logged in with a passkey in that browser, and passkey logins
don't need it. The options and the client are also called `passkeys`, and not
`webAuthn`. This affects four things:

- **The names.** Without the new names, dbAuth throws an error and the web side
  doesn't build. Rename the `webAuthn` option for `DbAuthHandler` in
  `api/src/functions/auth.ts` to `passkeys`. The options in it have the same names,
  and your database fields keep theirs. Then change `web/src/auth.ts`:

  ```diff
  - import WebAuthnClient from '@cedarjs/auth-dbauth-web/webAuthn'
  + import PasskeyClient from '@cedarjs/auth-dbauth-web/passkeys'

  - const dbAuthClient = createDbAuthClient({ webAuthn: new WebAuthnClient() })
  + const dbAuthClient = createDbAuthClient({ passkeys: new PasskeyClient() })
  ```

  The names of the errors that the client throws start with `Passkey` too, like
  `PasskeyAuthenticationError`.

  So do the method names in the requests to the auth function, like
  `passkeyAuthenticate` instead of `webAuthnAuthenticate`. Update code that looks
  for them, for example a rate limit in a proxy. Users who have your app open when
  you deploy the upgrade have to reload the page before they can use a passkey.

- **The login page.** `client.isEnabled()` doesn't exist. Login pages generated
  with earlier versions call it while they render, so they crash. Generate the page
  again, or remove everything that depends on `isEnabled()` and add the button and
  the autofill:

  ```bash
  yarn cedar g dbAuth --passkeys --skip-change --skip-forgot --skip-reset \
    --skip-signup --force
  ```

  This overwrites the page, including changes you've made to it. It also generates
  a page where users [manage their passkeys](#users-can-manage-their-passkeys-in-dbauth).
  Add `--skip-passkeys` if you don't want that one, or if your app already has a
  `PasskeysPage`, because the command overwrites that too. If your app uses
  dbAuth's OAuth, the new page has buttons for Google and GitHub. Delete the ones
  you don't use, and add buttons for other providers again.

- **`webAuthn.expires`.** Remove it from `api/src/functions/auth.ts`. It's a type
  error, and it's ignored if it's there. `login.expires` still sets how long users
  stay logged in.
- **How users get a passkey.** The generated login page doesn't ask users to add
  a passkey after they've logged in with a password. New users can create a passkey on
  the signup page. Existing users can add one on the
  [page where they manage their passkeys](#users-can-manage-their-passkeys-in-dbauth).

The upgrade script lists the files that use the old names, `isEnabled()` or
`webAuthn.expires`.

Some users are affected too:

- **Credentials that aren't discoverable can't be used to log in.** TouchID,
  FaceID, Windows Hello and password managers usually create discoverable
  credentials, so this is mostly about security keys. Nobody is locked out,
  because a user must have logged in some other way to register the key. They
  have to do that again, and then register the key once more.
- **Registering** fails on authenticators that can't store a discoverable
  credential, for example some security keys, or keys that are full. Those users
  can use another device, or log in some other way.
- **The user handle is checked.** Authenticators store the user's id when a
  credential is registered, and usually return it on login. dbAuth rejects the
  login if it isn't the id of the user that owns the credential. If you have
  changed the ids of existing users, they have to log in some other way and register
  again.

## Users can sign up with a passkey and no password in dbAuth

The signup page that `yarn cedar g dbAuth --passkeys` generates has a "Sign up
with a passkey" button. You can add one to your own signup page with `signUp()`:

```tsx
const { signUp } = useAuth()

const response = await signUp({ username, passkey: true })
```

The user is created when the browser has created the passkey, so nothing is left
behind if the visitor cancels. They can set a password later with the forgot
password flow.

It's off until you add a field to your user model. To turn it on in an app that
already uses passkeys:

1. Add `passkeyUserHandle String?` to your `User` model and run
   `yarn cedar prisma migrate dev`.
2. Add `userHandle: 'passkeyUserHandle'` to `authFields` in
   `api/src/functions/auth.ts`.
3. Save the passkey in `signup.handler()`. It's `undefined` for users who sign up
   with a password:

   ```ts
   handler: ({ username, hashedPassword, salt, passkey }) => {
     return db.user.create({
       data: {
         email: username,
         hashedPassword,
         salt,
         passkeyUserHandle: passkey?.userHandle,
         credentials: { create: passkey?.credential },
       },
     })
   },
   ```

   `hashedPassword` is an empty string for users who sign up with a passkey. Save
   it and `salt` for them too.

4. Add the button to your signup page, or generate the page again.

See
[Signing Up with a Passkey](https://cedarjs.com/docs/auth/dbauth#signing-up-with-a-passkey)
in the dbAuth docs.

## Users can manage their passkeys in dbAuth

`yarn cedar g dbAuth --passkeys` generates a page at `/passkeys` where logged in
users add and delete their passkeys. Link to it from wherever your app lets users
manage their account. To get only that page in an existing app:

```bash
yarn cedar g dbAuth --passkeys --skip-change --skip-forgot --skip-login \
  --skip-reset --skip-signup
```

The page shows when each passkey was added if you add
`createdAt DateTime @default(now())` to your `UserCredential` model, and
`allowedCredentialFields: ['createdAt']` to the `passkeys` options in
`api/src/functions/auth.ts`. Passkeys that your users already have get the time of
the migration.

Users can also name their passkeys. The page has a "Rename" button for each one
if you:

1. Add `name String?` to your `UserCredential` model and run
   `yarn cedar prisma migrate dev`.
2. Add `name: 'name'` to `passkeys.credentialFields` in
   `api/src/functions/auth.ts`.

dbAuth can also save each passkey's AAGUID, which tells which password manager or
type of security key it's in. Browsers only send it when a passkey is created, so
it's a good idea to start saving it now, even if you don't use it yet:

1. Add `aaguid String?` to your `UserCredential` model and run
   `yarn cedar prisma migrate dev`.
2. Add `aaguid: 'aaguid'` to `passkeys.credentialFields` in
   `api/src/functions/auth.ts`. To get it in the browser, add it to
   `allowedCredentialFields` too.
3. If your `signup.handler()` maps the fields of `passkey.credential` one by one,
   add `aaguid` there too.

See
[Showing Which Password Manager a Passkey Is In](https://cedarjs.com/docs/auth/dbauth#showing-which-password-manager-a-passkey-is-in)
in the dbAuth docs for how to turn it into a name.

You can also build your own page with the passkey client:

```tsx
const { client } = useAuth()

// The logged in user's passkeys. Each one has an `id`
const passkeys = await client?.getPasskeys()

// Lets the user add one
await client?.confirmIdentity()
await client?.register()

// Lets the user add one on another device, usually by scanning a QR code with a phone
await client?.confirmIdentity()
await client?.register({ device: 'other' })

// Saves the user's own name for one of them
await client?.renamePasskey(id, 'Work laptop')

// Deletes one of them
await client?.confirmIdentity()
await client?.deletePasskey(id)
```

Users have to
[confirm who they are](#users-have-to-confirm-who-they-are-before-sensitive-dbauth-operations)
every time they add or delete a passkey.

`client.register()` throws if the device already has a passkey for the user.

A user without a password can't delete their last passkey, because then they
couldn't log in. If your app also uses OAuth, add
`passkeys.hasOtherLoginMethod()` to `api/src/functions/auth.ts` to let users with
a linked account delete it.

See
[Managing Passkeys](https://cedarjs.com/docs/auth/dbauth#managing-passkeys)
in the dbAuth docs.

## Users have to confirm who they are before sensitive dbAuth operations

Logged in users have to confirm who they are every time they add or delete a
passkey, or link or unlink an OAuth account. A logged in session isn't enough, so
someone with a stolen session can't add a login method of their own.

This breaks existing code that calls `client.register()`, for example on an account
page. Let the user confirm right before:

```tsx
const { client } = useAuth()

// Users confirm with their password if they have typed it, and otherwise with one
// of their passkeys
await client?.confirmIdentity(password ? { password } : undefined)
await client?.register()
```

- In an app that uses OAuth but not passkeys, call `confirmPassword(password)` from
  `@cedarjs/auth-dbauth-web/oauth`.
- Users who only have an OAuth account confirm with their provider, at
  `getOAuthUrl('google', { flow: 'confirm', returnTo: routes.account() })`. They come
  back to `returnTo`, with an `error` param if they cancel or it fails.
- Without a confirmation, `client.register()` and `client.deletePasskey()` throw an
  error with `code: 'confirmation_required'`. Linking redirects to `returnTo`, or to
  `redirects.error` without it, with `?error=confirmation_required`, and
  `unlinkOAuthProvider()` returns that error.

The upgrade script lists the files that call `client.register()`.

One confirmation is for one operation, and logging in doesn't count, unless it's
with an email link. To use some other rule, like not asking users who have logged in
during the last five minutes, pass `identityConfirmation.isConfirmed()` to
`DbAuthHandler` and `OAuthHandler`.

You can ask for the same confirmation before your own sensitive operations. Check it
on the api side:

```ts
import { isIdentityConfirmed } from '@cedarjs/auth-dbauth-api'

if (!isIdentityConfirmed(context.request, cookieName)) {
  throw new ForbiddenError('Confirm who you are and try again')
}
```

See
[Confirming Who the User Is](https://cedarjs.com/docs/auth/dbauth#confirming-who-the-user-is)
in the dbAuth docs.

## dbAuth's `login.handler()` is called for passkey and OAuth logins

`login.handler()` can keep a user out by throwing an error, for example because
they are banned or haven't verified their email address. It's called when an
existing user logs in with a username and password, with a passkey,
or with an OAuth provider.

- When it throws for a **passkey** login, `logIn({ passkey: true })` returns the
  message in `error`, and `client.authenticate()` throws.
- When it throws for an **OAuth** login, the browser is redirected to
  `redirects.error` with `?error=login_rejected`. `OAuthHandler` has a required
  `login` option. Pass it the same options as you pass to `DbAuthHandler`.

It isn't called for the automatic logins after a signup or a password reset. See
[`login.handler()`](https://cedarjs.com/docs/auth/dbauth#loginhandler) in the
dbAuth docs.

### Upgrading

This matters if your app uses passkeys:

- Check that your `login.handler()` returns the user for everyone who can log in,
  and that everything it does is also right for a passkey login. Code that
  counts or logs password logins there will include passkey logins.
- If you check in `getCurrentUser()` that a user is allowed to be logged in, keep
  that check if it should also apply to users who are already logged in.

## You can limit the number of login attempts in dbAuth

`login`, `signup` and `forgotPassword` in `api/src/functions/auth.ts` have a
`beforeLookup()` option. It's called with the username before dbAuth looks for the
user, and you can throw an error in it to stop the attempt:

```ts
const loginOptions: DbAuthHandlerOptions['login'] = {
  beforeLookup: async ({ username }) => {
    // Passkey logins don't have a username
    if (username && (await tooManyAttempts(username))) {
      throw new Error('Too many attempts. Please try again later')
    }
  },
  // ...
}
```

dbAuth doesn't count the attempts for you. See
[Limiting Attempts](https://cedarjs.com/docs/auth/dbauth#limiting-attempts) in the
dbAuth docs for an example that counts them in your database.

## Users can log in and sign up with an email link in dbAuth

Users can enter their email address and get a link that logs them in. If they don't
have an account, using the link creates one. Users who only have a passkey can use
this to log in on a new device, and add a passkey there.

New apps get everything except the code that sends the email by answering yes to a
question in `yarn cedar setup auth dbAuth`, or with `--email-links`. The question is
only asked in a terminal, so scripts have to use the flag. During development the
links are printed in the terminal.

Apps that already use dbAuth get it by adding the `EmailLink` model and the
`emailLink` option. `yarn cedar g dbAuth` then generates pages that use the links.
See [Email Links](https://cedarjs.com/docs/auth/dbauth#email-links) in the dbAuth
docs.

If you build the pages yourself, these are the functions to use:

```tsx
import {
  sendEmailLink,
  validateEmailLink,
} from '@cedarjs/auth-dbauth-web/emailLink'

await sendEmailLink(email)

// On the page that the link goes to
const { email, isNewUser, error } = await validateEmailLink(token)

// When the user clicks the button on that page
await logIn({ emailLinkToken: token })
```

- `sendEmailLink()` gives the same answer whether or not there is an account.
- When email links are on, `signUp()` is refused, so every new account has an address
  that belongs to the user. Set `signup.allowUnconfirmedEmail` to `true` to allow
  both.
- Using a link counts as confirming who you are, so the user can add a passkey right
  after.
- `emailLink.findUser()` lets users log in with a link to
  [another address](https://cedarjs.com/docs/auth/dbauth#backup-addresses) that you
  have saved for them, like a backup address.
- `login.handler()` gets a second argument, and `signup.handler()` a new field, with
  `emailConfirmed`. It's `true` when the user has used a link that was sent to the
  address they have as their username.

## Two-factor login in dbAuth

dbAuth can ask users for a code before it logs them in, whichever way they log in.
Your app decides who has to enter a code, and checks it:

```ts
login: {
  secondFactor: {
    isRequired: ({ user, loginMethod }) => {
      return user.twoFactorEnabled && loginMethod !== 'passkey'
    },
    verify: ({ user, code }) => verifyCode(user.id, code),
  },
  // ...
},
```

`logIn()` returns `errorCode: 'second_factor_required'` when a code is needed, and
`logIn({ secondFactorCode })` finishes the login. The
[docs](https://cedarjs.com/docs/auth/dbauth#two-factor-login) have a complete example
with codes from an authenticator app.

## dbAuth doesn't reveal who has an account when users log in

The login and forgot password pages give the same answer whether a username
exists or not. If your users log in with their email address, nobody can use
those pages to find out who has an account:

- A login with a username that doesn't exist fails with the same message as one
  with a wrong password, and takes about as long.
- `forgotPassword()` always gives the same answer. If the reset link can't be sent,
  the error is only logged on the server. Send the link from a background job, or
  the answer takes longer for users who exist.

Signup still tells when a username is taken, unless your app uses
[email links](https://cedarjs.com/docs/auth/dbauth#email-links). See
[Hiding Which Usernames Exist](https://cedarjs.com/docs/auth/dbauth#hiding-which-usernames-exist)
in the dbAuth docs.

### Upgrading

TypeScript gives an error for everything below, except the last point.

- In `api/src/functions/auth`, replace `usernameNotFound` and `incorrectPassword` in
  `login.errors` with one message. `${username}` isn't replaced in it:

  ```ts
  errors: {
    usernameOrPasswordMissing: 'Both username and password are required',
    invalidCredentials: 'Incorrect username or password',
  },
  ```

- Remove `usernameNotFound` from `forgotPassword.errors`.
- `forgotPassword()` doesn't return what your `forgotPassword.handler()` returns. The
  generated Forgot Password page used `response.email`. Show what the user entered
  instead, and don't promise that there is an account:

  ```tsx
  toast.success(
    'If there is an account for ' +
      data.username +
      ', we have sent a link to reset your password',
  )
  ```

- Errors that you throw in `forgotPassword.handler()` don't reach the page. If you
  throw one that the user should see, like "Too many attempts", move that check to
  [`forgotPassword.beforeLookup()`](https://cedarjs.com/docs/auth/dbauth#forgotpasswordbeforelookup).

## New dbAuth apps require passwords with at least 15 characters

The `api/src/functions/auth` file that `yarn cedar setup auth dbAuth` generates
only accepts new passwords that are at least 15 characters long. That's what
[OWASP recommends](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html#implement-proper-password-strength-controls)
for logins without multi-factor authentication.

Upgrading doesn't change your app's rules. To require longer passwords, update
`signup.passwordValidation()` in `api/src/functions/auth`:

```ts
import {
  DbAuthHandler,
  PasswordValidationError,
} from '@cedarjs/auth-dbauth-api'

// ...

passwordValidation: (password) => {
  if (password.length < 15) {
    throw new PasswordValidationError(
      'Password must be at least 15 characters long',
    )
  }

  return true
},
```

It's used when users sign up, reset their password or change it. Users with a
shorter password can still log in.

## dbAuth can end sessions

dbAuth can save every login in your database, so that a session can be ended
before its cookie expires:

- When a user logs out, their session ends on the server too.
- When a user changes their password, they are logged out in all other browsers.
  When they reset it, they are logged out everywhere.
- Subscriptions and live queries stop sending data to a user whose session has
  ended.
- `yarn cedar g dbAuth` generates a page at `/devices`, where users see where they
  are logged in and log out their other devices.
- Your services can list and end the sessions of a user, for example when you block
  someone:

```ts
import { sessions } from 'src/lib/auth'

export const mySessions = () => sessions.list(context.currentUser!.id)

export const endSession = ({ id }: { id: string }) => {
  return sessions.end({ id, userId: context.currentUser!.id })
}

export const endOtherSessions = () => sessions.endOthers(context.request)
```

See [Ending Sessions](https://cedarjs.com/docs/auth/dbauth#ending-sessions) in the
dbAuth docs.

### Upgrading

New apps get this from `yarn cedar setup auth dbAuth`. Existing apps work without
it, and we recommend that you add it. You need a `UserSession` model and to pass
`sessions` to `DbAuthHandler` and `createAuthDecoder()`, and to check the session
in `@requireAuth` if you use subscriptions or live queries. All users have to log in
again once. See
[Adding It to an Existing App](https://cedarjs.com/docs/auth/dbauth#adding-it-to-an-existing-app).
It also shows how to generate the devices page without the other pages.

A custom auth decoder can return `false` to say that nobody is logged in.
`getCurrentUser()` isn't called for that request.

## dbAuth tells you why a call failed

When a dbAuth call fails, the result has an `errorCode` next to `error`. You can
change the messages in `error`, but the codes are always the same, so you can use
them to handle some failures differently:

```tsx
const response = await resetPassword({ resetToken, password })

if (response.errorCode === 'reset_token_expired') {
  navigate(routes.forgotPassword())
} else if (response.error) {
  toast.error(response.error)
}
```

This works for `logIn()`, `signUp()`, `forgotPassword()`, `validateResetToken()`,
`resetPassword()` and `changePassword()`, and the errors that the passkey client
throws have the same values in `code`. The codes don't reveal which usernames exist.
See
[Telling Errors Apart](https://cedarjs.com/docs/auth/dbauth#telling-errors-apart)
in the dbAuth docs for all of them.

### Upgrading

The functions above have a return type, `DbAuthResponse`. The user's fields are
`unknown` in it, because your app decides what they are. If you get type errors for
them, check the type before you use the value:

```tsx
const response = await logIn({ username, password })

if (typeof response.email === 'string') {
  setEmail(response.email)
}
```

## Text in route paths is matched literally

Only the `{params}` in a `<Route>` path are patterns. All other text has to match
the URL exactly. This means paths like `/sitemap.xml`, `/c++` and
`/files(old)/{id:Int}` match what they say.

### Upgrading

This matters if you have a regexp in the `path` of a route, like
`/(en|sv)/about` or `/about/?`. Regexp syntax in paths isn't supported. Use a
[custom route parameter type](https://cedarjs.com/docs/router#user-route-parameter-types)
for the part that varies:

```tsx
const paramTypes = {
  language: { match: /en|sv/ },
}

<Router paramTypes={paramTypes}>
  <Route path="/{lang:language}/about" page={AboutPage} name="about" />
</Router>
```

The page gets the value as a prop, and links to the page have to include it:
`routes.about({ lang: 'en' })`.

For optional trailing slashes, use the router's
[`trailingSlashes`](https://cedarjs.com/docs/router#trailing-slashes) prop.

## `yarn cedar dev --ud` keeps running when the GraphQL schema has errors

If you save an SDL file with an error in it, the dev server logs the error and
keeps running. GraphQL requests get a 503 response that says what's wrong. Fix the
file and save it, and GraphQL works again. It's the same if the schema already has
an error when you start the dev server.

## `event.path` is the same with and without `--ud`

Functions that export a Lambda-style `handler` get an `event.path` without the
`/.api/functions` prefix when they run with Universal Deploy, both in
`yarn cedar dev --ud` and in apps built with `--apiRootPath`. A request to
`/.api/functions/auth/oauth/github/authorize` has the path
`/auth/oauth/github/authorize`, like in `yarn cedar dev`. SuperTokens and dbAuth's
OAuth routes need this to work with Universal Deploy.

### Upgrading

This matters if you use Universal Deploy and have a function that looks for the
prefix in `event.path`, or a dbAuth OAuth `basePath` that includes it. Remove the
prefix there. Functions that export `handleRequest` get the full URL in
`request.url`.

## `mockCurrentUser()` only lasts for one web test

A user you mock with `mockCurrentUser()` in a web test is logged out again when
that test is done. Each test starts logged out, whatever the tests before it do,
so the result of a test doesn't depend on the order the tests run in. API tests
work the same way.

A `mockCurrentUser()` at the top level of a test file, outside of any `describe`
or `it`, sets the user that every test in the file starts with.

### Upgrading

This matters if a web test needs a user that an earlier test, or a `beforeAll`,
has mocked. Mock the user in a `beforeEach` instead:

```tsx
beforeEach(() => {
  mockCurrentUser({ name: 'Rob' })
})
```

A test that fails after the upgrade may only have passed because a user from an
earlier test was logged in. Mock the user it needs in the test itself.

## Storybook is built to `web/public/storybook`

`yarn cedar storybook --build` writes to `web/public/storybook`, and
`--build-directory` is a path in `web/`.

Everything in `web/public` is copied to `web/dist` when the web side is built. So
if there is a Storybook build in `web/public/storybook` when you run
`yarn cedar build`, it's published with your site, at `/storybook`. If you don't
want that, delete `web/public/storybook` and build Storybook to a directory
outside `web/public`:

```bash
yarn cedar storybook --build --build-directory storybook-static
```

### Upgrading

If a script, CI job or `.gitignore` entry expects the built Storybook in
`public/storybook` in the root of your project, change it to look in
`web/public/storybook`.

If you pass `--build-directory`, Storybook is built to that path in `web/`. So
`--build-directory my-storybook` builds to `web/my-storybook`. Start the path with
`../` to build to a directory in the root of your project, for example
`--build-directory ../public/storybook`.

## The GraphQL server checks auth directives when it starts

Every query, mutation and subscription needs `@requireAuth`, `@skipAuth` or a
custom directive. GraphQL's own directives, like `@deprecated`, don't count.
`yarn cedar build` checks the SDL files in your project, and the GraphQL server
checks the complete schema when it starts. If a field is missing a directive, the
server logs which one and exits:

```
You must specify one of @requireAuth, @skipAuth or a custom directive for
- stats Query
```

### Upgrading

If `yarn cedar build` passes, and all your queries, mutations and subscriptions
are in `type Query`, `type Mutation` and `type Subscription` in `api/src/graphql`
and `api/src/subscriptions`, you don't have to do anything.

This matters if you add queries, mutations or subscriptions in a way the build
doesn't see. Examples are `typeDefs` in `schemaOptions`, or SDL that you import
from a package and add to `sdls`. Add `@requireAuth` to those fields, or
`@skipAuth` if they should be public:

```ts
export const handler = createGraphQLHandler({
  // ...
  schemaOptions: {
    typeDefs: gql`
      extend type Query {
        stats: Stats @requireAuth
      }
    `,
  },
})
```

If you build the schema in code, set the directives in the `extensions` of each
field: `extensions: { directives: { requireAuth: {} } }`.

It also matters for tests and scripts that call `createGraphQLHandler` or
`createGraphQLServer` with a schema of their own.

If the build fails for a field that only has `@deprecated`, add `@requireAuth` to
it, or `@skipAuth` if it should be public.

## `Bytes` fields are sent as base64

GraphQL queries can read Prisma `Bytes` fields. The `Byte` scalar, which the SDL
generator uses for them, is a base64 string both when clients read it and when they
send it. The generated types say `string` on the web side. On the api side, services
get a `Buffer` and can return the `Uint8Array` that Prisma gives them.

Convert between base64 and bytes on the web side like this:

```ts
const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))

const encoded = btoa(
  Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''),
)
```

`Uint8Array.fromBase64(base64)` and `bytes.toBase64()` do the same, but browsers have
only all supported them since September 2025, and Node.js 24 doesn't have them. That
means they don't work in web tests or when prerendering.

### Upgrading

This matters if you have a `Byte` field or argument in your SDL files:

- Clients get a base64 string instead of an object like
  `{ "type": "Buffer", "data": [1, 2, 3] }`. Update code that reads `data`.
- Base64 is the only input format. Inline `{ type: "Buffer", data: [1, 2, 3] }`
  objects are rejected.
- **Convert hex strings to base64 before you send them.** The server can't always
  tell them apart: a hex string whose length is a multiple of four, like a SHA-256
  hash, is also valid base64. You don't get an error for it, and the wrong bytes are
  stored.
- Resolvers that return a hex string have the same problem: clients can get the wrong
  bytes without an error. Return `Buffer.from(hex, 'hex')` instead.

## Generated SDL only has the `id` of related models

When you run `yarn cedar g sdl Post` or `yarn cedar g scaffold Post`, and `Post` has a
relation to a model that doesn't have any SDL yet, the generators also write an SDL file
for that model. Only its `id` can be read. The other fields are commented out, and there
are no queries:

```graphql
type User {
  id: String!

  # Uncomment the fields you want to expose. They can be read everywhere the
  # API returns this type, including through relations from other models
  # email: String!
  # fullName: String!
  # posts: [Post]!
}
```

Uncommenting a field is enough to use it. That goes for relations too, because the
generated service already has resolvers for them.

The generators also skip relations to dbAuth's `UserCredential`, `OAuth` and `EmailLink`
models.

### Upgrading

Files you've already generated stay as they are. SDL files that start with
`// Generated as a read-only stub by` have all fields, and a query that lets everyone who
is logged in read all records. Look through yours, and remove what you don't want to
expose.

## Generated SDL for the user model is for admins

`yarn cedar g sdl User` and `yarn cedar g scaffold User` only let users with the role
`ADMIN` use the queries and mutations, if `User` is the model that dbAuth uses:

```graphql
type Query {
  users: [User!]! @requireAuth(roles: "ADMIN")
}
```

That includes the `User` model in an app with tenancy. The models that dbAuth uses
internally, like `UserCredential`, are for admins too.

If `hashedPassword` or `salt` is required and has no default value, there is no
`createUser` mutation and no page for creating users, because they can't set it.

If your app shows users to each other, see
[What Other Users Can See](https://cedarjs.com/docs/auth/dbauth#what-other-users-can-see).

### Upgrading

Files you've already generated stay as they are. If you have an SDL file for your `User`
model, look at who can use its queries and mutations. With `@requireAuth`, everyone who
is logged in can read, change and delete other users. Add the role of your admins, for
example `@requireAuth(roles: "ADMIN")`, or remove what you don't use.

## Live queries update when a nested record changes

A live query updates when any record it contains changes in the database. That
includes nested records, like `author` here:

```graphql
query @live {
  todos {
    id
    author {
      id
      name
    }
  }
}
```

### Upgrading

This only affects apps that have run
`yarn cedar experimental setup-live-queries`. The code that listens for database
changes is part of your app, so you need to update it yourself. `yarn cedar
upgrade` warns if your record keys start with a lowercase letter.

Tables without an `id` column, including Prisma's implicit join tables, send
`null` for `recordId`. Update `getKeysToInvalidate()` to invalidate the query keys
for every change.

In TypeScript (`api/src/lib/liveQueriesListener.ts`), change `recordId` to
`string | null` in both `NotificationPayload` and `GetKeysToInvalidateArgs`.
Keep the signature `function getKeysToInvalidate({ table, recordId }: GetKeysToInvalidateArgs)`
and use the function body below.

In JavaScript (`api/src/lib/liveQueriesListener.js`), use the whole function below.

```js
function getKeysToInvalidate({ table, recordId }) {
  // Using `toLowerCase()` rather than `toLocaleLowerCase()` because we want
  // consistent casing across all locales.
  const fieldName = table.charAt(0).toLowerCase() + table.slice(1)

  const keys = [`Query.${fieldName}`, `Query.${pluralize(fieldName)}`]

  if (recordId != null) {
    keys.push(`${table}:${recordId}`)
  }

  return keys
}
```

The record key has to match the name of the GraphQL type, for example `User:1`. If
a model uses `@@map`, its table name is different from its type name, and you need
to translate the name here.

To support writes to tables without an `id`, update the trigger function too.
If you've applied the live query migration, keep it intact. Running
`setup-live-queries` with `--force` overwrites it.

1. After upgrading, run
   `yarn cedar prisma migrate dev --create-only --name live_queries_optional_id`.
2. In the new `migration.sql`, copy only the first function from
   `node_modules/@cedarjs/cli/dist/commands/experimental/live-queries/templates/migration.sql.template`,
   from `CREATE OR REPLACE FUNCTION cedar_notify_table_change()` through
   `$$ LANGUAGE plpgsql;`.
3. Run `yarn cedar prisma migrate dev` to apply it. The existing triggers use
   the updated function.

## gqlorm: public queries and mutations are opt-in

If you've turned on the experimental gqlorm feature, the queries it generates
require a logged-in user, and it only generates mutations for the models you
choose. Both are controlled with comments in `schema.prisma`:

```prisma
/// @gqlorm public
model Announcement {
  id    Int    @id @default(autoincrement())
  title String
}

/// @gqlorm mutations
model SavedFilter {
  id     Int    @id @default(autoincrement())
  name   String
  userId Int
}
```

- `/// @gqlorm public` lets anyone read all records of a model
- `/// @gqlorm mutations` generates mutations for creating, updating and deleting
  single records. The model needs a `userId` or `organizationId` field that says who
  its records belong to. The membership model never gets mutations.

gqlorm doesn't generate anything for `BackgroundJob`. When there's no membership
model, models with an `organizationId` field don't get any mutations, and they only
get queries if they have a `userId` field or are marked as public.

### Upgrading

Add `/// @gqlorm public` to models that logged-out users should be able to read, and
`/// @gqlorm mutations` to models whose generated mutations you use. Cedar prints a
warning with the names of the models that every logged-in user can read, and of those
that don't get any queries. See the
[gqlorm docs](https://cedarjs.com/docs/graphql/gqlorm#auth-and-multi-tenancy) for all
the details.

## `<FormError>` is announced by screen readers

`<FormError>` has `role="alert"`, so that screen readers can announce a failed save.
Pass your own `role` to change it, or `role={undefined}` to leave it out.

It also has a `title` prop for replacing the heading, for example with a translated
one:

```tsx
<FormError error={error} title="Kunde inte spara" />
```

### Upgrading

Update snapshot tests that include `<FormError>`.

## `<FormError>` shows the message of a `UserInputError`

When a service throws a `UserInputError`, `<FormError>` uses its message as the
heading:

```ts
throw new UserInputError('Email is already taken')
```

Errors from service validations, like
`validate(input.email, 'Email', { presence: true })`, get the heading "Errors
prevented this form from being saved", with the message in the list below it.

### Upgrading

Check that the messages you pass to `UserInputError` are written for your users.

## `BigInt` is `number | string` on the web side

The GraphQL server sends `BigInt` values that are too large for a JavaScript number
as strings. The generated types for the web side say so: `BigInt` is typed as
`number | string`, both for the data you get and for the variables you send.

Nothing changes at runtime.

### Upgrading

This only affects apps with `BigInt` in their GraphQL schema. Showing a `BigInt` value
works as it is, and so does sending a number. Where TypeScript reports an error,
convert the value first:

```ts
// Exact for all values
const total = BigInt(file.size) + BigInt(otherFile.size)

// Fine when you know that the value is a safe integer
const kilobytes = Number(file.size) / 1024
```

## `<FieldGroup>` for radio buttons and checkboxes

`@cedarjs/forms` has a `<FieldGroup>` for fields that share a `name`. It renders a
`<fieldset>` with a `<legend>`, and connects the `<FieldError>` inside it to the
group, so that screen readers can read the error:

```tsx
<FieldGroup name="size" legend="Size">
  <label>
    <RadioField id="size-small" name="size" value="SMALL" /> Small
  </label>
  <label>
    <RadioField id="size-large" name="size" value="LARGE" /> Large
  </label>
  <FieldError name="size" />
</FieldGroup>
```

See the [forms docs](https://cedarjs.com/docs/forms#fieldgroup).

## Form fields with an error have `aria-invalid`

The fields in `@cedarjs/forms`, except radio buttons, have `aria-invalid="true"`
when they have an error, from validation or from the server. Screen readers can
tell that the field is invalid, and you can style errors without repeating all
classes in `errorClassName`:

```tsx
<TextField name="email" className="border aria-invalid:border-red-500" />
```

Radio buttons are left out because ARIA only supports `aria-invalid` on a whole radio
group, not on the buttons in it. Put them in a `<FieldGroup>`, and use its
`errorClassName` to style errors.

`errorClassName` and `errorStyle` keep working for all fields. Pass your own
`aria-invalid` to a field to override the value.

### Upgrading

Update snapshot tests that include fields with errors. If your CSS, or a CSS library
you use, has styles for `[aria-invalid]`, check how your forms look with errors.

## Scaffolded edit forms start with fresh data

The edit Cells that `yarn cedar generate scaffold` creates wait for the server before
they render the form. Input fields only read their default values once, so a form that
renders with cached data keeps showing it, and saving the form can overwrite newer
changes. The form also has a `key` with the id of the record, so that each record gets
a new form.

### Upgrading

Edit Cells that are already in your app aren't changed. Add `beforeQuery` and the
`key` to each of them, and to any other Cell that renders a form for editing a record:

```tsx
import type { EditPostByIdVariables } from 'types/graphql'

import type { CellBeforeQueryResult } from '@cedarjs/web'

export const beforeQuery = (
  variables: EditPostByIdVariables,
): CellBeforeQueryResult<EditPostByIdVariables> => ({
  variables,
  fetchPolicy: 'network-only',
})
```

```tsx
<PostForm
  key={post.id}
  post={post}
  onSave={onSave}
  error={error}
  loading={loading}
/>
```

If a Cell already has a `beforeQuery`, add `fetchPolicy: 'network-only'` to what it
returns. See the
[forms docs](https://cedarjs.com/docs/forms#default-values-and-fresh-data) for more
about default values.

## Form fields are connected to their `<FieldError>`

The fields in `@cedarjs/forms` have an `aria-describedby` that points to their
`<FieldError>` while they have an error, so that screen readers read the message when
the user gets to the field. An `aria-describedby` that you pass yourself is kept, and
the error is added to it. Fields without a `<FieldError>` don't get the attribute.

If you use `render`, put the `id` it gets on the element with the message:

```tsx
<FieldError
  name="email"
  render={({ id, message }) => <Alert id={id}>{message}</Alert>}
/>
```

### Upgrading

Update snapshot tests that include fields with errors. `<FieldError>` has an `id`
that React generates, unless you pass your own.

## Tenancy refuses more queries on rows that organizations share

This only affects apps that use `@cedarjs/tenancy`.

A row of a global model, one that's listed in `allExcept`, can be connected to
rows of several organizations. These queries can't be limited to the current
organization's rows, so they throw a `TenantScopeError`:

- Reading a single tenant-owned row through a global one, with `include`,
  `select`, or a relation resolver like
  `db.subdomain.findUnique({ where: { id } }).project()`
- `set` on a global row's list of tenant-owned rows
- `connect`, `connectOrCreate` and `create` on an optional one-to-one relation
  between a global row and a tenant-owned one. Creating a new global row together
  with a tenant-owned one still works

Lists of tenant-owned rows, and relations between tenant-owned rows, aren't
affected.

### Upgrading

Change the queries that throw:

```ts
// Before
db.subdomain.findUnique({ where: { id } }).project()
// After
db.project.findUnique({ where: { subdomainId: id } })

// Before
db.tag.update({ where: { id }, data: { projects: { set: [{ id: 'p1' }] } } })
// After
db.tag.update({
  where: { id },
  data: { projects: { connect: { id: 'p1' }, disconnect: { id: 'p2' } } },
})

// Before
db.project.update({
  where: { id },
  data: { subdomain: { connect: { id: subdomainId } } },
})
// After. This fails if another project uses the subdomain
db.project.update({ where: { id }, data: { subdomainId } })
```

For code that works across organizations on purpose, such as an admin page, use
`db.$withoutTenant()`. See
[Rows that organizations share](https://cedarjs.com/docs/tenancy#rows-that-organizations-share)
in the docs.

## `defineScenario()` knows the types of your models

In TypeScript, `defineScenario()` doesn't need any type arguments, also when a
scenario has several models. Each record is checked against its own model, the
functions in a scenario know which records there are, and `typeof standard` has the
types for your tests:

```ts
export const standard = defineScenario({
  user: {
    kris: { data: { name: 'Kris' } },
  },
  post: {
    first: (scenario) => ({
      data: { title: 'First Post', authorId: scenario.user.kris.id },
    }),
  },
})

export type StandardScenario = typeof standard
```

The files that `yarn cedar generate` creates look like this too. See the
[testing docs](https://cedarjs.com/docs/testing#typing-scenarios).

### Upgrading

You can pass type arguments too, like `defineScenario<Prisma.UserCreateArgs>()`. All
records are then checked against that type. To use the inferred types, remove the type
arguments and use `typeof standard` instead of `ScenarioData`.

Scenarios without type arguments are checked against your Prisma models. If
`yarn cedar type-check` finds errors in them, correct the data. A value from a
variable can need `as const`, for example when the field is an enum.

## A Cell's types only have the fields it lists itself

When a Cell spreads the `FRAGMENT` of a child Cell, the generated types for the
parent leave out the fields that only the child lists. You can change what a child
Cell fetches without breaking its parents:

```tsx
export const QUERY = gql`
  query FindPost($id: Int!) {
    post(id: $id) {
      id
      author {
        id
        ...AuthorCellFragment
      }
    }
  }
`

export const Success = ({ post }: CellSuccessProps<FindPost>) => (
  <>
    {/* Type error: `email` is only listed in AuthorCellFragment */}
    <a href={`mailto:${post.author.email}`}>Write to the author</a>
    <AuthorCell user={post.author} />
  </>
)
```

This only affects types, and only for the `FRAGMENT` of a fragment Cell in another
file. Nothing changes at runtime. See the
[Cells docs](https://cedarjs.com/docs/cells#each-cell-lists-the-fields-it-reads).

### Upgrading

Run `yarn cedar generate types` and then `yarn cedar type-check`. Apps without
fragment Cells aren't affected. There are two kinds of errors to fix:

- **A parent reads a field that only its child lists.** Add the field to the parent's
  own `QUERY` or `FRAGMENT`. It's still only fetched once.
- **Mocks and test data.** Data that you write yourself has the children's fields too.
  Wrap its type in `WithFragments`:

  ```ts
  import type { WithFragments } from '@cedarjs/web'

  export const standard = (): WithFragments<FindPost> => ({
    post: { id: 1, author: { id: 2, email: 'kris@example.com' } },
  })
  ```

## `afterQuery` in Cells is deprecated

The `afterQuery` export still works, but it will be removed in a future major
release. A Cell that exports it logs a warning in the browser console in
development. The `--after-query` flag of `yarn cedar generate cell` is deprecated
too.

`afterQuery` transforms the data before `Success` and `Empty` get it, and both
of them can do that themselves. TypeScript then also knows the type of the
transformed data.

### Upgrading

Move the code in `afterQuery` to `Success`:

```jsx
// Before
export const afterQuery = ({ event }) => ({
  event: { ...event, startsAt: new Date(event.startsAt) },
})

export const Success = ({ event }) => (
  <p>Starts {event.startsAt.toLocaleDateString()}</p>
)

// After
export const Success = ({ event }) => {
  const startsAt = new Date(event.startsAt)

  return <p>Starts {startsAt.toLocaleDateString()}</p>
}
```

If `Empty` uses the transformed data too, put the code in a function that both
components call.

## Resolver arguments are not on OpenTelemetry spans by default

With `openTelemetryOptions: { resolvers: true }`, each resolver gets its own
span. The span has the name and type of the field, but not the arguments, since
they can contain personal data and credentials that would then be sent to your
tracing backend.

All the options in `openTelemetryOptions` are now optional, so you only list the
ones you want.

### Upgrading

To include the arguments, in the `graphql.resolver.args` attribute, add
`resolverArgs: true`:

```ts
openTelemetryOptions: {
  resolvers: true,
  resolverArgs: true,
},
```

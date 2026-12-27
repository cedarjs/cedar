---
sidebar_label: Clerk
---

# Clerk Authentication

:::warning[Did you set up Clerk a while ago?]

If you set up Clerk a while ago, you may be using a deprecated `authDecoder` that's subject to rate limiting.
This decoder will be removed in the next major.
There's a new decoder you can use right now!
See the [migration guide](https://github.com/redwoodjs/redwood/releases/tag/v5.3.2) for how to upgrade.

:::

To get started, run the setup command:

```text
yarn cedar setup auth clerk
```

This installs all the packages, writes all the files, and makes all the code modifications you need.
For a detailed explanation of all the api- and web-side changes that aren't exclusive to Clerk, see the top-level [Authentication](../authentication.md) doc.
But for now, let's focus on Clerk's side of things.

If you don't have a Clerk account yet, now's the time to make one: navigate to https://clerk.dev, sign up, and create an application.
The defaults are good enough to get us going, but feel free to configure things as you wish.
We'll get the application's API keys from its dashboard next.

:::note[we'll only focus on the development instance]

By default, Clerk applications have two instances, "Development" and "Production".
We'll only focus on the "Development" instance here, which is used for local development.
When you're ready to deploy, switch the instance the dashboard is displaying by clicking "Development" in the header at the top.
How you get your API keys to production depends on your deploy provider.

:::

After you create the application, you should be redirected to its dashboard where you should see the CedarJS logo.
Click on it and copy the two API keys it shows into your project's `.env` file:

```bash title=".env"
CLERK_PUBLISHABLE_KEY="..."
CLERK_SECRET_KEY="..."
```

The api side uses the secret key to fetch the public key that Clerk's session tokens are verified with.
To verify tokens without a request to Clerk, set `CLERK_JWT_KEY` to the PEM public key instead.
You'll find it under "Show JWT public key" on the "API keys" page in Clerk's dashboard:

```bash title=".env"
CLERK_JWT_KEY="-----BEGIN PUBLIC KEY-----
...
-----END PUBLIC KEY-----"
```

When both are set, `CLERK_JWT_KEY` is used.

Lastly, in your project's `cedar.toml` file, include `CLERK_PUBLISHABLE_KEY` in the list of env vars that should be available to the web side:

```toml title="cedar.toml"
[web]
  # ...
  includeEnvironmentVariables = [
    "CLERK_PUBLISHABLE_KEY",
  ]
```

That should be enough; now, things should just work.
Let's make sure: if this is a brand new project, generate a home page:

```bash
yarn cedar g page Home /
```

There we'll try to sign up by destructuring `signUp` from the `useAuth` hook (import that from `'src/auth'`). We'll also destructure and display `isAuthenticated` to see if it worked:

```tsx title="web/src/pages/HomePage/HomePage.tsx"
import { useAuth } from 'src/auth'

const HomePage = () => {
  const { isAuthenticated, signUp } = useAuth()

  return (
    <>
      {/* MetaTags, h1, paragraphs, etc. */}

      <p>{JSON.stringify({ isAuthenticated })}</p>
      <button onClick={() => signUp()}>Sign Up</button>
    </>
  )
}

export default HomePage
```

Clicking Sign Up should open a sign-up box and after you sign up, you should see `{"isAuthenticated":true}` on the page.

## Customizing the session token

There's not a lot to the default session token.
Besides the standard claims, the only thing it really has is the user's `id`.
Eventually, you'll want to customize it so that you can get back more information from Clerk.
You can do so by navigating to the "Sessions" section in the nav on the left, then clicking on "Edit" in the "Customize session token" box:

![clerk_customize_session_token](https://github.com/redwoodjs/redwood/assets/32992335/6d30c616-b4d2-4b44-971b-8addf3b79e5a)

As long as you're using the `clerkJwtDecoder`
all the properties you add will be available to the `getCurrentUser` function:

```ts title="api/src/lib/auth.ts"
export const getCurrentUser = async (
  decoded, // 👈 All the claims you add will be available on the `decoded` object
  // ...
) => {
  decoded.myClaim...

  // ...
}
```

The api side accepts Clerk's session tokens and tokens created from a [JWT template](https://clerk.com/docs/guides/sessions/jwt-templates).
Other tokens Clerk issues, like OAuth access tokens and OIDC ID tokens, are rejected.

## Avoiding feature duplication

Cedar's Clerk integration is based on [Clerk's React SDK](https://clerk.com/docs/reference/react/overview), `@clerk/react`.
This means that there's some duplication between the features in the SDK and the ones in `@cedarjs/auth-clerk-web`.
For example, the SDK has a `Show` component that only renders its children for users who are signed in, or who have a certain role—much like wrapping a route with Cedar's `PrivateSet` component.
We recommend you use Cedar's way of doing things as much as possible since it's much more likely to get along with the rest of the framework.

## Upgrading from `@clerk/clerk-react`

`@cedarjs/auth-clerk-web` works with `@clerk/react` v6, which is part of Clerk's Core 3 release.
Clerk has deprecated `@clerk/clerk-react`, and refuses sign-in with it for newly created Clerk applications.
If your project has `@clerk/clerk-react` in `web/package.json`, replace it:

```bash
yarn workspace web remove @clerk/clerk-react
yarn workspace web add @clerk/react@^6
```

Then change the import in `web/src/auth.tsx`, and everywhere else you import from `@clerk/clerk-react`:

```diff title="web/src/auth.tsx"
- import { ClerkProvider, useUser } from '@clerk/clerk-react'
+ import { ClerkProvider, useUser } from '@clerk/react'
```

The rest of the generated `web/src/auth.tsx` stays the same.
If you use more of Clerk's SDK in your app, Clerk's codemod handles the import changes and most of the other changes for you.
For example, it replaces `SignedIn`, `SignedOut` and `Protect` with `Show`:

```bash
yarn dlx @clerk/upgrade
```

See Clerk's [Core 3 upgrade guide](https://clerk.com/docs/guides/development/upgrading/upgrade-guides/core-3) for all the changes.

## Deep dive: the `ClerkStatusUpdater` component

With Clerk, there's a bit more going on in the `web/src/auth.tsx` file than other auth providers.
This is because Clerk is a bit unlike the other auth providers Cedar integrates with in that it puts an instance of its client SDK on the browser's `window` object.
That means Cedar has to wait for it to be ready.
With other providers, Cedar instantiates their client SDK in `web/src/auth.ts{x}`, then passes it to `createAuth`.
With Clerk, instead Cedar uses Clerk components and hooks, like `ClerkProvider` and `useUser`, to update Cedar's auth context with the client when it's ready.

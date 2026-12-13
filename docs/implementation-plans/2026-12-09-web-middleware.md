# Web Middleware (dynamic `<head>` for SPAs, ahead of SSR)

Started from a question by a user in the Cedar Discord (December 2026) and from
the same need in Tobbe's own recipe app: pages created **after** deploy (wedding
invitations in the Discord user's app, recipes saved by a bot in Tobbe's) need
per-page `<title>`/Open Graph tags when their links are shared, and the bots
that build link previews (WhatsApp, Facebook, Messenger, Discord) don't run
JavaScript. Prerendering can't help — the pages don't exist at build time — and
SSR is more than either app needs just to fill in a `<head>`.

This is a design note, not a finished plan: it records what was found in the
code and plans, what's been decided, and what's still open, so the discussion
(and the Discord user's PR) can be picked up again without redoing the research.

## The Discord user's setup and questions

He runs the web side as a plain SPA (`cedar build web --no-prerender`) and
replaced `cedar-web-server` with his own Fastify server
(`web/server/index.mjs`). It registers `redwoodFastifyWeb` unchanged and adds
GET routes for the guest pages that:

- fetch the page's share data from the API, with a 1.5 s timeout
- inject escaped `<title>` and `og:` tags into `200.html` before `</head>`
- fall back to the plain `200.html` on any error or timeout

His pain point: he has to mirror `webServer.js` (port/host resolution) by hand
on every upgrade. He offered a PR. His follow-up questions, after we steered him
towards middleware:

1. In `--ud` production the web side is static (nginx/CDN) — where would web
   middleware run? Bring back `virtual:cedar-web`?
2. Register middleware via `registerMiddleware()` in `entry.server.tsx`, or
   something new like `web/src/middleware.ts`?
3. Scope: compose with `composeCedarMiddleware` + tests + docs? Run in the Vite
   dev server too?

His use case needs `next()` to return the SPA shell, so the middleware can
transform it.

## Findings (Cedar 7.2, `main` at `aa433b5`)

- **No hook exists today.** `redwoodFastifyWeb` only takes
  `apiUrl`/`apiProxyTarget`/`apiHost`; its not-found handler just `sendFile`s
  `200.html`/`index.html`. `cedar setup server-file` is api-only (writes
  `api/src/server.ts`).
- **`cedar serve --ud` is local testing only.**
  `cedar-serve-ud-both-sides-plan.md`: `cedar serve api --ud` is production
  (srvx running `api/dist/ud/index.js` behind nginx); nginx serves `web/dist`
  directly. `cedar serve --ud` (srvx chain: static → api proxy → SPA fallback,
  in `packages/cli/src/commands/serve.ts`) is "local production-like testing".
  With `--ud`, `api/src/server.ts` is refused ("a Fastify concept").
- **`virtual:cedar-web` was removed as unreachable**, not as wrong. Phase 6
  Addendum in `universal-deploy-integration-plan-refined.md`: the `webFallback`
  option was never wired to anything. It includes a recipe for restoring it
  (`addEntry({ id: 'virtual:cedar-web', route: '/**', method: 'GET' })`, serving
  `web/dist/index.html`). `2026-08-03-deploy-simplification.md` names it as the
  missing piece for single-runtime (single-container) deploys.
- **Today's `registerMiddleware()` has no `next()`.**
  `packages/vite/src/middleware/register.ts`: middleware are
  `(req: MiddlewareRequest, res: MiddlewareResponse, options)`, run in sequence
  **before** rendering, can set headers/cookies or short-circuit, but never see
  the rendered output. Registered via `registerMiddleware()` exported from
  `entry.server.tsx`, which only exists with (experimental) streaming SSR. Route
  patterns via `[middleware, pattern]` tuples, grouped with `find-my-way`.
- **The new model exists, api-side only.** `packages/api/src/runtime.ts` has
  `CedarHandler`, `CedarMiddleware = (request, ctx, next) => Promise<Response>`,
  `CedarRequestContext` and `composeCedarMiddleware` (tested). The plan ("The
  Middleware Model" in `universal-deploy-integration-plan-refined.md`) maps the
  old model onto it and says SSR is to be rebuilt on it (Phase 7).
- **`@cedarjs/api/runtime` is internal.** Imported only by `api-server`
  (`lambdaLoader.ts`), `vite` (`apiDevMiddleware.ts`, the UD plugin) and
  `graphql-server` (`createGraphQLServer.ts`, `types.ts`) plus tests. Not in
  docs, templates, generators or codemods. **But** the UD plugin
  (`vite-plugin-cedar-universal-deploy.ts`, ~lines 389 and 415) writes
  `import { … } from '@cedarjs/api/runtime'` into the app's generated api entry
  (`buildCedarContext`, `requestToLegacyEvent`, `wrapLegacyHandler`), resolved
  from the app's api side at build time.
- **`CedarRequestContext.serverAuthState`** is typed with `AuthContextPayload`
  from `@cedarjs/api`'s auth code and only set for GraphQL requests.
- **`@cedarjs/utils`** only holds `cedarPluralize`, used by `cli` and
  `internal`. Not a good home for runtime types.
- **Dev:** with UD, `cedar dev` handles api requests inline via Vite middleware;
  web requests (assets, HMR, SPA fallback) go through Vite's normal path
  (`universal-deploy-phase-5-detailed-plan.md`).
- **Existing og-image middleware:** `cedar setup middleware ogImage` exists but
  requires experimental streaming SSR.

## Decisions so far

- **No `transformHtml` (or other Fastify-specific hook) in core.** SSR would
  make it obsolete, and the Fastify path is the one `--ud` moves away from.
- **Middleware with `next()`, using `CedarMiddleware`.** The Discord user's
  handler becomes: `const res = await next()` (the SPA shell), read the HTML,
  inject tags, return a new `Response` (drop `content-length`); on error return
  the untouched HTML. When SSR arrives, `next()` returns SSR output instead and
  the middleware can be deleted in favour of `<Metadata>`.
- **Restore `virtual:cedar-web`** as a `GET /**` UD entry whose innermost
  handler returns the SPA shell (`200.html`, else `index.html`), with the app's
  web middleware composed around it. Enable it automatically when the app has
  web middleware, so it's never dead code. Production: nginx/CDN still serves
  files (assets and prerendered pages win), other HTML routes go to the UD
  entry. `cedar serve --ud` should use the same entry, so local testing matches.
- **Registration: something new**, e.g. `web/src/middleware.ts`, exporting a
  list of `CedarMiddleware`s with the same `[middleware, '/route/pattern']`
  tuples as today (route params in `ctx.params`). The rebuilt SSR should use the
  same file, so there's one registration point; old `registerMiddleware()`
  middleware gets thin wrappers, as the UD plan describes.
- **New side-neutral package `@cedarjs/runtime`** with `CedarHandler`,
  `CedarMiddleware`, `composeCedarMiddleware` and the base `CedarRequestContext`
  (`params`/`query`/`cookies`). No dependencies on other `@cedarjs/*` packages;
  Fetch types only (so it can run on edge runtimes later).
- **No re-export from `@cedarjs/api/runtime`.** Update the handful of internal
  imports instead. Lambda-specific bits (`wrapLegacyHandler`,
  `requestToLegacyEvent`, `buildCedarContext`, `serverAuthState`) stay in
  `@cedarjs/api/runtime`, which keeps the UD plugin's generated code unchanged.
- **Suggested PR order:** (1) package move only — small, mechanical, easy to
  review; (2) `virtual:cedar-web` + `web/src/middleware.ts` + tests + docs; (3)
  Vite dev hook (run the middleware for HTML page requests, with Vite's
  transformed `index.html` as the innermost handler) if (2) gets big.

## How this fits Vercel/Netlify

SSR frameworks there (SvelteKit, Astro, Remix/React Router, Nuxt) deploy static
output to the CDN and server code as a catch-all function, with routing
"filesystem first, then the function" (Vercel's `handle: filesystem` step;
Netlify's static files shadow redirect rules by default). Edge middleware is a
separate, earlier layer — Netlify Edge Functions have the same
`await context.next()` pattern. `virtual:cedar-web` maps onto that catch-all
function via the UD adapters; prerendered pages stay on the CDN. Pure SPA apps
shouldn't get the function (a static rewrite to `index.html` is free), which is
another reason to enable the entry only when web middleware (or SSR) exists.

## Open questions

- File name and shape of the registration point (`web/src/middleware.ts`?).
- Auto-enable the fallback entry when middleware exists, or an explicit option?
- Verify the UD adapters for Vercel/Netlify place a `GET /**` entry **after**
  static files.
- Whether Vercel's middleware can rewrite the downstream body (not needed for
  the PR, matters for running web middleware at the edge later).
- Single-container hosts (Railway, Render): the same runtime must also serve
  static files — a separate step.
- Alignment with the Phase 7 SSR rebuild (same registration point, same
  `CedarMiddleware`).

## Related

- The Discord user's RFC:
  [cedarjs/cedar#3516](https://github.com/cedarjs/cedar/issues/3516) (Tobbe's
  review comment: issuecomment-7621065573).
- RFC: `<Metadata>` `siteUrl` + absolute `og:image`/`og:url` + defaults —
  [cedarjs/cedar#3514](https://github.com/cedarjs/cedar/issues/3514). Needed
  with middleware, prerender and SSR alike.
- Bug: `dataMigrate up` fails in a fresh CJS 7.2 app (`./logger.js`) —
  [cedarjs/cedar#3511](https://github.com/cedarjs/cedar/issues/3511).
- Gaps identified along the way (not filed): on-demand revalidation
  (`revalidatePath()`), render-on-first-request fallback for unrendered
  prerender routes, prerender without a full deploy.
- **Tobbe's recipe app** is a natural first user: nginx in front, API on
  `cedar serve api`; its link previews wait for this. It'd need its own small
  middleware for `/r/{slug}` and `/recipe/{slug}` (title, description, photo
  URL).

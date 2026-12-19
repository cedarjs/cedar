# npm trusted publishing

Automated publishing from this repo uses [npm trusted
publishing](https://docs.npmjs.com/trusted-publishers) (OIDC) in two
workflow files:

- `.github/workflows/release.yml` publishes release candidates and stable
  releases.
- `.github/workflows/canary.yml` publishes canary/next prereleases.

The jobs have `id-token: write`. GitHub issues a short-lived ID token, and
npm trades it for a credential scoped to the one package it was minted for.
Provenance attestations come for free. No npm token is involved.

Stable releases and canary/next prereleases publish under a staging dist-tag
first and then move the real dist-tag (`latest`, `patch`, `canary`, `next`)
to the new version, so installs that resolve the real tag never see a
half-published version while publishing runs. Release candidates publish
straight under `rc`. `npm dist-tag` authenticates with OIDC from npm 11.21.0 on
([npm/cli#10038](https://github.com/npm/cli/pull/10038)), when the package's
trusted publisher configuration has the `manageDistTags` permission.

## Trusted publisher configuration is per workflow file

A trusted publisher is identified by repo + workflow file name (+ optional
environment), and has its own permissions. Every published package needs a
configuration for both `release.yml` and `canary.yml`, each with the
`createPackage` (`npm publish`), `createStagedPackage` and `manageDistTags`
(`npm dist-tag`) permissions.
`.github/scripts/configure-trusted-publishers.mts` sets that up through the
registry's [trust API](https://api-docs.npmjs.com/#tag/Trust), since
`npm trust github` can't grant `manageDistTags`.

npm allows more than one trusted-publisher configuration per package, so a
workflow file rename doesn't need an atomic, all-package cutover: add the new
file's configuration for every package alongside the existing one, verify the
new file publishes successfully, then remove the old configuration.

## How a release is published

A release is two runs of the `release` job, so that the tagged commit is
exactly what ends up on npm:

1. The release tooling dispatches the job with `packages-only` against the
   head of the release branch (the version-bump commit). It publishes every
   package except `create-cedar-app`, under the staging dist-tag
   (`staging-latest`, or `staging-patch` for a patch to an older major), in
   dependency order, one level at a time, waiting for the registry to serve
   each level before starting the next.
2. The tooling generates the package-manager overlay lockfiles that ship
   inside `create-cedar-app`. They resolve against the packages that were just
   published, which is why they can't be produced earlier. The tooling commits
   them together with the templates, tags that commit `vX.Y.Z`, and pushes.
   The tag push runs the job again: every package from run 1 is already on
   npm and is skipped, the job checks that the lockfiles are in the tree,
   publishes `create-cedar-app` from the tagged commit, and then moves the
   release dist-tag.

The version-bump commit stays in history as the tag's parent. npm provenance
for the `@cedarjs` packages points at it, and provenance for
`create-cedar-app` points at the tag.

Both runs publish under a staging dist-tag (`staging-latest` or
`staging-patch`), and `latest` stays on the previous release while they
run. The tag run, once `create-cedar-app` is published, points the release
dist-tag at the new version for every package. That takes seconds, and
`.github/scripts/lib/dist-tags.mts` orders it so the usual ways in never see
a mix:

- `@cedarjs/core` is moved after every other `@cedarjs` package.
  `yarn cedar upgrade` resolves its target version from `@cedarjs/core` alone
  and pins every package to it, so upgrades only see the release once the
  packages they will pin are all tagged.
- `create-cedar-app` is moved last, so `yarn create cedar-app` keeps
  scaffolding the previous release until everything else is tagged.
- If a move fails, the packages already moved are pointed back at the
  previous version.

A release that stops after the packages-only run leaves `latest` untouched.

Re-running either run after a failure is safe: already published versions are
skipped.

## Rollout checklist

1. Configure npm trusted publishing for **every** published package (all
   non-private workspaces, including `create-cedar-app`). Run
   `.github/scripts/configure-trusted-publishers.mts` (requires 2FA enabled
   on the npm account, publish access to every package, and `npm login`):

   ```
   node .github/scripts/configure-trusted-publishers.mts --dry-run  # preview
   node .github/scripts/configure-trusted-publishers.mts             # apply
   ```

   It gives every package a `release.yml` and a `canary.yml` trusted
   publisher with `createPackage`, `createStagedPackage` and
   `manageDistTags`, leaving the environment blank (only the `release` job
   uses one), and removes configurations for other workflow files in this
   repo. `--package <name>` limits it to one package. Every request needs a
   2FA confirmation in the browser; the script prints the link.

   This comes first because every publish job uses OIDC only. A push before
   the trusted publishers exist fails to publish.

2. Merge the workflow and script changes.
3. Run the `release` job manually with `dry-run: true` (Actions → 🚢 Publish
   Release → Run workflow). The `tag` input accepts any ref for a dry run, so
   a release branch can be checked before it is tagged. Besides packing every
   package with `npm publish --dry-run`, the dry run asks the registry for a
   trusted publisher token for every package and fails on the first refusal.
   That separate check is needed because `npm publish --dry-run` carries on
   without a token when the exchange is refused, so on its own it can't tell
   a configured trusted publisher from a missing one. The job never receives
   `NPM_AUTH_TOKEN`, so it cannot silently fall back to it.
4. Release. The push of the `release/**` branch publishes the RC with OIDC.
   The release tooling then dispatches the `packages-only` run against the
   branch, commits the generated create-cedar-app lockfiles, and pushes the
   `vX.Y.Z` tag. The tag push publishes `create-cedar-app`.
5. Once a canary and a release have gone out with OIDC, delete the
   `NPM_AUTH_TOKEN` repository secret and revoke the token on npmjs.com.
   Then, per package on npmjs.com, "Require two-factor authentication and
   disallow bypass 2fa tokens" so the trusted publisher is the only way to
   publish from CI.
6. Configure the `npm-release` environment in the repo settings (required
   reviewers) if a human approval step is wanted before a stable release is
   published. GitHub creates the environment on the first run that references
   it.

## Things to remember

- Trusted publishing cannot create packages. A brand-new workspace needs a first
  manual publish (with a token) and its own trusted publisher config before it
  can be part of a release. `publish-release.mts` checks for this before
  publishing anything.
- The `release` job runs when a `vX.Y.Z` tag is pushed, from the workflow file
  at the tagged commit. A release from an older track (a v5 patch, say) needs
  `release.yml` and `.github/scripts/publish-release.mts` on that branch
  before tagging, with the list of expected create-cedar-app lockfiles
  adjusted to that tree's template layout. The tagged commit must already
  have versions bumped, the create-cedar-app templates updated and their
  lockfiles committed (the release tooling does this); the script verifies
  it and refuses otherwise.
- Only GitHub-hosted runners are supported.
- The release tooling identifies CI runs by workflow name, which is
  `🚢 Publish Release` for release candidates and stable releases.

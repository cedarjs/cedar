/**
 * Publishes a stable Cedar release (vX.Y.Z) to npm, from the release.yml
 * workflow. The commit being released is prepared by the release tooling
 * (https://github.com/cedarjs/release-tooling) and already has every
 * package's version bumped, in-monorepo dependencies pinned, and the
 * create-cedar-app templates pointing at the new version. So there's no
 * version math here. This script only verifies that the tree really is in
 * that state and then publishes it.
 *
 * A release is published in two runs, so that the tagged commit is exactly
 * what's on npm:
 *
 * 1. `--packages-only`, dispatched by the release tooling against the head
 *    of the release branch: publishes every package except create-cedar-app.
 *    The tooling then generates the create-cedar-app lockfiles (which
 *    resolve against the packages just published), commits them together
 *    with the templates, and tags that commit.
 * 2. The tag push: every package from run 1 is already on npm and is
 *    skipped, and create-cedar-app is published from the tagged commit,
 *    lockfiles included. The run refuses to publish create-cedar-app if the
 *    lockfiles are missing from the tree. Then it points the release
 *    dist-tag at the new version for every package.
 *
 * Packages are published under a staging dist-tag (`staging-latest`, or
 * `staging-patch` for a patch to an older major), never under the release
 * dist-tag itself. Publishing takes a while (the registry can take minutes
 * to serve each new version), and while it runs, `latest` stays on the
 * previous release for every package. Only the tag run, once everything is
 * published, moves `latest` (or `patch`), which takes seconds. See
 * lib/dist-tags.mts for how that move is ordered. A release that stops
 * after run 1 leaves `latest` untouched.
 *
 * Packages are still published in dependency order, one level at a time: a
 * package is only published after the registry serves every in-monorepo
 * package it depends on. The exact versions are installable at every point
 * of a run, which is what the lockfile generation between the two runs
 * relies on. `@cedarjs/core` and `create-cedar-app` go last.
 *
 * Every package is built, packed with `yarn pack` and checked before
 * anything is published, and uploaded with `npm publish <tarball>` (see
 * lib/pack.mts).
 *
 * Re-running after a failure is safe: already published versions are skipped.
 *
 * Usage: node .github/scripts/publish-release.mts [--packages-only] [--dry-run]
 * Environment variables: RELEASE_TAG, the `vX.Y.Z` tag being published.
 * With `--packages-only` or `--dry-run` it may instead be a branch or any
 * other ref: the version is then read from packages/core/package.json and
 * the "HEAD is the tagged commit" check is skipped. Authentication is npm
 * trusted publishing (OIDC) in CI, for both `npm publish` and `npm dist-tag`,
 * or NPM_AUTH_TOKEN as a fallback.
 * `--dry-run` builds, packs and checks every package, and runs
 * `npm publish --dry-run` on every tarball. With trusted publishing it also
 * checks, for every package, that the registry accepts this workflow as a
 * trusted publisher; `npm publish --dry-run` alone doesn't fail on that.
 */

import { exec as execCb, execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout } from 'node:timers/promises'
import util from 'node:util'

import { moveDistTag } from './lib/dist-tags.mts'
import {
  assertTrustedPublisherConfigured,
  createNpmAuth,
  hasNpmCredentials,
  isOidcAvailable,
} from './lib/npm-auth.mts'
import type { NpmAuth } from './lib/npm-auth.mts'
import { buildPackages, packPackages } from './lib/pack.mts'
import type { PackedPackage } from './lib/pack.mts'

// Every field that can point at another package in this monorepo. All of
// them have to be pinned to the release version.
const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
] as const

// The fields a consumer's install resolves. devDependencies aren't installed
// for a published package, so they don't constrain the publish order.
const PUBLISH_ORDER_DEPENDENCY_FIELDS = [
  'dependencies',
  'peerDependencies',
  'optionalDependencies',
] as const

interface PackageJson {
  name?: string
  version?: string
  private?: boolean
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  [key: string]: unknown
}

interface WorkspaceInfo {
  name: string
  location: string
}

interface PublishablePackage {
  name: string
  version: string
  location: string
}

const REPO_ROOT = process.cwd()
const CREATE_CEDAR_APP_DIR = path.join(REPO_ROOT, 'packages/create-cedar-app')
const CREATE_CEDAR_APP_NAME = 'create-cedar-app'
const CORE_NAME = '@cedarjs/core'
const CORE_PACKAGE_JSON = path.join(REPO_ROOT, 'packages/core/package.json')
const REGISTRY = 'https://registry.npmjs.org'

const exec = util.promisify(execCb)

const isDryRun = process.argv.includes('--dry-run')
const isPackagesOnly = process.argv.includes('--packages-only')

// A packages-only run exists to put the packages on npm so that the release
// tooling can generate the lockfiles against them. A dry run of it would
// publish nothing and still report success, so the combination is refused
// rather than letting a manual dispatch (where dry-run defaults to true)
// look like the packages went out.
if (isDryRun && isPackagesOnly) {
  console.error(
    '❌ --packages-only and --dry-run cannot be combined. A dry run covers ' +
      'every package already; a packages-only run has to publish for real.',
  )
  process.exit(1)
}

/**
 * The lockfiles that ship inside create-cedar-app, relative to its
 * directory. They're generated by the release tooling against the published
 * packages and committed before tagging, so a tag run expects all of them.
 */
const CREATE_CEDAR_APP_LOCKFILES = [
  'templates/overlays/yarn/yarn.lock',
  'templates/overlays/npm/package-lock.json',
  'templates/overlays/pnpm/pnpm-lock.yaml',
]

// How many `npm publish` calls to run at once within a dependency level.
// Each one uploads a tarball, so this is kept modest to avoid tripping npm's
// registry rate limits.
const PUBLISH_CONCURRENCY = 4

/**
 * How long to wait for the registry to serve every published version. With
 * trusted publishing, npm processes each new version (provenance) before it
 * serves it, and that alone can take more than five minutes
 */
const REGISTRY_PROPAGATION_TIMEOUT_MS = 20 * 60 * 1000

function log(message: string) {
  const prefix = isDryRun ? '[DRY-RUN]' : '•'
  console.log(`${prefix} ${message}`)
}

function execCommand(command: string, cwd: string = REPO_ROOT): string {
  log(`Executing: ${command}`)

  try {
    return execSync(command, {
      cwd,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'inherit'],
    }).trim()
  } catch (error) {
    console.error(`❌ Command failed: ${command}`)
    throw error
  }
}

function getExecErrorDetails(error: unknown): {
  message: string
  stderr: string
} {
  if (error instanceof Error) {
    const { stderr } = error as Error & { stderr?: string }
    return { message: error.message, stderr: stderr ?? '' }
  }

  return { message: String(error), stderr: '' }
}

async function execCommandAsync(
  command: string,
  {
    cwd = REPO_ROOT,
    env = process.env,
  }: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
) {
  log(`Executing: ${command}`)

  try {
    const { stdout } = await exec(command, { cwd, env, encoding: 'utf-8' })
    return stdout.trim()
  } catch (error) {
    const { message, stderr } = getExecErrorDetails(error)
    console.error(`❌ Command failed: ${command}`)
    console.error(stderr || message)
    throw error
  }
}

// Rate limiting, 409 conflicts, failed provenance signing, and other
// transient/network errors, as opposed to a definitive rejection like "cannot
// publish over previously published version", which retrying won't fix. A 409
// means another write to the same package is already in progress — e.g. this
// release overlapping a canary run — and it clears within seconds, so it's
// retried the same as the others. `TLOG_CREATE_ENTRY_ERROR` means npm couldn't
// record the provenance signature in the transparency log. That happens before
// the package is uploaded, and every `npm publish` signs anew, so another
// attempt creates its own entry. Status codes are anchored on npm's own error
// lines (`npm error code E429`, `npm error 503 Service Unavailable - PUT ...`,
// `npm error code E409`) rather than any bare 3-digit number, which would also
// match digits in file paths and timestamps.
const TRANSIENT_NPM_ERROR_PATTERN =
  /npm (?:error|ERR!) code (?:E(?:429|409|5\d\d)|TLOG_CREATE_ENTRY_ERROR)\b|npm (?:error|ERR!) (?:429|409|5\d\d) |ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_AGAIN|socket hang up/i

async function withRetry<T>(
  fn: () => Promise<T>,
  {
    retries = 5,
    baseDelayMs = 1500,
  }: { retries?: number; baseDelayMs?: number } = {},
): Promise<T> {
  let attempt = 0

  for (;;) {
    try {
      return await fn()
    } catch (error) {
      attempt++
      const { message, stderr } = getExecErrorDetails(error)
      const isTransient = TRANSIENT_NPM_ERROR_PATTERN.test(
        `${message}\n${stderr}`,
      )

      if (!isTransient || attempt > retries) {
        throw error
      }

      const delay =
        baseDelayMs * 2 ** (attempt - 1) + Math.floor(Math.random() * 500)
      log(
        `  Transient npm error, retrying in ${delay}ms (attempt ${attempt}/${retries})...`,
      )
      await setTimeout(delay)
    }
  }
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
) {
  let nextIndex = 0

  async function runNext(): Promise<void> {
    while (nextIndex < items.length) {
      const index = nextIndex++
      await worker(items[index])
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, () =>
      runNext(),
    ),
  )
}

function readPackageJson(pkgJsonPath: string): PackageJson {
  return JSON.parse(fs.readFileSync(pkgJsonPath, 'utf-8'))
}

function getWorkspaces(): WorkspaceInfo[] {
  return execCommand('yarn workspaces list --json')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as WorkspaceInfo)
    .filter((ws) => ws.location !== '.')
}

// ── Pre-flight checks ───────────────────────────────────────────────────────

interface Release {
  version: string
  /** The vX.Y.Z tag, or null for a dry run of an untagged ref */
  tag: string | null
}

/**
 * Normally RELEASE_TAG is the `vX.Y.Z` tag being published and the version
 * comes from it. A packages-only run or a dry run may be pointed at any ref
 * instead, in which case the version is whatever packages/core/package.json
 * says and `tag` is null.
 */
function getRelease(): Release {
  const releaseTag = process.env.RELEASE_TAG

  if (!releaseTag) {
    throw new Error('RELEASE_TAG is not set (expected something like v6.1.0)')
  }

  const match = /^v((0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*))$/.exec(releaseTag)

  if (match) {
    return { version: match[1], tag: releaseTag }
  }

  if (!isDryRun && !isPackagesOnly) {
    throw new Error(
      `RELEASE_TAG must be a stable version tag like v6.1.0, got: ${releaseTag}`,
    )
  }

  const { version } = readPackageJson(CORE_PACKAGE_JSON)

  if (!version) {
    throw new Error(`No version in ${CORE_PACKAGE_JSON}`)
  }

  log(
    `${releaseTag} is not a version tag. Treating it as ${version}, the ` +
      `version in ${path.relative(REPO_ROOT, CORE_PACKAGE_JSON)}`,
  )

  return { version, tag: null }
}

/**
 * The checkout must be exactly the tagged commit. Publishing anything else
 * under a release version would make provenance point at a commit that
 * doesn't match what's on npm.
 */
function assertHeadIsTag(tag: string) {
  const headSha = execCommand('git rev-parse HEAD')
  const tagSha = execCommand(`git rev-parse ${tag}^{commit}`)

  if (headSha !== tagSha) {
    throw new Error(
      `HEAD (${headSha}) is not the commit tagged ${tag} (${tagSha})`,
    )
  }

  log(`✅ HEAD is ${tag} (${headSha})`)
}

/**
 * The release tooling is responsible for putting the tree in a publishable
 * state before tagging. This double-checks its work before anything reaches
 * npm: every workspace is at `version`, every in-monorepo dependency points
 * at `version`, and the create-cedar-app templates pin `version`.
 */
function verifyVersions(workspaces: WorkspaceInfo[], version: string) {
  log(`Verifying every package and in-monorepo dependency is at ${version}`)

  const workspaceNames = new Set(workspaces.map((ws) => ws.name))
  const problems: string[] = []

  for (const workspace of workspaces) {
    const pkgJsonPath = path.join(REPO_ROOT, workspace.location, 'package.json')
    const pkgJson = readPackageJson(pkgJsonPath)

    if (pkgJson.version !== version) {
      problems.push(`${workspace.name} has version ${pkgJson.version}`)
    }

    for (const depField of DEPENDENCY_FIELDS) {
      const deps = pkgJson[depField]

      if (!deps) {
        continue
      }

      for (const [depName, depVersion] of Object.entries(deps)) {
        if (workspaceNames.has(depName) && depVersion !== version) {
          problems.push(
            `${workspace.name} ${depField}.${depName} is ${depVersion}`,
          )
        }
      }
    }
  }

  const templatePkgJsonFiles = fs.globSync(
    ['templates/**/package.json', 'database-overlays/**/package.json'],
    {
      cwd: CREATE_CEDAR_APP_DIR,
      exclude: (filePath) => filePath.includes('node_modules'),
    },
  )

  for (const relativePath of templatePkgJsonFiles) {
    const pkgJson = readPackageJson(
      path.join(CREATE_CEDAR_APP_DIR, relativePath),
    )

    for (const depField of ['dependencies', 'devDependencies'] as const) {
      const deps = pkgJson[depField]

      if (!deps) {
        continue
      }

      for (const [depName, depVersion] of Object.entries(deps)) {
        if (workspaceNames.has(depName) && depVersion !== version) {
          problems.push(
            `create-cedar-app/${relativePath} ${depField}.${depName} is ` +
              depVersion,
          )
        }
      }
    }
  }

  if (problems.length > 0) {
    throw new Error(
      `Expected everything to be at ${version}, but found:\n` +
        problems.map((problem) => `  - ${problem}`).join('\n'),
    )
  }

  log(`✅ Everything is at ${version}`)
}

function getPublishablePackages(
  workspaces: WorkspaceInfo[],
): PublishablePackage[] {
  const publishable: PublishablePackage[] = []

  for (const workspace of workspaces) {
    const pkgJsonPath = path.join(REPO_ROOT, workspace.location, 'package.json')
    const pkgJson = readPackageJson(pkgJsonPath)

    if (pkgJson.private) {
      log(`Skipping private package ${workspace.name}`)
      continue
    }

    const { name, version } = pkgJson

    if (!name || !version) {
      throw new Error(`Missing name or version in ${pkgJsonPath}`)
    }

    publishable.push({ name, version, location: workspace.location })
  }

  return publishable
}

// ── Publish order ───────────────────────────────────────────────────────────

/**
 * Groups the packages into levels so that every in-monorepo package a
 * package depends on sits in an earlier level. `@cedarjs/core` and
 * `create-cedar-app` are appended as levels of their own, in that order.
 * create-cedar-app has to come last because the packages-only run stops
 * before it. Nothing may depend on either of them, since that would put a
 * dependent before its dependency.
 */
function getPublishLevels(
  packages: PublishablePackage[],
): PublishablePackage[][] {
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg]))
  const lastPackages = [CORE_NAME, CREATE_CEDAR_APP_NAME].map((name) => {
    const pkg = byName.get(name)

    if (!pkg) {
      throw new Error(`Expected to find a ${name} workspace to publish`)
    }

    return pkg
  })
  const lastPackageNames = new Set(lastPackages.map((pkg) => pkg.name))

  // Package name -> names of the in-monorepo packages it still waits for
  const pendingDeps = new Map<string, Set<string>>()

  for (const pkg of packages) {
    if (lastPackageNames.has(pkg.name)) {
      continue
    }

    const pkgJson = readPackageJson(
      path.join(REPO_ROOT, pkg.location, 'package.json'),
    )
    const deps = new Set<string>()

    for (const depField of PUBLISH_ORDER_DEPENDENCY_FIELDS) {
      for (const depName of Object.keys(pkgJson[depField] ?? {})) {
        if (lastPackageNames.has(depName)) {
          throw new Error(
            `${pkg.name} depends on ${depName}, which has to be published ` +
              'after everything else',
          )
        }

        if (byName.has(depName) && depName !== pkg.name) {
          deps.add(depName)
        }
      }
    }

    pendingDeps.set(pkg.name, deps)
  }

  const levels: PublishablePackage[][] = []

  while (pendingDeps.size > 0) {
    const readyNames = [...pendingDeps]
      .filter(([, deps]) => deps.size === 0)
      .map(([name]) => name)
      .sort()

    if (readyNames.length === 0) {
      throw new Error(
        'Dependency cycle between these packages, so there is no order to ' +
          'publish them in: ' +
          [...pendingDeps.keys()].join(', '),
      )
    }

    levels.push(
      readyNames
        .map((name) => byName.get(name))
        .filter((pkg): pkg is PublishablePackage => Boolean(pkg)),
    )

    for (const name of readyNames) {
      pendingDeps.delete(name)
    }

    for (const deps of pendingDeps.values()) {
      for (const name of readyNames) {
        deps.delete(name)
      }
    }
  }

  return [...levels, ...lastPackages.map((pkg) => [pkg])]
}

// ── Registry reads ──────────────────────────────────────────────────────────

interface Packument {
  'dist-tags'?: Record<string, string>
  versions?: Record<string, unknown>
}

/**
 * Reads straight from the registry rather than through `npm view`, which
 * goes through npm's cache and can report a version as missing for a while
 * after it was published. A 404 means the package has never been published.
 */
async function fetchPackument(packageName: string): Promise<Packument | null> {
  const response = await fetch(
    `${REGISTRY}/${packageName.replace('/', '%2F')}`,
    {
      headers: {
        accept:
          'application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8',
      },
      signal: AbortSignal.timeout(30_000),
    },
  )

  if (response.status === 404) {
    return null
  }

  if (!response.ok) {
    throw new Error(
      `Fetching ${packageName} from the registry failed with HTTP ` +
        response.status,
    )
  }

  return (await response.json()) as Packument
}

async function isPublished(packageName: string, version: string) {
  const packument = await withRetry(() => fetchPackument(packageName))

  return Boolean(packument?.versions?.[version])
}

async function getDistTagVersion(
  packageName: string,
  distTag: string,
): Promise<string | null> {
  const packument = await withRetry(() => fetchPackument(packageName))

  return packument?.['dist-tags']?.[distTag] ?? null
}

/**
 * `latest` unless this is a patch to an older major line, in which case
 * `latest` has to stay on the newer major and the release goes out as
 * `patch` instead. Mirrors `getDistTagForRelease` in the release tooling.
 */
async function getDistTagForRelease(version: string): Promise<string> {
  const currentLatest = await getDistTagVersion(CORE_NAME, 'latest')

  if (!currentLatest) {
    return 'latest'
  }

  const majorOf = (v: string) => Number(v.split('.')[0])

  return majorOf(version) < majorOf(currentLatest) ? 'patch' : 'latest'
}

/**
 * Trusted publishing can't create packages. A workspace that has never been
 * published needs a first manual publish (with a token) before the release,
 * so fail before anything is published rather than halfway through.
 */
async function assertAllPackagesExistOnNpm(packages: PublishablePackage[]) {
  log('Checking that every package already exists on npm')

  const missing: string[] = []

  await runWithConcurrency(packages, 8, async (pkg) => {
    if ((await withRetry(() => fetchPackument(pkg.name))) === null) {
      missing.push(pkg.name)
    }
  })

  if (missing.length > 0) {
    throw new Error(
      'These packages have never been published, and trusted publishing ' +
        'cannot create new packages. Publish a first version manually, and ' +
        'configure a trusted publisher for it, before releasing:\n' +
        missing.map((name) => `  - ${name}`).join('\n'),
    )
  }

  log('✅ All packages exist on npm')
}

async function waitForPackagesOnNpm(packages: PublishablePackage[]) {
  log(`Waiting for ${packages.length} package(s) to be served by the registry`)

  const deadline = Date.now() + REGISTRY_PROPAGATION_TIMEOUT_MS
  let pending = [...packages]

  while (pending.length > 0) {
    const stillPending: PublishablePackage[] = []

    await runWithConcurrency(pending, 8, async (pkg) => {
      if (!(await isPublished(pkg.name, pkg.version))) {
        stillPending.push(pkg)
      }
    })

    pending = stillPending

    if (pending.length === 0) {
      break
    }

    if (Date.now() > deadline) {
      throw new Error(
        'Timed out waiting for the registry to serve:\n' +
          pending.map((pkg) => `  - ${pkg.name}@${pkg.version}`).join('\n'),
      )
    }

    log(`  ${pending.length} package(s) not visible yet, waiting...`)
    await setTimeout(5_000)
  }
}

// ── Registry writes ─────────────────────────────────────────────────────────

async function publishPackage(
  pkg: PackedPackage,
  distTag: string,
  auth: NpmAuth | null,
) {
  // A dry run still packs every package, even ones already on npm, so that
  // a dry run of an already-published tag exercises the real path.
  if (!isDryRun && (await isPublished(pkg.name, pkg.version))) {
    log(`  ${pkg.name}@${pkg.version} already published, skipping`)
    return
  }

  // `npm publish --dry-run` doesn't fail when the registry refuses the
  // workflow as a trusted publisher, so a dry run checks that separately.
  if (isDryRun && auth?.mode === 'oidc') {
    await withRetry(() => assertTrustedPublisherConfigured(pkg.name))
    log(`  ✅ ${pkg.name} accepts this workflow as a trusted publisher`)
  }

  // With trusted publishing npm adds provenance on its own. Asking for it
  // explicitly makes a token-based publish from CI do the same, and turns a
  // silent downgrade into a loud failure.
  const provenanceFlag = isOidcAvailable() ? ' --provenance' : ''
  const dryRunFlag = isDryRun ? ' --dry-run' : ''

  await withRetry(async () => {
    try {
      await execCommandAsync(
        `npm publish "${pkg.tarball}" --tag ${distTag} --access public` +
          `${provenanceFlag}${dryRunFlag}`,
        { env: auth ? await auth.forPublish(pkg.name) : process.env },
      )
    } catch (error) {
      // The registry can accept a publish and still fail the response on the
      // way back (a reset connection, say). A retry then hits "cannot publish
      // over previously published version", which no retry can fix. If the
      // version is on the registry, the publish went through.
      if (!isDryRun && (await isPublished(pkg.name, pkg.version))) {
        log(
          `  ${pkg.name}@${pkg.version} is on the registry despite the ` +
            'error above, so the publish went through',
        )
        return
      }

      throw error
    }
  })

  log(`  ✅ Published ${pkg.name}@${pkg.version} (${distTag})`)
}

/**
 * Publishes one dependency level at a time. The next level only starts once
 * the registry serves everything in the current one, so a dependent is never
 * installable before its dependencies. `firstLevelNumber` and `totalLevels`
 * only affect the log lines, so that the levels published before and after
 * the lockfile generation read as one sequence.
 */
async function publishLevels(
  levels: PublishablePackage[][],
  packed: Map<string, PackedPackage>,
  distTag: string,
  auth: NpmAuth | null,
  {
    firstLevelNumber,
    totalLevels,
  }: { firstLevelNumber: number; totalLevels: number },
) {
  for (const [index, level] of levels.entries()) {
    log(
      `Level ${firstLevelNumber + index}/${totalLevels}: ` +
        level.map((pkg) => pkg.name).join(', '),
    )

    await runWithConcurrency(level, PUBLISH_CONCURRENCY, (pkg) => {
      const packedPkg = packed.get(pkg.name)

      if (!packedPkg) {
        throw new Error(`${pkg.name} was not packed`)
      }

      return publishPackage(packedPkg, distTag, auth)
    })

    if (!isDryRun) {
      await waitForPackagesOnNpm(level)
    }
  }
}

/**
 * The lockfiles are generated by the release tooling once the packages they
 * resolve against are on npm, and committed before tagging. Publishing
 * create-cedar-app without them would ship a tarball that doesn't match the
 * tagged commit, which is the one thing the two-run release exists to
 * prevent, so this refuses rather than generating them here.
 */
function assertCreateCedarAppLockfilesPresent() {
  if (isDryRun) {
    log('Skipping the create-cedar-app lockfile check for a dry run')
    return
  }

  const missing = CREATE_CEDAR_APP_LOCKFILES.filter(
    (relativePath) =>
      !fs.existsSync(path.join(CREATE_CEDAR_APP_DIR, relativePath)),
  )

  if (missing.length > 0) {
    throw new Error(
      'These create-cedar-app lockfiles are missing from the tagged commit. ' +
        'The release tooling generates and commits them after the ' +
        'packages-only run, before tagging:\n' +
        missing.map((relativePath) => `  - ${relativePath}`).join('\n'),
    )
  }

  log('✅ The create-cedar-app lockfiles are in the tree')
}

// ── Main ────────────────────────────────────────────────────────────────────

async function main() {
  const { version, tag } = getRelease()
  const releaseName = tag ?? `v${version} (${process.env.RELEASE_TAG})`
  const mode = isPackagesOnly ? 'packages only' : 'create-cedar-app included'

  log(`Publishing release ${releaseName}, ${mode}`)

  if (tag) {
    assertHeadIsTag(tag)
  } else {
    log('Skipping the "HEAD is the tagged commit" check for an untagged ref')
  }

  const workspaces = getWorkspaces()
  verifyVersions(workspaces, version)

  const packages = getPublishablePackages(workspaces)
  const levels = getPublishLevels(packages)

  await assertAllPackagesExistOnNpm(packages)

  const distTag = await getDistTagForRelease(version)
  const stagingTag = `staging-${distTag}`
  log(`Release dist-tag: ${distTag} (published under ${stagingTag} first)`)

  // A dry run can be done without any credentials (e.g. locally): `npm
  // publish --dry-run` doesn't need them.
  const auth = isDryRun && !hasNpmCredentials() ? null : createNpmAuth()
  log(`npm auth mode: ${auth?.mode ?? 'none (dry-run without credentials)'}`)

  // create-cedar-app is the last level on its own. A packages-only run
  // stops before it; a tag run publishes it, and only with its lockfiles.
  const cedarLevels = levels.slice(0, -1)
  const createCedarAppLevel = levels.slice(-1)

  const tarballDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cedar-release-'))

  try {
    // Everything is built, packed and checked before the first publish, so
    // a broken tarball stops the release before any of it is on npm. A
    // packages-only run packs create-cedar-app too and doesn't publish it.
    buildPackages(REPO_ROOT)
    const packed = await packPackages(packages, {
      repoRoot: REPO_ROOT,
      outDir: tarballDir,
    })

    log(
      `Publishing ${packages.length} packages under '${stagingTag}' in ` +
        `${levels.length} dependency levels`,
    )

    await publishLevels(cedarLevels, packed, stagingTag, auth, {
      firstLevelNumber: 1,
      totalLevels: levels.length,
    })

    if (isPackagesOnly) {
      log(
        `Stopping before ${CREATE_CEDAR_APP_NAME}: it is published by the ` +
          'tag run, once its lockfiles are committed',
      )
    } else {
      assertCreateCedarAppLockfilesPresent()
      await publishLevels(createCedarAppLevel, packed, stagingTag, auth, {
        firstLevelNumber: levels.length,
        totalLevels: levels.length,
      })

      await moveDistTag({
        packages,
        distTag,
        auth,
        log,
        lastPackageNames: [CORE_NAME, CREATE_CEDAR_APP_NAME],
        dryRun: isDryRun,
      })
    }
  } finally {
    auth?.dispose()
    fs.rmSync(tarballDir, { recursive: true, force: true })
  }

  if (isDryRun) {
    log(`✅ Dry run of ${releaseName} finished, nothing was published`)
    return
  }

  if (isPackagesOnly) {
    log(
      `✅ Every package except ${CREATE_CEDAR_APP_NAME} is published under ` +
        `'${stagingTag}'. The tag run points '${distTag}' at them.`,
    )
    return
  }

  log(`🎉 Release ${releaseName} published under '${distTag}'`)
}

main().catch((error) => {
  console.error('❌ Release publishing failed:')
  console.error(error)
  process.exit(1)
})

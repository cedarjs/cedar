/**
 * Publishes canary (or "next") versions of all public Cedar packages to npm.
 *
 * Packages are first published in parallel under a staging dist-tag fixed
 * per branch (`staging-canary` on main, `staging-next` on next). Only once
 * every package has been published under that staging tag do we flip each
 * package's dist-tag over to the real "canary" or "next" tag (also in
 * parallel). This avoids a race where a consumer (e.g. `yarn cedar upgrade
 * -t canary`) resolves the "canary" tag to a version that isn't fully
 * published across all packages yet.
 *
 * The staging tag is fixed rather than unique to the version because
 * `NPM_AUTH_TOKEN` is a 2FA-bypass granular token, and npm doesn't let those
 * delete dist-tags — every `npm dist-tag rm` from CI fails with a 403. A
 * fixed tag is simply overwritten by the next run on that branch instead of
 * needing to be deleted. If a run is cancelled or fails after publishing but
 * before the flip, the staging tag is left pointing at a partially
 * published version until the next run on that branch moves it — harmless,
 * since consumers resolve `canary`/`next`, never the staging tag.
 *
 * Packages are built once the versions are bumped, packed with `yarn pack`
 * and checked before anything is published, and uploaded with
 * `npm publish <tarball>` (see lib/pack.mts).
 *
 * Used in the `prerelease` job of `.github/workflows/canary.yml`.
 *
 * Usage: node .github/scripts/publish-prerelease.mts
 * Environment variables required: GITHUB_REF_NAME and NPM_AUTH_TOKEN. The
 * dist-tag flip is what makes a token necessary: npm's trusted publishing
 * only covers `npm publish`, not `npm dist-tag` (see lib/npm-auth.mts).
 */

import { exec as execCb, execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import util from 'node:util'

import {
  assertNpmTokenValid,
  createNpmAuth,
  isOidcAvailable,
} from './lib/npm-auth.mts'
import type { NpmAuth } from './lib/npm-auth.mts'
import { buildPackages, packPackages } from './lib/pack.mts'
import type { PackedPackage } from './lib/pack.mts'

// Dependency fields whose in-monorepo entries get rewritten to the version
// being published
const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
] as const

interface PackageJson {
  name?: string
  version?: string
  private?: boolean
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  [key: string]: unknown
}

interface WorkspaceInfo {
  name: string
  location: string
}

const REPO_ROOT = process.cwd()

const exec = util.promisify(execCb)

// How many `npm publish` / `npm dist-tag` calls to run concurrently. Publishes
// upload a tarball so they're heavier; dist-tag flips are cheap metadata
// calls. Kept modest to avoid tripping npm's registry rate limits.
const PUBLISH_CONCURRENCY = 4
const DIST_TAG_CONCURRENCY = 8

function log(message: string) {
  console.log(`• ${message}`)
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
    // Node's promisified child_process.exec attaches stdout/stderr to the
    // rejected error object; they aren't part of the Error type, so we read
    // them defensively through a narrow local shape.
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
  try {
    const { stdout } = await exec(command, { cwd, env, encoding: 'utf-8' })
    return stdout.trim()
  } catch (error) {
    const { message, stderr } = getExecErrorDetails(error)
    console.error(`❌ Command failed: ${command}`)
    if (stderr) {
      console.error(stderr)
    } else {
      console.error(message)
    }
    throw error
  }
}

// Matches rate-limiting, 409 conflicts, and other transient/network errors
// from npm — as opposed to a definitive rejection like "404 not found" or
// "cannot publish over previously published version", which retrying won't
// fix. A 409 means another write to the same package is already in
// progress — e.g. the main and next canary runs publishing/flipping the same
// packages at the same time, or a release overlapping a canary run — and it
// clears within seconds, so it's retried the same as the others.
//
// Status codes are only matched on npm's own error lines (`npm error code
// E409`, `npm error 503 Service Unavailable - PUT ...`), never as a bare
// number: the error message starts with the failed command, and a canary
// version like `7.0.1-next.409` in `npm view <pkg>@<version>` would otherwise
// turn that version's "not published yet" 404 into a retried, and then
// thrown, "transient" error.
const TRANSIENT_NPM_ERROR_PATTERN =
  /npm (?:error|ERR!) code E(?:429|409|5\d\d)\b|npm (?:error|ERR!) (?:429|409|5\d\d) |too many requests|ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_AGAIN/i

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
      // Includes the first line of npm's own error output (e.g. "npm error
      // 409 Conflict - PUT .../dist-tags/next") so a 409 retry — caused by
      // another write to the same package, such as an overlapping canary
      // run — is visible in the logs, not just "Transient npm error".
      const errorSummary = `${stderr}\n${message}`
        .split('\n')
        .find((line) => line.trim())
        ?.trim()
      log(
        `  Transient npm error${errorSummary ? ` (${errorSummary})` : ''}, ` +
          `retrying in ${delay}ms (attempt ${attempt}/${retries})...`,
      )
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }
}

// Runs `worker` over `items` with at most `concurrency` in flight at once.
async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
) {
  let nextIndex = 0

  async function runNext(): Promise<void> {
    let currentIndex = nextIndex
    nextIndex++

    while (currentIndex < items.length) {
      await worker(items[currentIndex], currentIndex)
      currentIndex = nextIndex
      nextIndex++
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, () =>
      runNext(),
    ),
  )
}

function getWorkspaces(): WorkspaceInfo[] {
  return execCommand('yarn workspaces list --json')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as WorkspaceInfo)
    .filter((ws) => ws.location !== '.')
}

function readPackageJson(pkgJsonPath: string): PackageJson {
  return JSON.parse(fs.readFileSync(pkgJsonPath, 'utf-8'))
}

function writePackageJson(pkgJsonPath: string, pkgJson: PackageJson) {
  fs.writeFileSync(pkgJsonPath, JSON.stringify(pkgJson, null, 2) + '\n')
}

// vX.Y.Z tags only, sorted ascending so the last entry is the newest
function getLatestVersionTag(): string | null {
  const tags = execCommand("git tag -l 'v*'")
    .split('\n')
    .map((tag) => tag.trim())
    .filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag))

  tags.sort((a, b) => {
    const partsA = a.slice(1).split('.').map(Number)
    const partsB = b.slice(1).split('.').map(Number)

    for (let i = 0; i < 3; i++) {
      if (partsA[i] !== partsB[i]) {
        return partsA[i] - partsB[i]
      }
    }

    return 0
  })

  return tags.at(-1) ?? null
}

function updatePackageVersions(workspaces: WorkspaceInfo[], version: string) {
  log(`Updating package versions to ${version}`)

  for (const workspace of workspaces) {
    const pkgJsonPath = path.join(REPO_ROOT, workspace.location, 'package.json')

    if (!fs.existsSync(pkgJsonPath)) {
      throw new Error(`No package.json at ${workspace.location}/package.json`)
    }

    const pkgJson = readPackageJson(pkgJsonPath)
    pkgJson.version = version
    writePackageJson(pkgJsonPath, pkgJson)

    log(`  Updated ${workspace.location}/package.json`)
  }
}

/**
 * Rewrites every dependency that points at another package in this monorepo to
 * `version`.
 *
 * Membership is decided by package *name*, not by the `workspace:*` spec or the
 * `@cedarjs/` prefix, so already-pinned deps and unscoped packages (e.g.
 * `storybook-framework-cedarjs`) get bumped too.
 */
function updateWorkspaceDependencies(
  workspaces: WorkspaceInfo[],
  version: string,
) {
  log(`Updating in-monorepo dependencies to ${version}`)

  const workspaceNames = new Set(workspaces.map((ws) => ws.name))

  for (const workspace of workspaces) {
    const pkgJsonPath = path.join(REPO_ROOT, workspace.location, 'package.json')
    const pkgJson = readPackageJson(pkgJsonPath)

    for (const depField of DEPENDENCY_FIELDS) {
      const deps = pkgJson[depField]

      if (!deps) {
        continue
      }

      for (const depName of Object.keys(deps)) {
        if (workspaceNames.has(depName)) {
          deps[depName] = version
        }
      }
    }

    writePackageJson(pkgJsonPath, pkgJson)
    log(`  Updated ${workspace.location}/package.json workspace deps`)
  }
}

/**
 * Points the `@cedarjs/*` deps in the create-cedar-app templates at the
 * prerelease version.
 *
 * Unlike RC publishes, this intentionally does not generate lockfiles for the
 * package-manager overlays. Generating them takes a while, and getting a
 * canary published quickly matters more than a faster first install for the
 * few canaries that are actually installed — that resolution cost is paid on
 * install instead.
 */
function updateCreateCedarAppTemplates(version: string) {
  log(`Updating create-cedar-app templates to ${version}`)

  const createCedarAppDir = path.join(REPO_ROOT, 'packages/create-cedar-app')

  const pkgJsonFiles = fs.globSync(
    ['templates/**/package.json', 'database-overlays/**/package.json'],
    {
      cwd: createCedarAppDir,
      exclude: (filePath) => filePath.includes('node_modules'),
    },
  )

  for (const relativePath of pkgJsonFiles) {
    const pkgJsonPath = path.join(createCedarAppDir, relativePath)
    const pkgJson = readPackageJson(pkgJsonPath)

    for (const depField of ['dependencies', 'devDependencies'] as const) {
      const deps = pkgJson[depField]

      if (!deps) {
        continue
      }

      for (const depName of Object.keys(deps)) {
        if (depName.startsWith('@cedarjs/')) {
          deps[depName] = version
        }
      }
    }

    writePackageJson(pkgJsonPath, pkgJson)
    log(`  Updated ${path.basename(path.dirname(pkgJsonPath))}/package.json`)
  }
}

interface PublishablePackage {
  name: string
  version: string
  location: string
}

function getPublishablePackages(
  workspaces: WorkspaceInfo[],
): PublishablePackage[] {
  const publishable: PublishablePackage[] = []

  for (const workspace of workspaces) {
    const pkgJsonPath = path.join(REPO_ROOT, workspace.location, 'package.json')
    const pkgJson = readPackageJson(pkgJsonPath)

    if (pkgJson.private) {
      log(`Skipping private package at ${workspace.location}`)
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

async function isPackagePublished(
  packageName: string,
  version: string,
): Promise<boolean> {
  try {
    await withRetry(() => exec(`npm view ${packageName}@${version} version`))
    return true
  } catch (error) {
    const { message, stderr } = getExecErrorDetails(error)

    // A transient error (rate limit, timeout, 5xx) here doesn't mean the
    // version is unpublished — treating it as "not published" would trigger
    // a duplicate `npm publish` that fails with a confusing error instead of
    // the real, transient one.
    if (TRANSIENT_NPM_ERROR_PATTERN.test(`${message}\n${stderr}`)) {
      throw error
    }

    return false
  }
}

// Publishes every public package under a staging tag fixed per branch, in
// parallel (bounded by PUBLISH_CONCURRENCY). Nothing else in the registry
// references this tag, so partially-completed runs are invisible to
// consumers watching the real "canary"/"next" tag.
async function publishPackagesToStagingTag(
  packages: PackedPackage[],
  stagingTag: string,
  auth: NpmAuth,
): Promise<void> {
  log(`Publishing ${packages.length} packages under staging tag ${stagingTag}`)

  // With trusted publishing npm adds provenance on its own. Asking for it
  // explicitly makes a token-based publish from CI do the same, and turns a
  // silent downgrade into a loud failure.
  const provenanceFlag = isOidcAvailable() ? ' --provenance' : ''

  await runWithConcurrency(packages, PUBLISH_CONCURRENCY, async (pkg) => {
    const { name, version, tarball } = pkg

    if (await isPackagePublished(name, version)) {
      log(`  ${name}@${version} already published, skipping`)
      return
    }

    await withRetry(async () =>
      execCommandAsync(
        `npm publish "${tarball}" --tag ${stagingTag} --access public` +
          provenanceFlag,
        { env: await auth.forPublish(name) },
      ),
    )
    log(`  ✅ Published ${name}@${version} (staging tag: ${stagingTag})`)
  })
}

// Best-effort lookup of what a tag currently points to for a package, used to
// roll back a partially-completed flip. Returns null if the package/tag has
// no prior version (e.g. a brand new package), or if the lookup itself fails.
async function getCurrentTagVersion(
  packageName: string,
  tagName: string,
): Promise<string | null> {
  try {
    const { stdout } = await exec(
      `npm view ${packageName} dist-tags.${tagName}`,
    )
    return stdout.trim() || null
  } catch {
    return null
  }
}

// Flips every package's dist-tag from the staging tag over to the real tag,
// in parallel (bounded by DIST_TAG_CONCURRENCY). This is the point at which
// the new version becomes visible to anything resolving the "canary"/"next"
// tag, and it only happens once every package above has published
// successfully.
//
// npm has no cross-package transaction, so this can't be made fully atomic:
// if one package's flip fails after retries (or the job is cancelled
// mid-flight), some packages will already point at the new version. To avoid
// leaving that new/old mix in place, a failure here rolls the
// already-flipped packages back to whatever version the tag pointed to
// before this run — converging back to a single consistent (if outdated)
// state rather than a partial one.
async function flipToFinalTag(
  packages: PublishablePackage[],
  finalTag: string,
  auth: NpmAuth,
): Promise<void> {
  log(`Flipping ${packages.length} packages to tag ${finalTag}`)

  const previousVersions = new Map<string, string | null>()
  const flipped: PublishablePackage[] = []

  try {
    await runWithConcurrency(packages, DIST_TAG_CONCURRENCY, async (pkg) => {
      const { name, version } = pkg

      previousVersions.set(name, await getCurrentTagVersion(name, finalTag))

      await withRetry(async () =>
        execCommandAsync(`npm dist-tag add ${name}@${version} ${finalTag}`, {
          env: await auth.forDistTag(name),
        }),
      )
      flipped.push(pkg)
      log(`  🏷 ${name}@${version} -> ${finalTag}`)
    })
  } catch (error) {
    console.error(
      `❌ Flipping to ${finalTag} failed after ${flipped.length}/` +
        `${packages.length} packages succeeded. Rolling back the ones that ` +
        `already flipped so the registry doesn't end up in a mixed-version ` +
        `state.`,
    )
    await rollBackFlips(flipped, finalTag, previousVersions, auth)
    throw error
  }
}

async function rollBackFlips(
  flipped: PublishablePackage[],
  finalTag: string,
  previousVersions: Map<string, string | null>,
  auth: NpmAuth,
): Promise<void> {
  await runWithConcurrency(flipped, DIST_TAG_CONCURRENCY, async (pkg) => {
    const previousVersion = previousVersions.get(pkg.name)

    if (!previousVersion) {
      console.error(
        `  ⚠️ No previous version recorded for ${pkg.name} — leaving it on ` +
          `${finalTag} = ${pkg.version}. Manual check required.`,
      )
      return
    }

    try {
      await withRetry(async () =>
        execCommandAsync(
          `npm dist-tag add ${pkg.name}@${previousVersion} ${finalTag}`,
          { env: await auth.forDistTag(pkg.name) },
        ),
      )
      log(`  ↩️ Rolled back ${pkg.name} to ${previousVersion}`)
    } catch {
      console.error(
        `  ⚠️ Failed to roll back ${pkg.name} — it is still pointing at ` +
          `${finalTag} = ${pkg.version}. Manual intervention required.`,
      )
    }
  })
}

async function main() {
  // Fails early if there is no token, or the registry rejects it, before any
  // of the version bumping and building below. The dist-tag flip needs a
  // token; trusted publishing can't do it.
  const auth = createNpmAuth({ requireMode: 'token' })
  const npmUser = await assertNpmTokenValid()
  log(`NPM_AUTH_TOKEN is valid (npm user: ${npmUser ?? 'unknown'})`)

  const githubRefName = process.env.GITHUB_REF_NAME || ''
  const tag = githubRefName === 'next' ? 'next' : 'canary'
  log(`Publishing ${tag} from ${githubRefName} (npm auth mode: ${auth.mode})`)

  // ── Calculate version ────────────────────────────────────────────────────

  const latestTag = getLatestVersionTag()

  if (!latestTag) {
    throw new Error('No version tags (vX.Y.Z) found in the repository')
  }

  log(`Latest tag: ${latestTag}`)

  const currentVersion = latestTag.slice(1)
  log(`Current version: ${currentVersion}`)

  const commitCount = execCommand(`git rev-list --count ${latestTag}..HEAD`)
  log(`Commits since tag: ${commitCount}`)

  const [major, minor, patch] = currentVersion.split('.').map(Number)

  const baseVersion =
    githubRefName === 'main'
      ? `${major + 1}.0.0`
      : `${major}.${minor}.${patch + 1}`

  const canaryVersion = `${baseVersion}-${tag}.${commitCount}`
  log(`Canary version: ${canaryVersion}`)

  // ── Update all packages to canary version ────────────────────────────────

  const workspaces = getWorkspaces()

  updatePackageVersions(workspaces, canaryVersion)
  updateWorkspaceDependencies(workspaces, canaryVersion)
  updateCreateCedarAppTemplates(canaryVersion)

  // ── Commit the changes ───────────────────────────────────────────────────

  execCommand('git config user.name "GitHub Actions"')
  execCommand('git config user.email "<>"')
  execCommand(
    `git commit -am "Update packages and templates to canary version ${canaryVersion}"`,
  )

  // ── Publish all packages under a staging tag, then flip to the real tag ──

  const packages = getPublishablePackages(workspaces)
  const stagingTag = `staging-${tag}`
  const tarballDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cedar-canary-'))

  try {
    // ── Build, pack and check every package before publishing any ─────────

    buildPackages(REPO_ROOT)
    const packed = await packPackages(packages, {
      repoRoot: REPO_ROOT,
      outDir: tarballDir,
    })

    await publishPackagesToStagingTag([...packed.values()], stagingTag, auth)
    await flipToFinalTag(packages, tag, auth)
  } finally {
    auth.dispose()
    fs.rmSync(tarballDir, { recursive: true, force: true })
  }

  log('✅ Canary publishing completed successfully!')
}

main().catch((error) => {
  console.error('❌ Canary publishing failed:')
  console.error(error)
  process.exit(1)
})

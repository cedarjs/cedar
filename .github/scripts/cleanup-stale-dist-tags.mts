/**
 * Removes the per-version staging dist-tags (`staging-6.0.0-canary.2726`,
 * `staging-7.1.1-next.12`, ...) that earlier prerelease publishing left on
 * every published package. The publish scripts now use one fixed staging tag
 * per dist-tag, so no new ones are created.
 *
 * Only tags matching STALE_TAG_PATTERN are removed. `latest`, `canary`,
 * `next`, `rc`, `patch` and the fixed `staging-*` tags always stay.
 *
 * Runs in the `cleanup-dist-tags` job of canary.yml, started by hand. It
 * authenticates with npm trusted publishing: for each package it exchanges
 * the job's GitHub ID token for a short-lived npm token, which the
 * `manageDistTags` permission allows to remove dist-tags. npm refuses this
 * to granular tokens that bypass 2FA, and an interactive login needs a 2FA
 * confirmation for every single removal.
 *
 * It reads the current tags every time, so a run that stops can simply be
 * started again.
 *
 * Environment:
 *   DRY_RUN   'true' to only list what would be removed
 *   PACKAGES  space-separated package names to limit the run to (optional)
 *   LIMIT     stop after this many removals (optional)
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout } from 'node:timers/promises'

import { exchangeOidcToken } from './lib/npm-auth.mts'

const REGISTRY = 'https://registry.npmjs.org'
const STALE_TAG_PATTERN = /^staging-\d+\.\d+\.\d+-(?:canary|next)\.\d+$/
const CONCURRENCY = 8

const isDryRun = process.env.DRY_RUN !== 'false'
const onlyPackages = (process.env.PACKAGES ?? '').split(/\s+/).filter(Boolean)
const limit = process.env.LIMIT ? Number(process.env.LIMIT) : Infinity

if (!(limit > 0)) {
  throw new Error(`LIMIT must be a positive number, got '${process.env.LIMIT}'`)
}

class FatalRegistryError extends Error {}

function getPublishablePackageNames(): string[] {
  const names: string[] = []
  const output = execFileSync('yarn', ['workspaces', 'list', '--json'], {
    encoding: 'utf-8',
  })

  for (const line of output.split('\n')) {
    if (!line.trim()) {
      continue
    }

    const { location }: { location: string } = JSON.parse(line)

    if (location === '.') {
      continue
    }

    const pkg: { name?: string; private?: boolean } = JSON.parse(
      fs.readFileSync(path.join(location, 'package.json'), 'utf-8'),
    )

    if (!pkg.private && pkg.name) {
      names.push(pkg.name)
    }
  }

  return names
}

function encodePackage(name: string) {
  return name.replace('/', '%2F')
}

async function getStaleTags(packageName: string): Promise<string[]> {
  const response = await fetch(
    `${REGISTRY}/-/package/${encodePackage(packageName)}/dist-tags`,
    { signal: AbortSignal.timeout(30_000) },
  )

  if (!response.ok) {
    throw new Error(
      `Reading the dist-tags of ${packageName} failed with HTTP ` +
        response.status,
    )
  }

  const tags: Record<string, unknown> = await response.json()

  return Object.keys(tags)
    .filter((tag) => STALE_TAG_PATTERN.test(tag))
    .sort()
}

/**
 * Removes one dist-tag with `token`. Returns false if it was already gone.
 * Waits out rate limiting and server errors.
 */
async function removeDistTag(packageName: string, tag: string, token: string) {
  const url =
    `${REGISTRY}/-/package/${encodePackage(packageName)}/dist-tags/` +
    encodeURIComponent(tag)

  for (let attempt = 1; attempt <= 6; attempt++) {
    let response: Response

    try {
      response = await fetch(url, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(30_000),
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.log(`  ⚠️ ${tag}: ${message}, retrying`)
      await setTimeout(2000 * attempt)
      continue
    }

    if (response.ok) {
      return true
    }

    if (response.status === 404) {
      return false
    }

    // 409: another write to the same package is in progress
    if (
      response.status === 409 ||
      response.status === 429 ||
      response.status >= 500
    ) {
      const retryAfter = Number(response.headers.get('retry-after'))
      const delay = (retryAfter || 5 * 2 ** (attempt - 1)) * 1000
      console.log(
        `  ⏳ ${tag}: HTTP ${response.status}, waiting ` +
          `${Math.round(delay / 1000)}s`,
      )
      await setTimeout(delay)
      continue
    }

    const text = await response.text().catch(() => '')

    // Anything else, typically a 401 or 403, fails every following removal
    // the same way
    throw new FatalRegistryError(
      `DELETE ${url} failed with HTTP ${response.status}: ` +
        text.slice(0, 300),
    )
  }

  throw new FatalRegistryError(`DELETE ${url} still failing after 6 tries`)
}

/**
 * Removes `tags` from `packageName`, CONCURRENCY at a time. Stops starting
 * new removals after the first failure, and returns it once the running
 * ones are done.
 */
async function removeTags(packageName: string, tags: string[], token: string) {
  const queue = [...tags]
  let removed = 0
  let alreadyGone = 0
  // An object, so TypeScript sees the workers' assignment
  const state: { failure: Error | null } = { failure: null }

  async function worker() {
    while (!state.failure && queue.length > 0) {
      const tag = queue.shift()

      if (!tag) {
        return
      }

      try {
        if (await removeDistTag(packageName, tag, token)) {
          removed++
        } else {
          alreadyGone++
        }
      } catch (error) {
        state.failure ??=
          error instanceof Error ? error : new Error(String(error))
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()))

  return { removed, alreadyGone, failure: state.failure }
}

async function main() {
  const allPackages = getPublishablePackageNames()
  const unknown = onlyPackages.filter((name) => !allPackages.includes(name))

  if (unknown.length > 0) {
    throw new Error(`Not a published Cedar package: ${unknown.join(', ')}`)
  }

  const packages = onlyPackages.length > 0 ? onlyPackages : allPackages
  let budget = limit
  let removed = 0
  let alreadyGone = 0
  let found = 0

  console.log(
    `${isDryRun ? '[DRY-RUN] ' : ''}Removing stale staging dist-tags from ` +
      `${packages.length} package(s)` +
      (Number.isFinite(limit) ? `, at most ${limit}` : ''),
  )

  for (const packageName of packages) {
    const tags = await getStaleTags(packageName)
    found += tags.length

    if (tags.length === 0) {
      console.log(`${packageName}: nothing to remove`)
      continue
    }

    if (budget <= 0) {
      break
    }

    const batch = tags.slice(0, budget)
    budget -= batch.length

    if (isDryRun) {
      console.log(
        `${packageName}: would remove ${batch.length} of ${tags.length} ` +
          `(${batch[0]} ... ${batch.at(-1)})`,
      )
      continue
    }

    const token = await exchangeOidcToken(packageName)
    const startedAt = Date.now()
    const result = await removeTags(packageName, batch, token)
    const packageRemoved = result.removed
    removed += result.removed
    alreadyGone += result.alreadyGone

    const seconds = ((Date.now() - startedAt) / 1000).toFixed(1)
    console.log(
      `${packageName}: removed ${packageRemoved} of ${tags.length} in ` +
        `${seconds}s`,
    )

    if (result.failure) {
      throw result.failure
    }
  }

  console.log(
    isDryRun
      ? `[DRY-RUN] ${found} stale tag(s) found in the packages read, nothing removed`
      : `✅ Removed ${removed} tag(s), ${alreadyGone} were already gone`,
  )
}

main().catch((error) => {
  console.error(
    `❌ ${error instanceof Error ? error.message : String(error)}. ` +
      'Running the job again continues where this run stopped.',
  )
  process.exitCode = 1
})

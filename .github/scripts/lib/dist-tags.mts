/**
 * Moves a dist-tag (`latest`, `patch`, `canary`, `next`) to a new version for
 * a set of packages that are already published under a staging tag.
 *
 * The publish scripts publish every package under a fixed staging tag first,
 * and only then point the real tag at the new versions, so that installs
 * resolving the real tag don't see a half-published version for as long as
 * the publishing takes. Moving the tags is quick, but npm has no
 * cross-package transaction, so it still isn't atomic. These rules keep the
 * short window safe for the ways Cedar resolves a version:
 *
 * - `lastPackageNames` are moved after every other package, one at a time
 *   and in the given order. `yarn cedar upgrade` reads the target version
 *   from `@cedarjs/core` alone, and `yarn create cedar-app` runs
 *   `create-cedar-app`, so moving those two last means neither sees the new
 *   version before the packages it pins.
 * - A package whose tag already points at the new version is skipped, so a
 *   re-run after a failure picks up where the failed run stopped.
 * - If a move fails, the packages this run already moved are pointed back
 *   at the version the tag had before, so the tag doesn't stay split between
 *   two versions.
 */
import { execFile } from 'node:child_process'
import { setTimeout } from 'node:timers/promises'
import util from 'node:util'

import type { NpmAuth } from './npm-auth.mts'

const execFileAsync = util.promisify(execFile)

const REGISTRY = 'https://registry.npmjs.org'

// Rate limiting, 409 conflicts and network errors, as opposed to a
// definitive rejection that a retry won't fix. Matched on npm's own error
// lines and on getDistTagVersion()'s HTTP status, never on a bare number that
// could be part of a version.
const TRANSIENT_NPM_ERROR_PATTERN =
  /npm (?:error|ERR!) code E(?:429|409|5\d\d)\b|npm (?:error|ERR!) (?:429|409|5\d\d) |with HTTP (?:429|5\d\d)\b|too many requests|ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_AGAIN|socket hang up|fetch failed|due to timeout/i

export interface TaggedPackage {
  name: string
  version: string
}

export interface MoveDistTagOptions {
  packages: TaggedPackage[]
  distTag: string
  /** Only null for a dry run, which doesn't need credentials */
  auth: NpmAuth | null
  log: (message: string) => void
  /** Moved after all other packages, one at a time, in this order */
  lastPackageNames: string[]
  /** Logs what would be moved and changes nothing */
  dryRun?: boolean
  concurrency?: number
}

function getErrorText(error: unknown) {
  if (error instanceof Error) {
    // promisified execFile attaches the child's stderr to the error, which
    // the Error type doesn't declare
    const { stderr } = error as Error & { stderr?: string }
    return `${error.message}\n${stderr ?? ''}`
  }

  return String(error)
}

async function withRetry<T>(
  fn: () => Promise<T>,
  log: (message: string) => void,
): Promise<T> {
  const retries = 5

  for (let attempt = 1; ; attempt++) {
    try {
      return await fn()
    } catch (error) {
      if (
        attempt > retries ||
        !TRANSIENT_NPM_ERROR_PATTERN.test(getErrorText(error))
      ) {
        throw error
      }

      const delay = 1500 * 2 ** (attempt - 1) + Math.floor(Math.random() * 500)
      log(
        `  Transient npm error, retrying in ${delay}ms ` +
          `(attempt ${attempt}/${retries})...`,
      )
      await setTimeout(delay)
    }
  }
}

/**
 * Runs `worker` for every item, at most `concurrency` at a time. After a
 * failure no new items are started, and it waits for the ones already running
 * to finish before rejecting with the first error, so the caller sees every
 * write that happened.
 */
async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
) {
  let nextIndex = 0
  let failed = false

  async function runNext() {
    while (!failed && nextIndex < items.length) {
      const index = nextIndex++

      try {
        await worker(items[index])
      } catch (error) {
        failed = true
        throw error
      }
    }
  }

  const results = await Promise.allSettled(
    Array.from({ length: Math.min(concurrency, items.length) }, () =>
      runNext(),
    ),
  )
  const rejected = results.find(
    (result): result is PromiseRejectedResult => result.status === 'rejected',
  )

  if (rejected) {
    throw rejected.reason
  }
}

/**
 * The version `distTag` points at for `packageName`, or null if the package
 * or the tag doesn't exist. Reads the registry directly rather than through
 * `npm view`, which goes through npm's local cache.
 */
export async function getDistTagVersion(
  packageName: string,
  distTag: string,
): Promise<string | null> {
  const response = await fetch(
    `${REGISTRY}/${packageName.replace('/', '%2F')}`,
    {
      headers: { accept: 'application/vnd.npm.install-v1+json' },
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

  const packument: unknown = await response.json()

  if (
    typeof packument !== 'object' ||
    packument === null ||
    !('dist-tags' in packument) ||
    typeof packument['dist-tags'] !== 'object' ||
    packument['dist-tags'] === null
  ) {
    return null
  }

  const distTags: Record<string, unknown> = { ...packument['dist-tags'] }
  const version = distTags[distTag]

  return typeof version === 'string' ? version : null
}

async function addDistTag(
  pkg: TaggedPackage,
  distTag: string,
  auth: NpmAuth,
  log: (message: string) => void,
) {
  await withRetry(
    async () =>
      execFileAsync(
        'npm',
        ['dist-tag', 'add', `${pkg.name}@${pkg.version}`, distTag],
        { env: await auth.forDistTag(pkg.name), encoding: 'utf-8' },
      ),
    log,
  )
}

export async function moveDistTag({
  packages,
  distTag,
  auth,
  log,
  lastPackageNames,
  dryRun = false,
  concurrency = 8,
}: MoveDistTagOptions) {
  const lastNames = new Set(lastPackageNames)
  const groups: TaggedPackage[][] = [
    packages.filter((pkg) => !lastNames.has(pkg.name)),
    ...lastPackageNames.flatMap((name) => {
      const pkg = packages.find((p) => p.name === name)
      return pkg ? [[pkg]] : []
    }),
  ]

  log(
    `Pointing '${distTag}' at the new versions of ${packages.length} ` +
      'packages' +
      (lastPackageNames.length > 0
        ? `, ${lastPackageNames.join(' and ')} last`
        : ''),
  )

  if (dryRun) {
    for (const pkg of groups.flat()) {
      log(`  Would run: npm dist-tag add ${pkg.name}@${pkg.version} ${distTag}`)
    }

    return
  }

  if (!auth) {
    throw new Error(`Moving '${distTag}' needs npm credentials`)
  }

  const previousVersions = new Map<string, string | null>()
  // Every package a move was attempted for, including failed attempts, since
  // npm can apply a tag change and still report an error
  const moved: TaggedPackage[] = []

  try {
    for (const group of groups) {
      await runWithConcurrency(group, concurrency, async (pkg) => {
        const current = await withRetry(
          () => getDistTagVersion(pkg.name, distTag),
          log,
        )

        if (current === pkg.version) {
          log(`  ${pkg.name}: '${distTag}' is already ${pkg.version}`)
          return
        }

        previousVersions.set(pkg.name, current)
        moved.push(pkg)
        await addDistTag(pkg, distTag, auth, log)
        log(`  🏷 ${pkg.name}@${pkg.version} -> ${distTag}`)
      })
    }
  } catch (error) {
    console.error(
      `❌ Moving '${distTag}' failed. Pointing the ${moved.length} ` +
        'packages it was moved for back at their previous versions.',
    )

    await runWithConcurrency(moved, concurrency, async (pkg) => {
      const previous = previousVersions.get(pkg.name)

      if (!previous) {
        console.error(
          `  ⚠️ ${pkg.name} had no '${distTag}' before, so it stays at ` +
            `${pkg.version}`,
        )
        return
      }

      try {
        await addDistTag(
          { name: pkg.name, version: previous },
          distTag,
          auth,
          log,
        )
        log(`  ↩️ ${pkg.name}: '${distTag}' is back at ${previous}`)
      } catch {
        console.error(
          `  ⚠️ Couldn't point '${distTag}' back at ${pkg.name}@${previous}. ` +
            `It still points at ${pkg.version}.`,
        )
      }
    })

    throw error
  }

  log(`✅ '${distTag}' points at the new versions everywhere`)
}

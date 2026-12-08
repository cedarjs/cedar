/**
 * Configures npm trusted publishing (GitHub Actions / OIDC) for every
 * publishable package in the monorepo, through the registry's trust API
 * (https://api-docs.npmjs.com/#tag/Trust).
 *
 * Every package trusts two workflow files in cedarjs/cedar, with the same
 * permissions:
 *
 * - `release.yml`: release candidates and stable releases
 * - `canary.yml`: canary and next prereleases
 *
 * The permissions are `createPackage` (`npm publish`), `createStagedPackage`
 * (`npm stage publish`, which npm always allows anyway) and `manageDistTags`
 * (`npm dist-tag`). The publish scripts publish under a staging dist-tag and
 * then move the real one, which is what needs `manageDistTags`.
 *
 * For each package, the script compares the package's trusted publishers
 * with that and:
 *
 * - creates a missing configuration
 * - replaces a configuration that has different permissions. The API can't
 *   update one, so it's deleted and created again
 * - deletes configurations for any other workflow file in this repo, such
 *   as one that was renamed. Configurations for other repositories or CI
 *   providers are left alone
 *
 * Packages that are already set up are left alone, so it's safe to run
 * again, for example after adding a package. `npm trust github` can't set
 * `manageDistTags`, which is why this calls the API directly.
 *
 * This is run locally by a maintainer, not in CI. It needs write access to
 * every package and 2FA on the npm account, and it uses the npm token from
 * your npm config (what `npm login` stores), or NPM_TRUST_TOKEN if that's
 * set. The trust API refuses granular tokens that bypass 2FA. Every request
 * needs a 2FA confirmation: the script prints the link npm gives, you
 * confirm in the browser, and the script carries on. npmjs.com offers to
 * skip 2FA for the next five minutes, which saves confirming each request.
 *
 * Usage:
 *   node .github/scripts/configure-trusted-publishers.mts [--dry-run] [--package <name>]...
 *
 * `--dry-run` reads every package's configuration and prints what it would
 * change. `--package` limits the run to the named packages.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout } from 'node:timers/promises'

const REPO_ROOT = process.cwd()
const REPO = 'cedarjs/cedar'
const REGISTRY = 'https://registry.npmjs.org'
const REGISTRY_HOST = 'registry.npmjs.org'
const WORKFLOW_FILES = ['release.yml', 'canary.yml']
const PERMISSIONS = ['createPackage', 'createStagedPackage', 'manageDistTags']
const DELAY_BETWEEN_PACKAGES_MS = 1000

const isDryRun = process.argv.includes('--dry-run')

function getPackageArgs(): string[] {
  const names: string[] = []

  for (const [index, arg] of process.argv.entries()) {
    if (arg !== '--package') {
      continue
    }

    const value = process.argv[index + 1]

    if (!value || value.startsWith('-')) {
      throw new Error('--package requires a package name')
    }

    names.push(value)
  }

  return names
}

interface WorkspaceInfo {
  name: string
  location: string
}

interface PackageJson {
  name?: string
  private?: boolean
}

interface TrustConfig {
  id: string
  type: string
  repository: string | null
  file: string | null
  permissions: string[]
}

function log(message: string) {
  console.log(`${isDryRun ? '[DRY-RUN] ' : ''}${message}`)
}

function getPublishablePackageNames(): string[] {
  const workspaces = execFileSync('yarn', ['workspaces', 'list', '--json'], {
    cwd: REPO_ROOT,
    encoding: 'utf-8',
  })
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as WorkspaceInfo)
    .filter((ws) => ws.location !== '.')

  const names: string[] = []

  for (const ws of workspaces) {
    const pkgJsonPath = path.join(REPO_ROOT, ws.location, 'package.json')
    const pkgJson = JSON.parse(
      fs.readFileSync(pkgJsonPath, 'utf-8'),
    ) as PackageJson

    if (pkgJson.private) {
      continue
    }

    if (!pkgJson.name) {
      throw new Error(`Missing name in ${pkgJsonPath}`)
    }

    names.push(pkgJson.name)
  }

  return names
}

// ── Authentication ──────────────────────────────────────────────────────────

/**
 * NPM_TRUST_TOKEN, or the registry token in the user's npm config. `npm
 * config get` prints "(protected)" for tokens, so the config file is read
 * directly.
 */
function getNpmToken(): string {
  if (process.env.NPM_TRUST_TOKEN) {
    return process.env.NPM_TRUST_TOKEN
  }

  const userConfig = execFileSync('npm', ['config', 'get', 'userconfig'], {
    encoding: 'utf-8',
  }).trim()
  const configPath = userConfig.replace(/^~(?=$|\/)/, os.homedir())
  const prefix = `//${REGISTRY_HOST}/:_authToken=`

  const line = fs.existsSync(configPath)
    ? fs
        .readFileSync(configPath, 'utf-8')
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l.startsWith(prefix))
    : undefined

  if (!line) {
    throw new Error(
      `No token for ${REGISTRY_HOST} in ${configPath}. Run \`npm login\`, ` +
        'or set NPM_TRUST_TOKEN.',
    )
  }

  const value = line.slice(prefix.length)
  // npm config files can reference environment variables, as `${NAME}`
  const envMatch = /^\$\{(\w+)\}$/.exec(value)

  if (envMatch) {
    const fromEnv = process.env[envMatch[1]]

    if (!fromEnv) {
      throw new Error(
        `${configPath} reads the npm token from $${envMatch[1]}, which isn't set`,
      )
    }

    return fromEnv
  }

  return value
}

const token = getNpmToken()

/**
 * An error that makes going on with the next package pointless, such as
 * npm's rate limit. The run stops instead of failing every package.
 */
class FatalRegistryError extends Error {}

interface WebAuthChallenge {
  authUrl: string
  doneUrl: string
}

function getWebAuthChallenge(body: string): WebAuthChallenge | null {
  try {
    const parsed: unknown = JSON.parse(body)

    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'authUrl' in parsed &&
      typeof parsed.authUrl === 'string' &&
      'doneUrl' in parsed &&
      typeof parsed.doneUrl === 'string'
    ) {
      return { authUrl: parsed.authUrl, doneUrl: parsed.doneUrl }
    }
  } catch {
    // Not JSON, so not a web 2FA challenge
  }

  return null
}

/**
 * Has the user confirm 2FA in the browser, the way `npm` itself does, and
 * returns the one-time password the registry hands out once they have.
 */
async function confirmTwoFactor(challenge: WebAuthChallenge): Promise<string> {
  console.log()
  console.log('🔐 npm needs a 2FA confirmation. Open this link and confirm:')
  console.log(`   ${challenge.authUrl}`)
  console.log(
    '   (Tick the option to skip 2FA for the next 5 minutes to avoid ' +
      'confirming every request.)',
  )

  for (;;) {
    let response: Response

    try {
      response = await fetch(challenge.doneUrl, {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(30_000),
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new FatalRegistryError(
        `Checking the 2FA confirmation failed: ${message}`,
      )
    }

    if (response.status === 202) {
      const retryAfter = Number(response.headers.get('retry-after')) || 1
      await setTimeout(retryAfter * 1000)
      continue
    }

    const body: unknown = await response.json().catch(() => null)

    if (
      response.ok &&
      typeof body === 'object' &&
      body !== null &&
      'token' in body &&
      typeof body.token === 'string'
    ) {
      console.log('✅ Confirmed')
      console.log()
      return body.token
    }

    // Usually an expired confirmation link. Every following package would
    // print a link of its own, so the run stops instead.
    throw new FatalRegistryError(
      `Waiting for the 2FA confirmation failed with HTTP ${response.status}. ` +
        'The link may have expired. Run the script again.',
    )
  }
}

/**
 * A request to the trust API. Answers a 2FA challenge, then retries the
 * request with the one-time password. The password only works once, so it
 * is only sent with that retry. While npm's "skip 2FA" window is open,
 * requests go through without one.
 */
async function trustRequest(
  method: 'GET' | 'POST' | 'DELETE',
  packageName: string,
  { configId, body }: { configId?: string; body?: unknown } = {},
): Promise<Response> {
  const url =
    `${REGISTRY}/-/package/${packageName.replace('/', '%2F')}/trust` +
    (configId ? `/${encodeURIComponent(configId)}` : '')

  let otp: string | null = null

  for (let attempt = 1; attempt <= 3; attempt++) {
    const response = await fetch(url, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        'npm-auth-type': 'web',
        'npm-command': 'trust',
        ...(otp ? { 'npm-otp': otp } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    })

    if (response.status === 429) {
      throw new FatalRegistryError(
        `npm is rate limiting requests (${method} ${url}: ` +
          `${(await response.text()).slice(0, 200)}). Wait a while, then ` +
          'run the script again.',
      )
    }

    if (response.status !== 401 && response.status !== 403) {
      return response
    }

    const text = await response.text()
    const challenge = getWebAuthChallenge(text)

    if (!challenge) {
      // Without a new 2FA challenge, another request won't do any better
      throw new FatalRegistryError(
        `${method} ${url} failed with HTTP ${response.status}: ` +
          text.slice(0, 300),
      )
    }

    otp = await confirmTwoFactor(challenge)
  }

  throw new Error(`${method} ${url} still asks for 2FA after 3 confirmations`)
}

async function assertOk(response: Response, what: string) {
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(
      `${what} failed with HTTP ${response.status}` +
        (text ? `: ${text.slice(0, 300)}` : ''),
    )
  }
}

// ── Trust configurations ────────────────────────────────────────────────────

function toTrustConfig(value: unknown): TrustConfig | null {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('id' in value) ||
    typeof value.id !== 'string' ||
    !('type' in value) ||
    typeof value.type !== 'string'
  ) {
    return null
  }

  const claims =
    'claims' in value && typeof value.claims === 'object' && value.claims
      ? value.claims
      : {}
  const repository =
    'repository' in claims && typeof claims.repository === 'string'
      ? claims.repository
      : null
  const workflowRef =
    'workflow_ref' in claims &&
    typeof claims.workflow_ref === 'object' &&
    claims.workflow_ref
      ? claims.workflow_ref
      : {}
  const file =
    'file' in workflowRef && typeof workflowRef.file === 'string'
      ? workflowRef.file
      : null
  const permissions =
    'permissions' in value && Array.isArray(value.permissions)
      ? value.permissions.filter((p): p is string => typeof p === 'string')
      : []

  return { id: value.id, type: value.type, repository, file, permissions }
}

async function listConfigs(packageName: string): Promise<TrustConfig[]> {
  const response = await trustRequest('GET', packageName)
  await assertOk(response, `Listing the trusted publishers of ${packageName}`)

  const body: unknown = await response.json()

  if (!Array.isArray(body)) {
    throw new Error(`Unexpected trust list for ${packageName}`)
  }

  return body
    .map(toTrustConfig)
    .filter((config): config is TrustConfig => config !== null)
}

function hasExpectedPermissions(config: TrustConfig) {
  return (
    config.permissions.length === PERMISSIONS.length &&
    PERMISSIONS.every((permission) => config.permissions.includes(permission))
  )
}

async function createConfig(packageName: string, file: string) {
  const response = await trustRequest('POST', packageName, {
    body: [
      {
        type: 'github',
        claims: { repository: REPO, workflow_ref: { file } },
        permissions: PERMISSIONS,
      },
    ],
  })
  await assertOk(response, `Creating the ${file} trusted publisher`)
}

async function deleteConfig(packageName: string, config: TrustConfig) {
  const response = await trustRequest('DELETE', packageName, {
    configId: config.id,
  })
  await assertOk(response, `Deleting the ${config.file} trusted publisher`)
}

/** Brings one package's trusted publishers in line. Returns what it changed. */
async function configurePackage(packageName: string): Promise<string[]> {
  const configs = await listConfigs(packageName)
  const ours = configs.filter(
    (config) => config.type === 'github' && config.repository === REPO,
  )
  const changes: string[] = []

  for (const file of WORKFLOW_FILES) {
    const existing = ours.filter((config) => config.file === file)

    if (existing.length === 1 && hasExpectedPermissions(existing[0])) {
      continue
    }

    for (const config of existing) {
      changes.push(
        `replace ${file} (permissions: ${config.permissions.join(', ')})`,
      )

      if (!isDryRun) {
        await deleteConfig(packageName, config)
      }
    }

    if (existing.length === 0) {
      changes.push(`create ${file}`)
    }

    if (!isDryRun) {
      await createConfig(packageName, file)
    }
  }

  for (const config of ours) {
    if (config.file && !WORKFLOW_FILES.includes(config.file)) {
      changes.push(`delete ${config.file}`)

      if (!isDryRun) {
        await deleteConfig(packageName, config)
      }
    }
  }

  return changes
}

// ── Main ────────────────────────────────────────────────────────────────────

async function main() {
  const publishable = getPublishablePackageNames()
  const requested = getPackageArgs()
  const unknown = requested.filter((name) => !publishable.includes(name))

  if (unknown.length > 0) {
    throw new Error(`Not a publishable package: ${unknown.join(', ')}`)
  }

  const packages = requested.length > 0 ? requested : publishable

  log(
    `Configuring trusted publishing for ${packages.length} package(s): ` +
      `${WORKFLOW_FILES.join(' and ')} in ${REPO}, with ` +
      PERMISSIONS.join(', '),
  )

  const failures: string[] = []
  let changedCount = 0
  let unchangedCount = 0

  let attemptedCount = 0

  for (const [index, name] of packages.entries()) {
    attemptedCount++

    try {
      const changes = await configurePackage(name)

      if (changes.length === 0) {
        unchangedCount++
        log(`[${index + 1}/${packages.length}] ${name}: already set up`)
      } else {
        changedCount++
        log(
          `[${index + 1}/${packages.length}] ${name}: ` +
            `${isDryRun ? 'would ' : ''}${changes.join('; ')}`,
        )
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error(`❌ [${index + 1}/${packages.length}] ${name}: ${message}`)
      failures.push(name)

      if (error instanceof FatalRegistryError) {
        console.error(
          `Stopping. ${packages.length - index - 1} package(s) were not ` +
            'attempted.',
        )
        break
      }
    }

    if (index < packages.length - 1) {
      await setTimeout(DELAY_BETWEEN_PACKAGES_MS)
    }
  }

  log(
    `${changedCount} package(s) ${isDryRun ? 'would change' : 'changed'}, ` +
      `${unchangedCount} already set up` +
      (attemptedCount < packages.length
        ? `, ${packages.length - attemptedCount} not attempted`
        : ''),
  )

  if (failures.length > 0) {
    console.error(
      `${failures.length} package(s) failed: ${failures.join(', ')}. ` +
        'Running the script again only touches what is still missing.',
    )
    process.exitCode = 1
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})

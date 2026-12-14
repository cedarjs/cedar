/**
 * npm authentication for the publish scripts, with two modes:
 *
 * - `oidc` (the default in CI): npm trusted publishing. The workflow has
 *   `id-token: write`, no npm token exists anywhere, and `npm publish` and
 *   `npm dist-tag` do the OIDC token exchange themselves (`npm publish` also
 *   attaches provenance).
 *
 *   `npm dist-tag` only works this way with npm 11.21.0 or newer, and only
 *   for packages whose trusted publisher configuration has the
 *   `manageDistTags` permission. `configure-trusted-publishers.mts` sets
 *   that up.
 *
 * - `token`: `NPM_AUTH_TOKEN`, for running the scripts by hand.
 *
 * Tokens never touch the repo's `.npmrc`. Each one is written to its own
 * file in a temp dir that's removed by `dispose()`.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const REGISTRY = 'https://registry.npmjs.org'
const REGISTRY_HOST = 'registry.npmjs.org'

/** Trusted publishing needs this or newer, see https://docs.npmjs.com/trusted-publishers */
const MIN_NPM_VERSION_FOR_OIDC = [11, 5, 1] as const

/** `npm dist-tag` authenticates with OIDC from this version on (npm/cli#10038) */
const MIN_NPM_VERSION_FOR_OIDC_DIST_TAG = [11, 21, 0] as const

export type NpmAuthMode = 'oidc' | 'token'

export interface NpmAuth {
  mode: NpmAuthMode
  /**
   * Environment to run `npm publish` with. In `oidc` mode this is the plain
   * process environment: npm exchanges the ID token itself, and giving it a
   * token here would make it skip that (and skip provenance).
   */
  forPublish(packageName: string): Promise<NodeJS.ProcessEnv>
  /**
   * Environment to run `npm dist-tag add/rm` with for `packageName`. In
   * `oidc` mode npm does the token exchange itself, like for a publish.
   */
  forDistTag(packageName: string): Promise<NodeJS.ProcessEnv>
  /** Removes every token file this instance wrote */
  dispose(): void
}

export function isOidcAvailable() {
  return Boolean(
    process.env.ACTIONS_ID_TOKEN_REQUEST_URL &&
    process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN,
  )
}

export function hasNpmCredentials() {
  return Boolean(process.env.NPM_AUTH_TOKEN) || isOidcAvailable()
}

export function getNpmAuthMode(): NpmAuthMode {
  if (process.env.NPM_AUTH_TOKEN) {
    return 'token'
  }

  if (isOidcAvailable()) {
    return 'oidc'
  }

  throw new Error(
    'No npm credentials available. Either run in a GitHub Actions job with ' +
      '`id-token: write` (trusted publishing) or set NPM_AUTH_TOKEN.',
  )
}

function assertNpmVersionAtLeast(
  minVersion: readonly number[],
  purpose: string,
) {
  const version = execFileSync('npm', ['--version'], { encoding: 'utf-8' })
    .trim()
    .split('.')
    .map(Number)

  for (let i = 0; i < minVersion.length; i++) {
    if (version[i] > minVersion[i]) {
      return
    }

    if (version[i] < minVersion[i]) {
      throw new Error(
        `npm ${version.join('.')} is too old for ${purpose}. Need ` +
          `${minVersion.join('.')} or newer.`,
      )
    }
  }
}

/**
 * The GitHub Actions ID token for the npm registry audience, reused until a
 * minute before it expires, so a long run fetches a new one in time.
 */
let gitHubIdToken: { value: Promise<string>; expiresAt: number } | null = null

/** When a JWT expires, in milliseconds, or 0 if it can't be read */
function getJwtExpiry(jwt: string): number {
  try {
    const payload: unknown = JSON.parse(
      Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf-8'),
    )

    if (
      typeof payload === 'object' &&
      payload !== null &&
      'exp' in payload &&
      typeof payload.exp === 'number'
    ) {
      return payload.exp * 1000
    }
  } catch {
    // Not a readable JWT
  }

  return 0
}

function getGitHubIdToken(): Promise<string> {
  if (gitHubIdToken && Date.now() < gitHubIdToken.expiresAt - 60_000) {
    return gitHubIdToken.value
  }

  const value = fetchGitHubIdToken()
  // Until the token arrives and its expiry is known, concurrent callers share
  // this request
  gitHubIdToken = { value, expiresAt: Infinity }

  value.then(
    (token) => {
      if (gitHubIdToken?.value === value) {
        // Tokens without a readable expiry are fetched again after 4 minutes
        gitHubIdToken.expiresAt = getJwtExpiry(token) || Date.now() + 300_000
      }
    },
    () => {
      if (gitHubIdToken?.value === value) {
        gitHubIdToken = null
      }
    },
  )

  return value
}

function fetchGitHubIdToken(): Promise<string> {
  return (async () => {
    const requestUrl = process.env.ACTIONS_ID_TOKEN_REQUEST_URL
    const requestToken = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN

    if (!requestUrl || !requestToken) {
      throw new Error(
        'ACTIONS_ID_TOKEN_REQUEST_URL/TOKEN are not set. Does the job have ' +
          '`permissions: id-token: write`?',
      )
    }

    const url = new URL(requestUrl)
    url.searchParams.set('audience', `npm:${REGISTRY_HOST}`)

    const response = await fetch(url, {
      headers: { authorization: `Bearer ${requestToken}` },
      signal: AbortSignal.timeout(30_000),
    })

    if (!response.ok) {
      throw new Error(
        `Fetching the GitHub ID token failed with HTTP ${response.status}`,
      )
    }

    const { value } = (await response.json()) as { value?: string }

    if (!value) {
      throw new Error('GitHub returned no ID token')
    }

    return value
  })()
}

/**
 * Exchanges this job's GitHub ID token for a short-lived npm token for
 * `packageName`, the same exchange `npm publish` and `npm dist-tag` do
 * internally. The registry only hands one out if the package has a trusted
 * publisher configuration for this repo and workflow file.
 */
export async function exchangeOidcToken(packageName: string): Promise<string> {
  const idToken = await getGitHubIdToken()
  const url =
    `${REGISTRY}/-/npm/v1/oidc/token/exchange/package/` +
    packageName.replace('/', '%2F')

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${idToken}`,
      'content-type': 'application/json',
    },
    body: '{}',
    signal: AbortSignal.timeout(30_000),
  })

  if (!response.ok) {
    const body = await response.text().catch(() => '')

    throw new Error(
      `The registry refused this workflow as a trusted publisher for ` +
        `${packageName} (HTTP ${response.status}` +
        `${body ? `: ${body.slice(0, 300)}` : ''}). Is a trusted publisher ` +
        'for this repo and workflow file configured on npmjs.com?',
    )
  }

  const { token } = (await response.json()) as { token?: unknown }

  if (typeof token !== 'string' || !token) {
    throw new Error(`The registry returned no token for ${packageName}`)
  }

  return token
}

/**
 * Checks that the registry accepts this job's OIDC identity as a trusted
 * publisher for `packageName`, by doing the same token exchange `npm publish`
 * does internally. `npm publish --dry-run` performs that exchange too, but a
 * refusal only makes it carry on without a token, and a dry run never
 * reaches the request that would need one. So without this check a dry run
 * can't tell a configured trusted publisher from a missing one. The
 * short-lived token the registry returns is discarded.
 */
export async function assertTrustedPublisherConfigured(packageName: string) {
  await exchangeOidcToken(packageName)
}

export function createNpmAuth(): NpmAuth {
  const mode = getNpmAuthMode()

  if (mode === 'oidc') {
    assertNpmVersionAtLeast(MIN_NPM_VERSION_FOR_OIDC, 'trusted publishing')
  }

  // Into a temp dir rather than the repo root. `.npmrc` is neither tracked
  // nor gitignored, so a token written there is one `git add .` away from
  // being committed by anyone who runs this locally.
  const npmrcDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cedar-npmrc-'))
  let tokenEnv: NodeJS.ProcessEnv | null = null

  function getTokenEnv(): NodeJS.ProcessEnv {
    if (tokenEnv) {
      return tokenEnv
    }

    const npmrcPath = path.join(npmrcDir, 'token.npmrc')
    fs.writeFileSync(
      npmrcPath,
      `//${REGISTRY_HOST}/:_authToken=${process.env.NPM_AUTH_TOKEN}\n`,
      { mode: 0o600 },
    )

    tokenEnv = { ...process.env, npm_config_userconfig: npmrcPath }

    return tokenEnv
  }

  return {
    mode,

    async forPublish() {
      if (mode === 'token') {
        return getTokenEnv()
      }

      return { ...process.env }
    },

    async forDistTag() {
      if (mode === 'token') {
        return getTokenEnv()
      }

      assertNpmVersionAtLeast(
        MIN_NPM_VERSION_FOR_OIDC_DIST_TAG,
        'moving dist-tags with trusted publishing',
      )

      return { ...process.env }
    },

    dispose() {
      fs.rmSync(npmrcDir, { recursive: true, force: true })
    },
  }
}

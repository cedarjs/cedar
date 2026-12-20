/**
 * Required check: fails when a PR from a fork changes files that affect CI,
 * releases, installed dependencies or the instructions coding agents read,
 * until a maintainer acknowledges the change by adding the
 * `sensitive-paths-ok` label.
 *
 * PRs from branches in this repository always pass, because only people with
 * write access can push those branches.
 *
 * The acknowledgement is bound to one commit. When a maintainer adds the
 * label, the run for that label event records a `sensitive-paths-ok` commit
 * status on the PR's head commit. The check passes only while the label is
 * present and the current head commit has that status, so commits pushed
 * later need a new acknowledgement. The run for a push removes the label to
 * make that visible.
 *
 * This script only calls the GitHub API. It never checks out or executes code
 * from the PR, which is what makes it safe to run under pull_request_target.
 */

import fs from 'node:fs'
import { setTimeout } from 'node:timers/promises'

export const ACK_LABEL = 'sensitive-paths-ok'

// Context of the commit status that records an acknowledgement
const ACK_STATUS_CONTEXT = 'sensitive-paths-ok'

// Commit statuses created with a workflow's GITHUB_TOKEN have this creator
const ACK_STATUS_CREATOR = 'github-actions[bot]'

// How long a run waits for another run to record the acknowledgement
const ACK_STATUS_WAIT_ATTEMPTS = 12
const ACK_STATUS_WAIT_INTERVAL_MS = 5000

// The pull request files API returns at most this many files
const MAX_LISTED_FILES = 3000

/**
 * Directories where every file is sensitive.
 */
const SENSITIVE_DIRECTORIES = [
  // Workflows, actions, release scripts, Renovate and CodeQL config
  '.github/',
  // The Yarn release that runs on every install, plus its plugins and patches
  '.yarn/',
  // Hooks that run on maintainers' machines
  '.git-hooks/',
  'tasks/git-hooks/',
  // Containers and agent configuration that run code or steer coding agents
  // on maintainers' machines
  '.devcontainer/',
  '.claude/',
  '.commandcode/',
  '.ona/',
]

/**
 * File names that are sensitive wherever they are in the repository,
 * including in the project templates that ship to Cedar users. Templates can
 * store these files without the leading dot and with a `.template` suffix
 * (`yarnrc.yml.template`), which getFileName() accounts for.
 */
const SENSITIVE_FILE_NAMES = [
  // Lockfiles decide exactly which code gets installed, and from where
  'yarn.lock',
  'package-lock.json',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
  // Package manager configuration can redirect registries and enable
  // install scripts
  '.yarnrc.yml',
  '.npmrc',
  '.pnpmfile.cjs',
  'pnpm-workspace.yaml',
  // Decides which files the malicious code scan skips
  '.semgrepignore',
  // Instructions that coding agents follow
  'AGENTS.md',
  'CLAUDE.md',
  'GEMINI.md',
]

/**
 * package.json fields that decide what gets installed, what runs during
 * install and publish, and what gets executed as a binary. Changes to other
 * fields (`exports`, `files`, `description`, ...) are not sensitive.
 */
const SENSITIVE_PACKAGE_JSON_FIELDS = [
  'scripts',
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'peerDependenciesMeta',
  'optionalDependencies',
  'bundleDependencies',
  'bundledDependencies',
  'dependenciesMeta',
  'resolutions',
  'overrides',
  'pnpm',
  'catalog',
  'catalogs',
  'workspaces',
  'packageManager',
  'publishConfig',
  'bin',
]

interface Env {
  /** Path to the event webhook payload file on the runner */
  GITHUB_EVENT_PATH: string
  /** GitHub token for API requests */
  GITHUB_TOKEN: string
  /** The owner and repository name */
  GITHUB_REPOSITORY: string
  /** Path to the job summary file */
  GITHUB_STEP_SUMMARY: string
}

interface ChangedFile {
  filename: string
  status: string
  previous_filename?: string
}

interface Finding {
  path: string
  reason: string
}

interface PullRequestEvent {
  action: string
  // Set for labeled and unlabeled events
  label?: { name: string }
  sender: { login: string }
  pull_request: { number: number; head: { sha: string } }
}

interface PullRequest {
  changed_files: number
  labels: { name: string }[]
  // head.repo is null when the fork has been deleted
  head: { sha: string; repo: { full_name: string } | null }
  base: { sha: string; repo: { full_name: string } }
}

interface CommitStatus {
  context: string
  state: string
  creator: { login: string } | null
}

/**
 * @returns The reason the path is sensitive, or undefined if it is not
 *   sensitive on its path alone.
 */
export function getSensitivePathReason(path: string): string | undefined {
  const directory = SENSITIVE_DIRECTORIES.find((dir) => path.startsWith(dir))

  if (directory) {
    return `in ${directory}`
  }

  const fileName = getFileName(path)
  const sensitiveFileName = SENSITIVE_FILE_NAMES.find(
    (name) => name === fileName || name === `.${fileName}`,
  )

  if (sensitiveFileName) {
    return `${sensitiveFileName} file`
  }

  return undefined
}

/**
 * @returns The last segment of the path, without a `.template` suffix.
 */
function getFileName(path: string) {
  const fileName = path.split('/').at(-1) ?? path

  return fileName.replace(/\.template$/, '')
}

export function isPackageJson(path: string) {
  return getFileName(path) === 'package.json'
}

/**
 * @param baseContent - Undefined when the file doesn't exist on the base side.
 * @param headContent - Undefined when the file doesn't exist on the head side.
 * @returns The reason the change is sensitive, or undefined if no sensitive
 *   field differs.
 */
export function getPackageJsonChangeReason(
  baseContent: string | undefined,
  headContent: string | undefined,
): string | undefined {
  if (baseContent === undefined) {
    return 'new package.json'
  }

  if (headContent === undefined) {
    return 'package.json deleted'
  }

  let base: unknown
  let head: unknown

  try {
    base = JSON.parse(baseContent)
    head = JSON.parse(headContent)
  } catch {
    return 'package.json could not be parsed'
  }

  if (!isRecord(base) || !isRecord(head)) {
    return 'package.json is not a JSON object'
  }

  const changedFields = SENSITIVE_PACKAGE_JSON_FIELDS.filter(
    (field) => stableStringify(base[field]) !== stableStringify(head[field]),
  )

  if (changedFields.length > 0) {
    return `changes ${changedFields.join(', ')}`
  }

  return undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * JSON.stringify with object keys sorted, so that reordering the keys of an
 * object doesn't count as a change.
 */
function stableStringify(value: unknown): string | undefined {
  return JSON.stringify(value, (_key, nested: unknown) => {
    if (!isRecord(nested)) {
      return nested
    }

    return Object.fromEntries(
      Object.entries(nested).sort(([a], [b]) => a.localeCompare(b)),
    )
  })
}

/**
 * @param apiPath - Path below https://api.github.com/repos/<repo>/
 */
function githubFetch(
  env: Env,
  apiPath: string,
  options: { method?: string; accept?: string; body?: unknown } = {},
) {
  return fetch(
    `https://api.github.com/repos/${env.GITHUB_REPOSITORY}/${apiPath}`,
    {
      method: options.method ?? 'GET',
      headers: {
        Authorization: `token ${env.GITHUB_TOKEN}`,
        Accept: options.accept ?? 'application/vnd.github+json',
      },
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
    },
  )
}

/**
 * The response body is untyped JSON from the GitHub API. `T` documents the
 * fields the caller reads from the endpoint it calls.
 */
async function githubJson<T>(env: Env, apiPath: string): Promise<T> {
  const response = await githubFetch(env, apiPath)

  if (!response.ok) {
    throw new Error(
      `GET ${apiPath} failed: ${response.status} ${response.statusText}`,
    )
  }

  return response.json()
}

/**
 * @param apiPath - Without pagination query parameters
 */
async function githubJsonAllPages<T>(env: Env, apiPath: string): Promise<T[]> {
  const separator = apiPath.includes('?') ? '&' : '?'
  const items: T[] = []

  for (let page = 1; ; page++) {
    const pageItems = await githubJson<T[]>(
      env,
      `${apiPath}${separator}per_page=100&page=${page}`,
    )

    items.push(...pageItems)

    if (pageItems.length < 100) {
      return items
    }
  }
}

/**
 * @returns Undefined when the file doesn't exist at that ref.
 */
async function fetchFileContent(
  env: Env,
  path: string,
  ref: string,
): Promise<string | undefined> {
  const encodedPath = path.split('/').map(encodeURIComponent).join('/')
  const response = await githubFetch(
    env,
    `contents/${encodedPath}?ref=${encodeURIComponent(ref)}`,
    { accept: 'application/vnd.github.raw+json' },
  )

  if (response.status === 404) {
    return undefined
  }

  if (!response.ok) {
    throw new Error(
      `Fetching ${path} at ${ref} failed: ${response.status} ${response.statusText}`,
    )
  }

  return response.text()
}

async function findSensitiveChanges(
  env: Env,
  files: ChangedFile[],
  mergeBaseSha: string,
  headSha: string,
): Promise<Finding[]> {
  const findings: Finding[] = []

  for (const file of files) {
    // A rename touches two paths, and either one can be sensitive
    const paths = [file.filename, file.previous_filename].filter(
      (path): path is string => Boolean(path),
    )

    for (const path of paths) {
      const pathReason = getSensitivePathReason(path)

      if (pathReason) {
        findings.push({ path, reason: pathReason })
        continue
      }

      if (isPackageJson(path)) {
        // The PR's head commit is readable through the base repository
        // because GitHub exposes it there as refs/pull/<number>/head
        const [baseContent, headContent] = await Promise.all([
          fetchFileContent(env, path, mergeBaseSha),
          fetchFileContent(env, path, headSha),
        ])
        const reason = getPackageJsonChangeReason(baseContent, headContent)

        if (reason) {
          findings.push({ path, reason })
        }
      }
    }
  }

  return findings
}

/**
 * @returns Whether the commit's most recent acknowledgement status is a
 *   success that a workflow in this repository created.
 */
async function hasAckStatus(env: Env, sha: string) {
  // Statuses are listed newest first
  const statuses = await githubJsonAllPages<CommitStatus>(
    env,
    `commits/${sha}/statuses`,
  )
  const latest = statuses.find(
    (status) => status.context === ACK_STATUS_CONTEXT,
  )

  return (
    latest?.state === 'success' && latest.creator?.login === ACK_STATUS_CREATOR
  )
}

/**
 * Adding several labels at once starts one run per label, all at the same
 * time, and only the run for the acknowledgement label records the status.
 * The other runs wait here for it, so that they report the same result.
 */
async function waitForAckStatus(env: Env, sha: string) {
  for (let attempt = 0; attempt < ACK_STATUS_WAIT_ATTEMPTS; attempt++) {
    await setTimeout(ACK_STATUS_WAIT_INTERVAL_MS)

    if (await hasAckStatus(env, sha)) {
      return true
    }
  }

  return false
}

async function createAckStatus(env: Env, sha: string, maintainer: string) {
  const response = await githubFetch(env, `statuses/${sha}`, {
    method: 'POST',
    body: {
      state: 'success',
      context: ACK_STATUS_CONTEXT,
      description: `Sensitive changes acknowledged by ${maintainer}`,
    },
  })

  if (!response.ok) {
    throw new Error(
      `Recording the acknowledgement on ${sha} failed: ` +
        `${response.status} ${response.statusText}`,
    )
  }
}

async function removeAckLabel(env: Env, prNumber: number) {
  const response = await githubFetch(
    env,
    `issues/${prNumber}/labels/${encodeURIComponent(ACK_LABEL)}`,
    { method: 'DELETE' },
  )

  // 404 means the label is already gone
  if (!response.ok && response.status !== 404) {
    throw new Error(
      `Removing the ${ACK_LABEL} label failed: ` +
        `${response.status} ${response.statusText}`,
    )
  }
}

function writeSummary(env: Env, text: string) {
  if (env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(env.GITHUB_STEP_SUMMARY, text + '\n')
  }
}

async function main() {
  const env: Env = {
    GITHUB_EVENT_PATH: process.env.GITHUB_EVENT_PATH || '',
    GITHUB_TOKEN: process.env.GITHUB_TOKEN || '',
    GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY || '',
    GITHUB_STEP_SUMMARY: process.env.GITHUB_STEP_SUMMARY || '',
  }

  if (!env.GITHUB_TOKEN) {
    throw new Error('GITHUB_TOKEN is not set. Cannot fetch PR details.')
  }

  // JSON.parse returns `any`. The runner writes this file for
  // pull_request_target events, which always have these fields.
  const event: PullRequestEvent = JSON.parse(
    fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf-8'),
  )
  const prNumber = event.pull_request.number

  // The event payload is a snapshot from when the workflow was triggered, so
  // labels and the head commit are read from the API instead.
  const pullRequest = await githubJson<PullRequest>(env, `pulls/${prNumber}`)

  if (pullRequest.head.repo?.full_name === pullRequest.base.repo.full_name) {
    console.log('The PR branch lives in this repository. Nothing to check.')
    return
  }

  let findings: Finding[]

  if (pullRequest.changed_files > MAX_LISTED_FILES) {
    findings = [
      {
        path: `${pullRequest.changed_files} changed files`,
        reason: `only the first ${MAX_LISTED_FILES} can be inspected`,
      },
    ]
  } else {
    const files = await githubJsonAllPages<ChangedFile>(
      env,
      `pulls/${prNumber}/files`,
    )

    // The PR's diff is relative to the merge base, so package.json files are
    // compared against that commit and not against the tip of the base
    // branch, which can contain unrelated changes.
    const comparison = await githubJson<{
      merge_base_commit: { sha: string }
    }>(
      env,
      `compare/${pullRequest.base.sha}...${pullRequest.head.sha}?per_page=1`,
    )

    findings = await findSensitiveChanges(
      env,
      files,
      comparison.merge_base_commit.sha,
      pullRequest.head.sha,
    )
  }

  if (findings.length === 0) {
    console.log('This PR does not change any sensitive paths.')
    return
  }

  const findingLines = findings.map(
    (finding) => `- \`${finding.path}\` (${finding.reason})`,
  )

  console.log('Sensitive changes in this PR:')
  console.log(findingLines.join('\n'))

  const headSha = pullRequest.head.sha
  let hasAckLabel = pullRequest.labels.some((label) => label.name === ACK_LABEL)

  // Only the event for adding the acknowledgement label proves which commit
  // the maintainer acknowledged: the head commit in that event's payload.
  // If the PR's head has moved since, the acknowledgement is for an older
  // commit and is not recorded.
  if (
    hasAckLabel &&
    event.action === 'labeled' &&
    event.label?.name === ACK_LABEL &&
    event.pull_request.head.sha === headSha
  ) {
    await createAckStatus(env, headSha, event.sender.login)
    console.log(`Recorded the acknowledgement on ${headSha}.`)
  }

  let isAcknowledged = hasAckLabel && (await hasAckStatus(env, headSha))

  if (hasAckLabel && !isAcknowledged) {
    if (event.action === 'synchronize') {
      // A label that is still on the PR after a push acknowledges older
      // commits
      await removeAckLabel(env, prNumber)
      console.log(
        `Removed the ${ACK_LABEL} label because it was added for an earlier ` +
          'commit.',
      )
      hasAckLabel = false
    } else {
      console.log('Waiting for the acknowledgement to be recorded...')
      isAcknowledged = await waitForAckStatus(env, headSha)
    }
  }

  if (isAcknowledged) {
    console.log(`A maintainer acknowledged them with the ${ACK_LABEL} label.`)
    writeSummary(
      env,
      `### Sensitive changes acknowledged with \`${ACK_LABEL}\`\n\n` +
        findingLines.join('\n'),
    )
    return
  }

  const nextStep = hasAckLabel
    ? `The ${ACK_LABEL} label was added for an earlier commit. A maintainer ` +
      'needs to review the changes, remove the label and add it again.'
    : 'A maintainer needs to review the changes and add the ' +
      `${ACK_LABEL} label. The label covers the current head commit only.`

  writeSummary(
    env,
    '### This PR changes sensitive paths\n\n' +
      findingLines.join('\n') +
      '\n\n' +
      nextStep,
  )

  console.error(
    `::error::This PR from a fork changes ${findings.length} sensitive ` +
      `path(s). ${nextStep} See the job summary for the list.`,
  )
  process.exitCode = 1
}

// Lets the exported helpers be imported without running the check
if (
  process.argv[1] &&
  import.meta.filename === fs.realpathSync(process.argv[1])
) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}

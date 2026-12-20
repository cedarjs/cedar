// @ts-check

/**
 * Required check: fails when a PR from a fork changes files that affect CI,
 * releases, installed dependencies or the instructions coding agents read,
 * until a maintainer acknowledges the change by adding the
 * `sensitive-paths-ok` label.
 *
 * PRs from branches in this repository always pass, because only people with
 * write access can push those branches.
 *
 * The acknowledgement covers the commits that existed when the label was
 * added. A push to the PR that happens after the label was added removes the
 * label, so the new commits need a new acknowledgement.
 *
 * This script only calls the GitHub API. It never checks out or executes code
 * from the PR, which is what makes it safe to run under pull_request_target.
 */

import fs from 'node:fs'

export const ACK_LABEL = 'sensitive-paths-ok'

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
 * including in the project templates that ship to Cedar users.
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

/**
 * @typedef {Object} Env
 * @property {string} GITHUB_EVENT_PATH - Path to the event webhook payload
 *   file on the runner.
 * @property {string} GITHUB_TOKEN - GitHub token for API requests.
 * @property {string} GITHUB_REPOSITORY - The owner and repository name.
 * @property {string} GITHUB_STEP_SUMMARY - Path to the job summary file.
 */

/**
 * @typedef {Object} ChangedFile
 * @property {string} filename
 * @property {string} status
 * @property {string} [previous_filename]
 */

/**
 * @typedef {Object} Finding
 * @property {string} path
 * @property {string} reason
 */

/**
 * @param {string} path
 * @returns {string | undefined} The reason the path is sensitive, or
 *   undefined if it is not sensitive on its path alone.
 */
export function getSensitivePathReason(path) {
  const directory = SENSITIVE_DIRECTORIES.find((dir) => path.startsWith(dir))

  if (directory) {
    return `in ${directory}`
  }

  const fileName = path.split('/').at(-1) ?? path

  if (SENSITIVE_FILE_NAMES.includes(fileName)) {
    return `${fileName} file`
  }

  return undefined
}

/**
 * @param {string} path
 */
export function isPackageJson(path) {
  return path.split('/').at(-1) === 'package.json'
}

/**
 * @param {string | undefined} baseContent - Undefined when the file doesn't
 *   exist on the base side.
 * @param {string | undefined} headContent - Undefined when the file doesn't
 *   exist on the head side.
 * @returns {string | undefined} The reason the change is sensitive, or
 *   undefined if no sensitive field differs.
 */
export function getPackageJsonChangeReason(baseContent, headContent) {
  if (baseContent === undefined) {
    return 'new package.json'
  }

  if (headContent === undefined) {
    return 'package.json deleted'
  }

  /** @type {unknown} */
  let base
  /** @type {unknown} */
  let head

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

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * JSON.stringify with object keys sorted, so that reordering the keys of an
 * object doesn't count as a change.
 * @param {unknown} value
 * @returns {string | undefined}
 */
function stableStringify(value) {
  return JSON.stringify(value, (_key, nested) => {
    if (!isRecord(nested)) {
      return nested
    }

    return Object.fromEntries(
      Object.entries(nested).sort(([a], [b]) => a.localeCompare(b)),
    )
  })
}

/**
 * @param {Env} env
 * @param {string} apiPath - Path below https://api.github.com/repos/<repo>/
 * @param {{ method?: string, accept?: string }} [options]
 */
function githubFetch(env, apiPath, options = {}) {
  return fetch(
    `https://api.github.com/repos/${env.GITHUB_REPOSITORY}/${apiPath}`,
    {
      method: options.method ?? 'GET',
      headers: {
        Authorization: `token ${env.GITHUB_TOKEN}`,
        Accept: options.accept ?? 'application/vnd.github+json',
      },
    },
  )
}

/**
 * @template T
 * @param {Env} env
 * @param {string} apiPath
 * @returns {Promise<T>}
 */
async function githubJson(env, apiPath) {
  const response = await githubFetch(env, apiPath)

  if (!response.ok) {
    throw new Error(
      `GET ${apiPath} failed: ${response.status} ${response.statusText}`,
    )
  }

  return response.json()
}

/**
 * @template T
 * @param {Env} env
 * @param {string} apiPath - Without pagination query parameters
 * @returns {Promise<T[]>}
 */
async function githubJsonAllPages(env, apiPath) {
  const separator = apiPath.includes('?') ? '&' : '?'
  /** @type {T[]} */
  const items = []

  for (let page = 1; ; page++) {
    /** @type {T[]} */
    const pageItems = await githubJson(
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
 * @param {Env} env
 * @param {string} path
 * @param {string} ref
 * @returns {Promise<string | undefined>} Undefined when the file doesn't
 *   exist at that ref.
 */
async function fetchFileContent(env, path, ref) {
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

/**
 * @param {Env} env
 * @param {ChangedFile[]} files
 * @param {string} mergeBaseSha
 * @param {string} headSha
 * @returns {Promise<Finding[]>}
 */
async function findSensitiveChanges(env, files, mergeBaseSha, headSha) {
  /** @type {Finding[]} */
  const findings = []

  for (const file of files) {
    // A rename touches two paths, and either one can be sensitive
    const paths = [file.filename, file.previous_filename].filter(
      /** @returns {path is string} */
      (path) => Boolean(path),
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
 * @param {Env} env
 * @param {number} prNumber
 * @returns {Promise<string | undefined>} Server-side time the acknowledgement
 *   label was most recently added, or undefined if it never was.
 */
async function fetchAckLabelTime(env, prNumber) {
  /** @type {Array<{ event: string, created_at: string, label?: { name: string } }>} */
  const events = await githubJsonAllPages(env, `issues/${prNumber}/events`)

  return events
    .filter(
      (event) => event.event === 'labeled' && event.label?.name === ACK_LABEL,
    )
    .map((event) => event.created_at)
    .sort()
    .at(-1)
}

/**
 * @param {Env} env
 * @param {string} text
 */
function writeSummary(env, text) {
  if (env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(env.GITHUB_STEP_SUMMARY, text + '\n')
  }
}

async function main() {
  /** @type {Env} */
  const env = {
    GITHUB_EVENT_PATH: process.env.GITHUB_EVENT_PATH || '',
    GITHUB_TOKEN: process.env.GITHUB_TOKEN || '',
    GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY || '',
    GITHUB_STEP_SUMMARY: process.env.GITHUB_STEP_SUMMARY || '',
  }

  if (!env.GITHUB_TOKEN) {
    throw new Error('GITHUB_TOKEN is not set. Cannot fetch PR details.')
  }

  /**
   * @type {{
   *   action: string,
   *   pull_request: { number: number, updated_at: string },
   * }}
   */
  const event = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf-8'))
  const prNumber = event.pull_request.number

  // The event payload is a snapshot from when the workflow was triggered, so
  // labels and the head commit are read from the API instead.
  /**
   * @type {{
   *   changed_files: number,
   *   labels: Array<{ name: string }>,
   *   head: { sha: string, repo: { full_name: string } | null },
   *   base: { sha: string, repo: { full_name: string } },
   * }}
   */
  const pullRequest = await githubJson(env, `pulls/${prNumber}`)

  // head.repo is null when the fork has been deleted
  if (pullRequest.head.repo?.full_name === pullRequest.base.repo.full_name) {
    console.log('The PR branch lives in this repository. Nothing to check.')
    return
  }

  /** @type {Finding[]} */
  let findings

  if (pullRequest.changed_files > MAX_LISTED_FILES) {
    findings = [
      {
        path: `${pullRequest.changed_files} changed files`,
        reason: `only the first ${MAX_LISTED_FILES} can be inspected`,
      },
    ]
  } else {
    /** @type {ChangedFile[]} */
    const files = await githubJsonAllPages(env, `pulls/${prNumber}/files`)

    // The PR's diff is relative to the merge base, so package.json files are
    // compared against that commit and not against the tip of the base
    // branch, which can contain unrelated changes.
    /** @type {{ merge_base_commit: { sha: string } }} */
    const comparison = await githubJson(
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

  let isAcknowledged = pullRequest.labels.some(
    (label) => label.name === ACK_LABEL,
  )

  // On a push, the payload's updated_at is the time of that push. A label
  // that was added before it acknowledges older commits only, so it is
  // removed. Comparing timestamps (rather than always removing the label on
  // a push) keeps a later acknowledgement in place when this run is re-run.
  if (isAcknowledged && event.action === 'synchronize') {
    const ackLabelTime = await fetchAckLabelTime(env, prNumber)

    if (!ackLabelTime || ackLabelTime <= event.pull_request.updated_at) {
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

      console.log(
        `Removed the ${ACK_LABEL} label because it was added before the ` +
          'latest push.',
      )
      isAcknowledged = false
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

  writeSummary(
    env,
    '### This PR changes sensitive paths\n\n' +
      findingLines.join('\n') +
      '\n\nA maintainer needs to review these changes and add the ' +
      `\`${ACK_LABEL}\` label. Pushing new commits removes the label.`,
  )

  console.error(
    `::error::This PR from a fork changes ${findings.length} sensitive ` +
      `path(s). A maintainer needs to review them and add the ${ACK_LABEL} ` +
      'label. See the job summary for the list.',
  )
  process.exitCode = 1
}

// Lets the exported helpers be imported without running the check
if (
  process.argv[1] &&
  import.meta.filename === fs.realpathSync(process.argv[1])
) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}

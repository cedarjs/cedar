import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { parse as parseEnv } from 'dotenv'
import execa from 'execa'

const CREATE_COMMAND = '`npx neon@latest claim create`'

export interface ClaimableNeonDatabase {
  projectId: string
  expiresAt: Date
  /** Pooled connection string, for the app to use at runtime */
  databaseUrl: string
  /** Direct (non-pooled) connection string, for Prisma Migrate */
  directDatabaseUrl: string
}

/**
 * Creates a temporary Neon database that doesn't need a Neon account. It's
 * deleted when it expires, unless it's claimed with
 * `neon claim accept <projectId>`.
 *
 * The Neon CLI writes the connection strings to an env file, links the working
 * directory to the new database with a `.neon` file, and edits `.gitignore`.
 * It runs in a temporary directory to keep all of that out of the user's app.
 *
 * It always runs through `npx`, no matter what package manager the app uses,
 * because Yarn 1 doesn't have `dlx`, and `create-cedar-app` can be run by
 * someone who only has Yarn 1 installed globally.
 */
export async function createClaimableNeonDatabase(): Promise<ClaimableNeonDatabase> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cedar-neon-'))

  try {
    const { failed, stdout, stderr } = await execa(
      'npx',
      [
        '--yes',
        'neon@latest',
        'claim',
        'create',
        '--file',
        '.env',
        '--output',
        'json',
      ],
      { cwd: tmpDir, reject: false, stdin: 'ignore' },
    )

    if (failed) {
      throw new Error(
        `${CREATE_COMMAND} failed:\n\n` +
          (stderr || 'Could not run `npx`. Make sure npm is installed.'),
      )
    }

    const project = parseProject(stdout)
    const envPath = path.join(tmpDir, '.env')
    const env = fs.existsSync(envPath)
      ? parseEnv(fs.readFileSync(envPath, 'utf-8'))
      : {}

    // The error messages below only name what's missing, because the output and
    // the env file can contain credentials
    if (!project) {
      throw new Error(
        `${CREATE_COMMAND} did not return a project id and an expiration date`,
      )
    }

    if (!env.DATABASE_URL || !env.DATABASE_URL_UNPOOLED) {
      throw new Error(
        `${CREATE_COMMAND} did not return both DATABASE_URL and ` +
          'DATABASE_URL_UNPOOLED',
      )
    }

    return {
      ...project,
      databaseUrl: withVerifyFull(env.DATABASE_URL),
      directDatabaseUrl: withVerifyFull(env.DATABASE_URL_UNPOOLED),
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

/**
 * Neon's connection strings have `sslmode=require`. `pg` handles that the same
 * way as `verify-full`, but prints a security warning about it.
 */
function withVerifyFull(connectionString: string) {
  return connectionString.replace(
    /([?&]sslmode=)require(?=&|$)/,
    '$1verify-full',
  )
}

function parseProject(stdout: string) {
  let output: unknown

  try {
    output = JSON.parse(stdout)
  } catch {
    return undefined
  }

  if (
    !output ||
    typeof output !== 'object' ||
    !('project_id' in output) ||
    typeof output.project_id !== 'string' ||
    !output.project_id ||
    !('project_expires_at' in output) ||
    typeof output.project_expires_at !== 'string'
  ) {
    return undefined
  }

  const expiresAt = new Date(output.project_expires_at)

  if (Number.isNaN(expiresAt.getTime())) {
    return undefined
  }

  return { projectId: output.project_id, expiresAt }
}

import fs from 'node:fs'
import path from 'node:path'

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'

import {
  findLocalBin,
  getPackageManager,
  prettyPrintCedarCommand,
  resetPackageManagerCache,
} from '../packageManager.js'

vi.mock('../paths.js', () => ({
  getPaths: () => ({
    base: '/cedar-app',
  }),
}))

vi.mock('node:fs', () => ({
  default: {
    existsSync: vi.fn(),
  },
  existsSync: vi.fn(),
}))

const originalNpmConfigUserAgent = process.env.npm_config_user_agent

beforeEach(() => {
  delete process.env.npm_config_user_agent
  resetPackageManagerCache()
  vi.resetAllMocks()
})

afterEach(() => {
  if (originalNpmConfigUserAgent === undefined) {
    delete process.env.npm_config_user_agent
  } else {
    process.env.npm_config_user_agent = originalNpmConfigUserAgent
  }
})

describe('getPackageManager', () => {
  it('reads env var if present', () => {
    process.env.npm_config_user_agent =
      'npm/11.8.0 node/v24.13.1 darwin arm64 workspaces/false'

    expect(getPackageManager()).toBe('npm')
  })

  it('prefers yarn when multiple lock files are present', () => {
    vi.mocked(fs.existsSync).mockImplementation((filePath) => {
      if (filePath.toString().endsWith('pnpm-lock.yaml')) {
        return true
      } else if (filePath.toString().endsWith('package-lock.json')) {
        return true
      } else if (filePath.toString().endsWith('yarn.lock')) {
        return true
      }

      return false
    })

    expect(getPackageManager()).toBe('yarn')
  })

  it('uses pnpm when pnpm-lock.yaml is present', () => {
    vi.mocked(fs.existsSync).mockImplementation((filePath) => {
      return filePath.toString().endsWith('pnpm-lock.yaml')
    })

    expect(getPackageManager()).toBe('pnpm')
  })

  it('falls back to yarn if no lock files are present', () => {
    vi.mocked(fs.existsSync).mockReturnValue(false)

    expect(getPackageManager()).toBe('yarn')
  })
})

describe('prettyPrintCedarCommand', () => {
  it('returns the command to use for yarn', () => {
    expect(prettyPrintCedarCommand(['info'])).toBe('yarn cedar info')
  })

  it('returns the command to use for npm', () => {
    vi.mocked(fs.existsSync).mockImplementation((filePath) => {
      return filePath.toString().endsWith('package-lock.json')
    })
    expect(prettyPrintCedarCommand(['generate', 'page', 'home'])).toBe(
      'npx cedar generate page home',
    )
  })
})

describe('findLocalBin', () => {
  const appRoot = path.resolve('/cedar-app')
  const apiDir = path.join(appRoot, 'api')

  it('finds the bin in the closest node_modules/.bin', () => {
    const apiBin = path.join(apiDir, 'node_modules', '.bin', 'prisma')
    vi.mocked(fs.existsSync).mockImplementation((p) => p === apiBin)

    expect(findLocalBin('prisma', apiDir)).toBe(apiBin)
  })

  it('looks in parent directories', () => {
    const rootBin = path.join(appRoot, 'node_modules', '.bin', 'prisma')
    vi.mocked(fs.existsSync).mockImplementation((p) => p === rootBin)

    expect(findLocalBin('prisma', apiDir)).toBe(rootBin)
  })

  it('returns undefined when no node_modules/.bin has the bin', () => {
    vi.mocked(fs.existsSync).mockReturnValue(false)

    expect(findLocalBin('prisma', apiDir)).toBeUndefined()
  })
})

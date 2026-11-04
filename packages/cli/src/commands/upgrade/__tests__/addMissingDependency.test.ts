import { describe, expect, it } from 'vitest'

import { addMissingDependency } from '../upgradeHandler.js'

describe('addMissingDependency', () => {
  it('adds a missing package, keeping the section sorted', () => {
    const pkg = {
      dependencies: { '@cedarjs/api': '7.1.0', '@cedarjs/auth': '7.1.0' },
    }
    const messages: string[] = []

    const added = addMissingDependency(
      pkg,
      'dependencies',
      '@prisma/client',
      '7.11.0',
      messages,
    )

    expect(added).toBe(true)
    expect(Object.keys(pkg.dependencies)).toEqual([
      '@cedarjs/api',
      '@cedarjs/auth',
      '@prisma/client',
    ])
    expect(pkg.dependencies['@prisma/client']).toBe('7.11.0')
    expect(messages).toEqual([' - @prisma/client: added at 7.11.0'])
  })

  it('creates the section when the project has none', () => {
    const pkg: { devDependencies?: Record<string, string> } = {}

    addMissingDependency(pkg, 'devDependencies', 'prisma', '7.11.0', [])

    expect(pkg).toEqual({ devDependencies: { prisma: '7.11.0' } })
  })

  it("doesn't add a package the project declares in the other section", () => {
    const pkg = { dependencies: { prisma: '7.10.1' } }
    const messages: string[] = []

    const added = addMissingDependency(
      pkg,
      'devDependencies',
      'prisma',
      '7.11.0',
      messages,
    )

    expect(added).toBe(false)
    expect(pkg).toEqual({ dependencies: { prisma: '7.10.1' } })
    expect(messages).toEqual([])
  })

  it('moves a package to its section with onlyInField', () => {
    const pkg = {
      dependencies: { '@cedarjs/api': '7.1.0' },
      devDependencies: { '@prisma/client': '7.10.1', vitest: '4.1.12' },
    }
    const messages: string[] = []

    const added = addMissingDependency(
      pkg,
      'dependencies',
      '@prisma/client',
      '7.11.0',
      messages,
      { onlyInField: true },
    )

    expect(added).toBe(true)
    expect(pkg).toEqual({
      dependencies: { '@cedarjs/api': '7.1.0', '@prisma/client': '7.10.1' },
      devDependencies: { vitest: '4.1.12' },
    })
    expect(messages).toEqual([
      ' - @prisma/client: moved from devDependencies to dependencies',
    ])
  })
})

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import {
  getDefaultServiceName,
  opentelemetryPackages,
} from '../setupOpentelemetryHandler.js'

const packages = new Map(
  opentelemetryPackages.map((spec): [string, string] => {
    const versionSeparator = spec.lastIndexOf('@')

    return [spec.slice(0, versionSeparator), spec.slice(versionSeparator + 1)]
  }),
)

describe('opentelemetryPackages', () => {
  test('has every third-party package the setup file imports', () => {
    const template = fs.readFileSync(
      path.join(
        import.meta.dirname,
        '..',
        'templates',
        'opentelemetry.ts.template',
      ),
      'utf-8',
    )

    const importedPackages = Array.from(
      template.matchAll(/from '([^']+)'/g),
      (match) => match[1],
    ).filter((name) => !name.startsWith('@cedarjs/'))

    expect(importedPackages).toContain('@opentelemetry/sdk-node')
    expect(Array.from(packages.keys())).toEqual(
      expect.arrayContaining(importedPackages),
    )
  })

  // With two versions of the API in an app, the spans from
  // `@cedarjs/graphql-server` might not reach the SDK
  test('allows the API version that @cedarjs/graphql-server uses', () => {
    const graphqlServerPackageJson = JSON.parse(
      fs.readFileSync(
        path.join(
          import.meta.dirname,
          '../../../../../graphql-server/package.json',
        ),
        'utf-8',
      ),
    )
    const version = graphqlServerPackageJson.dependencies['@opentelemetry/api']
    const [major, minor] = version.split('.')

    expect(packages.get('@opentelemetry/api')).toBe(`~${major}.${minor}.0`)
  })
})

describe('getDefaultServiceName', () => {
  let projectRoot: string

  beforeEach(() => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cedar-otel-'))
    projectRoot = path.join(tmpDir, "kris's app")
    fs.mkdirSync(projectRoot)
  })

  afterEach(() => {
    fs.rmSync(path.dirname(projectRoot), { recursive: true })
  })

  function writePackageJson(packageJson: { name?: string }) {
    fs.writeFileSync(
      path.join(projectRoot, 'package.json'),
      JSON.stringify(packageJson),
    )
  }

  test('uses the name in package.json', () => {
    writePackageJson({ name: '@acme/shop' })

    expect(getDefaultServiceName(projectRoot)).toBe('@acme/shop')
  })

  test('uses the directory name when package.json has no name', () => {
    writePackageJson({})

    expect(getDefaultServiceName(projectRoot)).toBe('kris-s-app')
  })
})

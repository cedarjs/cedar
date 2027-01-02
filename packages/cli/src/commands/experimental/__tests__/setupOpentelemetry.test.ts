import fs from 'node:fs'
import path from 'node:path'

import { expect, test } from 'vitest'

import { opentelemetryPackages } from '../setupOpentelemetryHandler.js'

test('installs every third-party package the setup file imports', () => {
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
  expect(opentelemetryPackages).toEqual(
    expect.arrayContaining(importedPackages),
  )
})

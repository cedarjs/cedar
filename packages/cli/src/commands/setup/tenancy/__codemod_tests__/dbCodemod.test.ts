import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { describe, it, expect } from 'vitest'

import { runTransform } from '../../../../lib/runTransform.js'
import { formatCode } from '../../../../testUtils/index.js'

describe('tenancy dbCodemod', () => {
  it('wraps the default db.ts export in createTenancyExtension', async () => {
    await matchTransformSnapshot('dbCodemod', 'defaultDb')
  })

  it('chains onto an existing $extends call (e.g. uploads)', async () => {
    await matchTransformSnapshot('dbCodemod', 'uploadsDb')
  })

  it('throws CEDAR_CODEMOD_ERR_OLD_FORMAT for the inline new PrismaClient() shape', async () => {
    const transformResult = await runTransform({
      transformPath: path.join(__dirname, '../dbCodemod.ts'), // Use TS here!
      targetPaths: [
        path.join(__dirname, '../__testfixtures__/oldFormat.input.ts'),
      ],
    })

    expect(transformResult.error).toContain('ERR_OLD_FORMAT')
  })

  it('leaves the type argument out of a JavaScript file', async () => {
    const tempDir = fs.mkdtempSync(
      path.join(fs.realpathSync(os.tmpdir()), 'cedar-test-'),
    )
    const tempFilePath = path.join(tempDir, 'db.js')

    fs.copyFileSync(
      path.join(__dirname, '../__testfixtures__/defaultDb.input.ts'),
      tempFilePath,
    )

    await runTransform({
      transformPath: path.join(__dirname, '../dbCodemod.ts'),
      targetPaths: [tempFilePath],
    })

    const output = fs.readFileSync(tempFilePath, 'utf-8')

    expect(output).toContain('$extends(createTenancyExtension({')
    expect(output).not.toContain('typeof prismaClient')

    fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {})
  })

  it('emits a tenantField option when one is passed through options', async () => {
    const tempDir = fs.mkdtempSync(
      path.join(fs.realpathSync(os.tmpdir()), 'cedar-test-'),
    )
    const tempFilePath = path.join(tempDir, 'db.ts')

    fs.copyFileSync(
      path.join(__dirname, '../__testfixtures__/customTenantFieldDb.input.ts'),
      tempFilePath,
    )

    await runTransform({
      transformPath: path.join(__dirname, '../dbCodemod.ts'),
      targetPaths: [tempFilePath],
      options: {
        verbose: 1,
        print: true,
        tenantField: 'accountId',
      },
    })

    const transformedContent = fs.readFileSync(tempFilePath, 'utf-8')
    const expectedOutput = fs.readFileSync(
      path.join(__dirname, '../__testfixtures__/customTenantFieldDb.output.ts'),
      'utf-8',
    )

    expect(await formatCode(transformedContent)).toEqual(
      await formatCode(expectedOutput),
    )

    fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {})
  })

  it('adds the models in the globalModels option to allExcept', async () => {
    const tempDir = fs.mkdtempSync(
      path.join(fs.realpathSync(os.tmpdir()), 'cedar-test-'),
    )
    const tempFilePath = path.join(tempDir, 'db.ts')

    fs.copyFileSync(
      path.join(__dirname, '../__testfixtures__/defaultDb.input.ts'),
      tempFilePath,
    )

    await runTransform({
      transformPath: path.join(__dirname, '../dbCodemod.ts'),
      targetPaths: [tempFilePath],
      options: { globalModels: ['userSession', 'oAuth'] },
    })

    const formatted = await formatCode(fs.readFileSync(tempFilePath, 'utf-8'))

    expect(formatted).toContain(
      await formatCode(
        "allExcept: ['user', 'organization', 'membership', 'userSession', 'oAuth']",
      ).then((code) => code.trim().replace(/;$/, '')),
    )

    fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {})
  })
})

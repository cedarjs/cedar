import fs from 'node:fs'
import path from 'path'

import { standardAuthHandler } from '@cedarjs/cli-helpers/auth/setupHelpers'
import { isTypeScriptProject } from '@cedarjs/cli-helpers/project'

import type { Args } from './setup.js'

const { version } = JSON.parse(
  fs.readFileSync(
    path.resolve(import.meta.dirname, '../package.json'),
    'utf-8',
  ),
)

export async function handler({ force: forceArg, verbose }: Args) {
  const authFilename = isTypeScriptProject() ? 'auth.ts' : 'auth.js'

  standardAuthHandler({
    basedir: import.meta.dirname,
    forceArg,
    verbose,
    provider: 'custom',
    webPackages: [`@cedarjs/auth@${version}`],
    notes: [
      'Done! But you have a little more work to do.',
      "You'll have to write the actual implementation yourself.",
      `Take a look in ${authFilename}, and for a full walkthrough`,
      'see https://cedarjs.com/docs/auth/custom.',
    ],
  })
}

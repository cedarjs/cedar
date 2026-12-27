import fs from 'node:fs'
import path from 'path'

import { standardAuthHandler } from '@cedarjs/cli-helpers/auth/setupHelpers'

import type { Args } from './setup.js'

const { version } = JSON.parse(
  fs.readFileSync(
    path.resolve(import.meta.dirname, '../package.json'),
    'utf-8',
  ),
)

export const handler = async ({ force: forceArg, verbose }: Args) => {
  standardAuthHandler({
    basedir: import.meta.dirname,
    forceArg,
    verbose,
    provider: 'supabase',
    authDecoderImport: `import { authDecoder } from '@cedarjs/auth-supabase-api'`,
    apiPackages: [`@cedarjs/auth-supabase-api@${version}`],
    webPackages: [
      `@cedarjs/auth-supabase-web@${version}`,
      '@supabase/supabase-js@^2',
    ],
    notes: [
      "You'll need to add two env vars to your .env file:",
      '',
      '```bash title=".env"',
      'SUPABASE_URL="..."',
      'SUPABASE_KEY="..."',
      '```',
      '',
      'If your Supabase project signs access tokens with the legacy JWT secret',
      '(HS256), you also need to add `SUPABASE_JWT_SECRET="..."`. New projects',
      "use asymmetric signing keys and don't need it.",
      '',
      "You can find their values on your Supabase app's dashboard.",
      'Be sure to include `SUPABASE_URL` and `SUPABASE_KEY` in the `includeEnvironmentVariables` array in cedar.toml:',
      '',
      '```toml title="cedar.toml"',
      'includeEnvironmentVariables = [',
      '  "SUPABASE_URL",',
      '  "SUPABASE_KEY",',
      ']',
      '```',
      '',
      'Also see https://cedarjs.com/docs/auth/supabase for a full walkthrough.',
    ],
  })
}

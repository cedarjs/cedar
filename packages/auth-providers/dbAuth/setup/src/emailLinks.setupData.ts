import fs from 'node:fs'
import path from 'node:path'

import { colors } from '@cedarjs/cli-helpers/colors'
import { getPaths } from '@cedarjs/cli-helpers/paths'

import { addModels, hasModel } from './shared.js'

const EMAIL_LINK_MODEL = `
model EmailLink {
  tokenHash String   @id
  email     String
  expiresAt DateTime

  @@index([email])
  @@index([expiresAt])
}
`

/**
 * Adds the model that email links are saved in. It has no relations, so it can be
 * added to any schema, also when the user adds the other models by hand.
 *
 * `notes` gets what's left for the user to do.
 */
export function createEmailLinkModelTask(notes: string[]) {
  return {
    title: 'Creating model `EmailLink`...',
    task: async () => {
      notes.push('', colors.warning('Email links:'))

      if (!(await hasModel('EmailLink'))) {
        await addModels(EMAIL_LINK_MODEL, 'emailLink.prisma')

        notes.push(
          'An `EmailLink` model was added to your schema. Migrate your db before you',
          'try to log in with a link:',
          '',
          '  yarn cedar prisma migrate dev',
          '',
        )
      }

      if (authFunctionUsesEmailLinks()) {
        notes.push(
          'During development the links are printed in the terminal. Before you',
          'deploy, change `emailLinkOptions.handler()` in your auth function to',
          'send them by email.',
        )
      } else {
        notes.push(
          'Your auth function was not overwritten, so you have to turn on email',
          'links in it yourself, and then run `yarn cedar generate dbAuth` for the',
          'pages. See https://cedarjs.com/docs/auth/dbauth#email-links',
        )
      }
    },
  }
}

function authFunctionUsesEmailLinks() {
  return ['auth.ts', 'auth.js']
    .map((file) => path.join(getPaths().api.functions, file))
    .some(
      (file) =>
        fs.existsSync(file) &&
        /^\s*emailLink\s*[:,](?!\s*\{\s*enabled:\s*false\b)/m.test(
          fs.readFileSync(file, 'utf-8'),
        ),
    )
}

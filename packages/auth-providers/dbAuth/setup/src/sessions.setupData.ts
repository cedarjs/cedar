import fs from 'node:fs'
import path from 'node:path'

import { getPaths } from '@cedarjs/cli-helpers/paths'

/** The model that `createSessions()` in `api/src/lib/auth` saves sessions in */
export const USER_SESSION_MODEL = `
model UserSession {
  id        String   @id
  userId    String
  user      User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  userAgent String?
  createdAt DateTime @default(now())
  expiresAt DateTime

  @@index([userId])
}
`

/** For the notes printed to users who add the database models by hand */
export const userSessionNotes = [
  '',
  'You will also need a `UserSession` model. dbAuth keeps track of where your',
  'users are logged in with it, so that sessions can be ended:',
  '',
  ...USER_SESSION_MODEL.trim()
    .split('\n')
    .map((line) => (line ? `  ${line}` : '')),
  '',
  "Don't forget to add the inverse relation to `User`:",
  '',
  '  sessions UserSession[]',
  '',
  'If the `id` of your `User` model is an `Int`, `userId` has to be one too.',
]

const DIRECTIVE_IMPORTS =
  "import { createValidatorDirective } from '@cedarjs/graphql-server'"

const DIRECTIVE_AUTH_IMPORT =
  "import { requireAuth as applicationRequireAuth } from 'src/lib/auth'"

// What comes before this is different in TypeScript and JavaScript
const DIRECTIVE_VALIDATE = `({ directiveArgs }) => {
  const { roles } = directiveArgs
  applicationRequireAuth({ roles })
}
`

const DIRECTIVE_VALIDATE_WITH_SESSIONS = `({ directiveArgs, info }) => {
  const { roles } = directiveArgs
  applicationRequireAuth({ roles })

  // Subscriptions and live queries stay open, and this runs again for every
  // result they send. The user's session can have ended since they started
  const operation = info?.operation
  const staysOpen =
    operation?.operation === 'subscription' ||
    operation?.directives?.some(({ name }) => name.value === 'live')

  if (staysOpen) {
    return requireCurrentSession()
  }
}

async function requireCurrentSession() {
  if (!(await sessions.current(context.request))) {
    throw new AuthenticationError("You don't have permission to do that.")
  }
}
`

/**
 * Makes the `@requireAuth` directive check that the session hasn't ended before a
 * subscription or a live query sends a result. Only changes a directive that looks
 * like it does in a new app
 */
export const requireAuthDirectiveTask = {
  title: 'Making @requireAuth check the session of open subscriptions...',
  task: (_ctx: unknown, task: { skip: (message: string) => void }) => {
    if (!libAuthExportsSessions()) {
      task.skip('Your api/src/lib/auth file does not export `sessions`')
      return
    }

    const directivePath = ['ts', 'js']
      .map((ext) =>
        path.join(
          getPaths().api.directives,
          'requireAuth',
          `requireAuth.${ext}`,
        ),
      )
      .find((filePath) => fs.existsSync(filePath))

    if (!directivePath) {
      task.skip('No requireAuth directive found')
      return
    }

    const content = fs.readFileSync(directivePath, 'utf-8')

    if (content.includes('sessions.current(')) {
      task.skip('The requireAuth directive already checks the session')
      return
    }

    const isUnchanged = [
      DIRECTIVE_IMPORTS,
      DIRECTIVE_AUTH_IMPORT,
      DIRECTIVE_VALIDATE,
    ].every((code) => content.includes(code))

    if (!isUnchanged) {
      task.skip(
        'Keeping the customized requireAuth directive as is. If you use ' +
          'subscriptions or live queries, see ' +
          'https://cedarjs.com/docs/auth/dbauth#subscriptions-and-live-queries',
      )
      return
    }

    fs.writeFileSync(
      directivePath,
      content
        .replace(
          DIRECTIVE_IMPORTS,
          'import {\n' +
            '  AuthenticationError,\n' +
            '  createValidatorDirective,\n' +
            "} from '@cedarjs/graphql-server'",
        )
        .replace(
          DIRECTIVE_AUTH_IMPORT,
          'import { requireAuth as applicationRequireAuth, sessions } from ' +
            "'src/lib/auth'",
        )
        .replace(DIRECTIVE_VALIDATE, () => DIRECTIVE_VALIDATE_WITH_SESSIONS),
    )
  },
}

/** Does the `auth` file in the api side's `lib` directory export `sessions`? */
export function libAuthExportsSessions() {
  return ['ts', 'js'].some((ext) => {
    const libAuthPath = path.join(getPaths().api.lib, `auth.${ext}`)

    return (
      fs.existsSync(libAuthPath) &&
      /^export const sessions\b/m.test(fs.readFileSync(libAuthPath, 'utf-8'))
    )
  })
}

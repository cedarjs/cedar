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

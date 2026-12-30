import crypto from 'node:crypto'
import path from 'node:path'

import type { AuthGeneratorCtx } from '@cedarjs/cli-helpers/auth/setupHelpers'
import { colors } from '@cedarjs/cli-helpers/colors'
import { getPaths } from '@cedarjs/cli-helpers/paths'
import { addEnvVarTask } from '@cedarjs/cli-helpers/project'

import { USER_SESSION_MODEL, userSessionNotes } from './sessions.setupData.js'
import { addModels, functionsPath, hasModel, libPath } from './shared.js'

const secret = crypto.randomBytes(32).toString('base64')

export const extraTask = addEnvVarTask(
  'SESSION_SECRET',
  secret,
  'Used to encrypt/decrypt session cookies. Change this value and re-deploy ' +
    'to log out all users of your app at once.',
)

export const createUserModelTask = {
  title: 'Creating model `User`...',
  task: async (ctx: AuthGeneratorCtx) => {
    const hasUserModel = await hasModel('User')

    if (hasUserModel && !ctx.force) {
      throw new Error('User model already exists')
    }

    addModels(`
model User {
  id                  String    @id @default(uuid(7))
  email               String    @unique
  hashedPassword      String
  salt                String
  resetToken          String?
  resetTokenExpiresAt DateTime?
  sessions            UserSession[]
  createdAt           DateTime  @default(now())
  updatedAt           DateTime  @updatedAt
}
${USER_SESSION_MODEL}`)
  },
}

// any notes to print out when the job is done
export const notes = [
  `${colors.warning('Done! But you have a little more work to do:')}\n`,
  'You will need to add a couple of fields to your User table in order',
  'to store a hashed password and salt:',
  '',
  '  model User {',
  '    id                  String  @id @default(uuid(7))',
  '    email               String  @unique',
  '    hashedPassword      String    // <─┐',
  '    salt                String    // <─┼─ add these lines',
  '    resetToken          String?   // <─┤',
  '    resetTokenExpiresAt DateTime? // <─┘',
  '  }',
  ...userSessionNotes,
  '',
  'If you already have existing user records you will need to provide',
  'a default value for `hashedPassword` and `salt` or Prisma complains, so',
  'change those to: ',
  '',
  '  hashedPassword String @default("")',
  '  salt           String @default("")',
  '',
  'If you expose any of your user data via GraphQL be sure to exclude',
  '`hashedPassword` and `salt` (or whatever you named them) from the',
  'SDL file that defines the fields for your user.',
  '',
  "You'll need to let Cedar know what fields you're using for your users'",
  "`id` and `username` fields. In this case we're using `id` and `email`,",
  'so update those in the `authFields` config in',
  `\`${functionsPath}/auth.js\`. This is also the place to tell Cedar if`,
  'you used a different name for the `hashedPassword`, `salt`,',
  '`resetToken` or `resetTokenExpiresAt`, fields:`',
  '',
  '  authFields: {',
  "    id: 'id',",
  "    username: 'email',",
  "    hashedPassword: 'hashedPassword',",
  "    salt: 'salt',",
  "    resetToken: 'resetToken',",
  "    resetTokenExpiresAt: 'resetTokenExpiresAt',",
  '  },',
  '',
  "To get the actual user that's logged in, take a look at `getCurrentUser()`",
  `in \`${libPath}/auth.js\`. We default it to something simple, but you may`,
  'use different names for your model or unique ID fields, in which case you',
  'need to update those calls (instructions are in the comment above the code).',
  '',
  'Finally, we created a SESSION_SECRET environment variable for you in',
  `${path.join(getPaths().base, '.env')}. This value should NOT be checked`,
  'into version control and should be unique for each environment you',
  'deploy to. If you ever need to log everyone out of your app at once',
  'change this secret to a new value and deploy. To create a new secret, run:',
  '',
  '  yarn cedar generate secret',
  '',
]

export const notesCreatedUserModel = [
  `${colors.warning('Done! But you have a little more work to do:')}\n`,
  'If you expose any of your user data via GraphQL be sure to exclude',
  '`hashedPassword` and `salt` (or whatever you named them) from the',
  'SDL file that defines the fields for your user.',
  '',
  "To get the actual user that's logged in, take a look at `getCurrentUser()`",
  `in \`${libPath}/auth.js\`. We default it to something simple, but you may`,
  'use different names for your model or unique ID fields, in which case you',
  'need to update those calls (instructions are in the comment above the code).',
  '',
  'Finally, we created a SESSION_SECRET environment variable for you in',
  `${path.join(getPaths().base, '.env')}. This value should NOT be checked`,
  'into version control and should be unique for each environment you',
  'deploy to. If you ever need to log everyone out of your app at once',
  'change this secret to a new value and deploy. To create a new secret, run:',
  '',
  '  yarn cedar generate secret',
  '',
  "New User and UserSession models were added to your schema. Don't forget to",
  'migrate your db before you try using dbAuth:',
  '',
  '  yarn cedar prisma migrate dev',
  '',
]

export const noteGenerate = [
  '',
  "Need simple Login, Signup and Forgot Password pages? We've got a generator",
  'for those as well:',
  '',
  '  yarn cedar generate dbAuth',
]

export const noteSiteUrl = [
  '',
  'Links to reset a password, passkeys and OAuth need the address of your site.',
  'Netlify and Vercel provide it. On other hosts, set the SITE_URL environment',
  'variable when you deploy, for example SITE_URL=https://example.com',
]

export const notePrivateSet = [
  '',
  'Ready to protect a route? Wrap it in `<PrivateSet>` in Routes.tsx:',
  '',
  '  <PrivateSet unauthenticated="login">',
  '    <Route path="/admin" page={AdminPage} name="admin" />',
  '  </PrivateSet>',
]

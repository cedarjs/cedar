import path from 'node:path'

import type { AuthGeneratorCtx } from '@cedarjs/cli-helpers/auth/setupHelpers'
import { colors } from '@cedarjs/cli-helpers/colors'
import { getPaths } from '@cedarjs/cli-helpers/paths'

import { USER_SESSION_MODEL, userSessionNotes } from './sessions.setupData.js'
import { addModels, functionsPath, hasModel, libPath } from './shared.js'

// copy some identical values from dbAuth provider
export { extraTask } from './setupData.js'

// required packages to install on the web side
export const webPackages = ['@simplewebauthn/browser@^13']

// required packages to install on the api side
export const apiPackages = ['@simplewebauthn/server@^13']

export const createUserModelTask = {
  title: 'Creating model `User`...',
  task: async (ctx: AuthGeneratorCtx) => {
    const hasUserModel = await hasModel('User')

    if (hasUserModel && !ctx.force) {
      throw new Error('User model already exists')
    }

    addModels(`
model User {
  id                  String    @id @default(uuid())
  email               String    @unique
  hashedPassword      String
  salt                String
  resetToken          String?
  resetTokenExpiresAt DateTime?
  webAuthnChallenge   String? @unique
  webAuthnUserHandle  String?
  credentials         UserCredential[]
  sessions            UserSession[]
  createdAt           DateTime @default(now())
  updatedAt           DateTime @updatedAt
}

model UserCredential {
  id         String  @id
  userId     String
  user       User    @relation(fields: [userId], references: [id])
  publicKey  Bytes
  transports String?
  counter    BigInt
  aaguid     String?
  name       String?
  createdAt  DateTime @default(now())
}
${USER_SESSION_MODEL}`)
  },
}

// any notes to print out when the job is done
export const notes = [
  `${colors.warning('Done! But you have a little more work to do:')}\n`,
  'You will need to add a couple of fields to your User table in order',
  'to store a hashed password, salt, reset token, and to connect it to',
  'a new UserCredential model to keep track of any devices used with',
  'WebAuthn authentication:',
  '',
  '  model User {',
  '    id                  String  @id @default(uuid())',
  '    email               String  @unique',
  '    hashedPassword      String',
  '    salt                String',
  '    resetToken          String?',
  '    resetTokenExpiresAt DateTime?',
  '    webAuthnChallenge   String? @unique',
  '    webAuthnUserHandle  String?',
  '    credentials         UserCredential[]',
  '  }',
  '',
  '  model UserCredential {',
  '    id         String  @id',
  '    userId     String',
  '    user       User    @relation(fields: [userId], references: [id])',
  '    publicKey  Bytes',
  '    transports String?',
  '    counter    BigInt',
  '    aaguid     String?',
  '    name       String?',
  '    createdAt  DateTime @default(now())',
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
  "    challenge: 'webAuthnChallenge',",
  "    userHandle: 'webAuthnUserHandle',",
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

export const noteGenerate = [
  '',
  'Need simple Login, Signup, Forgot Password pages and WebAuthn prompts?',
  "We've got a generator for those as well:",
  '',
  '  yarn cedar generate dbAuth',
]

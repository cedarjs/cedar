import { gql } from 'graphql-tag'

import type { ValidatorDirectiveFunc } from '@cedarjs/graphql-server'
import {
  AuthenticationError,
  createValidatorDirective,
} from '@cedarjs/graphql-server'

import { requireAuth as applicationRequireAuth, sessions } from 'src/lib/auth'

export const schema = gql`
  """
  Use to check whether or not a user is authenticated and is associated
  with an optional set of roles.
  """
  directive @requireAuth(roles: [String]) on FIELD_DEFINITION
`

type RequireAuthValidate = ValidatorDirectiveFunc<{ roles?: string[] }>

const validate: RequireAuthValidate = ({ directiveArgs, info }) => {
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

const requireAuth = createValidatorDirective(schema, validate)

export default requireAuth

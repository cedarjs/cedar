import { context } from '@cedarjs/context'

import { OwnershipError } from './errors.js'

/**
 * The id of the signed-in user, or `undefined` when nobody is signed in. Throws
 * for a `currentUser` without a string id, since its rows can't be found.
 */
export function getCurrentUserId(): string | undefined {
  const currentUser: unknown = context.currentUser

  if (!currentUser) {
    return undefined
  }

  const id =
    typeof currentUser === 'object' && 'id' in currentUser
      ? currentUser.id
      : undefined

  if (typeof id !== 'string') {
    throw new OwnershipError(
      id === undefined || id === null
        ? 'The current user has no `id`. Return it from `getCurrentUser` in ' +
            'api/src/lib/auth, because rows are found by their owner.'
        : `The current user's \`id\` is a ${typeof id}, and has to be a ` +
            'string. See https://cedarjs.com/docs/tenancy#string-user-ids for ' +
            'how to change it.',
    )
  }

  return id
}

/** The id of the signed-in user. Throws when nobody is signed in. */
export function requireCurrentUserId(): string {
  const id = getCurrentUserId()

  if (id === undefined) {
    throw new OwnershipError(
      'Nobody is signed in. Add `@requireAuth` to the query or mutation that ' +
        'needs a user.',
    )
  }

  return id
}

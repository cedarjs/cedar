/**
 * Thrown when a query could reach another user's rows, or when there is no
 * current user to say whose rows a query is for.
 */
export class OwnershipError extends Error {
  name = 'OwnershipError'
}

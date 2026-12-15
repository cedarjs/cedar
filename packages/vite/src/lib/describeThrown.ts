/**
 * Returns the message to log for a value an API function threw. Functions can
 * throw anything, so besides an `Error`, a string or an object with a string
 * `message` is used as is. For any other value, the message says which
 * function threw it.
 */
export function describeThrown(thrown: unknown, routeName: string): string {
  if (thrown instanceof Error) {
    return thrown.message
  }

  if (typeof thrown === 'string') {
    return thrown
  }

  if (
    typeof thrown === 'object' &&
    thrown !== null &&
    'message' in thrown &&
    typeof thrown.message === 'string'
  ) {
    return thrown.message
  }

  return `Function "${routeName}" threw a value that is not an Error`
}

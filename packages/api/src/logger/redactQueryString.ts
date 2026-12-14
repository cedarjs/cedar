const REDACTED_VALUE = '[Redacted]'

function redactParameterValue(parameter: string) {
  const valueStart = parameter.indexOf('=')

  if (valueStart === -1) {
    return parameter
  }

  return `${parameter.slice(0, valueStart)}=${REDACTED_VALUE}`
}

/**
 * Replaces every query-string value in `url` with `[Redacted]` and keeps the
 * path and the keys, so a log line shows which parameters a request had
 * without the tokens or other values they carried.
 *
 * @example
 * redactQueryString('/unsubscribe?token=abc&list=news')
 * // => '/unsubscribe?token=[Redacted]&list=[Redacted]'
 */
export function redactQueryString(url: string) {
  const queryStart = url.indexOf('?')

  if (queryStart === -1) {
    return url
  }

  const path = url.slice(0, queryStart)
  const query = url.slice(queryStart + 1)
  const redactedQuery = query.split('&').map(redactParameterValue).join('&')

  return `${path}?${redactedQuery}`
}

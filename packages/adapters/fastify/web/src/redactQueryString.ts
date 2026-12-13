const REDACTED_VALUE = '[Redacted]'

function redactParameterValue(parameter: string) {
  const valueStart = parameter.indexOf('=')

  if (valueStart === -1) {
    return parameter
  }

  return `${parameter.slice(0, valueStart)}=${REDACTED_VALUE}`
}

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

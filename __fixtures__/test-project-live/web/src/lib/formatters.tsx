import React from 'react'

import humanize from 'humanize-string'

const MAX_STRING_LENGTH = 150

// In the user's language and time zone, for example "Jan 20, 2027, 3:45 PM"
const DATE_TIME_FORMAT = { dateStyle: 'medium', timeStyle: 'short' } as const

export const formatEnum = (values: string | string[] | null | undefined) => {
  let output = ''

  if (Array.isArray(values)) {
    const humanizedValues = values.map((value) => humanize(value))
    output = humanizedValues.join(', ')
  } else if (typeof values === 'string') {
    output = humanize(values)
  }

  return output
}

export const jsonDisplay = (obj: unknown) => {
  return (
    <pre>
      <code>{JSON.stringify(obj, null, 2)}</code>
    </pre>
  )
}

export const truncate = (value: string | number | null | undefined) => {
  const text = value?.toString()

  if (!text) {
    return ''
  }

  return (
    <span title={text}>
      {text.length > MAX_STRING_LENGTH
        ? text.substring(0, MAX_STRING_LENGTH) + '...'
        : text}
    </span>
  )
}

export const jsonTruncate = (obj: unknown) => {
  return truncate(JSON.stringify(obj, null, 2))
}

export function timeTag(dateTime: string | undefined | null) {
  let output: string | React.JSX.Element = ''

  if (dateTime) {
    output = (
      <time dateTime={dateTime} title={dateTime}>
        {new Date(dateTime).toLocaleString(undefined, DATE_TIME_FORMAT)}
      </time>
    )
  }

  return output
}

export const checkboxInputTag = (checked: boolean | null | undefined) => {
  return <input type="checkbox" checked={!!checked} disabled />
}

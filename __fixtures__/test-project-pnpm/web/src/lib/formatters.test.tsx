import { render, screen } from '@cedarjs/testing/web'

import {
  formatEnum,
  jsonTruncate,
  truncate,
  timeTag,
  timeTagWithSeconds,
  jsonDisplay,
  checkboxInputTag,
} from './formatters.js'

describe('formatEnum', () => {
  it('handles nullish values', () => {
    expect(formatEnum(null)).toEqual('')
    expect(formatEnum('')).toEqual('')
    expect(formatEnum(undefined)).toEqual('')
  })

  it('formats a list of values', () => {
    expect(
      formatEnum(['RED', 'ORANGE', 'YELLOW', 'GREEN', 'BLUE', 'VIOLET'])
    ).toEqual('Red, Orange, Yellow, Green, Blue, Violet')
  })

  it('formats a single value', () => {
    expect(formatEnum('DARK_BLUE')).toEqual('Dark blue')
  })

  it('returns an empty string for values of the wrong type (for JS projects)', () => {
    // @ts-expect-error - Testing JS scenario
    expect(formatEnum(5)).toEqual('')
  })
})

describe('truncate', () => {
  it('truncates really long strings', () => {
    const longString = 'na '.repeat(1000) + 'batman'
    render(<div>{truncate(longString)}</div>)

    // The title has the full value
    expect(screen.getByTitle(longString)).not.toHaveTextContent(/batman/)
  })

  it('does not modify short strings', () => {
    render(<div>{truncate('Short strinG')}</div>)

    expect(screen.getByTitle('Short strinG')).toHaveTextContent(
      /^Short strinG$/
    )
  })

  it('adds ... to the end of truncated strings', () => {
    const longString = 'repeat'.repeat(1000)
    render(<div>{truncate(longString)}</div>)

    expect(screen.getByTitle(longString)).toHaveTextContent(/\w\.\.\.$/)
  })

  it('accepts numbers', () => {
    render(
      <>
        {truncate(123)}
        {truncate(0)}
      </>
    )

    expect(screen.getByText('123')).toBeInTheDocument()
    expect(screen.getByText('0')).toBeInTheDocument()
  })

  it('handles arguments of invalid type', () => {
    // @ts-expect-error - Testing JS scenario
    render(<div>{truncate(false)}</div>)
    expect(screen.getByText('false')).toBeInTheDocument()

    expect(truncate(undefined)).toEqual('')
    expect(truncate(null)).toEqual('')
  })
})

describe('jsonTruncate', () => {
  it('truncates large json structures', () => {
    const output = jsonTruncate({
      foo: 'foo',
      bar: 'bar',
      baz: 'baz',
      kittens: 'kittens meow',
      bazinga: 'Sheldon',
      nested: {
        foobar: 'I have no imagination',
        two: 'Second nested item',
      },
      five: 5,
      bool: false,
    })
    const { container } = render(<div>{output}</div>)

    expect(container).toHaveTextContent(/.+\n.+\w\.\.\.$/s, {
      normalizeWhitespace: false,
    })
  })
})

describe('timeTag', () => {
  it('renders a date, without seconds', () => {
    const isoString = '1970-08-20T12:00:34.000Z'

    render(<div>{timeTag(isoString)}</div>)

    // The title has the exact time
    expect(screen.getByTitle(isoString)).toHaveTextContent(
      new Date(isoString).toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }),
      { normalizeWhitespace: false }
    )
  })

  it('can take an empty input string', async () => {
    expect(timeTag('')).toEqual('')
  })
})

describe('timeTagWithSeconds', () => {
  it('renders a date, with seconds', () => {
    const isoString = '1970-08-20T12:00:34.000Z'

    render(<div>{timeTagWithSeconds(isoString)}</div>)

    expect(screen.getByTitle(isoString)).toHaveTextContent(
      new Date(isoString).toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle: 'medium',
      }),
      { normalizeWhitespace: false }
    )
  })
})

describe('jsonDisplay', () => {
  it('produces the correct output', () => {
    expect(
      jsonDisplay({
        title: 'TOML Example (but in JSON)',
        database: {
          data: [['delta', 'phi'], [3.14]],
          enabled: true,
          ports: [8000, 8001, 8002],
          temp_targets: {
            case: 72.0,
            cpu: 79.5,
          },
        },
        owner: {
          dob: '1979-05-27T07:32:00-08:00',
          name: 'Tom Preston-Werner',
        },
        servers: {
          alpha: {
            ip: '10.0.0.1',
            role: 'frontend',
          },
          beta: {
            ip: '10.0.0.2',
            role: 'backend',
          },
        },
      })
    ).toMatchInlineSnapshot(`
      <pre>
        <code>
          {
        "title": "TOML Example (but in JSON)",
        "database": {
          "data": [
            [
              "delta",
              "phi"
            ],
            [
              3.14
            ]
          ],
          "enabled": true,
          "ports": [
            8000,
            8001,
            8002
          ],
          "temp_targets": {
            "case": 72,
            "cpu": 79.5
          }
        },
        "owner": {
          "dob": "1979-05-27T07:32:00-08:00",
          "name": "Tom Preston-Werner"
        },
        "servers": {
          "alpha": {
            "ip": "10.0.0.1",
            "role": "frontend"
          },
          "beta": {
            "ip": "10.0.0.2",
            "role": "backend"
          }
        }
      }
        </code>
      </pre>
    `)
  })
})

describe('checkboxInputTag', () => {
  it('can be checked', () => {
    render(checkboxInputTag(true))
    expect(screen.getByRole('checkbox')).toBeChecked()
  })

  it('can be unchecked', () => {
    render(checkboxInputTag(false))
    expect(screen.getByRole('checkbox')).not.toBeChecked()
  })

  it('is disabled when checked', () => {
    render(checkboxInputTag(true))
    expect(screen.getByRole('checkbox')).toBeDisabled()
  })

  it('is disabled when unchecked', () => {
    render(checkboxInputTag(false))
    expect(screen.getByRole('checkbox')).toBeDisabled()
  })
})

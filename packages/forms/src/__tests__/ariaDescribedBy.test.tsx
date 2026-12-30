import React from 'react'

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import {
  CheckboxField,
  FieldError,
  Form,
  SelectField,
  Submit,
  TextAreaField,
  TextField,
} from '../index'

const field = {
  name: 'field',
  'data-testid': 'field',
  validation: { required: 'Fill this in' },
}

const save = () => userEvent.click(screen.getByText('Save'))

describe('aria-describedby', () => {
  it.each([
    ['TextField', <TextField key="field" {...field} />],
    ['TextAreaField', <TextAreaField key="field" {...field} />],
    ['CheckboxField', <CheckboxField key="field" {...field} />],
    [
      'SelectField',
      <SelectField key="field" {...field}>
        <option value="">Pick one</option>
      </SelectField>,
    ],
  ])('points a %s to its error', async (_name, element) => {
    render(
      <Form>
        {element}
        <FieldError name="field" />
        <Submit>Save</Submit>
      </Form>,
    )

    await save()

    await waitFor(() =>
      expect(screen.getByTestId('field')).toHaveAccessibleDescription(
        'Fill this in',
      ),
    )
  })

  it('keeps what the app passes, also when the error is gone', async () => {
    render(
      <Form>
        <p id="help">Your full name.</p>
        <TextField {...field} aria-describedby="help field-error" />
        <FieldError name="field" id="field-error" />
        <Submit>Save</Submit>
      </Form>,
    )

    const input = screen.getByTestId('field')

    await save()
    await screen.findByText('Fill this in')
    expect(input).toHaveAttribute('aria-describedby', 'help field-error')

    await userEvent.type(input, 'a')
    await waitFor(() =>
      expect(screen.queryByText('Fill this in')).not.toBeInTheDocument(),
    )
    expect(input).toHaveAttribute('aria-describedby', 'help field-error')
  })

  it('is only set with `render` if the id is used', async () => {
    render(
      <Form>
        <TextField {...field} name="a" data-testid="a" />
        <FieldError
          name="a"
          render={({ id, message }) => <b id={id}>{message}</b>}
        />
        <TextField {...field} name="b" data-testid="b" />
        <FieldError name="b" render={({ message }) => <i>{message}</i>} />
        <Submit>Save</Submit>
      </Form>,
    )

    await save()

    await waitFor(() =>
      expect(screen.getByTestId('a')).toHaveAccessibleDescription(
        'Fill this in',
      ),
    )
    expect(screen.getByTestId('b')).not.toHaveAttribute('aria-describedby')
  })
})

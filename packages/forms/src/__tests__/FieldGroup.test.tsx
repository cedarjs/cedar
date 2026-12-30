import React from 'react'

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import {
  CheckboxField,
  FieldError,
  FieldGroup,
  Form,
  RadioField,
  Submit,
} from '../index'

const validation = { required: 'Pick a size' }

describe('FieldGroup', () => {
  it('is described by the error while there is one', async () => {
    render(
      <Form>
        <FieldGroup name="size" legend="Size" errorClassName="error">
          <label>
            <RadioField id="s" name="size" value="S" validation={validation} />
            Small
          </label>
          <label>
            <RadioField id="l" name="size" value="L" validation={validation} />
            Large
          </label>
          <FieldError name="size" />
        </FieldGroup>
        <Submit>Save</Submit>
      </Form>,
    )

    const group = screen.getByRole('group', { name: 'Size' })
    expect(group).not.toHaveAttribute('aria-describedby')

    await userEvent.click(screen.getByText('Save'))
    await waitFor(() =>
      expect(group).toHaveAccessibleDescription('Pick a size'),
    )
    expect(group).toHaveClass('error')

    await userEvent.click(screen.getByLabelText('Large'))
    await waitFor(() => expect(group).not.toHaveAttribute('aria-describedby'))
    expect(group).not.toHaveClass('error')
  })

  it('keeps a description that the app passes', async () => {
    const error = {
      errors: [
        { extensions: { properties: { messages: { tags: ['Too many'] } } } },
      ],
    }

    render(
      <Form error={error} config={{ defaultValues: { tags: [] } }}>
        <FieldGroup name="tags" legend="Tags" aria-describedby="help">
          <p id="help">Pick up to three.</p>
          <CheckboxField id="a" name="tags" value="a" aria-label="A" />
          <CheckboxField id="b" name="tags" value="b" aria-label="B" />
          <FieldError
            name="tags"
            render={({ id, message }) => <strong id={id}>{message}</strong>}
          />
        </FieldGroup>
        <FieldError name="tags" data-testid="outside" />
      </Form>,
    )

    await waitFor(() =>
      expect(
        screen.getByRole('group', { name: 'Tags' }),
      ).toHaveAccessibleDescription('Pick up to three. Too many'),
    )
    expect(screen.getByTestId('outside')).not.toHaveAttribute('id')
  })
})

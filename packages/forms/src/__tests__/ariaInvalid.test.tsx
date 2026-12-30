import React from 'react'

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import {
  CheckboxField,
  DateField,
  FieldError,
  Form,
  InputField,
  Label,
  NumberField,
  RadioField,
  SelectField,
  Submit,
  TextAreaField,
  TextField,
} from '../index'

interface TestFieldProps {
  name: string
  'data-testid': string
  'aria-invalid'?: boolean | 'grammar' | 'spelling'
  validation?: { required: boolean }
}

const fields: [string, (props: TestFieldProps) => React.ReactNode][] = [
  ['InputField', (props) => <InputField {...props} />],
  ['TextField', (props) => <TextField {...props} />],
  ['NumberField', (props) => <NumberField {...props} />],
  ['DateField', (props) => <DateField {...props} />],
  ['CheckboxField', (props) => <CheckboxField {...props} />],
  ['TextAreaField', (props) => <TextAreaField {...props} />],
  [
    'SelectField',
    (props) => (
      <SelectField {...props}>
        <option value="">Pick one</option>
        <option value="one">One</option>
      </SelectField>
    ),
  ],
]

const serverError = {
  message: 'Is taken',
  errors: [
    {
      message: 'Is taken',
      extensions: { properties: { messages: { field: ['Is taken'] } } },
    },
  ],
}

describe.each(fields)('aria-invalid on %s', (_name, renderField) => {
  const props = { name: 'field', 'data-testid': 'field' }

  it('is only set while there is a validation error', async () => {
    const user = userEvent.setup()

    render(
      <Form>
        {renderField({ ...props, validation: { required: true } })}
        <Submit>Save</Submit>
      </Form>,
    )

    const field = screen.getByTestId('field')
    expect(field).not.toHaveAttribute('aria-invalid')

    await user.click(screen.getByText('Save'))
    await waitFor(() => expect(field).toHaveAttribute('aria-invalid', 'true'))

    if (field instanceof HTMLSelectElement) {
      await user.selectOptions(field, 'one')
    } else if (field.matches('[type="checkbox"]')) {
      await user.click(field)
    } else if (field.matches('[type="date"]')) {
      await user.type(field, '2026-01-01')
    } else {
      await user.type(field, '1')
    }

    await waitFor(() => expect(field).not.toHaveAttribute('aria-invalid'))
  })

  it('is set when there is an error from the server', async () => {
    const { rerender } = render(<Form>{renderField(props)}</Form>)

    const field = screen.getByTestId('field')
    expect(field).not.toHaveAttribute('aria-invalid')

    rerender(<Form error={serverError}>{renderField(props)}</Form>)

    await waitFor(() => expect(field).toHaveAttribute('aria-invalid', 'true'))
  })

  it('uses the value that the app passes', async () => {
    const { rerender } = render(
      <Form error={serverError}>
        {renderField({ ...props, 'aria-invalid': false })}
        <FieldError name="field" />
      </Form>,
    )

    await screen.findByText('Is taken')
    expect(screen.getByTestId('field')).toHaveAttribute('aria-invalid', 'false')

    rerender(
      <Form error={serverError}>
        {renderField({ ...props, 'aria-invalid': 'spelling' })}
        <FieldError name="field" />
      </Form>,
    )

    expect(screen.getByTestId('field')).toHaveAttribute(
      'aria-invalid',
      'spelling',
    )
  })
})

describe('aria-invalid', () => {
  it('is set on a field with a nested name', async () => {
    render(
      <Form>
        <TextField
          name="address.city"
          data-testid="city"
          validation={{ required: true }}
        />
        <TextField name="address.street" data-testid="street" />
        <Submit>Save</Submit>
      </Form>,
    )

    await userEvent.click(screen.getByText('Save'))

    await waitFor(() =>
      expect(screen.getByTestId('city')).toHaveAttribute(
        'aria-invalid',
        'true',
      ),
    )
    expect(screen.getByTestId('street')).not.toHaveAttribute('aria-invalid')
  })

  it('is not set on radio buttons, unless the app passes it', async () => {
    render(
      <Form error={serverError}>
        <RadioField
          id="one"
          name="field"
          value="one"
          errorClassName="input-error"
          data-testid="one"
        />
        <InputField
          id="two"
          type="radio"
          name="field"
          value="two"
          data-testid="two"
        />
        <RadioField
          id="three"
          name="field"
          value="three"
          aria-invalid={true}
          data-testid="three"
        />
      </Form>,
    )

    await waitFor(() =>
      expect(screen.getByTestId('one')).toHaveClass('input-error'),
    )
    expect(screen.getByTestId('one')).not.toHaveAttribute('aria-invalid')
    expect(screen.getByTestId('two')).not.toHaveAttribute('aria-invalid')
    expect(screen.getByTestId('three')).toHaveAttribute('aria-invalid', 'true')
  })

  it('is set together with errorClassName, and not on the label', async () => {
    render(
      <Form error={serverError}>
        <Label name="field" className="label" errorClassName="label-error">
          Field
        </Label>
        <TextField
          name="field"
          className="input"
          errorClassName="input-error"
        />
      </Form>,
    )

    const field = screen.getByLabelText('Field')
    const label = screen.getByText('Field')

    await waitFor(() => expect(field).toHaveAttribute('aria-invalid', 'true'))
    expect(field).toHaveClass('input-error', { exact: true })
    expect(label).toHaveClass('label-error', { exact: true })
    expect(label).not.toHaveAttribute('aria-invalid')
  })
})

import React from 'react'

import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { FormError } from '../index'

describe('FormError', () => {
  it('shows an alert with the error message when a save fails', () => {
    const { container, rerender } = render(<FormError title="Oops" />)
    expect(container).toBeEmptyDOMElement()

    rerender(<FormError error={{ message: 'Save failed' }} />)

    expect(screen.getByRole('alert')).toHaveTextContent('Save failed')
  })

  it('lists the service error when a custom title replaces its message', () => {
    const error = {
      message: 'Save failed',
      errors: [{ message: 'You are out of credits' }],
    }

    render(<FormError error={error} title="Could not save" />)

    expect(screen.getByRole('paragraph')).toHaveTextContent('Could not save')
    expect(screen.getByRole('listitem')).toHaveTextContent(
      'You are out of credits',
    )
  })

  it('uses a custom role and title while keeping the field errors', () => {
    const error = {
      message: 'Validation failed',
      errors: [
        {
          message: 'Invalid input',
          extensions: {
            code: 'BAD_USER_INPUT',
            properties: { messages: { email: ['Email is required'] } },
          },
        },
      ],
    }

    render(
      <FormError
        error={error}
        role="status"
        title="Échec de l’enregistrement"
        titleClassName="error-title"
      />,
    )

    expect(screen.getByRole('status')).not.toHaveAttribute('title')
    const title = screen.getByRole('paragraph')
    expect(title).toHaveTextContent('Échec de l’enregistrement')
    expect(title).toHaveClass('error-title')
    expect(screen.getByRole('listitem')).toHaveTextContent('Email is required')
  })

  it('lets apps opt out of the alert role', () => {
    render(<FormError error={{ message: 'Save failed' }} role={undefined} />)

    expect(screen.getByText('Save failed').parentElement).not.toHaveAttribute(
      'role',
    )
  })
})

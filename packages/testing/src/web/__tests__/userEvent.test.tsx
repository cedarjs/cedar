import React, { useState } from 'react'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { render, screen, userEvent } from '../index.js'

// In an app, Vite replaces this with the app's own values
vi.hoisted(() => vi.stubGlobal('RWJS_ENV', {}))

// The real module looks for the Routes file of the app it's used in
vi.mock('../globRoutesImporter.js', () => ({ UserRoutes: () => null }))

function NameForm({ onSubmit }: { onSubmit: (name: string) => void }) {
  const [name, setName] = useState('')

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit(name)
      }}
    >
      <input
        aria-label="Name"
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <p>Hello {name}</p>
      <button>Submit</button>
    </form>
  )
}

describe('userEvent', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error')
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('has updated the page when its promises resolve', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()

    render(<NameForm onSubmit={onSubmit} />)

    await user.type(screen.getByLabelText('Name'), 'Ada')
    expect(screen.getByText('Hello Ada')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Submit' }))
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith('Ada')

    // React logs an error for updates that aren't wrapped in `act()`
    expect(console.error).not.toHaveBeenCalled()
  })
})

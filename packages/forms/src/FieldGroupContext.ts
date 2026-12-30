import React from 'react'

/** Lets a `<FieldError>` know which `<FieldGroup>` it's in */
interface FieldGroupContextProps {
  name: string
  /** The `id` that the group expects the error to have */
  errorId: string
}

export const FieldGroupContext = React.createContext<
  FieldGroupContextProps | undefined
>(undefined)

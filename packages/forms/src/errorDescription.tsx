import React, { createContext, useContext, useLayoutEffect } from 'react'

interface ErrorElement {
  /** The name of the field that the error belongs to */
  name: string
  id: string
}

type ErrorElementsState = [
  ErrorElement[],
  React.Dispatch<React.SetStateAction<ErrorElement[]>>,
]

const ErrorElementsContext = createContext<ErrorElementsState>([[], () => {}])

/** The name of the `<FieldGroup>` that a field is in */
export const FieldGroupNameContext = createContext<string | undefined>(
  undefined,
)

/** Keeps track of the elements in a form that show a field's error */
export const ErrorElementsProvider = ({
  children,
}: {
  children: React.ReactNode
}) => {
  const errorElements = React.useState<ErrorElement[]>([])

  return (
    <ErrorElementsContext.Provider value={errorElements}>
      {children}
    </ErrorElementsContext.Provider>
  )
}

/**
 * Lets the form know that the element with this `id` shows a field's error.
 *
 * @remarks
 *
 * `<FieldError render>` might not use the `id`, so this checks that there is
 * an element with it. That way a field never points to something that isn't on
 * the page.
 */
export const useErrorElement = (name: string, id: string, error: unknown) => {
  const [, setErrorElements] = useContext(ErrorElementsContext)

  useLayoutEffect(() => {
    if (!error || !document.getElementById(id)) {
      return
    }

    const errorElement = { name, id }
    setErrorElements((elements) => [...elements, errorElement])

    return () => {
      setErrorElements((elements) => elements.filter((e) => e !== errorElement))
    }
  }, [name, id, error, setErrorElements])
}

/**
 * Returns the `aria-describedby` value for a field: what the app passes, and
 * the `id` of the field's error while there is one.
 *
 * @remarks
 *
 * A field in a `<FieldGroup>` with the same name doesn't get the error's `id`,
 * because the group has it.
 */
export const useDescribedBy = (name: string, describedBy?: string) => {
  const [errorElements] = useContext(ErrorElementsContext)
  const groupName = useContext(FieldGroupNameContext)

  const errorId = errorElements.find((element) => element.name === name)?.id

  if (!errorId || groupName === name) {
    return describedBy
  }

  // Apps that connect their fields themselves already pass the error's `id`
  return [...new Set([...(describedBy?.split(/\s+/) ?? []), errorId])].join(' ')
}

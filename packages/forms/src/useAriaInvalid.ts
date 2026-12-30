import { get, useFormContext } from 'react-hook-form'

/**
 * Returns the `aria-invalid` value for a field: `true` when the field has an
 * error, and `undefined`, which leaves the attribute out, when it doesn't.
 *
 * @remarks
 *
 * Errors from the server are included, because `useErrorStyles` adds them to
 * the form's errors.
 */
export const useAriaInvalid = (name: string) => {
  const {
    formState: { errors },
  } = useFormContext()

  return get(errors, name) ? true : undefined
}

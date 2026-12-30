import type { ForwardedRef } from 'react'
import React, { forwardRef } from 'react'

import { useDescribedBy } from './errorDescription.js'
import type { FieldProps } from './FieldProps.js'
import { useAriaInvalid } from './useAriaInvalid.js'
import { useErrorStyles } from './useErrorStyles.js'
import { useRegister } from './useRegister.js'

export interface TextAreaFieldProps
  extends
    Omit<FieldProps<HTMLTextAreaElement>, 'type'>,
    Omit<React.ComponentPropsWithRef<'textarea'>, 'name'> {}

/**
 * Renders a `<textarea>` field.
 */
export const TextAreaField = forwardRef(
  (
    {
      name,
      id,
      'aria-describedby': describedByProp,
      emptyAs,

      // for useErrorStyles
      errorClassName,
      errorStyle,
      className,
      style,
      // for useRegister
      validation,
      onBlur,
      onChange,

      ...rest
    }: TextAreaFieldProps,
    ref: ForwardedRef<HTMLTextAreaElement>,
  ) => {
    const ariaInvalid = useAriaInvalid(name)
    const describedBy = useDescribedBy(name, describedByProp)

    const styles = useErrorStyles({
      name,
      errorClassName,
      errorStyle,
      className,
      style,
    })

    const useRegisterReturn = useRegister(
      {
        name,
        validation,
        onBlur,
        onChange,
      },
      ref,
      emptyAs,
    )

    return (
      <textarea
        id={id || name}
        aria-invalid={ariaInvalid}
        aria-describedby={describedBy}
        {...rest}
        {...styles}
        {...useRegisterReturn}
      />
    )
  },
)

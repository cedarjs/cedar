import type { ForwardedRef } from 'react'
import React, { forwardRef } from 'react'

import { useDescribedBy } from './errorDescription.js'
import type { FieldProps } from './FieldProps.js'
import { useAriaInvalid } from './useAriaInvalid.js'
import { useErrorStyles } from './useErrorStyles.js'
import { useRegister } from './useRegister.js'

export interface SelectFieldProps
  extends
    Omit<FieldProps<HTMLSelectElement>, 'type'>,
    Omit<React.ComponentPropsWithRef<'select'>, 'name'> {}

/** Renders a `<select>` field */
export const SelectField = forwardRef(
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
    }: SelectFieldProps,
    ref: ForwardedRef<HTMLSelectElement>,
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
      <select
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

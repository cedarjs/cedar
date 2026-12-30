import type { ForwardedRef } from 'react'
import React, { forwardRef } from 'react'

import { useDescribedBy } from './errorDescription.js'
import type { FieldProps } from './FieldProps.js'
import { useAriaInvalid } from './useAriaInvalid.js'
import { useErrorStyles } from './useErrorStyles.js'
import { useRegister } from './useRegister.js'

export interface CheckboxFieldProps
  extends
    Omit<FieldProps<HTMLInputElement>, 'type' | 'emptyAs'>,
    Omit<React.ComponentPropsWithRef<'input'>, 'name' | 'type'> {}

/** Renders an `<input type="checkbox">` field */
export const CheckboxField = forwardRef(
  (
    {
      name,
      id,
      'aria-describedby': describedByProp,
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
    }: CheckboxFieldProps,
    ref: ForwardedRef<HTMLInputElement>,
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

    const type = 'checkbox'

    const useRegisterReturn = useRegister(
      {
        name,
        validation,
        onBlur,
        onChange,
        type,
      },
      ref,
    )

    return (
      <input
        id={id || name}
        aria-invalid={ariaInvalid}
        aria-describedby={describedBy}
        {...rest}
        /** This order ensures type="checkbox" */
        type={type}
        {...styles}
        {...useRegisterReturn}
      />
    )
  },
)

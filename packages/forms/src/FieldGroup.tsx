import React from 'react'

import { FieldGroupNameContext, useDescribedBy } from './errorDescription.js'
import type { FieldProps } from './FieldProps.js'
import { useErrorStyles } from './useErrorStyles.js'

export interface FieldGroupProps
  extends
    Pick<FieldProps, 'errorClassName' | 'errorStyle'>,
    Omit<React.ComponentPropsWithoutRef<'fieldset'>, 'name'> {
  /** The name that the fields in the group share */
  name: string
  /** What the group is about, for example the question the fields answer */
  legend: React.ReactNode
  legendClassName?: string
  legendStyle?: React.CSSProperties
}

/**
 * Renders a `<fieldset>` with a `<legend>` around fields that share a name,
 * like radio buttons. A `<FieldError>` inside it, with the same name, becomes
 * the group's description, so that screen readers can read it.
 *
 * @example
 *
 * ```jsx
 * <FieldGroup name="size" legend="Size">
 *   <label>
 *     <RadioField id="size-s" name="size" value="S" /> Small
 *   </label>
 *   <label>
 *     <RadioField id="size-l" name="size" value="L" /> Large
 *   </label>
 *   <FieldError name="size" />
 * </FieldGroup>
 * ```
 *
 * @privateRemarks
 *
 * There's no `aria-invalid` on the `<fieldset>`, because ARIA doesn't support
 * it on groups.
 */
export const FieldGroup = ({
  name,
  legend,
  legendClassName,
  legendStyle,
  children,
  'aria-describedby': describedByProp,
  // for useErrorStyles
  errorClassName,
  errorStyle,
  className,
  style,
  ...rest
}: FieldGroupProps) => {
  const describedBy = useDescribedBy(name, describedByProp)

  const styles = useErrorStyles({
    name,
    errorClassName,
    errorStyle,
    className,
    style,
  })

  return (
    <fieldset {...rest} {...styles} aria-describedby={describedBy}>
      <legend className={legendClassName} style={legendStyle}>
        {legend}
      </legend>
      <FieldGroupNameContext.Provider value={name}>
        {children}
      </FieldGroupNameContext.Provider>
    </fieldset>
  )
}

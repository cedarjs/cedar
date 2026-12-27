import { describe, it, expect, vi, beforeEach } from 'vitest'

import * as ValidationErrors from '../errors.js'
import type { UniquenessTransactionClient } from '../validations.js'
import {
  validate,
  validateUniqueness,
  validateWith,
  validateWithSync,
} from '../validations.js'

describe('validate absence', () => {
  it('checks if value is null or undefined', () => {
    expect(() =>
      validate('rob@cedarjs.com', 'email', { absence: true }),
    ).toThrow(ValidationErrors.AbsenceValidationError)
    expect(() => validate('', 'email', { absence: true })).toThrow(
      ValidationErrors.AbsenceValidationError,
    )
    expect(() =>
      validate('', 'email', { absence: { allowEmptyString: false } }),
    ).toThrow(ValidationErrors.AbsenceValidationError)

    expect(() => validate(null, 'email', { absence: true })).not.toThrow()
    expect(() => validate(undefined, 'email', { absence: true })).not.toThrow()
    expect(() =>
      validate('', 'email', { absence: { allowEmptyString: true } }),
    ).not.toThrow()
  })

  it('throws with a default message', () => {
    try {
      validate('rob@cedarjs.com', 'email', { absence: true })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Email is not absent')
    }
  })

  it('throws with a default message when input form field name is snake case', () => {
    try {
      validate('rob@cedarjs.com', 'my_email', { absence: true })
    } catch (e) {
      expect(e).toHaveProperty('message', 'My Email is not absent')
    }
  })

  it('throws with a default message when input form field name is camel case', () => {
    try {
      validate('rob@cedarjs.com', 'myEmail', { absence: true })
    } catch (e) {
      expect(e).toHaveProperty('message', 'My Email is not absent')
    }
  })

  it('throws with a custom message', () => {
    try {
      validate('rob@cedarjs.com', {
        absence: { message: 'No email please' },
      })
    } catch (e) {
      expect(e).toHaveProperty('message', 'No email please')
    }
  })

  it('will not throw when option is undefined', () => {
    expect(() => validate('foo', { absence: undefined })).not.toThrow()
  })
})

describe('validate acceptance', () => {
  it('checks for truthiness', () => {
    ;[null, undefined, 0, 1, '1', 'true'].forEach((val) => {
      expect(() => validate(val, 'terms', { acceptance: true })).toThrow(
        ValidationErrors.AcceptanceValidationError,
      )
    })
    expect(() =>
      validate('terms', 'true', { acceptance: { in: ['1'] } }),
    ).toThrow(ValidationErrors.AcceptanceValidationError)
    expect(() => validate(1, 'terms', { acceptance: { in: ['1'] } })).toThrow(
      ValidationErrors.AcceptanceValidationError,
    )

    expect(() => validate(true, 'terms', { acceptance: true })).not.toThrow()
    expect(() =>
      validate('true', 'terms', { acceptance: { in: ['true'] } }),
    ).not.toThrow()
    expect(() =>
      validate(1, 'terms', { acceptance: { in: [1] } }),
    ).not.toThrow()
  })

  it('throws with a default message', () => {
    try {
      validate(false, 'terms', { acceptance: true })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Terms must be accepted')
    }
  })

  it('throws with a default message', () => {
    try {
      validate(false, 'terms_of_purchase', { acceptance: true })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Terms of Purchase must be accepted')
    }
  })

  it('throws with a default message when input form field name is snake case', () => {
    try {
      validate(false, 'termsOfPurchase', { acceptance: true })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Terms of Purchase must be accepted')
    }
  })

  it('throws with a custom message when input form field name is camel case', () => {
    try {
      validate(false, { acceptance: { message: 'gotta accept' } })
    } catch (e) {
      expect(e).toHaveProperty('message', 'gotta accept')
    }
  })

  it('will not throw when option is undefined', () => {
    expect(() => validate('foo', { acceptance: undefined })).not.toThrow()
  })
})

describe('validate email', () => {
  it('checks for email format', () => {
    ;[
      'rob',
      'tom@cedarjs',
      'peter@cedarjs.',
      'david@.com',
      'dom @redwood.com',
      'tobbe@redwood js.com',
      'danny@cedarjs.co m',
      ' dt@cedarjs.com',
    ].forEach((val) => {
      expect(() => validate(val, 'email', { email: true })).toThrow(
        ValidationErrors.EmailValidationError,
      )
    })
    ;[
      'rob@cedarjs.com',
      'tom+test@sub.domain.com',
      'david🚀@cedarjs.com',
    ].forEach((val) => {
      expect(() =>
        validate(val, 'email', {
          email: true,
        }),
      ).not.toThrow()
    })
  })

  it('throws with a default message', () => {
    try {
      validate(false, 'Terms', { acceptance: true })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Terms must be accepted')
    }
  })

  it('throws with a custom message', () => {
    try {
      validate(false, { acceptance: { message: 'gotta accept' } })
    } catch (e) {
      expect(e).toHaveProperty('message', 'gotta accept')
    }
  })

  it('will not throw when option is undefined', () => {
    expect(() => validate('foo', { email: undefined })).not.toThrow()
  })
})

describe('validate exclusion', () => {
  it('checks for exclusion', () => {
    expect(() =>
      validate('foo', 'selection', { exclusion: ['foo', 'bar'] }),
    ).toThrow(ValidationErrors.ExclusionValidationError)
    expect(() =>
      validate('bar', 'selection', { exclusion: { in: ['foo', 'bar'] } }),
    ).toThrow(ValidationErrors.ExclusionValidationError)
    expect(() =>
      validate('bar', 'selection', {
        exclusion: { in: ['foo', 'bar'], caseSensitive: true },
      }),
    ).toThrow(ValidationErrors.ExclusionValidationError)

    expect(() =>
      validate('qux', 'selection', { exclusion: ['foo', 'bar'] }),
    ).not.toThrow()
    expect(() =>
      validate('qux', 'selection', { exclusion: { in: ['foo', 'bar'] } }),
    ).not.toThrow()
    expect(() =>
      validate('qux', 'selection', {
        exclusion: { in: ['foo', 'bar'], caseSensitive: true },
      }),
    ).not.toThrow()
  })

  it('checks for case-insensitive exclusion', () => {
    expect(() =>
      validate('Bar', 'selection', {
        exclusion: { in: ['foo', 'bar'], caseSensitive: false },
      }),
    ).toThrow(ValidationErrors.ExclusionValidationError)
    expect(() =>
      validate('bar', 'selection', {
        exclusion: { in: ['foo', 'Bar'], caseSensitive: false },
      }),
    ).toThrow(ValidationErrors.ExclusionValidationError)

    expect(() =>
      validate('qux', 'selection', {
        exclusion: { in: ['foo', 'bar'], caseSensitive: false },
      }),
    ).not.toThrow()
  })

  it('throws with a default message', () => {
    try {
      validate('foo', 'selection', { exclusion: ['foo', 'bar'] })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Selection is reserved')
    }
  })

  it('throws with a default message when input form field name is snake case', () => {
    try {
      validate('foo', 'selection_of_widgets', { exclusion: ['foo', 'bar'] })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Selection of Widgets is reserved')
    }
  })

  it('throws with a default message when input form field name is camel case', () => {
    try {
      validate('foo', 'selectionOfWidgets', { exclusion: ['foo', 'bar'] })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Selection of Widgets is reserved')
    }
  })

  it('throws with a default message', () => {
    try {
      validate('foo', 'selection', { exclusion: ['foo', 'bar'] })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Selection is reserved')
    }
  })

  it('throws with a custom message', () => {
    try {
      validate('foo', {
        exclusion: { in: ['foo', 'bar'], message: 'Bad choice' },
      })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Bad choice')
    }
  })

  it('will not throw when option is undefined', () => {
    expect(() => validate('foo', { exclusion: undefined })).not.toThrow()
  })
})

describe('validate format', () => {
  it('checks for valid format', () => {
    expect(() => validate('foobar', 'text', { format: /baz/ })).toThrow(
      ValidationErrors.FormatValidationError,
    )
    expect(() => validate('foobar', 'text', { format: /baz/ })).toThrow(
      ValidationErrors.FormatValidationError,
    )
    // inline regex
    ;[/foo/, /^foo/].forEach((pattern) => {
      expect(() =>
        validate('foobar', 'text', { format: pattern }),
      ).not.toThrow()
    })
    // options format
    ;[/foo/, /^foo/].forEach((pattern) => {
      expect(() =>
        validate('foobar', 'text', { format: { pattern } }),
      ).not.toThrow()
    })
  })

  it('throws if no pattern given', () => {
    try {
      // @ts-expect-error - JS scenario, wrong type
      validate('foobar', 'text', { format: { pattern: null } })
    } catch (e) {
      expect(e).toHaveProperty('message', 'No pattern for format validation')
    }

    try {
      validate('foobar', 'text', { format: { pattern: undefined } })
    } catch (e) {
      expect(e).toHaveProperty('message', 'No pattern for format validation')
    }

    try {
      validate('foobar', 'text', { format: { message: 'no pattern' } })
    } catch (e) {
      expect(e).toHaveProperty('message', 'No pattern for format validation')
    }

    expect.assertions(3)
  })

  it('throws with a default message', () => {
    try {
      validate('foobar', 'text', { format: /baz/ })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Text is not formatted correctly')
    }
    expect.assertions(1)
  })

  it('throws with a default message when input form field name is snake case', () => {
    try {
      validate('foobar', 'the_text', { format: /baz/ })
    } catch (e) {
      expect(e).toHaveProperty('message', 'The Text is not formatted correctly')
    }
    expect.assertions(1)
  })

  it('throws with a default message when input form field name is camel case', () => {
    try {
      validate('foobar', 'theText', { format: /baz/ })
    } catch (e) {
      expect(e).toHaveProperty('message', 'The Text is not formatted correctly')
    }
    expect.assertions(1)
  })

  it('throws with a custom message', () => {
    try {
      validate('foobar', {
        format: { pattern: /baz/, message: 'bad format' },
      })
    } catch (e) {
      expect(e).toHaveProperty('message', 'bad format')
    }
    expect.assertions(1)
  })

  it('will not throw when option is undefined', () => {
    expect(() => validate('foo', { format: undefined })).not.toThrow()
  })
})

describe('validate inclusion', () => {
  it('checks for inclusion', () => {
    expect(() =>
      validate('qux', 'selection', { inclusion: ['foo', 'bar'] }),
    ).toThrow(ValidationErrors.InclusionValidationError)
    expect(() =>
      validate('quux', 'selection', { inclusion: { in: ['foo', 'bar'] } }),
    ).toThrow(ValidationErrors.InclusionValidationError)
    expect(() =>
      validate('QUUX', 'selection', {
        inclusion: { in: ['foo', 'bar'], caseSensitive: true },
      }),
    ).toThrow(ValidationErrors.InclusionValidationError)

    expect(() =>
      validate('foo', 'selection', { inclusion: ['foo', 'bar'] }),
    ).not.toThrow()
    expect(() =>
      validate('foo', 'selection', { inclusion: { in: ['foo', 'bar'] } }),
    ).not.toThrow()
    expect(() =>
      validate('foo', 'selection', {
        inclusion: { in: ['foo', 'bar'], caseSensitive: true },
      }),
    ).not.toThrow()
  })

  it('checks for case-insensitive inclusion', () => {
    expect(() =>
      validate('quux', 'selection', {
        inclusion: { in: ['foo', 'bar'], caseSensitive: false },
      }),
    ).toThrow(ValidationErrors.InclusionValidationError)

    expect(() =>
      validate('Foo', 'selection', {
        inclusion: { in: ['foo', 'bar'], caseSensitive: false },
      }),
    ).not.toThrow()
    expect(() =>
      validate('foo', 'selection', {
        inclusion: { in: ['FOO', 'bar'], caseSensitive: false },
      }),
    ).not.toThrow()
  })

  it('throws with a default message', () => {
    try {
      validate('foo', 'selection', { inclusion: ['foo', 'bar'] })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Selection is not valid')
    }
  })

  it('throws with a custom message', () => {
    try {
      validate('baz', {
        inclusion: { in: ['foo', 'bar'], message: 'Bad choice' },
      })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Bad choice')
    }
  })

  it('will not throw when option is undefined', () => {
    expect(() => validate('foo', { inclusion: undefined })).not.toThrow()
  })
})

describe('validate length', () => {
  it('checks for minimum length', () => {
    expect(() => validate('a', 'username', { length: { min: 2 } })).toThrow(
      ValidationErrors.MinLengthValidationError,
    )

    // default error
    try {
      validate('a', 'username', { length: { min: 2 } })
    } catch (e) {
      expect(e).toHaveProperty(
        'message',
        'Username must have at least 2 characters',
      )
    }

    // custom error
    try {
      validate('a', { length: { min: 2, message: 'too short' } })
    } catch (e) {
      expect(e).toHaveProperty('message', 'too short')
    }

    // valid
    expect(() =>
      validate('foobar', 'username', { length: { min: 4 } }),
    ).not.toThrow()
    expect(() =>
      validate('foobar', 'username', { length: { min: 4, max: 8 } }),
    ).not.toThrow()
  })

  it('checks for maximum length', () => {
    expect(() =>
      validate('johndoeesquirethethird', 'username', { length: { max: 10 } }),
    ).toThrow(ValidationErrors.MaxLengthValidationError)

    // default error
    try {
      validate('jeff', 'Username', { length: { max: 2 } })
    } catch (e) {
      expect(e).toHaveProperty(
        'message',
        'Username must have no more than 2 characters',
      )
    }

    // custom error
    try {
      validate('jill', {
        length: { max: 2, message: 'too long, must be less than ${max}' },
      })
    } catch (e) {
      expect(e).toHaveProperty('message', 'too long, must be less than 2')
    }

    // valid
    expect(() =>
      validate('foobar', 'username', { length: { max: 8 } }),
    ).not.toThrow()
  })

  it('throws an error if the field does not equal a given number', () => {
    // too short
    expect(() =>
      validate('foobar', 'username', { length: { equal: 7 } }),
    ).toThrow(ValidationErrors.EqualLengthValidationError)

    // too long
    expect(() =>
      validate('foobarbaz', 'username', { length: { equal: 7 } }),
    ).toThrow(ValidationErrors.EqualLengthValidationError)

    // default error
    try {
      validate('foobar', 'username', { length: { equal: 5 } })
    } catch (e) {
      expect(e).toHaveProperty(
        'message',
        'Username must have exactly 5 characters',
      )
    }

    // custom error
    try {
      validate('foobar', {
        length: { equal: 5, message: 'wrong length, must be ${equal}' },
      })
    } catch (e) {
      expect(e).toHaveProperty('message', 'wrong length, must be 5')
    }

    // valid
    expect(() =>
      validate('foobar', 'username', { length: { equal: 6 } }),
    ).not.toThrow()
  })

  it('checks the length when the given number is 0', () => {
    expect(() => validate('abc', 'code', { length: { max: 0 } })).toThrow(
      ValidationErrors.MaxLengthValidationError,
    )
    expect(() => validate('abc', 'code', { length: { equal: 0 } })).toThrow(
      ValidationErrors.EqualLengthValidationError,
    )

    expect(() => validate('', 'code', { length: { max: 0 } })).not.toThrow()
    expect(() => validate('', 'code', { length: { equal: 0 } })).not.toThrow()
    expect(() => validate('', 'code', { length: { min: 0 } })).not.toThrow()
    expect(() => validate('abc', 'code', { length: { min: 0 } })).not.toThrow()
  })

  it('throws an error if the field is not within a range', () => {
    // too short
    expect(() =>
      validate('foobar', 'username', { length: { between: [10, 20] } }),
    ).toThrow(ValidationErrors.BetweenLengthValidationError)

    // too long
    expect(() =>
      validate('foobar', 'username', { length: { between: [2, 4] } }),
    ).toThrow(ValidationErrors.BetweenLengthValidationError)

    // default error
    try {
      validate('foobar', 'username', { length: { between: [2, 4] } })
    } catch (e) {
      expect(e).toHaveProperty(
        'message',
        'Username must be between 2 and 4 characters',
      )
    }

    // custom error
    try {
      validate('foobar', {
        length: { between: [2, 4], message: 'not enough or too many' },
      })
    } catch (e) {
      expect(e).toHaveProperty('message', 'not enough or too many')
    }

    // valid
    expect(() =>
      validate('foobar', 'username', { length: { between: [2, 10] } }),
    ).not.toThrow()
  })

  it('will not throw when option is undefined', () => {
    expect(() => validate('foo', { length: undefined })).not.toThrow()
  })
})

describe('validate numericality', () => {
  it('checks if value is a number', () => {
    expect(() => validate('a', 'number', { numericality: true })).toThrow(
      ValidationErrors.TypeNumericalityValidationError,
    )
    expect(() => validate([1], 'number', { numericality: true })).toThrow(
      ValidationErrors.TypeNumericalityValidationError,
    )
    expect(() =>
      validate({ foo: 1 }, 'number', { numericality: true }),
    ).toThrow(ValidationErrors.TypeNumericalityValidationError)

    expect(() => validate(42, 'number', { numericality: true })).not.toThrow()
    expect(() => validate(42.5, 'number', { numericality: true })).not.toThrow()
  })

  it('checks if value is an integer', () => {
    expect(() =>
      validate(1.2, 'number', { numericality: { integer: true } }),
    ).toThrow(ValidationErrors.IntegerNumericalityValidationError)

    expect(() =>
      validate(3, 'number', { numericality: { integer: true } }),
    ).not.toThrow(ValidationErrors.IntegerNumericalityValidationError)

    // default error
    try {
      validate(1.2, 'number', { numericality: { integer: true } })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Number must be an integer')
    }
  })

  it('checks if value is less than required number', () => {
    expect(() =>
      validate(2, 'number', { numericality: { lessThan: 1 } }),
    ).toThrow(ValidationErrors.LessThanNumericalityValidationError)
    expect(() =>
      validate(2, 'number', { numericality: { lessThan: 2 } }),
    ).toThrow(ValidationErrors.LessThanNumericalityValidationError)
    expect(() =>
      validate(2.1, 'number', { numericality: { lessThan: 2.1 } }),
    ).toThrow(ValidationErrors.LessThanNumericalityValidationError)
    expect(() =>
      validate(2.2, 'number', { numericality: { lessThan: 2.1 } }),
    ).toThrow(ValidationErrors.LessThanNumericalityValidationError)
    expect(() =>
      validate(2, 'number', { numericality: { lessThan: 0 } }),
    ).toThrow(ValidationErrors.LessThanNumericalityValidationError)

    expect(() =>
      validate(2, 'number', { numericality: { lessThan: 3 } }),
    ).not.toThrow(ValidationErrors.LessThanNumericalityValidationError)
    expect(() =>
      validate(3.1, 'number', { numericality: { lessThan: 3.2 } }),
    ).not.toThrow(ValidationErrors.LessThanNumericalityValidationError)

    // default error
    try {
      validate(2, 'number', { numericality: { lessThan: 1 } })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Number must be less than 1')
    }
    expect.assertions(8)
  })

  it('checks if value is less than or equal to required number', () => {
    expect(() =>
      validate(2, 'number', { numericality: { lessThanOrEqual: 1 } }),
    ).toThrow(ValidationErrors.LessThanOrEqualNumericalityValidationError)
    expect(() =>
      validate(2, 'number', { numericality: { lessThanOrEqual: 1.5 } }),
    ).toThrow(ValidationErrors.LessThanOrEqualNumericalityValidationError)
    expect(() =>
      validate(2.2, 'number', { numericality: { lessThanOrEqual: 2.1 } }),
    ).toThrow(ValidationErrors.LessThanOrEqualNumericalityValidationError)
    expect(() =>
      validate(2.2, 'number', { numericality: { lessThanOrEqual: 2 } }),
    ).toThrow(ValidationErrors.LessThanOrEqualNumericalityValidationError)
    expect(() =>
      validate(2, 'number', { numericality: { lessThanOrEqual: 0 } }),
    ).toThrow(ValidationErrors.LessThanOrEqualNumericalityValidationError)

    expect(() =>
      validate(2.2, 'number', { numericality: { lessThanOrEqual: 2.3 } }),
    ).not.toThrow(ValidationErrors.LessThanOrEqualNumericalityValidationError)
    expect(() =>
      validate(2.2, 'number', { numericality: { lessThanOrEqual: 2.2 } }),
    ).not.toThrow(ValidationErrors.LessThanOrEqualNumericalityValidationError)

    // default error
    try {
      validate(3, 'number', { numericality: { lessThanOrEqual: 2 } })
    } catch (e) {
      expect(e).toHaveProperty(
        'message',
        'Number must be less than or equal to 2',
      )
    }
    expect.assertions(8)
  })

  it('checks if value is greater than required number', () => {
    expect(() =>
      validate(2, 'number', { numericality: { greaterThan: 3 } }),
    ).toThrow(ValidationErrors.GreaterThanNumericalityValidationError)
    expect(() =>
      validate(2, 'number', { numericality: { greaterThan: 2 } }),
    ).toThrow(ValidationErrors.GreaterThanNumericalityValidationError)
    expect(() =>
      validate(2.1, 'number', { numericality: { greaterThan: 3 } }),
    ).toThrow(ValidationErrors.GreaterThanNumericalityValidationError)
    expect(() =>
      validate(3.0, 'number', { numericality: { greaterThan: 3.1 } }),
    ).toThrow(ValidationErrors.GreaterThanNumericalityValidationError)
    expect(() =>
      validate(3.0, 'number', { numericality: { greaterThan: 3 } }),
    ).toThrow(ValidationErrors.GreaterThanNumericalityValidationError)
    expect(() =>
      validate(-1, 'number', { numericality: { greaterThan: 0 } }),
    ).toThrow(ValidationErrors.GreaterThanNumericalityValidationError)

    expect(() =>
      validate(3, 'number', { numericality: { greaterThan: 2 } }),
    ).not.toThrow(ValidationErrors.GreaterThanNumericalityValidationError)
    expect(() =>
      validate(3.1, 'number', { numericality: { greaterThan: 3.0 } }),
    ).not.toThrow(ValidationErrors.GreaterThanNumericalityValidationError)

    // default error
    try {
      validate(2, 'number', { numericality: { greaterThan: 3 } })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Number must be greater than 3')
    }
    expect.assertions(9)
  })

  it('checks if value is greater than or equal to required number', () => {
    expect(() =>
      validate(2, 'number', { numericality: { greaterThanOrEqual: 3 } }),
    ).toThrow(ValidationErrors.GreaterThanOrEqualNumericalityValidationError)
    expect(() =>
      validate(3.0, 'number', { numericality: { greaterThanOrEqual: 3.1 } }),
    ).toThrow(ValidationErrors.GreaterThanOrEqualNumericalityValidationError)
    expect(() =>
      validate(-1, 'number', { numericality: { greaterThanOrEqual: 0 } }),
    ).toThrow(ValidationErrors.GreaterThanOrEqualNumericalityValidationError)

    expect(() =>
      validate(3, 'number', { numericality: { greaterThan: 2 } }),
    ).not.toThrow(ValidationErrors.GreaterThanNumericalityValidationError)
    expect(() =>
      validate(3.1, 'number', { numericality: { greaterThan: 3.0 } }),
    ).not.toThrow(ValidationErrors.GreaterThanNumericalityValidationError)
    expect(() =>
      validate(2, 'number', { numericality: { greaterThanOrEqual: 2 } }),
    ).not.toThrow(
      ValidationErrors.GreaterThanOrEqualNumericalityValidationError,
    )
    expect(() =>
      validate(2.5, 'number', { numericality: { greaterThanOrEqual: 2.5 } }),
    ).not.toThrow(
      ValidationErrors.GreaterThanOrEqualNumericalityValidationError,
    )

    // default error
    try {
      validate(2, 'number', { numericality: { greaterThanOrEqual: 3 } })
    } catch (e) {
      expect(e).toHaveProperty(
        'message',
        'Number must be greater than or equal to 3',
      )
    }
    expect.assertions(8)
  })

  it('checks if value is not equal to required number', () => {
    expect(() => validate(2, 'number', { numericality: { equal: 3 } })).toThrow(
      ValidationErrors.EqualNumericalityValidationError,
    )
    expect(() =>
      validate(2.0, 'number', { numericality: { equal: 3 } }),
    ).toThrow(ValidationErrors.EqualNumericalityValidationError)
    expect(() =>
      validate(2.9, 'number', { numericality: { equal: 3.1 } }),
    ).toThrow(ValidationErrors.EqualNumericalityValidationError)
    expect(() =>
      validate(2.9, 'number', { numericality: { equal: 3 } }),
    ).toThrow(ValidationErrors.EqualNumericalityValidationError)
    expect(() => validate(2, 'number', { numericality: { equal: 0 } })).toThrow(
      ValidationErrors.EqualNumericalityValidationError,
    )

    expect(() =>
      validate(2, 'number', { numericality: { equal: 2 } }),
    ).not.toThrow(ValidationErrors.EqualNumericalityValidationError)
    expect(() =>
      validate(2.0, 'number', { numericality: { equal: 2.0 } }),
    ).not.toThrow(ValidationErrors.EqualNumericalityValidationError)
    expect(() =>
      validate(2, 'number', { numericality: { equal: 2.0 } }),
    ).not.toThrow(ValidationErrors.EqualNumericalityValidationError)
    expect(() =>
      validate(2.0, 'number', { numericality: { equal: 2 } }),
    ).not.toThrow(ValidationErrors.EqualNumericalityValidationError)

    // default error
    try {
      validate(2, 'number', { numericality: { equal: 3 } })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Number must equal 3')
    }
    expect.assertions(10)
  })

  it('checks if not equal to required number', () => {
    expect(() =>
      validate(3, 'number', { numericality: { otherThan: 3 } }),
    ).toThrow(ValidationErrors.OtherThanNumericalityValidationError)
    expect(() =>
      validate(2.9, 'number', { numericality: { otherThan: 2.9 } }),
    ).toThrow(ValidationErrors.OtherThanNumericalityValidationError)
    expect(() =>
      validate(3.0, 'number', { numericality: { otherThan: 3 } }),
    ).toThrow(ValidationErrors.OtherThanNumericalityValidationError)
    expect(() =>
      validate(0, 'number', { numericality: { otherThan: 0 } }),
    ).toThrow(ValidationErrors.OtherThanNumericalityValidationError)

    expect(() =>
      validate(2, 'number', { numericality: { otherThan: 3 } }),
    ).not.toThrow(ValidationErrors.OtherThanNumericalityValidationError)
    expect(() =>
      validate(2.1, 'number', { numericality: { otherThan: 3.1 } }),
    ).not.toThrow(ValidationErrors.OtherThanNumericalityValidationError)
    expect(() =>
      validate(3.0, 'number', { numericality: { otherThan: 4 } }),
    ).not.toThrow(ValidationErrors.OtherThanNumericalityValidationError)

    // default error
    try {
      validate(3, 'number', { numericality: { otherThan: 3 } })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Number must not equal 3')
    }
    expect.assertions(8)
  })

  it('checks for a value being even', () => {
    expect(() =>
      validate(3, 'number', { numericality: { even: true } }),
    ).toThrow(ValidationErrors.EvenNumericalityValidationError)
    expect(() =>
      validate(3.0, 'number', { numericality: { even: true } }),
    ).toThrow(ValidationErrors.EvenNumericalityValidationError)

    expect(() =>
      validate(2, 'number', { numericality: { even: true } }),
    ).not.toThrow(ValidationErrors.EvenNumericalityValidationError)
    expect(() =>
      validate(2.0, 'number', { numericality: { even: true } }),
    ).not.toThrow(ValidationErrors.EvenNumericalityValidationError)

    // default error
    try {
      validate(3, 'number', { numericality: { even: true } })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Number must be even')
    }
    expect.assertions(5)
  })

  it('checks for a value being odd', () => {
    expect(() =>
      validate(2, 'number', { numericality: { odd: true } }),
    ).toThrow(ValidationErrors.OddNumericalityValidationError)
    expect(() =>
      validate(2.0, 'number', { numericality: { odd: true } }),
    ).toThrow(ValidationErrors.OddNumericalityValidationError)

    expect(() =>
      validate(3, 'number', { numericality: { odd: true } }),
    ).not.toThrow(ValidationErrors.OddNumericalityValidationError)
    expect(() =>
      validate(3.0, 'number', { numericality: { odd: true } }),
    ).not.toThrow(ValidationErrors.OddNumericalityValidationError)

    // default error
    try {
      validate(2, 'number', { numericality: { odd: true } })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Number must be odd')
    }
    expect.assertions(5)
  })

  it('checks for negative and fractional values being even or odd', () => {
    const odd = { numericality: { odd: true } }
    const even = { numericality: { even: true } }

    expect(() => validate(-3, 'number', odd)).not.toThrow()
    expect(() => validate(-4, 'number', even)).not.toThrow()

    for (const value of [-4, 0, 1.5, -1.5]) {
      expect(() => validate(value, 'number', odd)).toThrow(
        ValidationErrors.OddNumericalityValidationError,
      )
    }

    for (const value of [-3, 1.5, -1.5]) {
      expect(() => validate(value, 'number', even)).toThrow(
        ValidationErrors.EvenNumericalityValidationError,
      )
    }
  })

  it('checks for a value being positive', () => {
    expect(() =>
      validate(-1, 'number', { numericality: { positive: true } }),
    ).toThrow(ValidationErrors.PositiveNumericalityValidationError)
    expect(() =>
      validate(-2.0, 'number', { numericality: { positive: true } }),
    ).toThrow(ValidationErrors.PositiveNumericalityValidationError)
    expect(() =>
      validate(0, 'number', { numericality: { positive: true } }),
    ).toThrow(ValidationErrors.PositiveNumericalityValidationError)

    expect(() =>
      validate(3, 'number', { numericality: { positive: true } }),
    ).not.toThrow(ValidationErrors.PositiveNumericalityValidationError)
    expect(() =>
      validate(3.0, 'number', { numericality: { positive: true } }),
    ).not.toThrow(ValidationErrors.PositiveNumericalityValidationError)

    // default error
    try {
      validate(-1, 'number', { numericality: { positive: true } })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Number must be positive')
    }
    expect.assertions(6)
  })

  it('checks for a value being negative', () => {
    expect(() =>
      validate(1, 'number', { numericality: { negative: true } }),
    ).toThrow(ValidationErrors.NegativeNumericalityValidationError)
    expect(() =>
      validate(2.0, 'number', { numericality: { negative: true } }),
    ).toThrow(ValidationErrors.NegativeNumericalityValidationError)
    expect(() =>
      validate(0, 'number', { numericality: { negative: true } }),
    ).toThrow(ValidationErrors.NegativeNumericalityValidationError)

    expect(() =>
      validate(-3, 'number', { numericality: { negative: true } }),
    ).not.toThrow(ValidationErrors.NegativeNumericalityValidationError)
    expect(() =>
      validate(-3.0, 'number', { numericality: { negative: true } }),
    ).not.toThrow(ValidationErrors.NegativeNumericalityValidationError)

    // default error
    try {
      validate(1, 'number', { numericality: { negative: true } })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Number must be negative')
    }
    expect.assertions(6)
  })

  it('will not throw when option is undefined', () => {
    expect(() => validate('foo', { numericality: undefined })).not.toThrow()
  })
})

describe('validate presence', () => {
  it('checks for a field being null', () => {
    expect(() => validate(null, 'email', { presence: true })).toThrow(
      ValidationErrors.PresenceValidationError,
    )
    expect(() =>
      validate(null, 'email', { presence: { allowNull: false } }),
    ).toThrow(ValidationErrors.PresenceValidationError)

    expect(() =>
      validate(undefined, 'email', { presence: { allowUndefined: true } }),
    ).not.toThrow()
    expect(() =>
      validate(null, 'email', { presence: { allowNull: true } }),
    ).not.toThrow()
    expect(() => validate('', 'email', { presence: true })).not.toThrow()
  })

  it('checks for a field being undefined', () => {
    expect(() => validate(undefined, 'email', { presence: true })).toThrow(
      ValidationErrors.PresenceValidationError,
    )
    expect(() =>
      validate(undefined, 'email', { presence: { allowUndefined: false } }),
    ).toThrow(ValidationErrors.PresenceValidationError)

    expect(() =>
      validate(null, 'email', { presence: { allowNull: true } }),
    ).not.toThrow()
    expect(() =>
      validate(undefined, 'email', { presence: { allowUndefined: true } }),
    ).not.toThrow()
  })

  it('checks for a field being an empty string', () => {
    expect(() =>
      validate('', 'email', { presence: { allowEmptyString: false } }),
    ).toThrow(ValidationErrors.PresenceValidationError)

    expect(() => validate('', 'email', { presence: true })).not.toThrow()
    expect(() =>
      validate('', 'email', {
        presence: { allowNull: true, allowUndefined: true },
      }),
    ).not.toThrow()
  })

  it('throws with a default message', () => {
    try {
      validate(undefined, 'email', { presence: true })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Email must be present')
    }
  })

  it('throws with a default message when input form field name is snake case', () => {
    try {
      validate(undefined, 'primary_email', { presence: true })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Primary Email must be present')
    }
  })

  it('throws with a default message when input form field name is camel case', () => {
    try {
      validate(undefined, 'workEmail', { presence: true })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Work Email must be present')
    }
  })

  it('throws with a custom message', () => {
    try {
      validate(undefined, { presence: { message: 'Gimmie an email' } })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Gimmie an email')
    }
  })

  it('will not throw when option is undefined', () => {
    expect(() => validate('foo', { presence: undefined })).not.toThrow()
  })
})

describe('validate custom', () => {
  it('checks if errors are not thrown', () => {
    expect(() =>
      validate(null, 'email', {
        custom: {
          with: () => {
            throw new Error('foo')
          },
        },
      }),
    ).toThrow(ValidationErrors.CustomValidationError)

    expect(() =>
      validate(null, 'email', {
        custom: {
          with: () => {},
        },
      }),
    ).not.toThrow(ValidationErrors.CustomValidationError)
  })

  it('throws with a custom message', () => {
    try {
      validate(undefined, {
        custom: {
          with: () => {
            throw new Error('foo')
          },
          message: 'Gimmie an email',
        },
      })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Gimmie an email')
    }
  })

  it('throws with a custom message via the message of the thrown error', () => {
    try {
      validate(undefined, {
        custom: {
          with: () => {
            throw new Error('Gimmie an email')
          },
        },
      })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Gimmie an email')
    }
  })

  it('throws with a custom message via the message of a thrown object', () => {
    expect.assertions(1)
    try {
      validate(undefined, {
        custom: {
          with: () => {
            // eslint-disable-next-line @typescript-eslint/only-throw-error
            throw { message: 'Too short' }
          },
        },
      })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Too short')
    }
  })

  it('throws with a custom message via the thrown message', () => {
    try {
      validate(undefined, {
        custom: {
          with: () => {
            // eslint-disable-next-line @typescript-eslint/only-throw-error
            throw 'Gimmie an email'
          },
        },
      })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Gimmie an email')
    }
  })

  it('will not throw when option is undefined', () => {
    expect(() => validate('foo', { custom: undefined })).not.toThrow()
  })
})

describe('validate', () => {
  it('accepts the two argument version', () => {
    try {
      validate(null, {
        presence: { message: 'Email is required' },
      })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Email is required')
    }
    expect.assertions(1)
  })

  it('will not throw a bad error if custom message is not present', () => {
    try {
      // @ts-expect-error - testing a JS scenario
      validate(null, { presence: true })
    } catch (e) {
      expect(e).toHaveProperty('message', ' must be present')
    }
    expect.assertions(1)
  })

  it('accepts the three argument version', () => {
    try {
      validate(null, 'Email Address', { presence: true })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Email Address must be present')
    }
    expect.assertions(1)
  })

  it('accepts the three argument version when input form field name is snake case', () => {
    try {
      validate(null, 'email_address', { presence: true })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Email Address must be present')
    }
    expect.assertions(1)
  })

  it('accepts the three argument version when input form field name is camel case', () => {
    try {
      validate(null, 'emailAddress', {
        presence: true,
      })
    } catch (e) {
      expect(e).toHaveProperty('message', 'Email Address must be present')
    }
    expect.assertions(1)
  })

  it('overrides label with custom message', () => {
    try {
      validate(null, 'Email Address', {
        presence: { message: 'This cannot be blank' },
      })
    } catch (e) {
      expect(e).toHaveProperty('message', 'This cannot be blank')
    }
    expect.assertions(1)
  })

  it('chains multiple validators', () => {
    // fails first validator
    expect(() =>
      validate(null, 'email', {
        presence: true,
        format: /^\d+$/,
      }),
    ).toThrow(ValidationErrors.PresenceValidationError)

    // fails second validator
    expect(() =>
      validate('rob@cedarjs.com', 'email', {
        presence: true,
        format: /^\d+$/,
      }),
    ).toThrow(ValidationErrors.FormatValidationError)

    // passes all validators
    expect(() =>
      validate(12345, 'number', {
        presence: true,
        format: /^\d+$/,
      }),
    ).not.toThrow()
  })

  it('will not throw when no recipes are provided', () => {
    expect(() => {
      validate('foo', {})
    }).not.toThrow()
  })
})

describe('validateWithSync', () => {
  it('runs a custom function as a validation', () => {
    const validateFunction = vi.fn()
    validateWithSync(validateFunction)

    expect(validateFunction).toBeCalledWith()
  })

  it('catches errors and raises ServiceValidationError', () => {
    // Error instance
    try {
      validateWithSync(() => {
        throw new Error('Invalid value')
      })
    } catch (e) {
      expect(e instanceof ValidationErrors.ServiceValidationError).toEqual(true)
      expect(e).toHaveProperty('message', 'Invalid value')
    }

    // Error string
    try {
      validateWithSync(() => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw 'Bad input'
      })
    } catch (e) {
      expect(e instanceof ValidationErrors.ServiceValidationError).toEqual(true)
      expect(e).toHaveProperty('message', 'Bad input')
    }

    // Plain object with a message
    try {
      validateWithSync(() => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw { message: 'Too short' }
      })
    } catch (e) {
      expect(e instanceof ValidationErrors.ServiceValidationError).toEqual(true)
      expect(e).toHaveProperty('message', 'Too short')
    }

    expect.assertions(6)
  })
})

describe('validateWithSync with thrown values that are not Errors', () => {
  it.each([
    ['null', null, 'null'],
    ['undefined', undefined, 'undefined'],
    ['a number', 42, '42'],
    ['an object with a non-string message', { message: 5 }, '[object Object]'],
    ['an object without a prototype', Object.create(null), '[object Object]'],
  ])('converts %s to text', (_label, thrown, expected) => {
    expect.assertions(2)
    try {
      validateWithSync(() => {
        throw thrown
      })
    } catch (e) {
      expect(e instanceof ValidationErrors.ServiceValidationError).toEqual(true)
      expect(e).toHaveProperty('message', expected)
    }
  })
})

describe('validateWith', () => {
  it('runs a custom function as a validation', () => {
    const validateFunction = vi.fn()
    validateWith(validateFunction)

    expect(validateFunction).toBeCalledWith()
  })

  it('catches errors and raises ServiceValidationError', async () => {
    // Error instance
    try {
      await validateWith(() => {
        throw new Error('Invalid value')
      })
    } catch (e) {
      expect(e instanceof ValidationErrors.ServiceValidationError).toEqual(true)
      expect(e).toHaveProperty('message', 'Invalid value')
    }
    // Error string
    try {
      await validateWith(() => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw 'Bad input'
      })
    } catch (e) {
      expect(e instanceof ValidationErrors.ServiceValidationError).toEqual(true)
      expect(e).toHaveProperty('message', 'Bad input')
    }

    // Plain object with a message
    try {
      await validateWith(() => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw { message: 'Too short' }
      })
    } catch (e) {
      expect(e instanceof ValidationErrors.ServiceValidationError).toEqual(true)
      expect(e).toHaveProperty('message', 'Too short')
    }
    expect.assertions(6)
  })
})

const mockFindFirst = vi.fn()
const mockDb = {
  $transaction: async (func: (args: any) => Promise<any>) =>
    func({
      user: {
        findFirst: mockFindFirst,
      },
    }),
}

describe('validateUniqueness', () => {
  beforeEach(() => {
    mockFindFirst.mockClear()
  })

  it('throws an error if record is not unique', async () => {
    mockFindFirst.mockImplementation(() => ({
      id: 1,
      email: 'rob@cedarjs.com',
    }))

    try {
      await validateUniqueness(
        'user',
        { email: 'rob@cedarjs.com' },
        { db: mockDb },
        () => Promise.resolve(),
      )
    } catch (e) {
      expect(e).toBeInstanceOf(ValidationErrors.UniquenessValidationError)
    }
    expect.assertions(1)
  })

  it('calls callback if record is unique', async () => {
    mockFindFirst.mockImplementation(() => null)

    await validateUniqueness(
      'user',
      { email: 'rob@cedarjs.com' },
      { db: mockDb },
      () => {
        expect(true).toEqual(true)
        return Promise.resolve()
      },
    )

    expect.assertions(1)
  })

  it('throws with a default error message', async () => {
    mockFindFirst.mockImplementation(() => ({
      id: 2,
      email: 'rob@cedarjs.com',
    }))

    // single field
    try {
      await validateUniqueness(
        'user',
        { email: 'rob@cedarjs.com' },
        { db: mockDb },
        () => Promise.resolve(),
      )
    } catch (e) {
      expect(e).toHaveProperty('message', 'email must be unique')
    }

    // multiple fields
    try {
      await validateUniqueness(
        'user',
        { name: 'Rob', email: 'rob@cedarjs.com' },
        { db: mockDb },
        () => Promise.resolve(),
      )
    } catch (e) {
      expect(e).toHaveProperty('message', 'name, email must be unique')
    }
    expect.assertions(2)
  })

  it('throws with a custom error message', async () => {
    mockFindFirst.mockImplementation(() => ({
      id: 3,
      email: 'rob@cedarjs.com',
    }))

    try {
      await validateUniqueness(
        'user',
        { email: 'rob@cedarjs.com' },
        {
          db: mockDb,
          message: 'Email already taken',
        },
        () => Promise.resolve(),
      )
    } catch (e) {
      expect(e).toHaveProperty('message', 'Email already taken')
    }
    expect.assertions(1)
  })

  it('uses the given prisma client', async () => {
    const mockFindFirstOther = vi.fn()

    mockFindFirstOther.mockImplementation(() => ({
      id: 2,
      email: 'rob@cedarjs.com',
    }))

    const mockPrismaClient = {
      $transaction: async (
        func: (tx: UniquenessTransactionClient) => Promise<any>,
      ) =>
        func({
          user: {
            findFirst: mockFindFirstOther,
          },
        }),
    }

    expect(mockFindFirstOther).not.toBeCalled()

    await expect(
      validateUniqueness(
        'user',
        { email: 'rob@cedarjs.com' },
        { db: mockPrismaClient },
        () => Promise.resolve(),
      ),
    ).rejects.toThrowError('email must be unique')

    expect(mockFindFirstOther).toBeCalled()
    expect(mockFindFirst).not.toBeCalled()
  })

  it('does not include $self or $scope in error message', async () => {
    mockFindFirst.mockImplementation(() => ({
      id: 4,
      email: 'rob@cedarjs.com',
    }))

    try {
      await validateUniqueness(
        'user',
        {
          email: 'rob@cedarjs.com',
          $self: { id: 123 },
          $scope: { companyId: 5 },
        },
        { db: mockDb },
        () => Promise.resolve(),
      )
    } catch (e) {
      expect(e).toBeInstanceOf(ValidationErrors.UniquenessValidationError)
      if (e instanceof ValidationErrors.UniquenessValidationError) {
        expect(e.message).toEqual('email must be unique')
      }
    }

    expect(mockFindFirst).toHaveBeenCalled()
  })

  it('throws when no db is passed as an argument', async () => {
    await expect(
      validateUniqueness('user', { email: 'rob@cedarjs.com' }, () =>
        Promise.resolve(),
      ),
    ).rejects.toThrowError(
      'validateUniqueness could not resolve a Prisma `db` instance',
    )
  })
})

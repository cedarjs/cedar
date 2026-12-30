---
description: Cedar makes building forms easier with helper components
---

# Forms

Cedar provides several helpers to make building forms easier.
All of Cedar's helpers are simple wrappers around [React Hook Form](https://react-hook-form.com/) (RHF) that make it even easier to use in most cases.

If Cedar's helpers aren't flexible enough for you, you can use React Hook Form directly. `@cedarjs/forms` exports everything it does:

```jsx
import {
  useForm,
  useFormContext,
  /**
   * Or anything else React Hook Form exports!
   *
   * @see {@link https://react-hook-form.com/docs}
   */
} from '@cedarjs/forms'
```

## Overview

`@cedarjs/forms` exports the following components:

| Component         | Description                                                                                                                                        |
| :---------------- | :------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<Form>`          | Surrounds all components, providing form and error contexts                                                                                        |
| `<FormError>`     | Displays error messages from the server. Typically placed at the top of your form                                                                  |
| `<Label>`         | Used in place of the HTML `<label>` tag. Accepts error-styling props                                                                               |
| `<InputField>`    | Used in place of the HTML `<input>` tag. Accepts validation and error-styling props (also see the list of input field components enumerated below) |
| `<SelectField>`   | Used in place of the HTML `<select>` tag. Accepts validation and error-styling props                                                               |
| `<TextAreaField>` | Used in place of the HTML `<textarea>` tag. Accepts validation and error-styling props                                                             |
| `<FieldError>`    | Displays error messages if the field with the same `name` prop has validation errors. Only renders if there's an error on the associated field     |
| `<FieldGroup>`    | Groups fields that share a `name`, like radio buttons, and connects them to their error for screen readers                                         |
| `<Submit>`        | Used in place of `<button type="submit">`. Triggers validation and "submission" (executes the function passed to `<Form>`'s `onSubmit` prop)       |

All HTML `<input>` types are also available as components. They follow the naming convention `<TypeField>` where `Type` is one of the [HTML input types](https://developer.mozilla.org/en-US/docs/Web/HTML/Element/input#input_types).
We'll refer to them collectively as "input fields".
The full list is:

- `<ButtonField>`
- `<CheckboxField>`
- `<ColorField>`
- `<DateField>`
- `<DatetimeLocalField>`
- `<EmailField>`
- `<FileField>`
- `<HiddenField>`
- `<ImageField>`
- `<MonthField>`
- `<NumberField>`
- `<PasswordField>`
- `<RadioField>`
- `<RangeField>`
- `<ResetField>`
- `<SearchField>`
- `<SubmitField>`
- `<TelField>`
- `<TextField>`
- `<TimeField>`
- `<UrlField>`
- `<WeekField>`

### Validation and Error-styling Props

All components ending in `Field` (i.e. all input fields, along with `<SelectField>` and `<TextAreaField>`) accept validation and error-styling props.
By validation and error-styling props, we mean three props specifically:

- `validation`, which accepts all of React Hook Form's [`register` options](https://react-hook-form.com/api/useform/register), plus the Cedar-exclusive coercion helpers `valueAsBoolean`, `valueAsJSON`
- `errorClassName` and `errorStyle`, which are the classes and styles to apply if there's an error

Besides `name`, all other props passed to these components are forwarded to the tag they render.
Here's a table for reference:

| Prop             | Description                                                                                                                                                                                                    |
| :--------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`           | The name of the field. React Hook Form uses it a key to hook it up with everything else                                                                                                                        |
| `validation`     | All your validation logic. Accepts all of React Hook Form's [`register` options](https://react-hook-form.com/docs/useform/register), plus the Cedar-exclusive coercion helpers `valueAsBoolean`, `valueAsJSON` |
| `errorClassName` | The class name to apply if there's an error                                                                                                                                                                    |
| `errorStyle`     | The style to apply if there's an error                                                                                                                                                                         |

### Styling invalid fields with `aria-invalid`

Fields with an error, from validation or from the server, are rendered with `aria-invalid="true"`. It tells screen readers that the field is invalid, and you can use it to style errors in CSS.

With Tailwind, use the `aria-invalid` variant. The rest of the field's classes stay the same when there's an error, so you don't have to repeat them in `errorClassName`:

```jsx
<TextField
  name="email"
  className="rounded border border-gray-300 aria-invalid:border-red-500"
  validation={{ required: true }}
/>
```

With plain CSS, one rule can style all invalid fields in your app, except radio buttons:

```css title="web/src/index.css"
[aria-invalid='true'] {
  border-color: red;
}
```

Labels don't have an `aria-invalid` attribute. Use `:has()` to style a label that's right before an invalid field, or around it:

```css title="web/src/index.css"
label:has(+ [aria-invalid='true'], [aria-invalid='true']) {
  color: red;
}
```

If the label is somewhere else, use `errorClassName` on `<Label>`.

Radio buttons don't get `aria-invalid`, because ARIA only supports it on a whole radio group, not on the buttons in it. Put them in a [`<FieldGroup>`](#fieldgroup), which connects them to their error for screen readers, and use its `errorClassName` to style the group. You can also use `errorClassName` on each `<RadioField>` and its `<Label>`.

Pass your own `aria-invalid` to a field to override the value.

### Example

A typical React component using these helpers would look something like this:

```jsx
import {
  Form,
  Label,
  TextField,
  TextAreaField,
  FieldError,
  Submit,
} from '@cedarjs/forms'

const ContactPage = () => {
  const onSubmit = (data) => {
    console.log(data)
  }

  return (
    <Form onSubmit={onSubmit}>
      <Label name="name" className="label" errorClassName="label error" />
      <TextField
        name="name"
        className="input"
        errorClassName="input error"
        validation={{ required: true }}
      />
      <FieldError name="name" className="error-message" />

      <Label name="email" className="label" errorClassName="label error" />
      <TextField
        name="email"
        className="input"
        errorClassName="input error"
        validation={{
          required: true,
          pattern: {
            value: /[^@]+@[^\.]+\..+/,
          },
        }}
      />
      <FieldError name="email" className="error-message" />

      <Label name="message" className="label" errorClassName="label error" />
      <TextAreaField
        name="message"
        className="input"
        errorClassName="input error"
        validation={{ required: true }}
      />
      <FieldError name="message" className="error-message" />

      <Submit className="button">Save</Submit>
    </Form>
  )
}
```

## `<Form>`

Any form you want Cedar to validate and style in the presence errors should be surrounded by this tag.

| Prop          | Description                                                                                                                                                    |
| :------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config`      | Accepts an object containing options for React Hook Form's [`useForm` hook](https://react-hook-form.com/docs/useform)                                          |
| `formMethods` | The functions returned from `useForm`. You only need to use this prop if you need to access to one of the functions that `useForm` returns (see example below) |
| `onSubmit`    | Accepts a function to be called if validation succeeds. Called with an object containing name-value pairs of all the fields in your form                       |

All other props are forwarded to the `<form>` tag that it renders.

### `<Form>` Explained

`<Form>` encapsulates React Hook Form's `useForm` hook and `<FormProvider>` context, along with Cedar's `ServerError` context.
It's hard to talk about this component without getting into the nitty-gritty of React Hook Forms.

`useForm` is React Hook Form's major hook.
It returns a bunch of functions, one of which is `register`, which you use to quite literally "register" fields into React Hook Form so it can validate them.
(This has to do with [controlled vs. uncontrolled components](https://reactjs.org/docs/uncontrolled-components.html). React Hook Form takes the latter approach.)

All of Cedar's form helpers need the `register` function to do what they do. But they don't get it straight from `<Form>` because they could be nested arbitrarily deep. That's where `<FormProvider>` comes in: by passing the functions returned from `useForm` to `<FormProvider>`, Cedar's helpers can just use `useFormContext` to get what they need.

### Using `formMethods`

There are some functions that `useForm` returns that it'd be nice to have access to.
For example, `useForm` returns a function `reset`, which resets the form's fields.
To access it, you have to call `useForm` yourself.
But you still need to pass `useForm`'s return to the `<FormProvider>` so that Cedar's helpers can register themselves:

```jsx
import { useForm } from 'react-hook-form'

const ContactPage = () => {
  const formMethods = useForm()

  const onSubmit = (data) => {
    console.log(data)
    formMethods.reset()
  }

  return (
    <Form formMethods={formMethods} onSubmit={onSubmit}>
      // Still works!
      <TextField name="name" validation={{ required: true }}>
    </Form>
  )
}
```

## `<FormError>`

This helper renders a `<div role="alert">` so screen readers can announce a failed save. Pass a different `role` to change it or `role={undefined}` to omit it.

By default, the `<p>` shows the error message, and any field errors are listed in a `<ul>` below it. For [service validations](services.md#service-validations), the message is the same as the field error, so the `<p>` shows "Errors prevented this form from being saved" instead.

Use `title` to customize the heading. When `title` replaces the error's own message and the list is otherwise empty, `<FormError>` moves that message to the list.

![image](https://user-images.githubusercontent.com/32992335/138611080-9bb138a9-59cc-406d-b926-ef46f4aa7997.png)

For example, let's say you have a form with a `<TextField>` for a user's email address, but you didn't specify any validation on it:

```jsx {20}
import { useMutation } from '@cedarjs/web'

const CREATE_CONTACT = gql`
  mutation CreateContactMutation($input: ContactInput!) {
    createContact(input: $input) {
      id
    }
  }
`

const ContactPage = () => {
  const [create, { loading, error }] = useMutation(CREATE_CONTACT)

  const onSubmit = (data) => {
    create({ variables: { input: data } })
  }

  return (
    <Form onSubmit={onSubmit}>
      <FormError error={error} title="Can't create new contact:" />
      {/* No validation—any email goes! */}
      <TextField name="email" />
    </Form>
  )
}
```

Since there's no validation, anything goes!
On the client at least.
GraphQL is built on types, so it's not going to let just anything through.
Instead it'll throw an error and bubble it back up to the top (via the `error` object returned by the `useMutation` hook) where `<FormError>` can render something like:

```html
<div role="alert">
  <p>Can't create new contact:</p>
  <ul>
    <li>email is not formatted like an email address</li>
  </ul>
</div>
```

## `<Label>`

Renders an HTML `<label>` tag with different `className` and `style` props depending on whether the field it's associated with has a validation error.

This tag can be self-closing, in which case the `name` becomes the text of the label:

```html
<label name="name" className="input" errorClassName="input error" />

<!-- Renders: <label for="name" class="input">name</label> -->
```

It can also have standard separate open/close tags and take text inside, in which case that text is the text of the rendered `<label>`:

```html
<label name="name" className="input" errorClassName="input error"
  >Your Name</label
>

<!-- Renders: <label for="name" class="input">Your Name</label> -->
```

All props are passed to the underlying `<label>` tag besides the ones listed below:

| Prop             | Description                                                                                                                               |
| :--------------- | :---------------------------------------------------------------------------------------------------------------------------------------- |
| `name`           | The name of the field that this label is associated with. This should be the same as the `name` prop on the input field this label is for |
| `errorClassName` | The `className` that's used if the field with the same `name` has a validation error                                                      |
| `errorStyle`     | The `style` that's used if the field with the same `name` has a validation error                                                          |

## Input Fields

Inputs are the backbone of most forms.
While you can use `<InputField>` and it's `type` prop to make all the different kinds of input fields you'd use in a form, it's often easier to reach for the named input fields (listed above) which have defaults for things like coercion configured where appropriate.

### Default coercion

Certain input fields handle coercion automatically, but you can always override the coercion or, if it's not built-in, set it manually via the `validation` prop's [setValueAs](https://react-hook-form.com/docs/useform/register) property.

The input fields that coerce automatically are:

| Field                  | Default coercion |
| :--------------------- | :--------------- |
| `<CheckboxField>`      | `valueAsBoolean` |
| `<NumberField>`        | `valueAsNumber`  |
| `<DateField>`          | `valueAsDate`    |
| `<DatetimeLocalField>` | `valueAsDate`    |

`valueAsDate` and `valueAsNumber` are built into React Hook Form and are based on the HTML standard.
But because Cedar uses GraphQL on the backend, it's important that the types submitted by the form be what the GraphQL server expects.
Instead of forcing users to make heavy-use of `setValueAs` for custom coercion, Cedar extends react hook form's `valueAs` properties with two more for convenience:

- `valueAsBoolean`
- `valueAsJSON`

### Default treatment of empty input values

Cedar provides a flexible treatment of empty input field value. Appropriate treatment of empty fields can make working with fields for database relations easier.

The treatment of empty field values is governed by the following:

1. If `setValueAs` is specified by the user, the specified function will determine the behavior of empty fields.
2. If the `emptyAs` prop is set, then the `emptyAs` prop will determine the field value on an empty condition. See below for `emptyAs` prop values.
3. If the `validation = { required: true }` prop is set, an empty field will return null. However,
   the validation provided by react-hook-forms should engage and prevent submission of the form as an empty value
   would not satisfy the `required` validation.
4. If the field is an `Id` field, that is its name ends in "Id", then an empty field will return `null`. A `null` value is the most appropriate value for most database relation fields.
   For scenarios where another value is required for empty cases, utilize the `emptyAs` prop.
5. If none of the above cases apply, the field value will be set as follows for empty field scenarios:
   - DateFields &rarr; null
   - NumberFields &rarr; NaN
   - TextFields with valueAsNumber set &rarr; NaN
   - SelectFields with valueAsNumber set &rarr; NaN
   - SelectFields without valueAsNumber set &rarr; '' (empty string)
   - TextFields with valueAsJSON set &rarr; null
   - TextFields and comparable &rarr; '' (empty string)

### emptyAs prop

The `emptyAs` prop allows the user to override the default value for an input field if the field is empty. Provided that a `setValueAs` prop is not specified, Cedar will allow you to override the default empty value returned.
The possible values for `emptyAs` are:

- `null`
- `'undefined'`
- `0`
- `''` (empty string)

For example:

```
<NumberField name="quantity" emptyAs="undefined" />
<NumberField name="score" emptyAs={null} />
```

will return `undefined` if the field is empty.

### Default values and fresh data

Input fields only read `defaultValue` and `defaultChecked` once, when they're first rendered. New default values on a later render don't change what's in the form, so they can't overwrite what the user has typed.

This matters when a Cell renders a form for editing a record. By default, Cells use the [`cache-and-network` fetch policy](cells.md#beforequery), which renders `Success` with cached data first, and then again when the server has answered. If the record has been changed somewhere else since it was cached, the form keeps showing the old values, and saving it writes them back over the newer ones.

So a Cell with an edit form should wait for fresh data. Set the fetch policy to `network-only` in `beforeQuery`, and the Cell renders `Loading` until the server has answered:

```jsx title="web/src/components/Post/EditPostCell/EditPostCell.jsx"
export const beforeQuery = (variables) => ({
  variables,
  fetchPolicy: 'network-only',
})
```

Give the form a `key` with the id of the record too. When the user goes straight from one record to another, React can keep the form and the values that are in it. With a `key`, React creates a new form for each record:

```jsx title="web/src/components/Post/EditPostCell/EditPostCell.jsx"
<PostForm key={post.id} post={post} onSave={onSave} />
```

The edit Cells that `yarn cedar generate scaffold` creates already do both.

### Custom Input Fields

You can create a custom field that integrates with Cedar through the use of Cedar's `useRegister` and `useErrorStyles` hooks. Each of these serving a different purpose depending on what you are trying to build.

`useRegister` registers the field with react-hook-form and is a wrapper for [`register`](https://react-hook-form.com/docs/useform/register).

`useErrorStyles` sets up error styling for your custom input field.

Using these two together you can create custom input fields that replicate a Cedar input field while also allowing for custom domain logic.

Neither of them sets `aria-invalid` or `aria-describedby`. Get the value for `aria-invalid` from React Hook Form's [`getFieldState`](https://react-hook-form.com/docs/useform/getfieldstate), like in the example below, or from `fieldState.invalid` if you use a `Controller`. For `aria-describedby`, give the `<FieldError>` an `id` and point to it while there's an error.

In the following example we have an all-in-one custom required input field with label, input, and error display.

```jsx
import {
  FieldError,
  useErrorStyles,
  useFormContext,
  useRegister,
} from '@cedarjs/forms'

const RequiredField = ({ label, name, validation }) => {
  const register = useRegister({
    name,
    validation: { ...validation, required: true },
  })

  const { formState, getFieldState } = useFormContext()
  const { invalid } = getFieldState(name, formState)

  const { className: labelClassName, style: labelStyle } = useErrorStyles({
    className: `my-label-class`,
    errorClassName: `my-label-error-class`,
    name,
  })

  const { className: inputClassName, style: inputStyle } = useErrorStyles({
    className: `my-input-class`,
    errorClassName: `my-input-error-class`,
    name,
  })

  return (
    <>
      <label className={labelClassName} style={labelStyle}>
        {label}
      </label>
      <input
        className={inputClassName}
        style={inputStyle}
        aria-invalid={invalid}
        aria-describedby={invalid ? `${name}-error` : undefined}
        type="text"
        {...register}
      />
      <FieldError name={name} id={`${name}-error`} />
    </>
  )
}
```

### Nesting fields in a `<label>`

Cedar's ESLint config (when `a11y` is enabled in `cedar.toml`) runs the `jsx-a11y/label-has-associated-control` rule and tells it about the labelable `@cedarjs/forms` field components (all of them except `HiddenField`, since hidden inputs can't be labelled), so a field nested inside a plain `<label>` counts as an associated control:

```jsx
<label>
  <CheckboxField name="active" />
  Active
</label>
```

The rule matches components by their JSX tag name.
If you wrap a custom input field in a `<label>` the same way, or configure the rule yourself in a stricter local ESLint config, set the rule's `controlComponents` option.
Setting the option replaces Cedar's list, so include the `@cedarjs/forms` fields you use along with your own components:

```js
'jsx-a11y/label-has-associated-control': [
  'error',
  { controlComponents: ['TextField', 'CheckboxField', 'MyCustomField'] },
],
```

### Picking several values with checkboxes

To let users pick any number of items from a list, such as the tags of a post, render one `<CheckboxField>` per item.
Give them all the same `name`, and a `value` each, and put them in a [`<FieldGroup>`](#fieldgroup):

```jsx title="web/src/components/PostForm/PostForm.jsx"
const PostForm = ({ post, tags, onSave }) => {
  const tagIds = post?.tags.map((tag) => tag.id) ?? []

  return (
    <Form onSubmit={onSave} config={{ defaultValues: { tagIds } }}>
      <FieldGroup name="tagIds" legend="Tags">
        {tags.map((tag) => (
          <label key={tag.id}>
            <CheckboxField id={`tag-${tag.id}`} name="tagIds" value={tag.id} />
            {tag.name}
          </label>
        ))}
      </FieldGroup>

      <Submit>Save</Submit>
    </Form>
  )
}

// If the user checks the first and the third tag,
// the onSubmit handler receives their values:
//
// { tagIds: ["tag1", "tag3"] }
//
```

- The array in `defaultValues` decides which boxes are checked from the start, so the fields don't need `defaultChecked`. Always pass an array, even if it's empty. Without it you get `false` when nothing is checked, and a string and not an array when the list only has one checkbox.
- Each field needs its own `id`, because `id` is the same as `name` by default.
- The values are always strings, and so are the ones in `defaultValues`. If your ids are integers, use `tag.id.toString()` there, or the boxes won't be checked. Convert them back in `onSubmit`, with `tagIds.map(Number)`.

To save the values, add the field to both input types in the SDL. Use `[Int!]!` if your ids are integers:

```graphql title="api/src/graphql/posts.sdl.js"
input CreatePostInput {
  # ...
  tagIds: [String!]!
}

input UpdatePostInput {
  # ...
  tagIds: [String!]!
}
```

In the service, turn the ids into relations with `connect` when you create the record, and with `set` when you update it, so that unchecked items are removed:

```js title="api/src/services/posts/posts.js"
export const updatePost = ({ id, input: { tagIds, ...data } }) => {
  return db.post.update({
    where: { id },
    data: { ...data, tags: { set: tagIds.map((id) => ({ id })) } },
  })
}
```

### Controlled Component Fields

If you're working with a fully-featured component library, or have your own production-ready components, you may want to integrate them with Cedar's forms seamlessly.
You can via Cedar forms' `useErrorStyles` hook and React Hook Form's `Controller` component.
The following example shows how you could go about integrating a component from [`primereact`](https://www.primefaces.org/primereact/) for use in in Cedar's forms like any of the named-input fields listed above:

```tsx title="web/src/components/ToggleButtonField/ToggleButtonField.tsx"
import { ToggleButton } from 'primereact/togglebutton'
import type { ToggleButtonProps } from 'primereact/togglebutton'

import { Controller, RegisterOptions, useErrorStyles } from '@cedarjs/forms'

interface Props extends ToggleButtonProps {
  validation?: RegisterOptions
  errorClassName?: string
}

const ToggleButtonField = (props: Props) => {
  const {
    name,
    className,
    errorClassName,
    defaultValue,
    validation,
    style,
    ...propsRest
  } = props

  const { className: componentClassName, style: componentStyle } =
    useErrorStyles({
      className: className,
      errorClassName: errorClassName,
      name: name,
    })

  return (
    <Controller
      name={name}
      defaultValue={defaultValue}
      rules={validation}
      render={({ field: { onChange, onBlur, value, name, ref } }) => (
        <ToggleButton
          {...propsRest}
          checked={value}
          onChange={onChange}
          onBlur={onBlur}
          ref={ref}
          name={name}
          className={componentClassName}
          style={{ ...componentStyle, ...style }}
        />
      )}
    />
  )
}

export default ToggleButtonField
```

## `<SelectField>`

Renders an HTML `<select>` tag.
It's possible to select multiple values using the `multiple` prop.
When `multiple` is `true`, this field returns an array of values in the same order as the list of options, not in the order they were selected.

```jsx
<SelectField name="toppings" multiple={true}>
  <option>'lettuce'</option>
  <option>'tomato'</option>
  <option>'pickle'</option>
  <option>'cheese'</option>
</SelectField>

// If the user chooses lettuce, tomato, and cheese,
// the onSubmit handler receives:
//
// { toppings: ["lettuce", "tomato", "cheese"] }
//
```

### Validation

In these two examples, one with multiple-field selection, validation requires that a field be selected and that the user doesn't select the first value in the dropdown menu:

```jsx
<SelectField
  name="selectSingle"
  validation={{
    required: true,
    validate: {
      matchesInitialValue: (value) => {
        return (
          value !== 'Please select an option' ||
          'Select an Option'
        )
      },
    },
  }}
>
  <option>Please select an option</option>
  <option>Option 1</option>
  <option>Option 2</option>
</SelectField>
<FieldError name="selectSingle" style={{ color: 'red' }} />
```

```jsx {2}
<SelectField
  multiple={true}
  name="selectMultiple"
  validation={{
    required: true,
    validate: {
      matchesInitialValue: (value) => {
        let returnValue = [true]
        returnValue = value.map((element) => {
          if (element === 'Please select an option')
            return 'Select an Option'
        })
        return returnValue[0]
      },
    },
  }}
>
  <option>Please select an option</option>
  <option>Option 1</option>
  <option>Option 2</option>
</SelectField>
<FieldError name="selectMultiple" style={{ color: 'red' }} />
```

### Coercion

Typically, a `<SelectField>` returns a string, but you can use one of the `valueAs` properties to return another type.
An example use-case is when `<SelectField>` is being used to select a numeric identifier.
Without the `valueAsNumber` property, `<SelectField>` returns a string.
But, as per the example below, the `valueAsNumber` can be used to return an `Int`:

```jsx
<SelectField name="select" validation={{ valueAsNumber: true }}>
  <option value={1}>Option 1</option>
  <option value={2}>Option 2</option>
  <option value={3}>Option 3</option>
</SelectField>
```

If `Option 3` is selected, the `<Form>`'s `onSubmit` function is passed data as follows:

```jsx
{
  select: 3,
}
```

## `<FieldError>`

Renders a `<span>` containing a validation error message if the field with the same `name` attribute has a validation error. Otherwise renders nothing.

```html
<FieldError name="name" className="error-message">
  <!-- Renders: <span class="error-message">name is required</span> --></FieldError
>
```

The field gets an `aria-describedby` that points to the `<FieldError>` while there's an error, so that screen readers read the message when the user gets to the field:

```html
<input id="name" name="name" aria-invalid="true" aria-describedby="_r_0_" />
<span id="_r_0_" class="error-message">name is required</span>
```

If you pass your own `aria-describedby` to the field, for a help text for example, the error is added to it. You can also give the `<FieldError>` an `id` of your own.

When the failed validation rule doesn't have a message, `<FieldError>` uses a default one based on the type of the error: "name is required", "name is too short", and so on. Errors of a type it has no specific message for, like the keys of a `validate` object, get "name is not valid".

### Custom rendering with `render`

Pass a `render` function to render something other than a `<span>`. It's only called when there's an error, and receives:

| Name       | Description                                                                                                                                         |
| :--------- | :-------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`       | Put it on the element with the message, to connect the field to it for screen readers                                                               |
| `message`  | The error message. Falls back to the default message described above                                                                                |
| `messages` | The message of every failed validation rule, keyed by rule. Only set when the form is configured with `criteriaMode: 'all'`                         |
| `type`     | What caused the error: the validation rule (`required`, `minLength`, ...), the key in a `validate` object, or `server` for errors from the API side |

```jsx
<FieldError
  name="email"
  render={({ id, message }) => (
    <Alert id={id} severity="error">
      {message}
    </Alert>
  )}
/>
```

By default React Hook Form stops at a field's first failed rule. With `criteriaMode: 'all'` it collects all of them, and `messages` lets you show every one:

```jsx
<Form onSubmit={onSubmit} config={{ criteriaMode: 'all' }}>
  <PasswordField
    name="password"
    validation={{
      minLength: { value: 8, message: 'Use at least 8 characters' },
      pattern: { value: /\d/, message: 'Include a number' },
    }}
  />
  <FieldError
    name="password"
    render={({ id, messages }) => (
      <ul id={id} className="error-message">
        {Object.entries(messages).map(([type, message]) => (
          <li key={type}>{message}</li>
        ))}
      </ul>
    )}
  />
</Form>
```

### Form-level errors

React Hook Form keeps errors that don't belong to a field under `root`. Set one with `setError('root.<key>', ...)` and show it by giving `<FieldError>` the same name:

```jsx
import { Form, FieldError, useForm } from '@cedarjs/forms'

const ContactPage = () => {
  const formMethods = useForm()

  const onSubmit = async (data) => {
    const response = await fetch('/api/contact', {
      method: 'POST',
      body: JSON.stringify(data),
    })

    if (!response.ok) {
      formMethods.setError('root.server', {
        type: 'server',
        message: 'Something went wrong. Please try again',
      })
    }
  }

  return (
    <Form formMethods={formMethods} onSubmit={onSubmit}>
      <FieldError name="root.server" className="error-message" />
      {/* ... */}
    </Form>
  )
}
```

There are no default messages for `root` errors: without a `message` (and without `render`), `<FieldError>` renders nothing.

:::info React Hook Form's `<ErrorMessage>`

`@cedarjs/forms` also exports React Hook Form's own [`<ErrorMessage>`](https://react-hook-form.com/docs/useformstate/errormessage) component. It doesn't have default messages, so it renders an empty string for a rule like `required: true`, and it doesn't take `className` or `style`. Prefer `<FieldError>` unless you have a specific need for it.

:::

## `<FieldGroup>`

Radio buttons that belong together share a `name`, and each one has its own label. Wrap them in a `<FieldGroup>` to show what they're about. It renders a `<fieldset>` with a `<legend>`, which screen readers read when the user gets to the group:

```jsx
<FieldGroup name="size" legend="Size" errorClassName="group-error">
  <label>
    <RadioField
      id="size-small"
      name="size"
      value="SMALL"
      validation={{ required: 'Pick a size' }}
    />
    Small
  </label>
  <label>
    <RadioField
      id="size-large"
      name="size"
      value="LARGE"
      validation={{ required: 'Pick a size' }}
    />
    Large
  </label>
  <FieldError name="size" className="error-message" />
</FieldGroup>
```

Put the `<FieldError>` inside the group, and give it the same `name` as the group. When there's an error, it becomes the group's description:

```html
<fieldset class="group-error" aria-describedby="_r_0_">
  <legend>Size</legend>
  <!-- ... -->
  <span id="_r_0_" class="error-message">Pick a size</span>
</fieldset>
```

The fields in the group don't get an `aria-describedby` of their own, so that screen readers don't repeat the error for each of them.

It works the same way for [checkboxes that share a `name`](#picking-several-values-with-checkboxes). Give each field its own `id`, because `id` is the same as `name` by default.

| Prop                             | Description                                                       |
| -------------------------------- | ----------------------------------------------------------------- |
| `name`                           | The name that the fields in the group share                       |
| `legend`                         | What the group is about, for example the question it's asking     |
| `legendClassName`, `legendStyle` | The class name and style for the `<legend>`                       |
| `errorClassName`, `errorStyle`   | The class name and style for the `<fieldset>` if there's an error |

All other props are passed on to the `<fieldset>`.

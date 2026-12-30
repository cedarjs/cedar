import type {
  EditContactById,
  EditContactByIdVariables,
  UpdateContactInput,
  UpdateContactMutation,
  UpdateContactMutationVariables,
} from 'types/graphql'

import { navigate, routes } from '@cedarjs/router'
import type {
  CellSuccessProps,
  CellFailureProps,
  TypedDocumentNode,
  CellBeforeQueryResult,
} from '@cedarjs/web'
import { useMutation } from '@cedarjs/web'
import { toast } from '@cedarjs/web/toast'

import ContactForm from 'src/components/Contact/ContactForm'

export const QUERY: TypedDocumentNode<EditContactById> = gql`
  query EditContactById($id: Int!) {
    contact: contact(id: $id) {
      id
      name
      email
      message
      createdAt
    }
  }
`

// The form's fields only read their default values once, so the Cell waits for
// fresh data here. With cached data the form could show, and save, old values
export const beforeQuery = (
  variables: EditContactByIdVariables
): CellBeforeQueryResult<EditContactByIdVariables> => ({
  variables,
  fetchPolicy: 'network-only',
})

const UPDATE_CONTACT_MUTATION: TypedDocumentNode<
  UpdateContactMutation,
  UpdateContactMutationVariables
> = gql`
  mutation UpdateContactMutation($id: Int!, $input: UpdateContactInput!) {
    updateContact(id: $id, input: $input) {
      id
      name
      email
      message
      createdAt
    }
  }
`

export const Loading = () => <div>Loading...</div>

export const Empty = () => <div>Contact not found</div>

export const Failure = ({ error }: CellFailureProps) => (
  <div className="rw-cell-error">{error?.message}</div>
)

export const Success = ({ contact }: CellSuccessProps<EditContactById>) => {
  const [updateContact, { loading, error }] = useMutation(
    UPDATE_CONTACT_MUTATION,
    {
      onCompleted: () => {
        toast.success('Contact updated')
        navigate(routes.contacts())
      },
      onError: (error) => {
        toast.error(error.message)
      },
    }
  )

  const onSave = (input: UpdateContactInput) => {
    updateContact({ variables: { id: contact.id, input } })
  }

  return (
    <div className="rw-segment">
      <header className="rw-segment-header">
        <h2 className="rw-heading rw-heading-secondary">
          Edit Contact {contact.id}
        </h2>
      </header>
      <div className="rw-segment-main">
        <ContactForm
          key={contact.id}
          contact={contact}
          onSave={onSave}
          error={error}
          loading={loading}
        />
      </div>
    </div>
  )
}

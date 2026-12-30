import type {
  EditPostById,
  EditPostByIdVariables,
  UpdatePostInput,
  UpdatePostMutation,
  UpdatePostMutationVariables,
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

import PostForm from 'src/components/Post/PostForm'

export const QUERY: TypedDocumentNode<EditPostById> = gql`
  query EditPostById($id: Int!) {
    post: post(id: $id) {
      id
      title
      body
      authorId
      createdAt
    }
  }
`

// The form's fields only read their default values once, so the Cell waits for
// fresh data here. With cached data the form could show, and save, old values
export const beforeQuery = (
  variables: EditPostByIdVariables
): CellBeforeQueryResult<EditPostByIdVariables> => ({
  variables,
  fetchPolicy: 'network-only',
})

const UPDATE_POST_MUTATION: TypedDocumentNode<
  UpdatePostMutation,
  UpdatePostMutationVariables
> = gql`
  mutation UpdatePostMutation($id: Int!, $input: UpdatePostInput!) {
    updatePost(id: $id, input: $input) {
      id
      title
      body
      authorId
      createdAt
    }
  }
`

export const Loading = () => <div>Loading...</div>

export const Empty = () => <div>Post not found</div>

export const Failure = ({ error }: CellFailureProps) => (
  <div className="rw-cell-error">{error?.message}</div>
)

export const Success = ({ post }: CellSuccessProps<EditPostById>) => {
  const [updatePost, { loading, error }] = useMutation(UPDATE_POST_MUTATION, {
    onCompleted: () => {
      toast.success('Post updated')
      navigate(routes.posts())
    },
    onError: (error) => {
      toast.error(error.message)
    },
  })

  const onSave = (input: UpdatePostInput) => {
    updatePost({ variables: { id: post.id, input } })
  }

  return (
    <div className="rw-segment">
      <header className="rw-segment-header">
        <h2 className="rw-heading rw-heading-secondary">Edit Post {post.id}</h2>
      </header>
      <div className="rw-segment-main">
        <PostForm
          key={post.id}
          post={post}
          onSave={onSave}
          error={error}
          loading={loading}
        />
      </div>
    </div>
  )
}

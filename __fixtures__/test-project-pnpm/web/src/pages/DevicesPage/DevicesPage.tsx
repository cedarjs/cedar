import { useEffect } from 'react'

import type {
  EndOtherUserSessionsMutation,
  EndOtherUserSessionsMutationVariables,
  EndUserSessionMutation,
  EndUserSessionMutationVariables,
  FindUserSessions,
  FindUserSessionsVariables,
} from 'types/graphql'

import { Redirect, routes } from '@cedarjs/router'
import { Metadata, useMutation, useQuery } from '@cedarjs/web'
import type { TypedDocumentNode } from '@cedarjs/web'
import { toast, Toaster } from '@cedarjs/web/toast'

import { useAuth } from 'src/auth'

const QUERY: TypedDocumentNode<FindUserSessions, FindUserSessionsVariables> =
  gql`
    query FindUserSessions {
      userSessions {
        id
        userAgent
        createdAt
        isCurrent
      }
    }
  `

const END_SESSION_MUTATION: TypedDocumentNode<
  EndUserSessionMutation,
  EndUserSessionMutationVariables
> = gql`
  mutation EndUserSessionMutation($id: String!) {
    endUserSession(id: $id)
  }
`

const END_OTHER_SESSIONS_MUTATION: TypedDocumentNode<
  EndOtherUserSessionsMutation,
  EndOtherUserSessionsMutationVariables
> = gql`
  mutation EndOtherUserSessionsMutation {
    endOtherUserSessions
  }
`

// The first match is used. Most browsers also mention Chrome and Safari, and
// Android also mentions Linux, so the order matters
const BROWSERS: [RegExp, string][] = [
  [/Edg/, 'Edge'],
  [/OPR/, 'Opera'],
  [/Firefox|FxiOS/, 'Firefox'],
  [/Chrome|CriOS/, 'Chrome'],
  [/Safari/, 'Safari'],
]
const SYSTEMS: [RegExp, string][] = [
  [/iPhone/, 'iPhone'],
  [/iPad/, 'iPad'],
  [/Android/, 'Android'],
  [/Windows/, 'Windows'],
  [/Mac OS X/, 'macOS'],
  [/CrOS/, 'ChromeOS'],
  [/Linux/, 'Linux'],
]

const describeDevice = (userAgent?: string | null) => {
  const [browser, system] = [BROWSERS, SYSTEMS].map((names) => {
    return names.find(([pattern]) => pattern.test(userAgent ?? ''))?.[1]
  })

  return [browser, system].filter(Boolean).join(' on ') || 'Unknown device'
}

const DevicesPage = () => {
  const { isAuthenticated, loading, reauthenticate } = useAuth()

  // Another device can have logged this one out while the app was open here. This
  // makes `isAuthenticated` up to date, so that the user gets to the login page
  useEffect(() => {
    reauthenticate()
  }, [reauthenticate])

  const { data, error, refetch } = useQuery(QUERY, {
    skip: !isAuthenticated,
    // The list has to be up to date, and belong to the user who is logged in now
    fetchPolicy: 'network-only',
  })

  const mutationOptions = {
    onCompleted: () => {
      toast.success('Logged out!')
      refetch()
    },
    onError: (error: Error) => {
      toast.error(error.message)
    },
  }
  const [endSession, { loading: endingSession }] = useMutation(
    END_SESSION_MUTATION,
    mutationOptions
  )
  const [endOtherSessions, { loading: endingOtherSessions }] = useMutation(
    END_OTHER_SESSIONS_MUTATION,
    mutationOptions
  )
  const pending = endingSession || endingOtherSessions

  if (loading) {
    return null
  }

  // Only a logged in user has devices to manage
  if (!isAuthenticated) {
    return <Redirect to={routes.login()} options={{ replace: true }} />
  }

  return (
    <>
      <Metadata title="Devices" />

      <main className="rw-main">
        <Toaster toastOptions={{ className: 'rw-toast', duration: 6000 }} />
        <div className="rw-scaffold rw-login-container">
          <div className="rw-segment">
            <header className="rw-segment-header">
              <h2 className="rw-heading rw-heading-secondary">Devices</h2>
            </header>

            <div className="rw-segment-main">
              {error && (
                <div role="alert" className="rw-cell-error">
                  {error.message}
                </div>
              )}
              {data && (
                <>
                  <p>
                    This is where you are logged in, and since when. Log out the
                    devices that you don&apos;t recognize.
                  </p>
                  <table className="rw-table">
                    <tbody>
                      {data.userSessions.map((session) => {
                        const { id, userAgent, createdAt, isCurrent } = session
                        const device = describeDevice(userAgent)
                        const loggedInAt = new Date(createdAt).toLocaleString(
                          undefined,
                          { dateStyle: 'medium', timeStyle: 'short' }
                        )

                        return (
                          <tr key={id}>
                            <td>
                              {device}
                              <br />
                              {loggedInAt}
                            </td>
                            <td>
                              {isCurrent ? (
                                'This device'
                              ) : (
                                <nav className="rw-table-actions">
                                  <button
                                    type="button"
                                    title={
                                      'Log out ' + device + ', ' + loggedInAt
                                    }
                                    className="rw-button rw-button-small rw-button-red"
                                    onClick={() =>
                                      endSession({ variables: { id } })
                                    }
                                    disabled={pending}
                                  >
                                    Log out
                                  </button>
                                </nav>
                              )}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                  {data.userSessions.length > 1 && (
                    <div className="rw-button-group">
                      <button
                        type="button"
                        className="rw-button rw-button-blue"
                        onClick={() => endOtherSessions()}
                        disabled={pending}
                      >
                        Log out all other devices
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </main>
    </>
  )
}

export default DevicesPage

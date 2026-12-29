import type { MutationResolvers, QueryResolvers } from 'types/graphql'

import { sessions } from 'src/lib/auth'

// These only let users see and end their own sessions. See
// https://cedarjs.com/docs/auth/dbauth#listing-and-ending-sessions

export const userSessions: QueryResolvers['userSessions'] = async () => {
  const current = await sessions.current(context.request)
  const all = await sessions.list(context.currentUser!.id)

  return all.map((session) => ({
    ...session,
    isCurrent: session.id === current?.id,
  }))
}

export const endUserSession: MutationResolvers['endUserSession'] = ({ id }) => {
  return sessions.end({ id, userId: context.currentUser!.id })
}

export const endOtherUserSessions: MutationResolvers['endOtherUserSessions'] =
  () => {
    return sessions.endOthers(context.request)
  }

export const schema = gql`
  type UserSession {
    id: String!
    userAgent: String
    createdAt: DateTime!
    isCurrent: Boolean!
  }

  type Query {
    userSessions: [UserSession!]! @requireAuth
  }

  type Mutation {
    endUserSession(id: String!): Boolean! @requireAuth
    endOtherUserSessions: Int! @requireAuth
  }
`

import type { APIGatewayProxyEvent } from 'aws-lambda'
import { v4 as uuidv4 } from 'uuid'

import { getEventHeader } from '@cedarjs/api'

import {
  NotLoggedInError,
  SessionDecryptionError,
  SessionModelNotFoundError,
} from './errors.js'
import { decryptSession, extractCookie, getSession } from './shared.js'

type RequestOrEvent = APIGatewayProxyEvent | Request

// The shortest default length that Prisma gives a `String` column. It's what
// MySQL has. Saving something longer than the column fails
const MAX_USER_AGENT_LENGTH = 191

/** A row in the `UserSession` model */
export interface UserSession {
  id: string
  userId: string | number
  /** The browser the user logged in with */
  userAgent: string | null
  createdAt: Date
  expiresAt: Date
}

/** The parts of a Prisma model that are used here */
interface UserSessionModel {
  create(args: {
    data: Omit<UserSession, 'createdAt'>
  }): PromiseLike<UserSession>
  findUnique(args: { where: { id: string } }): PromiseLike<UserSession | null>
  findMany(args: { where: object; orderBy: object }): PromiseLike<UserSession[]>
  deleteMany(args: { where: object }): PromiseLike<{ count: number }>
}

export interface CreateSessionsOptions<TDb extends object> {
  /** Prisma client */
  db: TDb
  /** The same name that you give to `DbAuthHandler` in `cookie.name` */
  cookieName: string
  /**
   * The name of the property you'd call on `db` to access your session table. If
   * your Prisma model is named `UserSession` it's `userSession`, as in
   * `db.userSession`
   */
  modelAccessor: keyof TDb
}

/**
 * The sessions that are saved in the database. Everything that reads or creates a
 * session needs this object: `createAuthDecoder()`, `DbAuthHandler`,
 * `OAuthHandler` and `initDbAuthMiddleware()`.
 *
 * `request` is `context.request` in a service, or the request or Lambda event that
 * a function gets. It's `unknown` because that's what the type is in `context`.
 */
export interface DbAuthSessions {
  /**
   * Returns what the session cookie in the request holds, which is the fields in
   * `allowedUserFields`. Returns `null` if nobody is logged in, or if the session
   * has ended
   */
  read(request: unknown): Promise<Record<string, any> | null>

  /**
   * Returns the session the request belongs to, or `null` if nobody is logged in,
   * or if the session has ended
   */
  current(request: unknown): Promise<UserSession | null>

  /** Returns the user's sessions that haven't expired, with the newest first */
  list(userId: string | number): Promise<UserSession[]>

  /**
   * Ends one of the user's sessions. Returns `false` if the user doesn't have a
   * session with that id
   */
  end(session: { id: string; userId: string | number }): Promise<boolean>

  /** Ends the session the request belongs to. Does nothing if there is none */
  endCurrent(request: unknown): Promise<void>

  /**
   * Ends all of the user's sessions, except the one the request belongs to.
   * Throws if nobody is logged in. Returns how many sessions it ended
   */
  endOthers(request: unknown): Promise<number>

  /** Ends all of the user's sessions. Returns how many sessions it ended */
  endAll(userId: string | number): Promise<number>

  /**
   * Saves a new session and returns its id. `createLoginResponse()` calls this,
   * and also creates the cookie for it.
   *
   * The new session replaces the one the request belongs to
   */
  create(session: {
    userId: string | number
    expiresAt: Date
    request?: unknown
  }): Promise<string>
}

const isRequestOrEvent = (value: unknown): value is RequestOrEvent => {
  return typeof value === 'object' && value !== null && 'headers' in value
}

// Prisma ignores a filter that's `undefined`, so without this check a missing id
// would match the sessions of all users
function requireUserId(userId: unknown): asserts userId is string | number {
  if (typeof userId !== 'string' && typeof userId !== 'number') {
    throw new Error(
      `A session belongs to a user, but \`userId\` is ${userId}. It has to be a ` +
        'string or a number.',
    )
  }
}

let hasWarnedAboutMissingId = false

// This is what it looks like when a login works, but the user isn't logged in
function warnAboutMissingId() {
  if (process.env.NODE_ENV !== 'development' || hasWarnedAboutMissingId) {
    return
  }

  hasWarnedAboutMissingId = true
  console.warn(
    "The dbAuth session cookie doesn't belong to a session in the database, so " +
      'the user has to log in again. If they just did, make sure that you pass ' +
      '`sessions` to `DbAuthHandler`, and to `OAuthHandler` if you use it.',
  )
}

/**
 * Keeps track of who is logged in, in the database. That makes it possible to end
 * a session. Without it, a session cookie is valid until the browser deletes it.
 */
export function createSessions<TDb extends object>({
  db,
  cookieName,
  modelAccessor,
}: CreateSessionsOptions<TDb>): DbAuthSessions {
  // Not done until it's needed, so that the api side can start before the model
  // has been added
  function getModel() {
    // `keyof TDb` is all that's known about the models. The documentation tells
    // which fields this one has to have
    const model = db[modelAccessor] as UserSessionModel | undefined

    if (!model) {
      throw new SessionModelNotFoundError(String(modelAccessor))
    }

    return model
  }

  function readCookie(request: unknown) {
    const [data, , id] = isRequestOrEvent(request)
      ? decryptSession(getSession(extractCookie(request), cookieName))
      : []

    return { data, id }
  }

  // The id in the cookie, also if the session has ended
  function getCookieId(request: unknown) {
    try {
      return readCookie(request).id
    } catch (e) {
      if (e instanceof SessionDecryptionError) {
        return undefined
      }

      throw e
    }
  }

  // The choke point: a session is only valid if this finds it
  async function find(request: unknown) {
    const { data, id } = readCookie(request)

    if (!data) {
      return null
    }

    if (!id) {
      warnAboutMissingId()
      return null
    }

    const session = await getModel().findUnique({ where: { id } })

    if (!session || session.expiresAt <= new Date()) {
      return null
    }

    return { data, session }
  }

  return {
    async read(request) {
      const found = await find(request)

      return found?.data ?? null
    },

    async current(request) {
      const found = await find(request)

      return found?.session ?? null
    },

    async list(userId) {
      requireUserId(userId)

      return getModel().findMany({
        where: { userId, expiresAt: { gt: new Date() } },
        orderBy: { createdAt: 'desc' },
      })
    },

    async end({ id, userId }) {
      requireUserId(userId)

      if (typeof id !== 'string') {
        return false
      }

      const { count } = await getModel().deleteMany({ where: { id, userId } })

      return count > 0
    },

    async endCurrent(request) {
      const id = getCookieId(request)

      if (id) {
        await getModel().deleteMany({ where: { id } })
      }
    },

    async endOthers(request) {
      const found = await find(request)

      if (!found) {
        throw new NotLoggedInError()
      }

      const { id, userId } = found.session
      const { count } = await getModel().deleteMany({
        where: { userId, id: { not: id } },
      })

      return count
    },

    async endAll(userId) {
      requireUserId(userId)

      const { count } = await getModel().deleteMany({ where: { userId } })

      return count
    },

    async create({ userId, expiresAt, request }) {
      requireUserId(userId)

      const model = getModel()
      const id = uuidv4()
      const userAgent = isRequestOrEvent(request)
        ? getEventHeader(request, 'User-Agent')
        : undefined

      await model.create({
        data: {
          id,
          userId,
          userAgent: userAgent?.slice(0, MAX_USER_AGENT_LENGTH) ?? null,
          expiresAt,
        },
      })

      const replacedId = getCookieId(request)

      // Nothing else removes sessions that have expired
      await model.deleteMany({
        where: {
          OR: [
            { userId, expiresAt: { lte: new Date() } },
            ...(replacedId ? [{ id: replacedId }] : []),
          ],
        },
      })

      return id
    },
  }
}

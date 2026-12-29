import type { APIGatewayProxyEvent, Context as LambdaContext } from 'aws-lambda'

import type { CorsContext, PartialRequest } from '@cedarjs/api'
import { createCorsContext, isFetchApiRequest } from '@cedarjs/api'
import {
  createExpiresAtDate,
  createIdentityConfirmationCookie,
  createLoginResponse,
  dbAuthSession,
  extractCookie,
  getDbAuthResponseBuilder,
  IdentityNotConfirmedError,
  isProxiedRequest,
  isRequestOriginTrusted,
  requireIdentityConfirmation,
  resolveRequestHost,
  resolveRequestProtocol,
  startSecondFactor,
} from '@cedarjs/auth-dbauth-api'
import type { ConfirmedOperation } from '@cedarjs/auth-dbauth-api'

import {
  AccountChangedError,
  CannotUnlinkLastIdentityError,
  ConfirmationRequiredError,
  EmailInUseError,
  FlowNotEnabledError,
  IdentityInUseError,
  LoginRejectedError,
  NotAuthenticatedError,
  OAuthError,
  UnknownIdentityError,
  UnknownProviderError,
  UntrustedOriginError,
} from './errors.js'
import type { OAuthErrorCode } from './errors.js'
import { resolveIdentityFields, IdentityModel } from './identity.js'
import {
  MAX_RETURN_TO_LENGTH,
  normalizeOAuthRequest,
  parseAuthorizeFlow,
  parseOAuthRoute,
  parseReturnTo,
} from './request.js'
import type { NormalizedOAuthRequest } from './request.js'
import {
  clearTransactionCookieString,
  createTransactionCookieString,
  decodeTransactionCookie,
  DEFAULT_TRANSACTION_EXPIRES_SECONDS,
  getTransactionCookieValue,
  isTransactionExpired,
} from './transactionCookie.js'
import type { OAuthTransactionData } from './transactionCookie.js'
import type { OAuthHandlerOptions, OAuthUserInfo, UserType } from './types.js'

type HandlerResult = {
  body?: string
  statusCode: number
  headers: Headers
}

interface RedirectWithErrorOptions {
  headers?: Headers
  /** Where to go instead of `redirects.error` */
  returnTo?: string
}

function appendQueryParams(
  path: string,
  params: Record<string, string>,
): string {
  const hashIndex = path.indexOf('#')
  const base = hashIndex === -1 ? path : path.slice(0, hashIndex)
  const hash = hashIndex === -1 ? '' : path.slice(hashIndex)
  const separator = base.includes('?') ? '&' : '?'

  return `${base}${separator}${new URLSearchParams(params).toString()}${hash}`
}

/**
 * Handles the redirect-based OAuth flow (`login`/`signup`/`link`/`confirm`/
 * `unlink`) for dbAuth, under its own base path (`/auth/oauth` by default) rather
 * than `DbAuthHandler`'s `METHODS`/`VERBS` dispatch table — see the
 * "Endpoint shape" decision in the implementation plan.
 *
 * Constructed per-request, the same way `DbAuthHandler` is, and accepts
 * both a Lambda-style event and a Fetch `Request` so it works from a
 * function handler and from `@cedarjs/auth-dbauth-middleware`.
 */
export class OAuthHandler<
  TDb extends object = Record<string, unknown>,
  TUser extends UserType = UserType,
> {
  event: Request | APIGatewayProxyEvent
  options: OAuthHandlerOptions<TDb, TUser>
  basePath: string
  corsContext: CorsContext | undefined
  createResponse: ReturnType<typeof getDbAuthResponseBuilder>
  identities: IdentityModel
  userAccessor: any
  _normalizedRequest: NormalizedOAuthRequest | undefined

  constructor(
    event: APIGatewayProxyEvent | Request,
    _context: LambdaContext,
    options: OAuthHandlerOptions<TDb, TUser>,
  ) {
    // The types don't allow this, but it has to be the same as in `DbAuthHandler`.
    // Otherwise users could unlink their last provider
    if (
      options.login &&
      'enabled' in options.login &&
      options.login.enabled === false
    ) {
      throw new Error(
        'OAuthHandler has no `login.enabled` option. If your app does not use ' +
          'passwords, pass `passwords: { enabled: false }` to both ' +
          'DbAuthHandler and OAuthHandler',
      )
    }

    // The types require this too, but JavaScript apps don't have those. Without
    // this check their users could get around `login.handler()`
    if (!options.login?.handler) {
      throw new Error(
        'OAuthHandler requires a login handler in order to log in a user. ' +
          'Pass it the same `login` options as DbAuthHandler',
      )
    }

    this.event = event
    this.options = options
    this.basePath = options.basePath ?? '/auth/oauth'
    this.createResponse = getDbAuthResponseBuilder(event)

    if (options.cors) {
      this.corsContext = createCorsContext(options.cors)
    }

    this.userAccessor = options.db[options.authModelAccessor]
    this.identities = new IdentityModel(
      options.db[options.oauthModelAccessor],
      resolveIdentityFields(options.oauthFields),
    )
  }

  get normalizedRequest(): NormalizedOAuthRequest {
    if (!this._normalizedRequest) {
      throw new Error(
        'OAuthHandler has not been initialized. Either await ' +
          'oauthHandler.invoke() or call await oauthHandler.init().',
      )
    }
    return this._normalizedRequest
  }

  async init() {
    this._normalizedRequest ??= await normalizeOAuthRequest(this.event)
  }

  async invoke() {
    let corsHeaders = {}
    await this.init()

    if (this.corsContext) {
      // `createCorsContext`'s helpers only read `method`/`headers`, but are
      // typed against the full `PartialRequest` (which also carries
      // `jsonBody`) used elsewhere in `@cedarjs/api` — pad it out rather
      // than changing `NormalizedOAuthRequest`'s shape for callers that
      // don't need a parsed JSON body at all (form_post callbacks aren't
      // JSON).
      const corsRequest: PartialRequest = {
        ...this.normalizedRequest,
        jsonBody: {},
      }
      corsHeaders = this.corsContext.getRequestHeaders(corsRequest)
      if (this.corsContext.shouldHandleCors(corsRequest)) {
        return this.createResponse({ body: '', statusCode: 200 }, corsHeaders)
      }
    }

    const route = parseOAuthRoute(this.normalizedRequest.path, this.basePath)

    if (!route) {
      return this.createResponse(this._notFound(), corsHeaders)
    }

    const { method } = this.normalizedRequest

    if (route.action === 'authorize') {
      if (method !== 'GET') {
        return this.createResponse(this._notFound(), corsHeaders)
      }
      return this.createResponse(
        await this._authorize(route.provider),
        corsHeaders,
      )
    }

    if (route.action === 'callback') {
      if (method !== 'GET' && method !== 'POST') {
        return this.createResponse(this._notFound(), corsHeaders)
      }
      // No origin validation here: a cross-site `form_post` callback (e.g.
      // Apple) is a legitimate, expected POST from the provider's own
      // origin, not the caller's. This route is protected instead by the
      // single-use encrypted transaction cookie plus the `state` param
      // matching it — both of which `_callback` checks below.
      return this.createResponse(
        await this._callback(route.provider),
        corsHeaders,
      )
    }

    if (method !== 'POST') {
      return this.createResponse(this._notFound(), corsHeaders)
    }
    return this.createResponse(await this._unlink(route.provider), corsHeaders)
  }

  /**
   * Cookie config for the transaction cookie: `transactionCookie` when set,
   * otherwise falls back to `cookie` (the same config the session cookie
   * uses).
   */
  private get _transactionCookieConfig() {
    return this.options.transactionCookie ?? this.options.cookie
  }

  // -- authorize --------------------------------------------------------

  private async _authorize(providerKey: string): Promise<HandlerResult> {
    const strategy = this.options.providers[providerKey]
    const flow = parseAuthorizeFlow(this.normalizedRequest.query)
    // The other flows log the user in, and always end at the page that's set in
    // `redirects`
    const returnTo =
      flow === 'link' || flow === 'confirm'
        ? this._parseReturnTo(this.normalizedRequest.query.returnTo)
        : undefined

    if (!strategy) {
      return this._redirectWithError('unknown_provider', providerKey, {
        returnTo,
      })
    }

    if (flow === 'signup' && this.options.signup.enabled === false) {
      return this._redirectWithError('flow_not_enabled', providerKey)
    }

    try {
      let sessionUserId: OAuthTransactionData['sessionUserId']

      if (flow === 'link' || flow === 'confirm') {
        const session = await this._getSession()
        if (!session) {
          return await this._redirectWithError('not_authenticated', providerKey)
        }
        sessionUserId = session[this.options.authFields.id]
      }

      // `_callback` doesn't check this again. It only links the identity when it
      // gets the encrypted transaction cookie that's created below
      const headers =
        flow === 'link'
          ? await this._requireConfirmation('linkOAuthAccount', sessionUserId)
          : new Headers()

      const oauth = await import('oauth4webapi')

      const state = oauth.generateRandomState()
      const codeVerifier = oauth.generateRandomCodeVerifier()
      const codeChallenge = await oauth.calculatePKCECodeChallenge(codeVerifier)
      const nonce = strategy.usesOidc ? oauth.generateRandomNonce() : undefined

      const authorizationUrl = await strategy.getAuthorizationUrl({
        provider: providerKey,
        redirectUri: strategy.redirectUri,
        flow,
        state,
        codeVerifier,
        codeChallenge,
        nonce,
      })

      const transactionExpires =
        this.options.transactionExpires ?? DEFAULT_TRANSACTION_EXPIRES_SECONDS

      headers.set('Location', authorizationUrl.toString())
      headers.append(
        'set-cookie',
        createTransactionCookieString({
          data: {
            provider: providerKey,
            flow,
            state,
            codeVerifier,
            nonce,
            sessionUserId,
            returnTo,
            createdAt: Date.now(),
          },
          cookieConfig: this._transactionCookieConfig,
          expiresSeconds: transactionExpires,
        }),
      )

      return { body: '', statusCode: 302, headers }
    } catch (e) {
      return this._handleUnexpectedError(e, providerKey, { returnTo })
    }
  }

  // -- callback -----------------------------------------------------------

  private async _callback(providerKey: string): Promise<HandlerResult> {
    const clearCookieHeaders = new Headers()
    clearCookieHeaders.append(
      'set-cookie',
      clearTransactionCookieString(this._transactionCookieConfig),
    )

    const cookieHeader = extractCookie(this.event)
    const txn = decodeTransactionCookie(getTransactionCookieValue(cookieHeader))
    const transactionExpires =
      this.options.transactionExpires ?? DEFAULT_TRANSACTION_EXPIRES_SECONDS

    if (!txn || txn?.provider !== providerKey) {
      return this._redirectWithError('invalid_state', providerKey, {
        headers: clearCookieHeaders,
      })
    }

    const errorOptions = {
      headers: clearCookieHeaders,
      returnTo: txn.returnTo,
    }

    if (isTransactionExpired(txn, transactionExpires)) {
      return this._redirectWithError('invalid_state', providerKey, errorOptions)
    }

    const strategy = this.options.providers[providerKey]
    if (!strategy) {
      return this._redirectWithError(
        'unknown_provider',
        providerKey,
        errorOptions,
      )
    }

    const { query, form } = this.normalizedRequest

    if (query.error ?? form.error) {
      return this._redirectWithError(
        'provider_error',
        providerKey,
        errorOptions,
      )
    }

    const state = query.state ?? form.state
    if (!state || state !== txn.state) {
      return this._redirectWithError('invalid_state', providerKey, errorOptions)
    }

    let profile: OAuthUserInfo
    try {
      profile = await strategy.handleCallback({
        provider: providerKey,
        redirectUri: strategy.redirectUri,
        flow: txn.flow,
        state: txn.state,
        codeVerifier: txn.codeVerifier,
        nonce: txn.nonce,
        query,
        form,
      })
    } catch (e) {
      return this._handleUnexpectedError(e, providerKey, errorOptions)
    }

    try {
      let result: HandlerResult

      if (txn.flow === 'login') {
        result = await this._handleLogin(providerKey, profile)
      } else if (txn.flow === 'signup') {
        result = await this._handleSignup(providerKey, profile)
      } else if (txn.flow === 'confirm') {
        result = await this._handleConfirm(providerKey, profile, txn)
      } else {
        result = await this._handleLink(providerKey, profile, txn)
      }

      result.headers.append(
        'set-cookie',
        clearTransactionCookieString(this._transactionCookieConfig),
      )
      return result
    } catch (e) {
      if (e instanceof OAuthError) {
        return this._redirectWithError(e.code, providerKey, errorOptions)
      }
      return this._handleUnexpectedError(e, providerKey, errorOptions)
    }
  }

  private async _handleLogin(
    providerKey: string,
    profile: OAuthUserInfo,
  ): Promise<HandlerResult> {
    const identity = await this.identities.findByProviderUserId(
      providerKey,
      profile.providerUserId,
    )
    if (!identity) {
      throw new UnknownIdentityError(providerKey)
    }

    const user = await this._findUserById(this.identities.userIdOf(identity))
    if (!user) {
      throw new UnknownIdentityError(providerKey)
    }

    return this._loginExistingUser(user, providerKey)
  }

  private async _handleSignup(
    providerKey: string,
    profile: OAuthUserInfo,
  ): Promise<HandlerResult> {
    if (this.options.signup.enabled === false) {
      throw new FlowNotEnabledError()
    }

    // Already linked: signing up again is really a login, not a duplicate
    // account attempt.
    const existingIdentity = await this.identities.findByProviderUserId(
      providerKey,
      profile.providerUserId,
    )
    if (existingIdentity) {
      const user = await this._findUserById(
        this.identities.userIdOf(existingIdentity),
      )
      if (user) {
        return this._loginExistingUser(user, providerKey)
      }
    }

    if (profile.email) {
      const existingUser = await this.userAccessor.findFirst({
        where: { [this.options.authFields.username]: profile.email },
      })
      if (existingUser) {
        throw new EmailInUseError()
      }
    }

    const signup = this.options.signup
    if (!('handler' in signup)) {
      throw new FlowNotEnabledError()
    }

    const user = await signup.handler({ provider: providerKey, profile })
    const userId = user[this.options.authFields.id]
    await this.identities.create(userId, providerKey, profile)

    return this._loginRedirect(
      user,
      this.options.redirects.afterSignup ?? this.options.redirects.afterLogin,
    )
  }

  private async _handleLink(
    providerKey: string,
    profile: OAuthUserInfo,
    { sessionUserId, returnTo }: OAuthTransactionData,
  ): Promise<HandlerResult> {
    const userId = await this._requireSameAccount(sessionUserId)
    const existingIdentity = await this.identities.findByProviderUserId(
      providerKey,
      profile.providerUserId,
    )

    if (existingIdentity) {
      const existingUserId = this.identities.userIdOf(existingIdentity)
      if (existingUserId !== userId) {
        throw new IdentityInUseError()
      }
      // Already linked to this same account — idempotent success.
    } else {
      await this.identities.create(userId, providerKey, profile)
    }

    const headers = new Headers()
    headers.set('Location', this._afterLinkLocation(returnTo))
    return { body: '', statusCode: 302, headers }
  }

  private async _handleConfirm(
    providerKey: string,
    profile: OAuthUserInfo,
    { sessionUserId, returnTo }: OAuthTransactionData,
  ): Promise<HandlerResult> {
    const userId = await this._requireSameAccount(sessionUserId)
    const identity = await this.identities.findByProviderUserId(
      providerKey,
      profile.providerUserId,
    )

    // The error is the same when the identity belongs to someone else, to not
    // tell that they have an account
    if (!identity || this.identities.userIdOf(identity) !== userId) {
      throw new UnknownIdentityError(providerKey)
    }

    const headers = new Headers()
    headers.set('Location', this._afterLinkLocation(returnTo))
    headers.append(
      'set-cookie',
      createIdentityConfirmationCookie({
        request: this.event,
        cookie: this.options.cookie,
        identityConfirmation: this.options.identityConfirmation,
      }),
    )
    return { body: '', statusCode: 302, headers }
  }

  /**
   * Returns the id of the logged-in user, if they are the one who started the
   * flow.
   *
   * Someone else can log in, in the same browser, while the provider's consent
   * screen is open. The identity belongs to whoever started the flow, so it must
   * not be used for the account that's logged in now. Both ids have been through
   * JSON, so integer and string ids keep their type and can be compared directly.
   */
  private async _requireSameAccount(
    sessionUserId: OAuthTransactionData['sessionUserId'],
  ) {
    const session = await this._getSession()
    if (!session) {
      throw new NotAuthenticatedError()
    }
    const userId = session[this.options.authFields.id]

    if (sessionUserId == null || sessionUserId !== userId) {
      throw new AccountChangedError()
    }

    return userId
  }

  /**
   * Throws if the logged-in user has to confirm who they are before `operation`.
   * The headers it returns have to be in the response.
   */
  private async _requireConfirmation(
    operation: ConfirmedOperation,
    userId: unknown,
  ): Promise<Headers> {
    try {
      return await requireIdentityConfirmation<TUser>({
        operation,
        request: this.event,
        cookie: this.options.cookie,
        identityConfirmation: this.options.identityConfirmation,
        getUser: () => this._findUserById(userId),
      })
    } catch (e) {
      if (e instanceof IdentityNotConfirmedError) {
        throw new ConfirmationRequiredError()
      }

      throw e
    }
  }

  /**
   * Logs in a user who already has an account, if they don't have to enter a code
   * first, and `login.handler()` lets them in. The handler has the same contract
   * as when `DbAuthHandler` calls it: throwing keeps the user out, and the
   * returned user is the one who is logged in.
   */
  private async _loginExistingUser(
    user: TUser,
    providerKey: string,
  ): Promise<HandlerResult> {
    const cookie = await startSecondFactor({
      user,
      loginMethod: 'oauth',
      secondFactor: this.options.login.secondFactor,
      authFields: this.options.authFields,
      cookie: this.options.cookie,
    })

    if (cookie) {
      return this._redirectWithError('second_factor_required', providerKey, {
        headers: new Headers([['set-cookie', cookie]]),
      })
    }

    let handlerUser: UserType | null | undefined

    try {
      handlerUser = await this.options.login.handler(user, {
        emailConfirmed: false,
      })
    } catch (e) {
      // Only the code is sent to the browser, so without this there would be no
      // way to tell a user who is kept out from a bug in the handler
      const message = e instanceof Error ? e.message : String(e)
      console.error(
        '[@cedarjs/auth-dbauth-oauth] login.handler() threw:',
        message,
      )
      throw new LoginRejectedError()
    }

    if (handlerUser?.[this.options.authFields.id] == null) {
      throw new Error(
        'login.handler() must return an object with the user id field that ' +
          'is set in `authFields.id`',
      )
    }

    return this._loginRedirect(handlerUser, this.options.redirects.afterLogin)
  }

  private async _loginRedirect(
    user: UserType,
    redirectTo: string,
  ): Promise<HandlerResult> {
    const expiresAt = createExpiresAtDate(this.options.sessionExpires)
    const [, headers] = await createLoginResponse(user, {
      cookie: this.options.cookie,
      allowedUserFields: this.options.allowedUserFields,
      expiresAt,
      sessions: this.options.sessions,
      request: this.event,
      userIdField: this.options.authFields.id,
    })

    headers.set('Location', redirectTo)
    return { body: '', statusCode: 302, headers }
  }

  private async _findUserById(userId: unknown): Promise<TUser | null> {
    const user = await this.userAccessor.findFirst({
      where: { [this.options.authFields.id]: userId },
    })
    return user ?? null
  }

  // -- unlink ---------------------------------------------------------------

  private async _unlink(providerKey: string): Promise<HandlerResult> {
    try {
      // `unlink` is the only state-changing (non-GET) route this handler
      // exposes, so it needs the same Origin check `DbAuthHandler` applies
      // to its own state-changing requests -- a cross-site HTML form can
      // POST here using only the ambient session cookie.
      if (
        !isRequestOriginTrusted(
          {
            method: this.normalizedRequest.method,
            headers: this.normalizedRequest.headers,
            host: this._requestHost(),
            protocol: this._requestProtocol(),
            proxied: isProxiedRequest(this.normalizedRequest.headers),
          },
          {
            trustedOrigins: this.options.trustedOrigins,
            corsOrigin: this.options.cors?.origin,
          },
        )
      ) {
        throw new UntrustedOriginError()
      }

      const session = await this._getSession()
      if (!session) {
        throw new NotAuthenticatedError()
      }
      const userId = session[this.options.authFields.id]

      if (!this.options.providers[providerKey]) {
        throw new UnknownProviderError(providerKey)
      }

      const identity = await this.identities.findByUserAndProvider(
        userId,
        providerKey,
      )
      if (!identity) {
        return this._json({ error: 'unknown_identity' }, 404)
      }

      const confirmationHeaders = await this._requireConfirmation(
        'unlinkOAuthAccount',
        userId,
      )

      const user = await this._findUserById(userId)
      const canLogInWithPassword =
        this.options.passwords?.enabled !== false &&
        Boolean(user?.[this.options.authFields.hashedPassword])

      if (!canLogInWithPassword) {
        const allIdentities = await this.identities.findAllForUser(userId)
        if (allIdentities.length <= 1) {
          throw new CannotUnlinkLastIdentityError()
        }
      }

      await this.identities.delete(userId, providerKey)

      if (!canLogInWithPassword) {
        // The guard above is advisory under concurrency: two simultaneous
        // unlink requests from a user with exactly two identities, who can't
        // log in with a password, can each observe two identities, both pass
        // the guard, and both delete, leaving the account with zero login
        // methods. Re-check the count after this delete and restore the row
        // just removed if a concurrent unlink already took the account to zero.
        const remaining = await this.identities.findAllForUser(userId)
        if (remaining.length === 0) {
          await this.identities.create(
            userId,
            providerKey,
            this.identities.profileOf(identity),
          )
          throw new CannotUnlinkLastIdentityError()
        }
      }

      return this._json({ ok: true }, 200, confirmationHeaders)
    } catch (e) {
      if (e instanceof OAuthError) {
        return this._json({ error: e.code }, this._statusForError(e.code))
      }

      const message = e instanceof Error ? e.message : String(e)
      console.error('[@cedarjs/auth-dbauth-oauth] unlink failed:', message)
      return this._json({ error: 'server_error' }, 500)
    }
  }

  private _statusForError(code: OAuthErrorCode): number {
    switch (code) {
      case 'not_authenticated':
        return 401
      case 'untrusted_origin':
      case 'confirmation_required':
        return 403
      case 'unknown_provider':
        return 404
      default:
        return 400
    }
  }

  // best-effort host the request was sent to, used by origin validation to
  // allow same-origin `unlink` requests through with no extra
  // configuration. Prefers `X-Forwarded-Host` over the connection-level
  // host/URL -- see `resolveRequestHost` for why that's safe behind a proxy
  private _requestHost(): string | null {
    return resolveRequestHost(
      this.normalizedRequest.headers,
      isFetchApiRequest(this.event) ? this.event.url : undefined,
    )
  }

  // best-effort scheme the request arrived over, used alongside
  // `_requestHost` for origin validation. See `resolveRequestProtocol` for
  // when it can and can't be determined reliably
  private _requestProtocol(): string | null {
    return resolveRequestProtocol(
      this.normalizedRequest.headers,
      isFetchApiRequest(this.event) ? this.event.url : undefined,
    )
  }

  // -- response helpers -------------------------------------------------

  /** Returns what the session cookie holds, or nothing if nobody is logged in. */
  private async _getSession() {
    const { cookie, sessions } = this.options

    return sessions
      ? sessions.read(this.event)
      : dbAuthSession(this.event, cookie?.name)
  }

  private async _isLoggedIn(): Promise<boolean> {
    try {
      return Boolean(await this._getSession())
    } catch {
      // The session can't be read
      return false
    }
  }

  private _parseReturnTo(value: string | undefined): string | undefined {
    if (!value) {
      return undefined
    }

    const returnTo = parseReturnTo(value)

    if (!returnTo) {
      console.warn(
        '[@cedarjs/auth-dbauth-oauth] Ignored `returnTo`. It has to be a path ' +
          `in your app, like "/account", of at most ${MAX_RETURN_TO_LENGTH} ` +
          'characters',
      )
      return undefined
    }

    // Apps that have their web and api sides on different domains use absolute
    // URLs in `redirects`. A path would end up on the api side's domain
    const { afterLogin } = this.options.redirects
    const origin = URL.canParse(afterLogin) ? new URL(afterLogin).origin : ''

    return origin + returnTo
  }

  private _afterLinkLocation(returnTo: string | undefined): string {
    const { afterLink, afterLogin } = this.options.redirects

    return returnTo ?? afterLink ?? afterLogin
  }

  private _json(
    data: Record<string, unknown>,
    statusCode: number,
    headers = new Headers(),
  ): HandlerResult {
    headers.set('content-type', 'application/json')
    return { body: JSON.stringify(data), statusCode, headers }
  }

  private _notFound(): HandlerResult {
    return this._json({ error: 'not_found' }, 404)
  }

  private async _redirectWithError(
    code: OAuthErrorCode,
    providerKey: string,
    options: RedirectWithErrorOptions = {},
  ): Promise<HandlerResult> {
    const headers = new Headers(options.headers)
    const { error } = this.options.redirects

    // The page to return to is for users who are logged in. They can log out in
    // another tab while the provider's page is open
    const location =
      options.returnTo && (await this._isLoggedIn()) ? options.returnTo : error

    headers.set(
      'Location',
      appendQueryParams(location, {
        error: code,
        provider: providerKey,
      }),
    )
    return { body: '', statusCode: 302, headers }
  }

  private _handleUnexpectedError(
    e: unknown,
    providerKey: string,
    options?: RedirectWithErrorOptions,
  ): Promise<HandlerResult> {
    const message = e instanceof Error ? e.message : String(e)
    console.error('[@cedarjs/auth-dbauth-oauth]', message)

    const code: OAuthErrorCode =
      e instanceof OAuthError ? e.code : 'server_error'
    return this._redirectWithError(code, providerKey, options)
  }
}

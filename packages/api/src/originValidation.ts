import type { CorsConfig } from './cors.js'

/**
 * Minimal, transport-agnostic shape of an incoming request needed to decide
 * whether its `Origin` header should be trusted for a state-changing
 * request. Deliberately decoupled from any specific request/event type (no
 * `DbAuthHandler` coupling) so this helper can be reused by other handler
 * packages.
 */
export interface OriginValidationRequest {
  /**
   * HTTP method of the request, e.g. `GET`, `POST`. Used by
   * {@link requiresOriginValidation} to decide whether a request needs to be
   * checked at all.
   */
  method: string
  /**
   * Request headers, including `origin` if the browser sent one.
   */
  headers: Headers
  /**
   * Host (and port, if non-default) the request was sent to, resolved with
   * {@link resolveRequestHost}. Used to allow same-origin requests through
   * with no extra configuration, which covers the standard Cedar setup
   * where the web side proxies API requests through its own origin. Pass
   * `null` when the host can't be determined.
   */
  host?: string | null
  /**
   * Scheme (`http`/`https`) the request is considered to have arrived
   * over, resolved with {@link resolveRequestProtocol}, when it can be
   * determined reliably. Used as an extra check alongside `host` when
   * deciding whether the `Origin` header matches the request's own
   * origin. Pass `null`/`undefined` when it can't be determined -- in that
   * case only the host is compared, unless `proxied` narrows that further
   * (see {@link isProxiedRequest}).
   */
  protocol?: string | null
  /**
   * Whether the request declares itself as arriving through a forwarding
   * proxy, resolved with {@link isProxiedRequest}. Scopes the
   * unknown-scheme same-host restriction to requests a proxy actually
   * touched -- see `isSameOrigin`.
   */
  proxied?: boolean
}

export interface OriginValidationConfig {
  /**
   * Extra origins that are always trusted for state-changing requests, on
   * top of the request's own host and any origins already listed in
   * `cors.origin`.
   */
  trustedOrigins?: string | string[]
  /**
   * The `origin` value from a handler's `cors` config (same shape as passed
   * to `createCorsContext`). String and array values are treated as
   * trusted origins.
   *
   * `true` (reflect any request origin back in
   * `Access-Control-Allow-Origin`) is intentionally NOT treated as trust --
   * combined with `credentials: true` that is the exact misconfiguration
   * this check protects against. Apps that need to accept requests from an
   * arbitrary set of origins must list them explicitly in `trustedOrigins`
   * instead.
   */
  corsOrigin?: CorsConfig['origin']
}

/**
 * HTTP methods that can change server-side state and therefore need their
 * `Origin` validated. `GET` and `HEAD` requests are read-only and are never
 * checked.
 */
export function requiresOriginValidation(method: string): boolean {
  const upperMethod = method.toUpperCase()
  return upperMethod !== 'GET' && upperMethod !== 'HEAD'
}

function toOriginList(value: string | string[] | undefined): string[] {
  if (!value) {
    return []
  }

  return Array.isArray(value) ? value : [value]
}

function firstForwardedValue(headerValue: string): string {
  // A chain of proxies appends its own entry to a forwarded header; the
  // first one is the one closest to the original client
  return headerValue.split(',')[0].trim()
}

/**
 * Resolves the host a request should be considered as having arrived at,
 * preferring a forwarding proxy's advertised host over the connection-level
 * one.
 *
 * A proxy in front of the api side (this framework's own `cedar serve
 * --ud`, or an external nginx/CDN) terminates the browser's connection and
 * opens a new one to the api server, so the request's own URL/`Host` header
 * reflects that internal hop rather than the origin-facing host the
 * browser actually targeted. `X-Forwarded-Host` carries the origin-facing
 * host instead.
 *
 * A page on another site can only set `X-Forwarded-Host` if the CORS config
 * lets any origin send any header. {@link isRequestOriginTrusted} doesn't use
 * the host for requests that the browser marks as coming from another origin,
 * so a forged one doesn't help there either.
 *
 * @param url - The request's own URL (Fetch API requests only), used as a
 * fallback when neither `X-Forwarded-Host` nor `Host` is present.
 */
export function resolveRequestHost(
  headers: Headers,
  url?: string | null,
): string | null {
  const forwardedHost = headers.get('x-forwarded-host')
  if (forwardedHost) {
    return firstForwardedValue(forwardedHost)
  }

  const host = headers.get('host')
  if (host) {
    return host
  }

  if (url) {
    try {
      return new URL(url).host
    } catch {
      return null
    }
  }

  return null
}

/**
 * Resolves the scheme (`http`/`https`) a request should be considered as
 * having arrived over, mirroring {@link resolveRequestHost}.
 *
 * The request's own URL is only used as a fallback when no
 * `X-Forwarded-Host` is present -- once a proxy has declared itself by
 * setting that header, the request's own URL reflects the internal hop to
 * the proxy, and its scheme can't be assumed to match what the browser
 * actually used unless the proxy also set `X-Forwarded-Proto`.
 *
 * @param url - The request's own URL (Fetch API requests only).
 */
export function resolveRequestProtocol(
  headers: Headers,
  url?: string | null,
): string | null {
  const forwardedProto = headers.get('x-forwarded-proto')
  if (forwardedProto) {
    return firstForwardedValue(forwardedProto).toLowerCase()
  }

  if (!headers.get('x-forwarded-host') && url) {
    try {
      return new URL(url).protocol.replace(':', '')
    } catch {
      return null
    }
  }

  return null
}

/**
 * Whether a request declares itself as arriving through a forwarding
 * proxy, i.e. carries an `X-Forwarded-Host` header.
 *
 * Used to scope the unknown-scheme same-host restriction (see
 * `isSameOrigin`) to requests a proxy actually touched. A request with no
 * forwarding headers at all is a direct connection -- the normal case for
 * dev servers, classic `cedar serve`, and most self-hosts -- not evidence
 * of a proxy.
 */
export function isProxiedRequest(headers: Headers): boolean {
  return headers.get('x-forwarded-host') !== null
}

function isSameOrigin(
  origin: string,
  host: string,
  protocol?: string | null,
  proxied?: boolean,
): boolean {
  try {
    const originUrl = new URL(origin)
    if (originUrl.host !== host) {
      return false
    }

    if (protocol) {
      // The request's own scheme is reliably known (see
      // `resolveRequestProtocol`), so require an exact match
      return originUrl.protocol === `${protocol}:`
    }

    if (proxied) {
      // A proxy declared itself (`X-Forwarded-Host` present) but didn't
      // confirm the scheme (no `X-Forwarded-Proto`). Trust is asymmetric
      // here: an `https:` Origin for this host can't be forged from a
      // network position without the site's TLS certificate, so it's safe
      // to accept even though the transport scheme is unconfirmed. A
      // `http:` Origin has no such guarantee -- a network attacker serving
      // a plain page from the same hostname could produce it -- so it's
      // rejected by this same-host check (it can still be allowed
      // explicitly via `trustedOrigins`/`cors.origin`)
      return originUrl.protocol === 'https:'
    }

    // No forwarding headers at all, so this is a direct connection. The
    // transport scheme being unknown here is a limitation of the event
    // shape (a Lambda-style event carries no URL), not evidence of a
    // proxy. An attacker in a position to forge same-host plain-http
    // traffic on a direct connection controls the transport entirely,
    // which no origin check addresses, so host-only matching is accepted
    return true
  } catch {
    // `origin` wasn't a valid absolute URL -- treat it as untrusted rather
    // than throwing
    return false
  }
}

/**
 * Decides whether a request's `Origin` header should be trusted.
 *
 * Requests with no `Origin` header are always trusted: non-browser clients
 * (server-to-server calls, CLIs, mobile apps) don't send one and don't carry
 * ambient browser cookies, so they aren't CSRF vectors.
 *
 * When an `Origin` header is present, it's trusted when the browser says the
 * request is same-origin, or when it's listed in `trustedOrigins` or
 * `corsOrigin`. It's also trusted when it matches the request's own host, unless
 * the browser says the request comes from another origin. Everything else is
 * untrusted.
 */
export function isRequestOriginTrusted(
  request: OriginValidationRequest,
  config: OriginValidationConfig,
): boolean {
  const origin = request.headers.get('origin')

  if (!origin) {
    return true
  }

  // The browser compares the page's origin with the URL it sends the request
  // to, so this holds even when a proxy in front of the api side changes the
  // `Host` header. Pages can't set or change `Sec-` headers. Browsers leave it
  // out for plain http requests to anything but localhost
  const fetchSite = request.headers.get('sec-fetch-site')
  if (fetchSite === 'same-origin') {
    return true
  }

  // The host can come from `X-Forwarded-Host`, which a page on another site can
  // set if the CORS config lets any origin send any header. So when the browser
  // says that the request comes from another origin, the host isn't used
  const isCrossOrigin = fetchSite === 'cross-site' || fetchSite === 'same-site'

  if (
    !isCrossOrigin &&
    request.host &&
    isSameOrigin(origin, request.host, request.protocol, request.proxied)
  ) {
    return true
  }

  const trustedOrigins = toOriginList(config.trustedOrigins)
  if (trustedOrigins.includes(origin)) {
    return true
  }

  const corsOrigins = toOriginList(
    typeof config.corsOrigin === 'string' || Array.isArray(config.corsOrigin)
      ? config.corsOrigin
      : undefined,
  )
  if (corsOrigins.includes(origin)) {
    return true
  }

  return false
}

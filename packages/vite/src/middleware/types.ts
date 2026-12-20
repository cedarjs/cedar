import type { Middleware, MiddlewareClass } from '@cedarjs/web/ssr-middleware'

// Tuple of [mw, '*.{extension}']
export type MiddlewareReg = (
  [Middleware | MiddlewareClass, string] | Middleware | MiddlewareClass
)[]

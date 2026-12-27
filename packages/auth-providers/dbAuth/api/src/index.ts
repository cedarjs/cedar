export * from './DbAuthHandler.js'
export { IdentityNotConfirmedError, PasswordValidationError } from './errors.js'
export {
  createIdentityConfirmationCookie,
  isIdentityConfirmed,
  requireIdentityConfirmation,
} from './identityConfirmation.js'
export type {
  ConfirmedOperation,
  IdentityConfirmationOptions,
  IsConfirmedOptions,
} from './identityConfirmation.js'
export * from './session.js'
export * from './shared.js'
export { authDecoder, createAuthDecoder } from './decoder.js'
export {
  isProxiedRequest,
  isRequestOriginTrusted,
  requiresOriginValidation,
  resolveRequestHost,
  resolveRequestProtocol,
} from '@cedarjs/api'
export type {
  OriginValidationConfig,
  OriginValidationRequest,
} from '@cedarjs/api'

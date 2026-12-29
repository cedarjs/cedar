export * from './DbAuthHandler.js'
export {
  IdentityNotConfirmedError,
  PasswordValidationError,
  SessionDecryptionError,
  UncheckedSessionError,
} from './errors.js'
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
export { startSecondFactor } from './secondFactor.js'
export type { LoginMethod, SecondFactorOptions } from './secondFactor.js'
export * from './session.js'
export { createSessions } from './sessions.js'
export type {
  CreateSessionsOptions,
  DbAuthSessions,
  UserSession,
} from './sessions.js'
export * from './shared.js'
export { authDecoder, createAuthDecoder } from './decoder.js'
export type { AuthDecoderOptions } from './decoder.js'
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

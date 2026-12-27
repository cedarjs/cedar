export type ScryptOptions = {
  cost?: number
  blockSize?: number
  parallelization?: number
  N?: number
  r?: number
  p?: number
  maxmem?: number
}

// One of the settings OWASP recommends. It uses 16 MiB of memory, which is
// within Node's default limit for scrypt
// https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#scrypt
export const DEFAULT_SCRYPT_OPTIONS = {
  cost: 2 ** 14,
  blockSize: 8,
  parallelization: 5,
}

/**
 * Whether it takes less work to guess a password that is hashed with `options`
 * than one that is hashed with the default options
 */
export function isWeakerThanDefault(options: ScryptOptions) {
  const { cost = 0, blockSize = 0, parallelization = 0 } = options

  return (
    cost * blockSize * parallelization <
    DEFAULT_SCRYPT_OPTIONS.cost *
      DEFAULT_SCRYPT_OPTIONS.blockSize *
      DEFAULT_SCRYPT_OPTIONS.parallelization
  )
}

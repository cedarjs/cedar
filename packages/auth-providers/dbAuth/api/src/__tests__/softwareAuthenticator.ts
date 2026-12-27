import crypto from 'node:crypto'

const FLAG_USER_PRESENT = 0x01
const FLAG_USER_VERIFIED = 0x04
const FLAG_ATTESTED_CREDENTIAL_DATA = 0x40

interface CeremonyOptions {
  origin?: string
  rpId?: string
  userVerified?: boolean
}

const sha256 = (data: string | Buffer) => {
  return crypto.createHash('sha256').update(data).digest()
}

const base64url = (data: string | Buffer) => {
  return Buffer.from(data).toString('base64url')
}

/**
 * A passkey with a real ES256 key pair. It produces the same JSON as
 * `@simplewebauthn/browser` does in a browser, so that tests can go through
 * registration and login without mocking the verification.
 */
export class SoftwarePasskey {
  readonly id = base64url(crypto.randomBytes(32))
  readonly #keyPair = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
  /** Synced passkeys don't count signatures, and always report 0 */
  readonly #countsSignatures: boolean
  readonly #aaguid: string
  #counter = 0
  #userHandle: string | undefined

  constructor({
    countsSignatures = false,
    aaguid = '00000000-0000-0000-0000-000000000000',
  } = {}) {
    this.#countsSignatures = countsSignatures
    this.#aaguid = aaguid
  }

  /** Like `startRegistration()` */
  register(options: {
    challenge: string
    rp: { id?: string }
    user: { id: string }
  }) {
    this.#userHandle = options.user.id

    const authenticatorData = Buffer.concat([
      this.#authenticatorData(options.rp.id ?? '', {
        flags:
          FLAG_USER_PRESENT |
          FLAG_USER_VERIFIED |
          FLAG_ATTESTED_CREDENTIAL_DATA,
      }),
      Buffer.from(this.#aaguid.replaceAll('-', ''), 'hex'),
      // The length of the credential id, as two bytes
      Buffer.from([0, 32]),
      Buffer.from(this.id, 'base64url'),
      this.#cosePublicKey(),
    ])

    // CBOR for { fmt: 'none', attStmt: {}, authData: <authenticatorData> }
    const attestationObject = Buffer.concat([
      Buffer.from([0xa3, 0x63]),
      Buffer.from('fmt'),
      Buffer.from([0x64]),
      Buffer.from('none'),
      Buffer.from([0x67]),
      Buffer.from('attStmt'),
      Buffer.from([0xa0, 0x68]),
      Buffer.from('authData'),
      Buffer.from([0x58, authenticatorData.length]),
      authenticatorData,
    ])

    return {
      id: this.id,
      rawId: this.id,
      type: 'public-key',
      clientExtensionResults: {},
      response: {
        clientDataJSON: this.#clientData('webauthn.create', options.challenge),
        attestationObject: base64url(attestationObject),
        transports: ['internal', 'hybrid'],
      },
    }
  }

  /** Like `startAuthentication()` */
  authenticate(
    options: { challenge: string; rpId?: string },
    { origin, rpId, userVerified = true }: CeremonyOptions = {},
  ) {
    if (this.#countsSignatures) {
      this.#counter++
    }

    const authenticatorData = this.#authenticatorData(
      rpId ?? options.rpId ?? '',
      { flags: FLAG_USER_PRESENT | (userVerified ? FLAG_USER_VERIFIED : 0) },
    )
    const clientDataJSON = this.#clientData(
      'webauthn.get',
      options.challenge,
      origin,
    )
    const signature = crypto.sign(
      'sha256',
      Buffer.concat([
        authenticatorData,
        sha256(Buffer.from(clientDataJSON, 'base64url')),
      ]),
      this.#keyPair.privateKey,
    )

    return {
      id: this.id,
      rawId: this.id,
      type: 'public-key',
      clientExtensionResults: {},
      response: {
        authenticatorData: base64url(authenticatorData),
        clientDataJSON,
        signature: base64url(signature),
        userHandle: this.#userHandle,
      },
    }
  }

  #clientData(
    type: string,
    challenge: string,
    origin = 'http://localhost:8910',
  ) {
    return base64url(
      JSON.stringify({ type, challenge, origin, crossOrigin: false }),
    )
  }

  #authenticatorData(rpId: string, { flags }: { flags: number }) {
    const counter = Buffer.alloc(4)
    counter.writeUInt32BE(this.#counter)

    return Buffer.concat([sha256(rpId), Buffer.from([flags]), counter])
  }

  // CBOR for a COSE key: { 1: 2, 3: -7, -1: 1, -2: <x>, -3: <y> }
  #cosePublicKey() {
    const { x, y } = this.#keyPair.publicKey.export({ format: 'jwk' })

    return Buffer.concat([
      Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01]),
      Buffer.from([0x21, 0x58, 0x20]),
      Buffer.from(x ?? '', 'base64url'),
      Buffer.from([0x22, 0x58, 0x20]),
      Buffer.from(y ?? '', 'base64url'),
    ])
  }
}

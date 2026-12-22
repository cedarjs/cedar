import crypto from 'node:crypto'

import type { APIGatewayProxyEvent } from 'aws-lambda'
import { beforeEach, describe, expect, it } from 'vitest'

import { SessionDecryptionError } from '../errors'
import { dbAuthSession, decryptSession, encryptSession } from '../shared'

const SESSION_SECRET = '540d03ebb00b441f8f7442cbc39958ad'
const CSRF_TOKEN = '0d5e2b9c-7a7c-4b1e-9d4a-8f0f0c9f2f11'
const BLOCK_SIZE = 16

/** Encrypts with AES-256-CBC, which has no integrity protection */
function encryptCbc(plaintext: string) {
  const iv = crypto.randomBytes(BLOCK_SIZE)
  const cipher = crypto.createCipheriv('aes-256-cbc', SESSION_SECRET, iv)
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, 'utf-8'),
    cipher.final(),
  ])

  return [ciphertext, iv].map((part) => part.toString('base64')).join('|')
}

function xor(...buffers: Buffer[]) {
  return Buffer.from(
    buffers[0].map((_, i) => buffers.reduce((acc, b) => acc ^ b[i], 0)),
  )
}

/**
 * Replaces the bytes at the start of a session's plaintext, using only
 * knowledge of the original plaintext. For stream-like modes (GCM) the change
 * goes in the ciphertext, for CBC it goes in the IV.
 */
function rewriteStart(
  session: string,
  known: string,
  wanted: string,
  target: 'ciphertext' | 'iv',
) {
  const parts = session.split('|').map((part) => Buffer.from(part, 'base64'))
  const index = target === 'ciphertext' ? 0 : 1
  const delta = xor(Buffer.from(known), Buffer.from(wanted))

  delta.forEach((byte, i) => {
    parts[index][i] ^= byte
  })

  return parts.map((part) => part.toString('base64')).join('|')
}

function eventWithSession(session: string) {
  return {
    headers: { cookie: `session=${session}` },
  } as unknown as APIGatewayProxyEvent
}

describe('session tampering', () => {
  beforeEach(() => {
    process.env.SESSION_SECRET = SESSION_SECRET
  })

  const plaintext = `{"id":2,"email":"attacker@example.com"};${CSRF_TOKEN}`

  it.each(['ciphertext', 'iv'] as const)(
    'rejects a session where the user id was changed through the %s',
    (target) => {
      const forged = rewriteStart(
        encryptSession(plaintext),
        '{"id":2,',
        '{"id":1,',
        target,
      )

      expect(() => decryptSession(forged)).toThrow(SessionDecryptionError)
      expect(() => dbAuthSession(eventWithSession(forged), undefined)).toThrow(
        SessionDecryptionError,
      )
    },
  )

  it('rejects an AES-256-CBC session with an integer id changed through the IV', () => {
    const forged = rewriteStart(
      encryptCbc(plaintext),
      '{"id":2,',
      '{"id":1,',
      'iv',
    )

    expect(() => decryptSession(forged)).toThrow(SessionDecryptionError)
  })

  it('rejects an AES-256-CBC session with a uuid spliced in from the email', () => {
    const victimId = 'bbd1b485-6140-4682-96e1-372ba4382264'
    const attackerId = '713da7e1-c7f3-43e9-9724-cd29887dad65'

    // The email ends with the last 27 characters of the victim's id, placed so
    // that they start on a block boundary
    const beforeEmail = `{"id":"${attackerId}","email":"`
    const filler = 'x'.repeat(BLOCK_SIZE - (beforeEmail.length % BLOCK_SIZE))
    const known = `${beforeEmail}${filler}${victimId.slice(9)}"};${CSRF_TOKEN}`
    const [ciphertext] = encryptCbc(known)
      .split('|')
      .map((part) => Buffer.from(part, 'base64'))

    const start = beforeEmail.length + filler.length - BLOCK_SIZE
    const forgedIv = xor(
      ciphertext.subarray(start - BLOCK_SIZE, start),
      Buffer.from(known.slice(start, start + BLOCK_SIZE)),
      Buffer.from(`{"id":"${victimId.slice(0, 9)}`),
    )
    const forged = [ciphertext.subarray(start), forgedIv]
      .map((part) => part.toString('base64'))
      .join('|')

    expect(() => decryptSession(forged)).toThrow(SessionDecryptionError)
  })

  it('rejects an unmodified AES-256-CBC session', () => {
    expect(() => decryptSession(encryptCbc(plaintext))).toThrow(
      SessionDecryptionError,
    )
  })
})

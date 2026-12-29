import crypto from 'node:crypto'

import {
  EmailLinkExpiredError,
  EmailLinkInvalidError,
  TooManyEmailLinksError,
} from './errors.js'
import { hashToken } from './shared.js'

// How many links that haven't been used or expired an address can have
const MAX_UNUSED_LINKS = 3

// How long expired links are kept, in milliseconds. While they are, the user can
// be told that the link is too old
const KEEP_EXPIRED_FOR = 24 * 60 * 60 * 1000

// The longest address that can receive email
const MAX_EMAIL_LENGTH = 254

// Many email libraries read a comma or a semicolon as the start of another
// recipient, and `<` as the start of the address. `\p{C}` is control characters
// and characters that can't be seen
const EMAIL_REGEX = /^[^\s,;<>@\p{C}]+@[^\s,;<>@\p{C}]+$/u

/** A row in the `EmailLink` model */
interface EmailLink {
  tokenHash: string
  email: string
  expiresAt: Date
}

/** The parts of a Prisma model that are used here */
export interface EmailLinkModel {
  create(args: { data: EmailLink }): PromiseLike<EmailLink>
  findUnique(args: {
    where: { tokenHash: string }
  }): PromiseLike<EmailLink | null>
  count(args: { where: object }): PromiseLike<number>
  deleteMany(args: { where: object }): PromiseLike<{ count: number }>
}

export function isEmailAddress(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_EMAIL_LENGTH &&
    EMAIL_REGEX.test(value)
  )
}

/** Changes only A-Z, so the result is always the same address */
export function lowerCaseEmail(email: string) {
  return email.replace(/[A-Z]/g, (letter) => letter.toLowerCase())
}

/**
 * Compares two addresses without looking at the case of A-Z. Databases can also
 * treat letters like `é` and `e` as the same, but those are different addresses,
 * which can belong to different people
 */
export function isSameEmailAddress(a: unknown, b: string): a is string {
  return typeof a === 'string' && lowerCaseEmail(a) === lowerCaseEmail(b)
}

/** Saves a new link, and returns the token that goes in it */
export async function createEmailLink(
  model: EmailLinkModel,
  { email, expires }: { email: string; expires: number },
): Promise<string> {
  const now = Date.now()
  const token = crypto.randomBytes(32).toString('base64url')
  const tokenHash = hashToken(token)

  // Nothing else removes links that nobody uses
  await model.deleteMany({
    where: { expiresAt: { lte: new Date(now - KEEP_EXPIRED_FOR) } },
  })

  await model.create({
    data: { tokenHash, email, expiresAt: new Date(now + expires * 1000) },
  })

  // Counting after the link is saved means that requests that are sent at the
  // same time can't all get past the limit
  const unusedLinks = await model.count({
    where: { email, expiresAt: { gt: new Date(now) } },
  })

  if (unusedLinks > MAX_UNUSED_LINKS) {
    await deleteEmailLink(model, token)
    throw new TooManyEmailLinksError()
  }

  return token
}

/** Deletes a link that couldn't be sent */
export async function deleteEmailLink(model: EmailLinkModel, token: string) {
  await model.deleteMany({ where: { tokenHash: hashToken(token) } })
}

/** Returns the link, without using it up. Throws if it can't be used */
export async function findEmailLink(
  model: EmailLinkModel,
  token: unknown,
): Promise<EmailLink> {
  const link =
    typeof token === 'string'
      ? await model.findUnique({ where: { tokenHash: hashToken(token) } })
      : null

  if (!link) {
    throw new EmailLinkInvalidError()
  }

  if (link.expiresAt <= new Date()) {
    throw new EmailLinkExpiredError()
  }

  return link
}

/**
 * Uses up the link. If it's used twice at the same time, this throws for one of
 * them
 */
export async function consumeEmailLink(
  model: EmailLinkModel,
  { tokenHash }: EmailLink,
) {
  const { count } = await model.deleteMany({ where: { tokenHash } })

  if (count !== 1) {
    throw new EmailLinkInvalidError()
  }
}

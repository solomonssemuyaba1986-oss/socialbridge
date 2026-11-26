/**
 * The **rgID** — the anonymous Firebase account a visitor gets the moment they do
 * something worth keeping, and the five characters a person can say out loud.
 *
 * This is the phone's `AccountService.ensureGuest()` and `utils/guest_code.dart`,
 * ported exactly: the same alphabet, the same hash, the same five characters for
 * the same uid, so `Guest 4Z6E2` on a phone and `Guest 4Z6E2` in a browser are the
 * same person and one support sentence covers both.
 *
 * Two rules from the phone that are *not* accidents:
 *
 *  * **Never mint over a session.** `currentUser` is asked first, so a member
 *    mid-checkout keeps the account they signed in with and a guest keeps the rgID
 *    they already had (Firebase persists it in this browser).
 *  * **The tap is the sign-up.** No sheet, no picker, no password — a real uid and
 *    a real token, which is the only thing that can be *handed over* to a real
 *    account later.
 */
import { signInAnonymously, type User } from 'firebase/auth'
import { auth } from './firebase'

/** Crockford's base32, whole. Missing on purpose: `I`, `L`, `O`, `U`. */
export const guestAlphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/** How many characters a guest code has. Five, because it is said aloud. */
export const guestCodeLength = 5

/**
 * FNV-1a, 32-bit, with the high byte mixed in for text outside Latin-1 — the same
 * arithmetic as Dart's (unsigned 32-bit multiply, `codeUnits` iteration).
 */
function fnv1a(text: string): number {
  let hash = 0x811c9dc5
  for (const character of text) {
    const unit = character.charCodeAt(0)
    hash = Math.imul(hash ^ (unit & 0xff), 0x01000193) >>> 0
    if (unit > 0xff) {
      hash = Math.imul(hash ^ ((unit >> 8) & 0xff), 0x01000193) >>> 0
    }
  }
  return hash
}

/**
 * The five characters that stand for `uid`, or `''` for no uid at all.
 *
 * Deterministic and stateless: a code in a screenshot still means something a year
 * later, with no lookup table to drift out of date.
 */
export function guestCode(uid: string): string {
  if (!uid) return ''
  let value = fnv1a(uid) & 0x1ffffff
  const characters: string[] = []
  for (let index = 0; index < guestCodeLength; index++) {
    characters.push(guestAlphabet[value & 0x1f])
    value >>>= 5
  }
  return characters.reverse().join('')
}

/**
 * A code as a person typed it: upper case, no spaces, no dashes, and with the three
 * letters that look like digits folded onto the digits they look like.
 */
export function normaliseGuestCode(value: string): string {
  let out = ''
  for (const character of String(value || '').toUpperCase()) {
    if (character === 'O') out += '0'
    else if (character === 'I' || character === 'L') out += '1'
    else if (guestAlphabet.includes(character)) out += character
  }
  return out
}

/** Could `value` be a guest code somebody typed? Shape only — never a proof. */
export function looksLikeGuestCode(value: string): boolean {
  return normaliseGuestCode(value).length === guestCodeLength
}

/**
 * The label a person is shown: `Guest 4Z6E2`.
 *
 * `Guest` alone when there is no uid (a visitor) — the phone does the same, and a
 * blank is worse than the word.
 */
export function guestLabel(uid: string | null | undefined): string {
  const code = uid ? guestCode(uid) : ''
  return code ? `Guest ${code}` : 'Guest'
}

/** Is the current session the anonymous one? A visitor (nobody) is not a guest yet. */
export function isGuestNow(user: User | null = auth.currentUser): boolean {
  return Boolean(user?.isAnonymous)
}

/** A sentence a screen is allowed to show, never a stack trace. */
export class GuestError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GuestError'
  }
}

/**
 * Open the rgID, or answer the one that is already open.
 *
 * Nothing is minted over an existing session. Failure is a `GuestError` carrying a
 * complete sentence, because every caller's next move is to show it and let the
 * person try the action again.
 */
export async function ensureGuest(): Promise<User> {
  const existing = auth.currentUser
  if (existing) return existing

  try {
    const credential = await signInAnonymously(auth)
    return credential.user
  } catch (error) {
    const code = String((error as { code?: string })?.code || '')
    if (code.includes('operation-not-allowed')) {
      throw new GuestError('Guest shopping is switched off for this build. Sign in to carry on.')
    }
    if (code.includes('network-request-failed') || code.includes('unavailable') || code.includes('timeout')) {
      throw new GuestError('No connection, so this guest could not be identified. Check your network and try again.')
    }
    console.warn('Could not open the guest session:', error)
    throw new GuestError('rachett could not open a session for this browser. Try again.')
  }
}

/**
 * What every write that must say "placed without an account" adds to the document.
 *
 * Only written when it is true, exactly like the phone: a member's order stays
 * byte-for-byte what it always was, so nothing downstream has to learn a new field.
 */
export function guestOrderFields(user: User | null): { buyerGuest?: boolean } {
  return user?.isAnonymous ? { buyerGuest: true } : {}
}

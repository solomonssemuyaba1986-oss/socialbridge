/**
 * The account this browser last signed in with, kept after it signs out.
 *
 * This is `rachett/lib/services/remembered_account.dart`, ported as closely as the browser
 * allows: the same keys (`rachett_login_*`), the same words, the same one idea.
 *
 * **Why it exists.** Almost everybody has one phone and one account, and the only reason to sign
 * out is to hand the phone over or to start clean. When that person comes back — a week later, a
 * month later — retyping an address they have used a hundred times is friction that buys nothing.
 * The browser already knows who it was, and saying so is the difference between a door and a form.
 *
 * **What it deliberately is not.** A credential. There is no token, no password and no session
 * here — nothing that can open the account on its own. It is a *hint*: a name to greet, an
 * address to show, a number to prefill. The door is still Google's own picker or a code by SMS,
 * and both still have to say yes. That is why it survives a sign-out: it is not the key, it is the
 * name on the keyring.
 */
import type { User } from 'firebase/auth'
import { COUNTRY_CODES } from './countryCodes'
import { clearRememberedUser, rememberUser } from './userMemory'

/** The door an account resumes through — derived, exactly as the phone app derives it. */
export type SignInMethod = 'google' | 'phone'

export interface RememberedAccount {
  email: string
  /** E.164, whole, because the phone step fills it back in. The mask is only for reading. */
  phone: string
  /** What the account calls itself (Google's display name, usually). */
  name: string
  uid: string
  /** When it was last used, in milliseconds — the one line that says "this is probably mine". */
  lastUsed: number
}

const emailKey = 'rachett_login_email'
const phoneKey = 'rachett_login_phone'
const nameKey = 'rachett_login_name'
const uidKey = 'rachett_login_uid'
const atKey = 'rachett_login_at'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** A number a person recognises without it being readable over a shoulder: `+256 •••• 67`. */
export function maskPhone(phone: string): string {
  const raw = String(phone || '').trim()
  if (!raw) return 'your number'
  const digits = raw.replace(/\D/g, '')
  if (digits.length < 6) return raw
  // The longest dial code the number actually starts with — the same part the phone keeps.
  const dial = COUNTRY_CODES
    .map(c => c.dialCode.replace(/\D/g, ''))
    .filter(code => code && digits.startsWith(code))
    .sort((a, b) => b.length - a.length)[0]
  const head = dial || digits.slice(0, 3)
  const tail = digits.slice(-2)
  return `+${head} •••• ${tail}`
}

function storage(): Storage | null {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

/** The last account this browser signed in with, or `null`. */
export function readRememberedAccount(): RememberedAccount | null {
  const store = storage()
  if (!store) return null
  try {
    const account: RememberedAccount = {
      email: store.getItem(emailKey) || '',
      phone: store.getItem(phoneKey) || '',
      name: store.getItem(nameKey) || '',
      uid: store.getItem(uidKey) || '',
      lastUsed: Number(store.getItem(atKey)) || 0,
    }
    // An account with no address and no number has no door to be remembered by.
    return account.email || account.phone ? account : null
  } catch {
    return null
  }
}

/** The greeting's name: what the account calls itself, else the address, else the masked number. */
export function accountLabel(account: RememberedAccount | null): string {
  if (!account) return ''
  if (account.name) return account.name
  if (account.email) return account.email
  if (account.phone) return maskPhone(account.phone)
  return ''
}

/** The second line: the door this account actually uses. */
export function accountDetail(account: RememberedAccount | null): string {
  if (!account) return ''
  return account.email || maskPhone(account.phone)
}

/**
 * Which door resumes this account, derived from the record rather than stored beside it.
 *
 * This is `browse_screen.dart`'s `_logInByPhone`, and it is the same rule for the same reason: an
 * account with **no address** is somebody saying "log me back in to the number this phone used",
 * which is what the server's lookup can answer honestly. An account with an address resumes
 * through Google, where a lookup has nothing to say.
 */
export function accountDoor(account: RememberedAccount | null): SignInMethod {
  if (!account) return 'google'
  return !account.email && Boolean(account.phone) ? 'phone' : 'google'
}

/** `last used today`, `last used 3 days ago`, `last used on 3 Mar` — lower case, it ends a sentence. */
export function lastUsedLine(lastUsed: number, now: number = Date.now()): string {
  if (!lastUsed) return 'last used a while ago'
  const clock = new Date(now)
  const today = new Date(clock.getFullYear(), clock.getMonth(), clock.getDate()).getTime()
  const used = new Date(lastUsed)
  const day = new Date(used.getFullYear(), used.getMonth(), used.getDate()).getTime()
  const days = Math.round((today - day) / 86_400_000)
  if (days <= 0) return 'last used today'
  if (days === 1) return 'last used yesterday'
  if (days < 7) return `last used ${days} days ago`
  if (days < 30) {
    const weeks = Math.floor(days / 7)
    return weeks === 1 ? 'last used a week ago' : `last used ${weeks} weeks ago`
  }
  const date = `${used.getDate()} ${MONTHS[used.getMonth()]}`
  return used.getFullYear() === clock.getFullYear()
    ? `last used on ${date}`
    : `last used on ${date} ${used.getFullYear()}`
}

/**
 * The whole second line in one wording: the door this account uses, and how long ago it was used
 * — or the time alone when the door would repeat the name. Shared, so the sheet's card and the
 * profile's door cannot drift apart in what they say about the same person.
 */
export function accountDoorLine(account: RememberedAccount | null, now: number = Date.now()): string {
  if (!account) return ''
  const label = accountLabel(account)
  const detail = accountDetail(account)
  const when = lastUsedLine(account.lastUsed, now)
  return detail && detail !== label ? `${detail} · ${when}` : when
}

/**
 * Write the account down as the last one used.
 *
 * Never worth throwing: keeping a name is a convenience, and a convenience that can break a
 * sign-in is not one. `rachett_last_user` is kept in step because `ContinueAs` reads it.
 */
export function rememberAccount(user: User | null): RememberedAccount | null {
  if (!user) return null
  const email = user.email || ''
  const phone = user.phoneNumber || ''
  if (!email && !phone) return null

  const account: RememberedAccount = {
    email,
    phone,
    name: user.displayName || '',
    uid: user.uid,
    lastUsed: Date.now(),
  }

  const store = storage()
  if (store) {
    try {
      store.setItem(emailKey, account.email)
      store.setItem(phoneKey, account.phone)
      store.setItem(nameKey, account.name)
      store.setItem(uidKey, account.uid)
      store.setItem(atKey, String(account.lastUsed))
    } catch {
      // A browser with no storage is a browser with no memory — which is a brand-new visit.
    }
  }
  rememberUser(user)
  return account
}

/** Fill in a number the server proved, for an account whose email is its door. */
export function rememberPhone(phone: string): RememberedAccount | null {
  const account = readRememberedAccount()
  if (!account || !phone) return null
  const store = storage()
  if (store) {
    try {
      store.setItem(phoneKey, phone)
    } catch {
      // ignore storage errors
    }
  }
  return { ...account, phone }
}

/** Forgets it — "that is not me", or a browser being passed on. */
export function forgetRememberedAccount(): void {
  const store = storage()
  if (store) {
    try {
      store.removeItem(emailKey)
      store.removeItem(phoneKey)
      store.removeItem(nameKey)
      store.removeItem(uidKey)
      store.removeItem(atKey)
    } catch {
      // ignore storage errors
    }
  }
  clearRememberedUser()
}

/**
 * "Please log in" — shown *after* a guest's order has been sent.
 *
 * The order is already with the shop; nothing here can take it back. What the popup asks for is the
 * one thing a guest's identity cannot survive on its own: the phone or the browser they are on.
 * Two doors, the same two as everywhere else in rachett:
 *
 *  - **Phone** — our server texts a code (`sendOtp` → `verifyOtp`). The visitor is already signed
 *    in anonymously, so the code is verified *with* their own ID token: `identity.js` attaches the
 *    number to that same uid, and their orders stay exactly where they are. Only when the number
 *    already belongs to an account (`lookupOtp`) is the code verified without the token — that
 *    signs them in to *that* account, and `adoptGuestData` brings the guest's orders, inbox and
 *    hearts across behind them.
 *  - **Email / Google** — `linkWithPopup` upgrades the anonymous session in place, so the uid is
 *    kept. If the Google account already has a rachett account the link is refused
 *    (`auth/credential-already-in-use`): we sign in to it instead and adopt the guest's data.
 *
 * "Not now" is quiet and final for this order: the order is the shop's either way.
 */
import { useState } from 'react'
import {
  linkWithPopup,
  signInWithCustomToken,
  signInWithPopup,
  type User,
} from 'firebase/auth'
import { auth, googleProvider } from './firebase'
import { formatFull, validatePhone } from './phone'
import { lookupOtp, sendOtp, verifyOtp } from './otpClient'
import { usePaymentPhone } from './usePaymentPhone'
import { adoptGuestData, attachOrderContact } from './guestAdoption'
import { trackEvent } from './analytics'

const green = '#adff2f'

type Props = {
  /** The anonymous uid the order was placed under. */
  guestUid: string
  /** The order the contact should land on, when the caller has one. */
  sellerId?: string
  orderDocId?: string
  /** The keys `adoptGuestData` should move (`sellerId/orderDocId`). */
  orderKeys?: string[]
  /** Called when they signed in (same uid or not). */
  onSignedIn?: (result: { via: 'phone' | 'email'; uid: string }) => void
  /** Called when they chose "Not now". */
  onDismiss?: () => void
}

type Stage = 'ask' | 'phone' | 'code'

export default function GuestLoginPrompt({
  guestUid,
  sellerId,
  orderDocId,
  orderKeys,
  onSignedIn,
  onDismiss,
}: Props) {
  const { phone: knownPhone } = usePaymentPhone()
  const [stage, setStage] = useState<Stage>('ask')
  /** What the person typed, when they typed. Empty falls back to the number we already know. */
  const [typedPhone, setTypedPhone] = useState('')
  const phone = typedPhone || auth.currentUser?.phoneNumber || knownPhone || ''
  const [sentTo, setSentTo] = useState('')
  const [code, setCode] = useState('')
  /** True once we know the number has an account of its own (a `taken` answer). */
  const [linkedMode, setLinkedMode] = useState(false)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  /** Which door was used, once they are in — the card stays to say so. */
  const [doneVia, setDoneVia] = useState<'' | 'phone' | 'email'>('')

  const dismiss = () => {
    setDismissed(true)
    onDismiss?.()
  }

  /** A fresh token for the guest's own session. Captured *before* the session changes. */
  const guestTokenFor = async (user: User | null): Promise<string> => {
    if (!user) return ''
    return user.getIdToken(true).catch(() => '')
  }

  /** Everything that happens after the new session is open. */
  const finish = async (
    newUid: string,
    via: 'phone' | 'email',
    contact: { phone?: string; email?: string },
    guestToken: string,
  ) => {
    if (newUid && newUid !== guestUid && guestToken) {
      await adoptGuestData({ guestUid, guestIdToken: guestToken, ...(orderKeys ? { orderKeys } : {}) })
    }
    if (sellerId && orderDocId) {
      // A phone that reached here was just checked by a code (`verifyOtp`), so it is `proved`;
      // an email is not a phone and carries no proof with it.
      await attachOrderContact(sellerId, orderDocId, contact.phone ? { ...contact, proved: true } : contact)
    }
    trackEvent('signin_completed', { via, adopted: Boolean(guestUid && newUid && newUid !== guestUid) })
    setDoneVia(via)
    onSignedIn?.({ via, uid: newUid })
  }

  const sendCode = async () => {
    setError('')
    setNote('')
    const check = validatePhone('+256', phone, 'Uganda')
    if (!check.ok) {
      setError(check.message || 'Enter your phone number.')
      return
    }
    const e164 = formatFull('+256', check.digits)
    setBusy(true)
    try {
      const sent = await sendOtp(e164)
      if (!sent.ok) {
        setError(sent.error)
        return
      }
      setSentTo(e164)
      setCode('')
      setStage('code')
    } finally {
      setBusy(false)
    }
  }

  const confirmCode = async () => {
    const typed = code.replace(/\D/g, '')
    if (typed.length < 4) {
      setError('Type the code from the text message.')
      return
    }
    setBusy(true)
    setError('')
    setNote('')
    try {
      const guestUser = auth.currentUser
      const guestToken = await guestTokenFor(guestUser)
      // Does this number already belong to an account? Asked before the code is spent: with the
      // guest's token the code attaches the number *to the guest* (same uid, nothing moves); told
      // that the number is linked, it has to go in without the token so it lands on that account.
      const lookup = linkedMode ? { known: true, linked: true } : await lookupOtp(sentTo)
      const existing = linkedMode || (lookup.known && lookup.linked)
      const result = await verifyOtp(sentTo, typed, existing || !guestToken ? {} : { idToken: guestToken })
      if (!result.ok) {
        if (result.reason === 'taken' && guestToken && !linkedMode) {
          // The number really does have an account; the code was spent discovering that. A fresh
          // code goes out, and this time it is checked without the token.
          setLinkedMode(true)
          setCode('')
          const again = await sendOtp(sentTo)
          setNote(
            again.ok
              ? 'That number already has a rachett account. We sent a new code — enter it to sign in to that account. Your orders come with you.'
              : result.error,
          )
          return
        }
        setError(result.error)
        return
      }
      await signInWithCustomToken(auth, result.token)
      await finish(result.uid, 'phone', { phone: result.phone || sentTo }, guestToken)
    } catch (err) {
      console.warn('Phone sign-in failed:', err)
      setError('We could not sign you in just now. Try again.')
    } finally {
      setBusy(false)
    }
  }

  /** Google: link to the guest first (uid kept); sign in to the existing account if it is taken. */
  const useGoogle = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    setNote('')
    try {
      const guestUser = auth.currentUser
      if (!guestUser) {
        setError('Open the order again — this session has expired.')
        return
      }
      const guestToken = await guestTokenFor(guestUser)
      try {
        const linked = await linkWithPopup(guestUser, googleProvider)
        await finish(linked.user.uid, 'email', { email: linked.user.email || '' }, guestToken)
      } catch (err) {
        const errCode = String((err as { code?: string })?.code || '')
        if (
          errCode === 'auth/credential-already-in-use'
          || errCode === 'auth/email-already-in-use'
          || errCode === 'auth/account-exists-with-different-credential'
        ) {
          const signed = await signInWithPopup(auth, googleProvider)
          await finish(signed.user.uid, 'email', { email: signed.user.email || '' }, guestToken)
          return
        }
        if (errCode === 'auth/popup-closed-by-user' || errCode === 'auth/cancelled-popup-request') return
        if (errCode === 'auth/popup-blocked') {
          setError('Your browser blocked the Google window. Allow pop-ups for rachett and try again.')
          return
        }
        console.warn('Google sign-in failed:', err)
        setError('Google did not finish signing in. Try again.')
      }
    } catch (err) {
      console.warn('Google sign-in failed:', err)
      setError('Google did not finish signing in. Try again.')
    } finally {
      setBusy(false)
    }
  }

  if (dismissed) return null

  if (doneVia) {
    return (
      <div style={cardStyle}>
        <p style={{ margin: '0 0 4px', color: green, fontWeight: 800, fontSize: 15 }}>You are logged in ✓</p>
        <p style={{ margin: 0, color: '#bcd3a4', fontSize: 12.5, lineHeight: 1.55, textAlign: 'left' }}>
          {doneVia === 'phone'
            ? 'Your number is on your account, so the shop can ring you about this order — and your orders, likes and inbox follow you to a new phone.'
            : 'Your email is on your account — and your orders, likes and inbox follow you to a new phone.'}
        </p>
      </div>
    )
  }

  return (
    <div style={cardStyle}>
      <p style={{ margin: '0 0 6px', color: '#fff', fontWeight: 800, fontSize: 15 }}>Please log in</p>
      <p style={{ margin: '0 0 12px', color: '#aaa', fontSize: 12.5, lineHeight: 1.55, textAlign: 'left' }}>
        Your ID lives in this browser only. Clear it or switch phones and your orders, likes and inbox
        go with it — and we don't want you to lose your orders. Please log in.
      </p>

      {stage === 'ask' && (
        <>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" onClick={() => { setStage('phone'); setError(''); setNote('') }} disabled={busy}
              style={primaryButton}>
              Phone
            </button>
            <button type="button" onClick={() => void useGoogle()} disabled={busy}
              style={{ ...secondaryButton, opacity: busy ? 0.6 : 1 }}>
              {busy ? 'Opening…' : 'Email'}
            </button>
          </div>
          <button type="button" onClick={dismiss} disabled={busy} style={quietButton}>
            Not now
          </button>
        </>
      )}

      {stage === 'phone' && (
        <>
          <input
            placeholder="Phone e.g. 0772 123 456"
            value={phone}
            onChange={event => { setTypedPhone(event.target.value); setError('') }}
            inputMode="tel"
            autoComplete="tel"
            style={inputStyle}
          />
          {error && <p role="alert" style={alertStyle}>{error}</p>}
          {note && <p role="status" style={noteStyle}>{note}</p>}
          <button type="button" onClick={() => void sendCode()} disabled={busy} style={{ ...primaryButton, width: '100%', opacity: busy ? 0.6 : 1 }}>
            {busy ? 'Sending…' : 'Text me a code'}
          </button>
          <button type="button" onClick={dismiss} disabled={busy} style={quietButton}>Not now</button>
        </>
      )}

      {stage === 'code' && (
        <>
          <p style={{ margin: '0 0 8px', color: '#ddd', fontSize: 12, lineHeight: 1.5 }}>We texted a code to <strong style={{ color: green }}>{sentTo}</strong>. It lasts five minutes.</p>
          <input
            placeholder="The code in the text"
            value={code}
            onChange={event => { setCode(event.target.value.replace(/\D/g, '').slice(0, 6)); setError('') }}
            inputMode="numeric"
            autoComplete="one-time-code"
            style={{ ...inputStyle, letterSpacing: 6, fontSize: 20, textAlign: 'center' }}
          />
          {error && <p role="alert" style={alertStyle}>{error}</p>}
          {note && <p role="status" style={noteStyle}>{note}</p>}
          <button type="button" onClick={() => void confirmCode()} disabled={busy} style={{ ...primaryButton, width: '100%', opacity: busy ? 0.6 : 1 }}>
            {busy ? 'Checking…' : 'Confirm & log in'}
          </button>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" onClick={() => { setStage('phone'); setError(''); setNote('') }} disabled={busy} style={{ ...secondaryButton, flex: 1 }}>
              Change number
            </button>
            <button type="button" onClick={() => void useGoogle()} disabled={busy} style={{ ...secondaryButton, flex: 1 }}>
              Use email instead
            </button>
          </div>
          <button type="button" onClick={dismiss} disabled={busy} style={quietButton}>Not now</button>
        </>
      )}
    </div>
  )
}

const cardStyle = {
  background: '#12210d',
  border: '1px solid #2f4a1a',
  borderRadius: 12,
  padding: 14,
  marginTop: 14,
  textAlign: 'left' as const,
}

const inputStyle = {
  width: '100%',
  boxSizing: 'border-box' as const,
  padding: 12,
  borderRadius: 10,
  border: '1px solid #333',
  background: '#111',
  color: '#fff',
  fontSize: 14,
  marginBottom: 8,
}

const primaryButton = {
  flex: 1,
  padding: 12,
  borderRadius: 10,
  border: 'none' as const,
  background: green,
  color: '#000',
  fontWeight: 800,
  fontSize: 14,
  cursor: 'pointer',
}

const secondaryButton = {
  flex: 1,
  padding: 12,
  borderRadius: 10,
  border: '1px solid #333',
  background: '#111',
  color: '#ddd',
  fontWeight: 700,
  fontSize: 14,
  cursor: 'pointer',
}

const quietButton = {
  width: '100%',
  padding: '10px 0 0',
  background: 'transparent',
  border: 'none',
  color: '#666',
  fontSize: 12,
  fontWeight: 700,
  cursor: 'pointer',
}

const alertStyle = {
  margin: '0 0 8px',
  padding: '9px 11px',
  borderRadius: 10,
  background: '#2a0d0d',
  border: '1px solid #f55',
  color: '#ffb3b3',
  fontSize: 12,
  lineHeight: 1.5,
}

const noteStyle = {
  margin: '0 0 8px',
  padding: '9px 11px',
  borderRadius: 10,
  background: '#161f10',
  border: '1px solid #2f4a1a',
  color: '#cfe3b8',
  fontSize: 12,
  lineHeight: 1.5,
}



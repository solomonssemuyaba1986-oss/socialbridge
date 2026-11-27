/**
 * AccountSheet — the one door to an account, on the web.
 *
 * This is `rachett/lib/widgets/account/account_sheet.dart`, ported. The reasoning is the same and
 * worth restating, because it is the whole point of the sheet:
 *
 *  - **One sheet, two jobs.** "Sign in" makes an account; "Log in" returns to one. Two pages meant
 *    two sets of errors, two sets of copy and two chances to disagree. Here the mode decides which
 *    job the *phone* step does (a lookup refuses a number that is not on rachett) and which words
 *    the button uses; nothing else forks.
 *  - **Two doors, no more.** Google's own picker, or a code by text. No passwords to invent, reset
 *    or leak, and no third provider that would need an account nobody has.
 *  - **The consent is a wall that stays up.** Nothing is sent, texted or popped until the two
 *    documents are ticked. A failed code does not send anyone back to read them again.
 *  - **The door remembers the last person.** A returning account is greeted by name and by when it
 *    was last used (`rememberedAccount.ts`), because that is the difference between a door and a
 *    form — and "that is not me" is one tap.
 *  - **Success is a sentence, not a redirect.** "You are in." for a beat, then the page the person
 *    was already on, with the bag and the chat still where they left them.
 *
 * Cross-device parity: this signs into the same Firebase project (`socialbridge-93ee1`) as the
 * phone app, with the same two providers and the same `users/{uid}` record, so an account made on
 * the web is found by the mobile app's phone door and vice versa.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { signInWithPopup, signInWithCustomToken } from 'firebase/auth'
import { auth, googleProvider } from './firebase'
import { COUNTRY_CODES, type CountryCode } from './countryCodes'
import { formatFull, lengthHint, validatePhone } from './phone'
import { lookupOtp, sendOtp, verifyOtp } from './otpClient'
import { useSmsOtpListener } from './useSmsOtp'
import { trackEvent } from './analytics'
import {
  accountDoor, accountDoorLine, accountLabel, forgetRememberedAccount, readRememberedAccount,
  rememberAccount, rememberPhone, type RememberedAccount,
} from './rememberedAccount'

/**
 * What the sheet is for.
 *
 *  - `signIn` — make an account (or find the one this number already has: the code decides).
 *  - `logIn`  — return to an account. The phone step checks the number first and refuses an
 *               unknown one, so a mistyped digit cannot quietly become a second, empty account.
 *  - `addPhone` — attach a proved number to the account already signed in. Nothing is re-signed-in.
 */
export type AccountSheetMode = 'signIn' | 'logIn' | 'addPhone'

export interface AccountSheetResult {
  uid: string
  /** True when this tap made the account; false when it found one. */
  created: boolean
  via: 'google' | 'phone'
}

interface Props {
  open: boolean
  mode?: AccountSheetMode
  /** Why the sheet opened, in the words a person would use — becomes the heading. */
  reason?: string
  /** What they were blocked on, so the promise can be kept. */
  note?: string
  onClose: () => void
  /**
   * Called once, after the "You are in." beat. The caller does the routing — the sheet never
   * decides where somebody goes next.
   */
  onDone?: (result: AccountSheetResult) => void
}

/** The three steps, plus the beat after the door opens. */
type Step = 'welcome' | 'phone' | 'code' | 'done'

const green = '#adff2f'

const overlay: CSSProperties = {
  position: 'fixed', inset: 0, zIndex: 1200, background: 'rgba(0,0,0,0.86)',
  display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px',
}
const sheet: CSSProperties = {
  width: '100%', maxWidth: 430, maxHeight: '92vh', overflowY: 'auto',
  background: '#141414', border: '1px solid #262626', borderRadius: 20,
  padding: '18px 20px 20px', boxShadow: '0 24px 60px rgba(0,0,0,0.6)',
}
const titleStyle: CSSProperties = {
  margin: 0, color: '#fff', fontSize: 21, fontWeight: 900, letterSpacing: '-0.4px', lineHeight: 1.2,
}
const bodyText: CSSProperties = { margin: '8px 0 0', color: '#b0b0b0', fontSize: 13.5, lineHeight: 1.55 }
const fieldLabel: CSSProperties = {
  margin: '14px 0 6px', color: '#777', fontSize: 10.5, fontWeight: 800, letterSpacing: 0.6,
}
const field: CSSProperties = {
  width: '100%', boxSizing: 'border-box', padding: '13px 12px', background: '#1c1c1c',
  border: '1px solid #2a2a2a', borderRadius: 12, color: '#fff', fontSize: 15, outline: 'none',
}
const primary: CSSProperties = {
  width: '100%', padding: '14px', borderRadius: 12, border: 'none', background: green,
  color: '#000', fontWeight: 800, fontSize: 14, cursor: 'pointer',
}
const secondary: CSSProperties = {
  width: '100%', padding: '13px', borderRadius: 12, border: '1px solid #2f2f2f',
  background: 'transparent', color: '#ddd', fontWeight: 700, fontSize: 13.5, cursor: 'pointer',
}
const link: CSSProperties = {
  background: 'none', border: 'none', padding: '6px 2px', color: '#9a9a9a',
  fontSize: 12.5, cursor: 'pointer', textDecoration: 'underline',
}
const errorText: CSSProperties = {
  margin: '10px 0 0', padding: '9px 11px', borderRadius: 10, background: '#2a1414',
  border: '1px solid #ff4444', color: '#ff9b9b', fontSize: 12.5, lineHeight: 1.5,
}
const fineprint: CSSProperties = {
  margin: '12px 0 0', color: '#777', fontSize: 11.5, lineHeight: 1.55, textAlign: 'center',
}

/** What a guest was stopped in the middle of, said as a promise rather than an instruction. */
function pendingLine(note?: string): string {
  if (!note) return ''
  if (note === 'inbox') return '📩 Sign in to see your inbox — we will take you straight back.'
  if (note === 'order') return '🛒 Sign in to finish your order — we will take you straight back.'
  if (note === 'message') return '💬 Sign in to message the shop — we will take you straight back.'
  return ''
}

/**
 * Firebase's error codes, said the way a person needs them: what to do next, and whether anything
 * happened. The one that means "this address is already here another way" must not be swallowed,
 * or the person keeps tapping a button that cannot work.
 */
function googleErrorSentence(code: string | undefined): string {
  switch (code) {
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'The Google window closed before it finished. Nothing happened — try again when you are ready.'
    case 'auth/popup-blocked':
      return 'Your browser blocked the Google window. Allow pop-ups for rachett, or use a phone number.'
    case 'auth/account-exists-with-different-credential':
      return 'That address already has an account with a phone number. Log in with the phone instead — same account, one door.'
    case 'auth/network-request-failed':
      return 'Network error. Check your connection and try again.'
    case 'auth/operation-not-allowed':
      return 'Google sign-in is not switched on for this site. Use a phone number for now.'
    case 'auth/unauthorized-domain':
      return 'This address is not allowed to sign in yet. Try rachett.com, or use a phone number.'
    default:
      return 'Google sign-in did not finish. Nothing was changed — try again, or use a phone number.'
  }
}

/** The number field's hint, in the one shape a country's numbers actually have. */
function phonePlaceholder(country: CountryCode): string {
  return country.dialCode === '+256' ? '771 234 567' : 'phone number'
}

/**
 * The body only exists while the sheet is open — the wrapper below mounts it on open and unmounts
 * it on close — so every visit starts from these initial values. No reset effect, and no chance of
 * a half-typed code or an old error sentence leaking into the next person's visit.
 */
function AccountSheetBody({ mode = 'signIn', reason, note, onClose, onDone }: Omit<Props, 'open'>) {
  const [step, setStep] = useState<Step>('welcome')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  /** `signIn` or `logIn`; `addPhone` never changes mode. */
  const [door, setDoor] = useState<AccountSheetMode>(mode)
  const [remembered, setRemembered] = useState<RememberedAccount | null>(() => readRememberedAccount())
  const [consent, setConsent] = useState(false)
  const [result, setResult] = useState<AccountSheetResult | null>(null)

  const [country, setCountry] = useState<CountryCode>(
    COUNTRY_CODES.find(c => c.dialCode === '+256') || COUNTRY_CODES[0],
  )
  const [number, setNumber] = useState('')
  const [otp, setOtp] = useState('')
  const [resentIn, setResentIn] = useState(0)
  /** The number the server actually texted — the one the code is checked against, not what is typed. */
  const [sentTo, setSentTo] = useState('')

  const sheetRef = useRef<HTMLDivElement | null>(null)
  const codeRef = useRef<HTMLInputElement | null>(null)
  const numberRef = useRef<HTMLInputElement | null>(null)
  /** The done beat must reach `onDone` exactly once, whether the timer or Continue gets there. */
  const fired = useRef(false)

  const fullNumber = useMemo(() => {
    const check = validatePhone(country.dialCode, number, country.name)
    return check.ok ? formatFull(country.dialCode, check.digits) : ''
  }, [country, number])

  const smsOtp = useSmsOtpListener(filled => {
    setOtp(filled)
    setError('')
  })

  /**
   * The remembered number, split back into country and local digits, so somebody who signed out is
   * one tap from a code. Called when the phone step opens — never on every keystroke, or it would
   * fight the person typing.
   */
  const openPhoneStep = () => {
    setError('')
    const saved = remembered?.phone
    if (saved) {
      const digits = saved.replace(/\D/g, '')
      const match = COUNTRY_CODES
        .filter(c => digits.startsWith(c.dialCode.replace(/\D/g, '')))
        .sort((a, b) => b.dialCode.length - a.dialCode.length)[0]
      const dial = (match || country).dialCode.replace(/\D/g, '')
      if (match) setCountry(match)
      setNumber(digits.startsWith(dial) ? digits.slice(dial.length) : digits)
    }
    setStep('phone')
  }

  // A resend is a fresh text: one a minute, and the countdown is visible so it never feels broken.
  useEffect(() => {
    if (resentIn <= 0) return
    const timer = window.setTimeout(() => setResentIn(n => Math.max(0, n - 1)), 1000)
    return () => window.clearTimeout(timer)
  }, [resentIn])

  // Escape closes; the sheet is a dialog, not a page.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  // The typing should land where the step is looking.
  useEffect(() => {
    if (step === 'code') codeRef.current?.focus()
    if (step === 'phone') numberRef.current?.focus()
  }, [step])

  // ── Google, the one-tap door ──────────────────────────────────────────────
  const continueWithGoogle = async () => {
    if (!consent) {
      setError('Please accept the Terms and Privacy Policy to continue.')
      return
    }
    setBusy(true)
    setError('')
    try {
      await signInWithPopup(auth, googleProvider)
      const account = rememberAccount(auth.currentUser)
      setRemembered(account)
      setResult({ uid: auth.currentUser?.uid || '', created: door === 'signIn', via: 'google' })
      setStep('done')
      trackEvent(door === 'signIn' ? 'signup_completed' : 'signin_completed', { method: 'google' })
    } catch (err) {
      const code = (err as { code?: string })?.code
      console.warn('Google sign-in failed:', code)
      setError(googleErrorSentence(code))
    } finally {
      setBusy(false)
    }
  }

  // ── the phone door ────────────────────────────────────────────────────────
  const sendCode = async (resend = false) => {
    const check = validatePhone(country.dialCode, number, country.name)
    if (!check.ok) {
      setError(check.message || 'Enter a valid phone number for your country.')
      return
    }
    if (!consent) {
      setError('Please accept the Terms and Privacy Policy to continue.')
      return
    }
    const full = formatFull(country.dialCode, check.digits)
    setBusy(true)
    setError('')

    // Logging in asks the server whether this number is on rachett *before* a text is paid for.
    // A refusal is an answer, not a dead end: the person is told which door their account uses.
    if (door === 'logIn' && !resend) {
      const looked = await lookupOtp(full)
      if (looked.known && !looked.linked) {
        setBusy(false)
        setError(
          looked.shop
            ? 'That number is on a shop, but the shop belongs to whoever owns it. Try Google, or tap “New here? Sign in” to make your own account.'
            : 'That number is not on rachett yet. Tap “New here? Sign in” to make an account with it.',
        )
        return
      }
    }

    smsOtp.listen()
    let accepted = false
    try {
      const sent = await sendOtp(full)
      if (!sent.ok) {
        setError(sent.error)
        return
      }
      accepted = true
      setStep('code')
      setResentIn(60)
      setOtp('')
      setSentTo(full)
      trackEvent('phone_verification_sent', {
        country: country.name,
        method: door === 'addPhone' ? 'add-phone' : door === 'logIn' ? 'phone-login' : 'phone-signin',
      })
    } finally {
      if (!accepted) smsOtp.stop()
      setBusy(false)
    }
  }

  const checkCode = async (code: string = otp) => {
    if (!/^\d{6}$/.test(code)) {
      setError('Enter the six digits from the text message.')
      return
    }
    // The number the server texted, never a string that was edited after the text went out.
    const target = sentTo || fullNumber
    if (!target) {
      setError('Enter your number again — the code has nowhere to go.')
      setStep('phone')
      return
    }
    smsOtp.stop()
    setBusy(true)
    setError('')
    try {
      const verified = await verifyOtp(target, code)
      if (!verified.ok) {
        setError(verified.error)
        return
      }

      // Attaching a number to the person already signed in: the token is not used, because they
      // are already that account — the server has just marked the number proved.
      if (door === 'addPhone') {
        rememberPhone(verified.phone || target)
        setResult({ created: false, via: 'phone', uid: auth.currentUser?.uid || verified.uid })
        setStep('done')
        setOtp('')
        trackEvent('phone_verified', { country: country.name, method: 'add-phone' })
        return
      }

      await signInWithCustomToken(auth, verified.token)
      const account = rememberAccount(auth.currentUser)
      if (account) setRemembered(account)
      setResult({ uid: verified.uid, created: verified.created, via: 'phone' })
      setStep('done')
      setOtp('')
      trackEvent('phone_verified', { country: country.name, method: door === 'logIn' ? 'phone-login' : 'phone-signin' })
    } catch (err) {
      console.warn('Phone verification failed:', err)
      setError('Verification failed. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  // The SMS can arrive through WebOTP before the person types: fill it, then go. The one beat of
  // delay is not padding — it lets the sixth digit paint before the request leaves.
  useEffect(() => {
    if (step !== 'code' || otp.length !== 6 || busy) return
    const timer = window.setTimeout(() => { void checkCode(otp) }, 250)
    return () => window.clearTimeout(timer)
    // `checkCode` is rebuilt every render; the six digits are the signal, not the closure.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [otp, step, busy])

  // "You are in." is a beat, not a screen: the caller is told once, then the sheet goes away.
  useEffect(() => {
    if (step !== 'done' || !result || fired.current) return
    const timer = window.setTimeout(() => {
      if (fired.current) return
      fired.current = true
      onDone?.(result)
      onClose()
    }, 2200)
    return () => window.clearTimeout(timer)
  }, [step, result, onDone, onClose])

  const switchDoor = (next: AccountSheetMode) => {
    setDoor(next)
    setStep('welcome')
    setError('')
    setOtp('')
    smsOtp.stop()
  }

  const heading = (() => {
    if (step === 'done') return 'You are in.'
    if (step === 'code') return 'Check your messages'
    if (step === 'phone') {
      if (door === 'addPhone') return 'Add your number'
      return door === 'logIn' && remembered ? `Log in as ${accountLabel(remembered)}` : 'Sign in'
    }
    return reason || (door === 'addPhone' ? 'Add your number' : 'Sign in')
  })()

  const greeting = remembered && !reason
    ? `You signed in here before as ${accountLabel(remembered)}. ${accountDoorLine(remembered)}.`
    : ''

  /** The remembered card's door: a number returns through the code, an address through Google. */
  const resumeRemembered = () => {
    if (!remembered) return
    if (!consent) {
      setError('Please accept the Terms and Privacy Policy to continue.')
      return
    }
    if (accountDoor(remembered) === 'phone') {
      setDoor('logIn')
      openPhoneStep()
      return
    }
    void continueWithGoogle()
  }

  const notYou = () => {
    forgetRememberedAccount()
    setRemembered(null)
    setError('')
  }

  /** Continue on the done beat, for somebody who does not want to wait out the timer. */
  const finishNow = () => {
    if (!result || fired.current) return
    fired.current = true
    onDone?.(result)
    onClose()
  }

  return (
    <div
      style={overlay}
      onMouseDown={event => {
        if (event.target === event.currentTarget && !busy) onClose()
      }}
    >
      <div ref={sheetRef} role="dialog" aria-modal="true" aria-labelledby="rt-account-title" style={sheet}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
          <h2 id="rt-account-title" style={{ ...titleStyle, flex: 1 }}>{heading}</h2>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label="Close"
            style={{ background: 'none', border: 'none', color: '#777', fontSize: 20, lineHeight: 1, cursor: busy ? 'default' : 'pointer', padding: 4 }}
          >
            ✕
          </button>
        </div>

        {step === 'welcome' && (
          <>
            {pendingLine(note) && (
              <p style={{ ...bodyText, color: green, fontWeight: 700 }}>{pendingLine(note)}</p>
            )}
            <p style={bodyText}>
              {door === 'addPhone'
                ? 'A number on your account is what gets you back in when the address cannot, and what a delivery can call. We text a code to prove it is yours.'
                : door === 'logIn'
                  ? 'One code, and the bag, the orders and the chats are exactly where you left them.'
                  : 'Saving your bag, sending an order and messaging a shop all need to know who you are. It takes one tap, and it is free.'}
            </p>

            {greeting && door !== 'addPhone' && (
              <div style={{ marginTop: 14, padding: 12, background: '#161f10', border: `1px solid ${green}33`, borderRadius: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <div aria-hidden="true" style={{ width: 34, height: 34, borderRadius: '50%', background: '#243018', border: `1px solid ${green}55`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 15 }}>
                    👤
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <p style={{ margin: 0, color: '#fff', fontSize: 13.5, fontWeight: 800, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {accountLabel(remembered)}
                    </p>
                    <p style={{ margin: '2px 0 0', color: '#8f8f8f', fontSize: 11.5 }}>
                      {accountDoorLine(remembered)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={resumeRemembered}
                    disabled={busy}
                    style={{ padding: '9px 12px', borderRadius: 10, border: 'none', background: green, color: '#000', fontWeight: 800, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap' }}
                  >
                    Continue
                  </button>
                </div>
                <p style={{ margin: '8px 0 0', color: '#7b7b7b', fontSize: 11.5, lineHeight: 1.5 }}>
                  {greeting}{' '}
                  <button type="button" onClick={notYou} style={{ ...link, fontSize: 11.5, padding: 0 }}>
                    That is not me
                  </button>
                </p>
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 16 }}>
              <button
                type="button"
                onClick={() => void continueWithGoogle()}
                disabled={busy}
                style={{
                  ...primary, background: '#fff', display: 'flex', alignItems: 'center',
                  justifyContent: 'center', gap: 10, opacity: busy ? 0.6 : 1,
                }}
              >
                <span aria-hidden="true" style={{ width: 18, height: 18, borderRadius: '50%', background: '#4285F4', color: '#fff', fontSize: 11, fontWeight: 900, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>G</span>
                {busy ? 'Opening Google…' : 'Continue with Google'}
              </button>
              <button
                type="button"
                onClick={openPhoneStep}
                disabled={busy}
                style={secondary}
              >
                Continue with a phone number
              </button>
            </div>

            <label style={{ display: 'flex', alignItems: 'flex-start', gap: 9, marginTop: 14, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={consent}
                onChange={event => {
                  setConsent(event.target.checked)
                  if (event.target.checked) setError('')
                }}
                style={{ marginTop: 2, width: 16, height: 16, accentColor: green, cursor: 'pointer' }}
              />
              <span style={{ color: '#8f8f8f', fontSize: 11.5, lineHeight: 1.55 }}>
                I agree to the{' '}
                <a href="/terms" target="_blank" rel="noreferrer" style={{ color: green, fontWeight: 800 }}>Terms of Service</a>
                {' '}and the{' '}
                <a href="/terms" target="_blank" rel="noreferrer" style={{ color: green, fontWeight: 800 }}>Privacy Policy</a>.
              </span>
            </label>

            {door !== 'addPhone' && (
              <div style={{ textAlign: 'center', marginTop: 12 }}>
                <button
                  type="button"
                  onClick={() => switchDoor(door === 'logIn' ? 'signIn' : 'logIn')}
                  style={link}
                >
                  {door === 'logIn' ? 'New here? Sign in' : 'Already have an account? Log in'}
                </button>
              </div>
            )}

            <p style={fineprint}>
              {door === 'addPhone'
                ? 'Your number is never shown on your profile, and it is never given to another buyer.'
                : 'One rachett account works here and in the phone app. No password to remember.'}
            </p>
          </>
        )}

        {step === 'phone' && (
          <>
            {greeting && door !== 'addPhone' && (
              <p style={{ margin: '4px 0 0', color: '#8f8f8f', fontSize: 12, lineHeight: 1.5 }}>{greeting}</p>
            )}
            <p style={fieldLabel}>YOUR NUMBER</p>
            <div style={{ display: 'flex', gap: 8 }}>
              <select
                aria-label="Country"
                value={`${country.dialCode}|${country.name}`}
                onChange={event => {
                  const [dial, ...rest] = event.target.value.split('|')
                  const picked = COUNTRY_CODES.find(c => c.dialCode === dial && c.name === rest.join('|'))
                  if (picked) {
                    setCountry(picked)
                    setError('')
                  }
                }}
                style={{ ...field, width: 120, flex: '0 0 120px', padding: '13px 6px', fontSize: 13 }}
              >
                {COUNTRY_CODES.map(c => (
                  <option key={`${c.dialCode}|${c.name}`} value={`${c.dialCode}|${c.name}`}>
                    {c.flag} {c.dialCode}
                  </option>
                ))}
              </select>
              <input
                ref={numberRef}
                type="tel"
                inputMode="tel"
                autoComplete="tel-national"
                value={number}
                onChange={event => {
                  setNumber(event.target.value.replace(/\D/g, '').slice(0, 15))
                  setError('')
                }}
                placeholder={phonePlaceholder(country)}
                style={{ ...field, flex: 1 }}
              />
            </div>
            <p style={{ margin: '6px 0 0', color: '#777', fontSize: 11.5 }}>
              {lengthHint(country.dialCode, country.name)}
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 16 }}>
              <button type="button" onClick={() => void sendCode()} disabled={busy} style={{ ...primary, opacity: busy ? 0.6 : 1 }}>
                {busy ? 'Sending the code…' : 'Send me a code'}
              </button>
              <button type="button" onClick={() => { setError(''); setStep('welcome') }} disabled={busy} style={secondary}>
                Back
              </button>
            </div>

            <p style={fineprint}>
              {smsOtp.supported
                ? 'The code fills itself in when the text arrives, and it is good for five minutes.'
                : 'The code is good for five minutes. It costs us a few shillings; one is enough.'}
            </p>
          </>
        )}

        {step === 'code' && (
          <>
            <p style={bodyText}>
              We texted <strong style={{ color: '#fff' }}>{sentTo || fullNumber || `${country.dialCode} ${number}`}</strong>.
              Type the six digits — it goes through the moment the sixth one lands.
            </p>
            <p style={fieldLabel}>SIX DIGITS</p>
            <input
              ref={codeRef}
              value={otp}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              onChange={event => {
                setOtp(event.target.value.replace(/\D/g, '').slice(0, 6))
                setError('')
              }}
              onKeyDown={event => {
                if (event.key === 'Enter') void checkCode()
              }}
              placeholder="••••••"
              style={{ ...field, textAlign: 'center', fontSize: 24, fontWeight: 800, letterSpacing: 10, paddingLeft: 18 }}
            />
            <p style={{ margin: '6px 0 0', color: '#777', fontSize: 11.5, lineHeight: 1.5 }}>{smsOtp.hint}</p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 16 }}>
              <button type="button" onClick={() => void checkCode()} disabled={busy} style={{ ...primary, opacity: busy ? 0.6 : 1 }}>
                {busy ? 'Checking the code…' : 'Verify and continue'}
              </button>
              <button
                type="button"
                onClick={() => void sendCode(true)}
                disabled={busy || resentIn > 0}
                style={{ ...secondary, opacity: busy || resentIn > 0 ? 0.55 : 1 }}
              >
                {resentIn > 0 ? `Send another code in ${resentIn}s` : 'Send another code'}
              </button>
              <button
                type="button"
                onClick={() => { setError(''); setOtp(''); setStep('phone') }}
                disabled={busy}
                style={{ ...link, marginTop: 2 }}
              >
                Use a different number
              </button>
            </div>

            <p style={fineprint}>
              No text? Check the number above, then send another code. Nothing is charged twice.
            </p>
          </>
        )}

        {step === 'done' && (
          <>
            <div style={{ textAlign: 'center', marginTop: 10 }}>
              <div aria-hidden="true" style={{ width: 64, height: 64, borderRadius: '50%', margin: '0 auto', background: '#1b2611', border: `1px solid ${green}`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 28, color: green }}>
                ✓
              </div>
              <p style={{ ...bodyText, textAlign: 'center', marginTop: 14 }}>
                {door === 'addPhone'
                  ? 'Your number is proved and attached to your account. It is now the second way back in.'
                  : result?.created
                    ? 'Your account is made. Your bag, your chats and your name travel with it — on this phone and the next one.'
                    : 'You are back in. The bag, the orders and the chats are exactly where you left them.'}
              </p>
            </div>
            <button type="button" onClick={finishNow} style={{ ...primary, marginTop: 18 }}>
              Continue
            </button>
          </>
        )}

        {error && <p style={errorText} role="alert">{error}</p>}
      </div>
    </div>
  )
}

/**
 * The door itself: closed means nothing is mounted at all, which is also what makes the body's
 * initial state the reset. The props stay wide so a caller can pass `mode`, `reason` and `note`.
 */
function AccountSheet({ open, ...rest }: Props) {
  if (!open) return null
  return <AccountSheetBody {...rest} />
}

export default AccountSheet







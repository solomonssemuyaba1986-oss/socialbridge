/**
 * The two answers a guest owes their own order, and the three digits at the door.
 *
 * This is `lib/services/guest_order_service.dart` and `lib/utils/guest_order.dart`
 * on the web: a buyer with no email has no inbox to be written to, so the only two
 * moves they own are made **on the order document itself** —
 *
 *  * **yes** → `status: 'confirmed'` + `guestConfirmedAt` (the same word the shop's
 *    own Accept writes, so nothing downstream learns a second vocabulary), and
 *  * **no** → `status: 'cancelled'`, `cancelledBy: 'guest'` (the flag the shop's
 *    card reads to say *Cancelled by the guest* rather than blaming itself).
 *
 * and the handover is a secret the shop cannot read: three digits minted into
 * `users/{uid}/handovers/{orderId}` (`firestore.rules` makes that buyer-only), with
 * the buyer's own tick written back as `handoverVerifiedAt` + `receivedAt`.
 *
 * Every write here is exactly the set of keys `firestore.rules` allows and no more —
 * a price, a name or a line can never move through this file.
 */
import { useEffect, useState } from 'react'
import { doc, getDoc, setDoc, serverTimestamp } from 'firebase/firestore'
import { auth, db } from './firebase'
import { green } from './productCardUtils'

/** The phone's five hours (`kGuestConfirmWindow`) — the window a guest has to say yes. */
const GUEST_CONFIRM_WINDOW_MS = 5 * 60 * 60 * 1000

/** The status words that mean "the shop has not been answered yet". */
const PENDING_WORDS = ['pending', 'placed', 'new']

/** The words an order can be cancelled from, by either side (`kCancelableWords`). */
const CANCELABLE_WORDS = ['pending', 'placed', 'new', 'accepted', 'confirmed', 'awaiting_payment', 'dispatched']

const CANCEL_REASONS = ['Changed my mind', 'Ordered by mistake', 'Delivery is too slow', 'Found it elsewhere']

/** Firestore Timestamp / Date / number → ms, so a clock never guesses. */
function toMs(value: unknown): number {
  if (value && typeof value === 'object' && typeof (value as { toMillis?: () => number }).toMillis === 'function') {
    return (value as { toMillis: () => number }).toMillis()
  }
  if (value instanceof Date) return value.getTime()
  if (typeof value === 'number') return value
  return 0
}

/** "4h 20m left" / "12 min left" / "Due now" — rounded down, like the phone. */
function guestWindowWords(leftMs: number | null): string {
  if (leftMs === null) return ''
  if (leftMs <= 0) return 'Due now'
  const minutes = Math.floor(leftMs / 60000)
  if (minutes < 1) return 'Under a minute left'
  if (minutes < 60) return `${minutes} min left`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0 ? `${hours}h left` : `${hours}h ${rest}m left`
}

/** `007` is a code somebody can read out loud; `7` is not. */
function handoverCodeText(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null
  const digits = String(raw).replace(/\D/g, '')
  if (!digits) return null
  const last = digits.length <= 3 ? digits : digits.slice(-3)
  return last.padStart(3, '0')
}

/** Three digits from the browser's own CSPRNG — never `Math.random` when one exists. */
function mintHandoverCode(): string {
  const buffer = new Uint32Array(1)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(buffer)
    return String(buffer[0] % 1000).padStart(3, '0')
  }
  return String(Math.floor(Math.random() * 1000)).padStart(3, '0')
}

/** What a refusal turns into — a complete sentence a person can act on. */
function noteFor(error: unknown): string {
  const code = String((error as { code?: string })?.code || '')
  if (code.includes('permission-denied')) {
    return 'This browser is not allowed to change this order yet. The latest rules have to be published before a guest can confirm or cancel.'
  }
  if (code.includes('unavailable') || code.includes('network')) {
    return 'No connection. The order did not change — try again.'
  }
  return 'That did not go through. Try again.'
}

export interface GuestOrderSubject {
  /** The order **document** id — the path segment, not the `RT-…` reference. */
  id: string
  sellerId: string
  status?: string
  /** When it was published, in ms, if the document carries a date. */
  placedMs?: number
  /** The raw field, for a row that only has the document's own date. */
  createdAt?: unknown
  buyerGuest?: boolean
  guestConfirmedAt?: unknown
  cancelledBy?: string
  handoverVerifiedAt?: unknown
  receivedAt?: unknown
}

type Props = {
  order: GuestOrderSubject
  /** Told after a successful move, so the row can say so without another read. */
  onChanged?: (what: 'confirmed' | 'cancelled' | 'verified') => void
}

/**
 * The guest's own control strip: "Yes, bring it" / "No, do not", the countdown,
 * the three digits while the order is on its way, and the tick that closes it.
 *
 * A member's order carries none of this: `buyerGuest` is what the shop reads to
 * know it cannot DM the buyer, and it is what this file keys on.
 */
export default function GuestOrderActions({ order, onChanged }: Props) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState<'' | 'confirmed' | 'cancelled' | 'verified'>('')
  const [asking, setAsking] = useState(false)
  const [reason, setReason] = useState('')
  const [code, setCode] = useState('')
  /**
   * The countdown's clock. It starts at 0 and the first tick lands immediately (a timeout of zero)
   * so the very first paint is right even for an order placed hours ago — `left` falls back to the
   * order's own placed time until that tick arrives.
   */
  const [now, setNow] = useState(0)

  const word = String(order.status || '').trim().toLowerCase()
  const confirmed = Boolean(order.guestConfirmedAt) || done === 'confirmed'
  const cancelled = word === 'cancelled' || done === 'cancelled'
  const delivered = word === 'fulfilled'
  const verified = Boolean(order.handoverVerifiedAt) || Boolean(order.receivedAt) || done === 'verified'
  const dispatchOpen = word === 'dispatched' && !verified && !delivered

  const needsConfirm = !confirmed && !cancelled && !delivered && PENDING_WORDS.includes(word)
  const canCancel = !cancelled && !delivered && CANCELABLE_WORDS.includes(word)

  // Every half-minute is enough for "4h 20m left", and the timer stops once it is due.
  useEffect(() => {
    if (!needsConfirm) return
    const tick = () => setNow(Date.now())
    // Not in the effect body: the rules are right that a synchronous setState here cascades.
    const first = window.setTimeout(tick, 0)
    const timer = window.setInterval(tick, 30000)
    return () => {
      window.clearTimeout(first)
      window.clearInterval(timer)
    }
  }, [needsConfirm])

  // The digits are minted on first ask, and only while the handover is owed.
  useEffect(() => {
    if (!dispatchOpen) return
    const uid = auth.currentUser?.uid
    if (!uid || !order.id || !order.sellerId) return
    let cancelledHere = false
    void (async () => {
      try {
        const ref = doc(db, 'users', uid, 'handovers', order.id)
        const found = await getDoc(ref)
        const stored = handoverCodeText(found.data()?.code)
        if (cancelledHere) return
        if (stored) {
          setCode(stored)
          return
        }
        const fresh = mintHandoverCode()
        await setDoc(ref, {
          code: fresh,
          orderId: order.id,
          sellerId: order.sellerId,
          mintedAt: Date.now(),
        }, { merge: true })
        if (!cancelledHere) setCode(fresh)
      } catch (err) {
        // A code the shop was never told is worse than no code: say nothing.
        console.warn('Could not open the handover code:', err)
      }
    })()
    return () => { cancelledHere = true }
  }, [dispatchOpen, order.id, order.sellerId])

  const orderRef = () => doc(db, 'sellers', order.sellerId, 'orders', order.id)

  const confirm = async () => {
    setBusy(true)
    setError('')
    try {
      await setDoc(orderRef(), { status: 'confirmed', guestConfirmedAt: Date.now() }, { merge: true })
      setDone('confirmed')
      onChanged?.('confirmed')
    } catch (err) {
      console.error('Guest confirm failed:', err)
      setError(noteFor(err))
    } finally {
      setBusy(false)
    }
  }

  const cancel = async () => {
    setBusy(true)
    setError('')
    const because = reason.trim().slice(0, 140)
    try {
      await setDoc(orderRef(), {
        status: 'cancelled',
        cancelledBy: 'guest',
        cancelledAt: serverTimestamp(),
        guestCancelledAt: Date.now(),
        ...(because ? { cancelReason: because } : {}),
      }, { merge: true })
      setDone('cancelled')
      setAsking(false)
      onChanged?.('cancelled')
    } catch (err) {
      console.error('Guest cancel failed:', err)
      setError(noteFor(err))
    } finally {
      setBusy(false)
    }
  }

  const prove = async () => {
    setBusy(true)
    setError('')
    const at = Date.now()
    try {
      await setDoc(orderRef(), { handoverVerifiedAt: at, receivedAt: at, receivedBy: 'buyer' }, { merge: true })
      setDone('verified')
      onChanged?.('verified')
    } catch (err) {
      console.error('Handover proof failed:', err)
      setError(noteFor(err))
    } finally {
      setBusy(false)
    }
  }

  if (!order.buyerGuest && !order.guestConfirmedAt) return null
  // Nothing left to offer and nothing just done: a member's settled order draws nothing at all.
  if (!needsConfirm && !canCancel && !dispatchOpen && done === '') return null

  const placed = order.placedMs && order.placedMs > 0 ? order.placedMs : toMs(order.createdAt)
  const dueAt = placed > 0 ? placed + GUEST_CONFIRM_WINDOW_MS : null
  const left = dueAt === null ? null : Math.max(0, dueAt - (now || placed))

  return (
    <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid #222' }}>
      {needsConfirm && (
        <>
          <p style={{ margin: '0 0 8px', color: '#ddd', fontSize: 13, fontWeight: 700 }}>
            Do you still want it?
            {left !== null && <span style={{ color: '#ffcc33', fontWeight: 800 }}> · {guestWindowWords(left)}</span>}
          </p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              onClick={() => void confirm()}
              disabled={busy}
              style={{ flex: '1 1 150px', padding: '11px', background: green, color: '#000', border: 'none', borderRadius: 10, fontWeight: 800, fontSize: 13, cursor: busy ? 'wait' : 'pointer' }}
            >
              {busy ? 'Sending…' : '✓ Yes, bring it'}
            </button>
            <button
              onClick={() => setAsking(open => !open)}
              disabled={busy || !canCancel}
              style={{ flex: '1 1 150px', padding: '11px', background: '#241010', color: '#ff6b6b', border: '1px solid #4a1d1d', borderRadius: 10, fontWeight: 800, fontSize: 13, cursor: busy || !canCancel ? 'not-allowed' : 'pointer', opacity: canCancel ? 1 : 0.5 }}
            >
              No, do not
            </button>
          </div>
        </>
      )}

      {asking && !cancelled && (
        <div style={{ marginTop: 10 }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
            {CANCEL_REASONS.map(option => (
              <button
                key={option}
                onClick={() => setReason(reason === option ? '' : option)}
                style={{ padding: '6px 11px', borderRadius: 999, border: `1px solid ${reason === option ? '#ff6b6b' : '#333'}`, background: reason === option ? '#241010' : '#1a1a1a', color: reason === option ? '#ff6b6b' : '#bbb', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}
              >
                {option}
              </button>
            ))}
          </div>
          <input
            value={reason}
            onChange={event => setReason(event.target.value.slice(0, 140))}
            placeholder="Why? (optional, 140 characters)"
            style={{ width: '100%', boxSizing: 'border-box', padding: '10px 12px', borderRadius: 10, border: '1px solid #333', background: '#111', color: '#fff', fontSize: 13, marginBottom: 8 }}
          />
          <button
            onClick={() => void cancel()}
            disabled={busy}
            style={{ width: '100%', padding: '11px', background: '#ff4458', color: '#fff', border: 'none', borderRadius: 10, fontWeight: 800, fontSize: 13, cursor: busy ? 'wait' : 'pointer' }}
          >
            {busy ? 'Cancelling…' : 'Cancel this order'}
          </button>
        </div>
      )}

      {dispatchOpen && (
        <>
          <p style={{ margin: '0 0 6px', color: '#ddd', fontSize: 13, fontWeight: 700 }}>
            Say this at the door
          </p>
          <p style={{ margin: '0 0 4px', color: '#fff', fontSize: 34, fontWeight: 900, letterSpacing: 8, textAlign: 'center', background: '#111', border: '1px solid #2a2a2a', borderRadius: 12, padding: '10px 0' }}>
            {code || '• • •'}
          </p>
          <p style={{ margin: '0 0 8px', color: '#777', fontSize: 12, lineHeight: 1.5 }}>
            Only you can see this number. The shop asks for it — that is how a delivery is proved.
          </p>
          <button
            onClick={() => void prove()}
            disabled={busy}
            style={{ width: '100%', padding: '11px', background: green, color: '#000', border: 'none', borderRadius: 10, fontWeight: 800, fontSize: 13, cursor: busy ? 'wait' : 'pointer' }}
          >
            {busy ? 'Recording…' : '✓ That was my code — I have it'}
          </button>
        </>
      )}

      {(done === 'confirmed' || done === 'cancelled' || done === 'verified') && (
        <p style={{ margin: '8px 0 0', color: done === 'cancelled' ? '#ff6b6b' : green, fontSize: 12, fontWeight: 700 }}>
          {done === 'confirmed' ? 'Confirmed. The shop will bring it.' : done === 'cancelled' ? 'Cancelled. The shop has been told.' : 'Recorded. Thank you.'}
        </p>
      )}

      {error && <p role="alert" style={{ margin: '8px 0 0', color: '#ff6b6b', fontSize: 12, lineHeight: 1.5 }}>{error}</p>}
    </div>
  )
}


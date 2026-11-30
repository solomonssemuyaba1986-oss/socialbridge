import { useMemo, useRef, useState } from 'react'
import { auth } from './firebase'
import type { User } from 'firebase/auth'
import { useBuyerName } from './useBuyerName'
import { nameLabel } from './buyerName'
import { createCheckoutOrder } from './createBuyerOrder'
import { ensureGuest, guestOrderFields, GuestError } from './guest'
import PawapayCheckout, { type PaymentOutcome, type Stage } from './PawapayCheckout'
import { sendOtp, verifyOtp } from './otpClient'
import { formatFull, validatePhone } from './phone'
import { groupBagForCheckout, shopCheckoutWords, type BagCheckoutItem, type ShopCheckout } from './bagCheckout'
import { combineOrderLines, type OrderLine } from './orderLines'
import { detectSource } from './tracking'
import { trackEvent } from './analytics'
import { green } from './productCardUtils'

type Props = {
  /** The lines this checkout was opened for. Held lines are excluded unless `includeHeld`. */
  items: BagCheckoutItem[]
  /** Products that no longer exist or cannot be bought. */
  missingProducts?: Record<string, boolean>
  /** "Buy Now" on one held row is explicit, so that one line may be included. */
  includeHeld?: boolean
  title?: string
  onClose: () => void
  /** Remove the lines that were just paid for or sent on delivery. */
  onPaidLines: (productIds: string[]) => void
}

interface ShopPaid {
  sellerId: string
  name: string
  total: number
  outcome: PaymentOutcome
}

interface Draft {
  sellerId: string
  shopName: string
  orderDocId: string
  orderRef: string
  lines: OrderLine[]
  total: number
  itemCount: number
}

function linesForCheckout(group: ShopCheckout): OrderLine[] {
  return group.lines.map(line => ({
    ...(line.productId ? { productId: line.productId } : {}),
    productName: line.productName,
    productPrice: line.productPrice,
    quantity: line.quantity,
    ...(line.imageUrl ? { productImage: line.imageUrl } : {}),
    ...(line.color ? { color: line.color } : {}),
    ...(line.size ? { size: line.size } : {}),
  }))
}

/**
 * The bag's checkout — one payment per shop, because one pawaPay deposit belongs to one seller.
 *
 * A draft order is written for the current shop only when the buyer actually starts paying. The
 * seller hears nothing until the money lands (or the buyer chooses pay-on-delivery), and the lines
 * that were paid leave the bag only after the server has published that order. Held lines stay.
 */
export default function BagCheckoutSheet({
  items,
  missingProducts,
  includeHeld,
  title = 'Send order',
  onClose,
  onPaidLines,
}: Props) {
  const myName = useBuyerName()
  const [buyerName, setBuyerName] = useState('')
  const [deliveryArea, setDeliveryArea] = useState('')
  const [buyerNote, setBuyerNote] = useState('')
  const [step, setStep] = useState<'details' | 'phone' | 'pay' | 'between' | 'done'>('details')
  /**
   * The phone gate. It opens **after** the buyer has filled the details and tapped *Send order* —
   * investment before commitment — and it is the only thing a guest is ever asked for. A signed-in
   * buyer never sees it: their number is already proved (`trust/{uid}`) or it is not needed to
   * reach them.
   */
  const [sessionUser, setSessionUser] = useState<User | null>(null)
  const [phone, setPhone] = useState('')
  const [sentTo, setSentTo] = useState('')
  const [code, setCode] = useState('')
  const [gateStage, setGateStage] = useState<'phone' | 'code'>('phone')
  const [gateError, setGateError] = useState('')
  const [gateBusy, setGateBusy] = useState(false)
  /** The number the **server** proved — what the order carries, never the digits typed. */
  const [verifiedPhone, setVerifiedPhone] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [payStage, setPayStage] = useState<Stage | null>(null)
  const [paid, setPaid] = useState<ShopPaid[]>([])
  const [lastPaid, setLastPaid] = useState<ShopPaid | null>(null)
  const [error, setError] = useState('')
  const [starting, setStarting] = useState(false)
  const completedRef = useRef('')

  const summary = useMemo(
    () => groupBagForCheckout(items, { unavailable: missingProducts, includeHeld }),
    [items, missingProducts, includeHeld],
  )
  // The number of shops this checkout opened with, not the number left after paid lines leave.
  const [shopTotal] = useState(summary.shopCount)
  const remaining = summary.groups.filter(group => !paid.some(entry => entry.sellerId === group.sellerId))
  const current = remaining[0] || null
  const shopNumber = Math.min(shopTotal, paid.length + 1)
  const shownName = buyerName.trim() || myName.name

  const requestClose = () => {
    if (payStage === 'waiting') return
    onClose()
  }

  /**
   * **Send order** — the details are checked, and then the order goes.
   *
   * The order of the two steps is the feature: the buyer fills in their name and area and taps once,
   * and *then* a guest is asked for their phone. Nothing is asked for before there is an order to
   * attach it to, and nothing is written until the number is proved — a guest who abandons the code
   * leaves no draft behind. A signed-in buyer skips the gate entirely.
   */
  const startPayment = async () => {
    setError('')
    setGateError('')
    // Nobody is asked to make an account: paying mints a guest (`ensureGuest` never mints over a
    // session), and the order carries the flag that tells the seller to answer on the order itself.
    let user = auth.currentUser
    if (!user) {
      try {
        user = await ensureGuest()
      } catch (err) {
        setError(err instanceof GuestError ? err.message : 'Could not open a session. Try again.')
        return
      }
    }
    if (!shownName.trim()) {
      setError('Add your name so the seller knows who is buying.')
      return
    }
    if (!deliveryArea.trim()) {
      setError('Add a delivery area so the seller knows where to send it.')
      return
    }
    if (!current) {
      setError('There is nothing ready to pay in this bag.')
      return
    }
    if (!verifiedPhone && user.isAnonymous && !user.phoneNumber) {
      // A guest with no proved number: the order waits here, and the gate opens.
      setSessionUser(user)
      setGateStage('phone')
      setCode('')
      setStep('phone')
      return
    }
    await beginPayment(user, verifiedPhone || user.phoneNumber || '')
  }

  /** The draft, and the payment choice — what happens once the details (and a guest's phone) are in. */
  const beginPayment = async (user: User, buyerPhone: string) => {
    if (!current) {
      setError('There is nothing ready to pay in this bag.')
      return
    }
    void myName.rememberIfNew(shownName, 'checkout')
    setStarting(true)
    setError('')
    try {
      const lines = linesForCheckout(current)
      if (lines.length === 0) {
        setError('There is nothing ready to pay in this bag.')
        return
      }
      const combined = combineOrderLines(lines)
      const { orderRef, orderId } = await createCheckoutOrder(current.sellerId, {
        buyerName: shownName.trim(),
        buyerUid: user.uid,
        // Only ever written when it is true: a member's order stays what it always was.
        ...guestOrderFields(user),
        // The number the server proved. `verified` is the promise the seller reads: this buyer can
        // be reached at it.
        ...(buyerPhone ? { buyerPhone, verified: true } : {}),
        productName: combined.productName,
        productPrice: combined.productPrice,
        quantity: combined.quantity,
        ...(combined.productId ? { productId: combined.productId } : {}),
        ...(combined.productImage ? { productImage: combined.productImage } : {}),
        deliveryArea: deliveryArea.trim(),
        items: lines,
        ...(buyerNote.trim() ? { buyerNote: buyerNote.trim() } : {}),
        sourcePlatform: detectSource(),
        createdAt: new Date(),
      })
      setDraft({
        sellerId: current.sellerId,
        shopName: current.businessName,
        orderDocId: orderRef.id,
        orderRef: orderId,
        lines,
        total: current.total,
        itemCount: current.itemCount,
      })
      setPayStage('choice')
      setStep('pay')
    } catch (err) {
      console.error('Could not start the bag payment:', err)
      setError('That did not go through. Check your connection and try again.')
    } finally {
      setStarting(false)
    }
  }

  /** "Text me a code" — the only request a guest ever makes before their order exists. */
  const sendCode = async () => {
    setGateError('')
    const check = validatePhone('+256', phone, 'Uganda')
    if (!check.ok) {
      setGateError(check.message || 'Enter your phone number.')
      return
    }
    const e164 = formatFull('+256', check.digits)
    setGateBusy(true)
    try {
      const res = await sendOtp(e164)
      if (!res.ok) {
        setGateError(res.error)
        return
      }
      setSentTo(e164)
      setCode('')
      setGateStage('code')
    } finally {
      setGateBusy(false)
    }
  }

  /**
   * "Confirm & send" — the code is checked by *our* server (`api/otp/verify`, which also writes
   * `trust/{uid}`), and only then is the order written. The number the order carries is the one the
   * server proved, never the digits typed: a typo cannot become the number a seller calls.
   */
  const confirmCode = async () => {
    const user = sessionUser || auth.currentUser
    if (!user) {
      setGateError('Open the order again — this session has expired.')
      return
    }
    const typed = code.replace(/\D/g, '')
    if (typed.length < 4) {
      setGateError('Type the code from the text message.')
      return
    }
    setGateBusy(true)
    setGateError('')
    try {
      const idToken = await user.getIdToken().catch(() => '')
      const res = await verifyOtp(sentTo, typed, idToken ? { idToken } : {})
      if (!res.ok) {
        setGateError(res.error)
        return
      }
      const proved = res.phone || sentTo
      setVerifiedPhone(proved)
      await beginPayment(user, proved)
    } catch (err) {
      console.error('Could not verify the phone:', err)
      setGateError('That did not go through. Check your connection and try again.')
    } finally {
      setGateBusy(false)
    }
  }

  const handleComplete = (outcome: PaymentOutcome) => {
    if (!draft || completedRef.current === draft.orderDocId) return
    completedRef.current = draft.orderDocId
    const done: ShopPaid = {
      sellerId: draft.sellerId,
      name: draft.shopName,
      total: draft.total,
      outcome,
    }
    trackEvent('order_placed', {
      productId: draft.lines[0]?.productId,
      sellerId: draft.sellerId,
      price: String(draft.total),
      quantity: String(draft.itemCount),
      bagSize: items.length,
      channel: detectSource(),
      surface: 'bag',
    })
    onPaidLines(draft.lines.map(line => line.productId).filter((id): id is string => Boolean(id)))
    setPaid(prev => [...prev, done])
    setLastPaid(done)
    setDraft(null)
    setPayStage(null)
    setStep('between')
  }

  return (
    <div
      className="rt-modal-overlay"
      onClick={requestClose}
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.88)', zIndex: 1100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20, overflowY: 'auto' }}
    >
      <div
        onClick={event => event.stopPropagation()}
        style={{ background: '#1a1a1a', borderRadius: 16, padding: 24, width: '100%', maxWidth: 430, border: '1px solid #2a2a2a', textAlign: 'left', maxHeight: '92vh', overflowY: 'auto' }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, marginBottom: 14 }}>
          <div>
            <h3 style={{ margin: 0, color: '#fff', fontSize: 18, fontWeight: 800 }}>{title}</h3>
            <p style={{ margin: '4px 0 0', color: '#777', fontSize: 12 }}>
              {shopTotal > 1 ? `${shopTotal} shops · one payment per shop` : 'One payment, one order'}
            </p>
          </div>
          <button type="button" onClick={requestClose} style={{ background: 'transparent', border: 'none', color: '#777', fontSize: 20, cursor: payStage === 'waiting' ? 'default' : 'pointer', padding: 0 }}>✕</button>
        </div>

        {step === 'details' && (
          <>
            <div style={{ background: '#111', border: '1px solid #2a2a2a', borderRadius: 12, padding: 12, marginBottom: 14 }}>
              {summary.groups.map((group, index) => (
                <div key={group.sellerId} style={{ padding: '8px 0', borderTop: index === 0 ? 'none' : '1px solid #222' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                    <span style={{ color: '#fff', fontSize: 13, fontWeight: 800 }}>🏪 {group.businessName}</span>
                    <span style={{ color: green, fontSize: 13, fontWeight: 800, whiteSpace: 'nowrap' }}>UGX {group.total.toLocaleString('en-US')}</span>
                  </div>
                  <p style={{ margin: '3px 0 0', color: '#777', fontSize: 12 }}>{shopCheckoutWords(group)}</p>
                  <p style={{ margin: '2px 0 0', color: '#555', fontSize: 11 }}>
                    {group.lines.map(line => `${line.quantity} × ${line.productName}`).join(' · ')}
                  </p>
                </div>
              ))}
              {summary.groups.length === 0 && (
                <p style={{ margin: 0, color: '#888', fontSize: 13 }}>
                  Nothing is ready to pay. Resume a held item, or add something to your bag.
                </p>
              )}
            </div>

            {(summary.heldCount > 0 || summary.unavailableCount > 0) && (
              <p style={{ margin: '0 0 12px', color: '#856404', background: '#241f0c', border: '1px solid #4a3d12', borderRadius: 10, padding: 9, fontSize: 12, lineHeight: 1.5 }}>
                {summary.heldCount > 0 ? `${summary.heldCount} held item${summary.heldCount === 1 ? '' : 's'} (UGX ${summary.heldTotal.toLocaleString('en-US')}) will stay in your bag. ` : ''}
                {summary.unavailableCount > 0 ? `${summary.unavailableCount} unavailable line${summary.unavailableCount === 1 ? '' : 's'} cannot be bought.` : ''}
              </p>
            )}

            <input placeholder="Your name" value={shownName} onChange={event => setBuyerName(event.target.value)} style={inputStyle} />
            <p style={{ margin: '0 0 12px', color: '#777', fontSize: 12 }}>
              Sellers see you as <strong style={{ color: green }}>{nameLabel(shownName)}</strong>
            </p>
            {!auth.currentUser && (
              <p style={{ margin: '0 0 12px', color: '#777', fontSize: 12, lineHeight: 1.6 }}>
                No account needed. After you send, we ask for your phone once — so the seller can reach
                you — then a five-character code tracks, confirms and rates this order.
              </p>
            )}
            <input placeholder="Delivery area e.g. Nakawa, Kampala" value={deliveryArea} onChange={event => setDeliveryArea(event.target.value)} style={inputStyle} />
            <textarea placeholder="Anything the seller should know? (optional)" value={buyerNote} onChange={event => setBuyerNote(event.target.value)} style={{ ...inputStyle, minHeight: 72, resize: 'vertical' }} />

            {error && <p role="alert" style={alertStyle}>{error}</p>}

            <button
              type="button"
              onClick={startPayment}
              disabled={starting || summary.groups.length === 0}
              style={{ ...primaryStyle, opacity: starting || summary.groups.length === 0 ? 0.6 : 1, cursor: starting || summary.groups.length === 0 ? 'not-allowed' : 'pointer' }}
            >
              {summary.groups.length === 0
                ? 'Nothing ready to pay'
                : shopTotal > 1
                  ? `Pay shop ${shopNumber} of ${shopTotal} · UGX ${(current?.total || summary.readyTotal).toLocaleString('en-US')}`
                  : `Send order · UGX ${summary.readyTotal.toLocaleString('en-US')}`}
            </button>
            <p style={{ margin: '8px 0 0', color: '#555', fontSize: 11, lineHeight: 1.5, textAlign: 'center' }}>
              Pay now, or send it and pay when it arrives.
            </p>
          </>
        )}


        {step === 'phone' && (
          <>
            <p style={{ margin: '0 0 4px', color: '#fff', fontWeight: 800, fontSize: 16 }}>
              One last thing — your phone
            </p>
            <p style={{ margin: '0 0 12px', color: '#888', fontSize: 12, lineHeight: 1.6 }}>
              {current ? `${current.businessName} has everything else: your name, where it goes and what you asked for. ` : ''}
              Add your phone so the seller can reach you when it is close. No account, no password.
            </p>

            {gateStage === 'phone' ? (
              <>
                <input
                  placeholder="Phone e.g. 0772 123 456"
                  value={phone}
                  onChange={event => { setPhone(event.target.value); setGateError('') }}
                  inputMode="tel"
                  style={inputStyle}
                />
                {gateError && <p role="alert" style={alertStyle}>{gateError}</p>}
                <button
                  type="button"
                  onClick={() => void sendCode()}
                  disabled={gateBusy}
                  style={{ ...primaryStyle, opacity: gateBusy ? 0.6 : 1, cursor: gateBusy ? 'default' : 'pointer' }}
                >
                  {gateBusy ? 'Sending…' : 'Text me a code'}
                </button>
              </>
            ) : (
              <>
                <p style={{ margin: '0 0 10px', color: '#ddd', fontSize: 12, lineHeight: 1.6 }}>
                  We texted a code to <strong style={{ color: green }}>{sentTo}</strong>. It lasts five minutes.
                </p>
                <input
                  placeholder="The code in the text"
                  value={code}
                  onChange={event => { setCode(event.target.value); setGateError('') }}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  style={{ ...inputStyle, letterSpacing: 6, fontSize: 20, textAlign: 'center' as const }}
                />
                {gateError && <p role="alert" style={alertStyle}>{gateError}</p>}
                <button
                  type="button"
                  onClick={() => void confirmCode()}
                  disabled={gateBusy}
                  style={{ ...primaryStyle, opacity: gateBusy ? 0.6 : 1, cursor: gateBusy ? 'default' : 'pointer' }}
                >
                  {gateBusy ? 'Checking…' : 'Confirm & send my order'}
                </button>
                <button
                  type="button"
                  onClick={() => { setGateStage('phone'); setGateError('') }}
                  style={secondaryStyle}
                >
                  Change the number
                </button>
              </>
            )}
            <p style={{ margin: '8px 0 0', color: '#555', fontSize: 11, lineHeight: 1.5, textAlign: 'center' }}>
              Your order is not sent until the code is confirmed. Already have an account?{' '}
              <a href="/signin" style={{ color: green }}>Sign in</a>
            </p>
          </>
        )}

        {step === 'pay' && draft && (
          <>
            <p style={{ margin: '0 0 10px', color: '#888', fontSize: 12 }}>
              Shop {shopNumber} of {shopTotal} · {draft.shopName} · {draft.orderRef}
            </p>
            <PawapayCheckout
              sellerId={draft.sellerId}
              sellerName={draft.shopName}
              items={draft.lines}
              orderDocId={draft.orderDocId}
              orderRef={draft.orderRef}
              onStageChange={setPayStage}
              onComplete={handleComplete}
            />
            <button
              type="button"
              onClick={requestClose}
              style={{ ...secondaryStyle, cursor: payStage === 'waiting' ? 'default' : 'pointer' }}
            >
              {payStage === 'waiting' ? 'Waiting for your phone — keep this open' : 'Close'}
            </button>
          </>
        )}

        {step === 'between' && (
          <>
            {lastPaid && (
              <div style={{ background: '#12210d', border: '1px solid #2f4a1a', borderRadius: 12, padding: 14, marginBottom: 14 }}>
                <p style={{ margin: 0, color: green, fontWeight: 800, fontSize: 16 }}>
                  {lastPaid.outcome === 'paid' ? 'Paid ✓' : 'Your order is sent ✓'}
                </p>
                <p style={{ margin: '4px 0 0', color: '#ddd', fontSize: 13, fontWeight: 700 }}>
                  {lastPaid.name} · UGX {lastPaid.total.toLocaleString('en-US')}
                </p>
                <p style={{ margin: '6px 0 0', color: '#9ab', fontSize: 12, lineHeight: 1.6 }}>
                  {lastPaid.outcome === 'paid'
                    ? 'The seller has been told. You will find the order — and the chat — in your Inbox.'
                    : 'The seller has been told and will call before it arrives. You pay at the door, and My orders says “Order coming” until you have it.'}
                </p>
              </div>
            )}
            {current ? (
              <>
                <p style={{ margin: '0 0 4px', color: '#fff', fontWeight: 800, fontSize: 16 }}>Next: {current.businessName}</p>
                <p style={{ margin: '0 0 12px', color: '#888', fontSize: 13 }}>{shopCheckoutWords(current)}</p>
                {error && <p role="alert" style={alertStyle}>{error}</p>}
                <button type="button" onClick={startPayment} disabled={starting} style={{ ...primaryStyle, opacity: starting ? 0.6 : 1 }}>
                  {starting ? 'Opening…' : `Pay shop ${shopNumber} of ${shopTotal} · UGX ${current.total.toLocaleString('en-US')}`}
                </button>
                <button type="button" onClick={requestClose} style={secondaryStyle}>Later — keep the rest in my bag</button>
              </>
            ) : (
              <>
                <p style={{ margin: '0 0 14px', color: '#ddd', fontSize: 13 }}>Every shop in this checkout has been sent. The receipts are in your Inbox.</p>
                <button type="button" onClick={requestClose} style={primaryStyle}>Done</button>
              </>
            )}
          </>
        )}

        {step === 'done' && (
          <>
            <p style={{ margin: '0 0 12px', color: green, fontWeight: 800, fontSize: 16 }}>All done ✓</p>
            {paid.map(entry => (
              <p key={entry.sellerId} style={{ margin: '0 0 6px', color: '#ddd', fontSize: 13 }}>
                {entry.name} · UGX {entry.total.toLocaleString('en-US')}
              </p>
            ))}
            <button type="button" onClick={requestClose} style={primaryStyle}>Done</button>
          </>
        )}
      </div>
    </div>
  )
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
  marginBottom: 10,
}

const primaryStyle = {
  width: '100%',
  padding: 14,
  borderRadius: 10,
  border: 'none',
  background: green,
  color: '#000',
  fontWeight: 800,
  fontSize: 15,
  cursor: 'pointer',
  marginTop: 4,
}

const secondaryStyle = {
  width: '100%',
  padding: 12,
  borderRadius: 10,
  border: '1px solid #333',
  background: 'transparent',
  color: '#888',
  fontWeight: 700,
  fontSize: 13,
  cursor: 'pointer',
  marginTop: 10,
}

const alertStyle = {
  margin: '4px 0 10px',
  padding: '9px 11px',
  borderRadius: 10,
  background: '#2a0d0d',
  border: '1px solid #f55',
  color: '#ffb3b3',
  fontSize: 12,
  lineHeight: 1.5,
}


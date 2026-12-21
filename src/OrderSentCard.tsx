/**
 * "Order sent" — the acknowledgement a buyer sees the moment their order is the shop's.
 *
 * It is only ever shown after the publish landed, so nothing here can take the order back. One
 * optional thing is asked for and nothing else: a phone number, so the shop can ring about the
 * delivery. No code, no account — a guest may close this card without typing anything and the order
 * stays sent. The number is written onto the order itself through the buyer's own clause in
 * `firestore.rules` (`buyerPhone`, `contactAddedAt`), and `verified` stays absent, because nothing
 * here proved it. The one place a number *is* proved (`GuestLoginPrompt`) says so itself.
 *
 * `OrderContactAsk` is that one box on its own, for the bag checkout, which draws its own receipt.
 */
import { useState } from 'react'
import { formatFull, validatePhone } from './phone'
import { usePaymentPhone } from './usePaymentPhone'
import { attachOrderContact } from './guestAdoption'

const green = '#adff2f'

type Stage = 'ask' | 'saved' | 'skipped'

type AskProps = {
  sellerId: string
  orderDocId: string
  /** The shop's name, for the sentence. */
  sellerName?: string
  /** Called once the buyer has added a number or said no thanks. */
  onSettled?: () => void
}

/**
 * "Your number — so the shop can reach you about this delivery." Optional, no code, no account.
 * A failure here costs a contact on a card, never the order.
 */
export function OrderContactAsk({ sellerId, orderDocId, sellerName, onSettled }: AskProps) {
  const { phone: knownPhone } = usePaymentPhone()
  const [typed, setTyped] = useState('')
  const phone = typed || knownPhone || ''
  const [stage, setStage] = useState<Stage>('ask')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [savedTo, setSavedTo] = useState('')
  const seller = sellerName || 'the seller'

  const settle = (next: Stage) => {
    setStage(next)
    onSettled?.()
  }

  const save = async () => {
    if (busy) return
    setError('')
    const check = validatePhone('+256', phone, 'Uganda')
    if (!check.ok) {
      setError(check.message || 'Enter your phone number.')
      return
    }
    const e164 = formatFull('+256', check.digits)
    setBusy(true)
    try {
      const ok = await attachOrderContact(sellerId, orderDocId, { phone: e164 })
      if (!ok) {
        setError('We could not add the number just now. Your order is still sent.')
        return
      }
      setSavedTo(e164)
      settle('saved')
    } finally {
      setBusy(false)
    }
  }

  if (stage === 'saved') {
    return (
      <p role="status" style={{ margin: '12px 0 0', padding: '9px 11px', borderRadius: 10, background: '#161f10', border: '1px solid #2f4a1a', color: '#cfe3b8', fontSize: 12.5, lineHeight: 1.5, textAlign: 'left' }}>
        ✓ {savedTo} is on the order — {seller} can ring you about this delivery.
      </p>
    )
  }
  if (stage === 'skipped') return null

  return (
    <div style={{ background: '#12210d', border: '1px solid #2f4a1a', borderRadius: 12, padding: 14, marginTop: 12, textAlign: 'left' }}>
      <p style={{ margin: '0 0 8px', color: '#cfe3b8', fontSize: 12.5, lineHeight: 1.55 }}>
        Your number — so {seller} can reach you about this delivery. Optional.
      </p>
      <input
        placeholder="Phone e.g. 0772 123 456"
        value={phone}
        onChange={event => { setTyped(event.target.value); setError('') }}
        inputMode="tel"
        autoComplete="tel"
        style={{ width: '100%', boxSizing: 'border-box', padding: 12, borderRadius: 10, border: '1px solid #333', background: '#111', color: '#fff', fontSize: 14, marginBottom: 8 }}
      />
      {error && (
        <p role="alert" style={{ margin: '0 0 8px', padding: '9px 11px', borderRadius: 10, background: '#2a0d0d', border: '1px solid #f55', color: '#ffb3b3', fontSize: 12, lineHeight: 1.5 }}>
          {error}
        </p>
      )}
      <button
        type="button"
        onClick={() => void save()}
        disabled={busy}
        style={{ width: '100%', padding: 12, borderRadius: 10, border: 'none', background: green, color: '#000', fontWeight: 800, fontSize: 14, cursor: busy ? 'wait' : 'pointer', opacity: busy ? 0.6 : 1 }}>
        {busy ? 'Adding…' : 'Add my number'}
      </button>
      <button
        type="button"
        onClick={() => settle('skipped')}
        disabled={busy}
        style={{ width: '100%', padding: '10px 0 0', background: 'transparent', border: 'none', color: '#666', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
        No thanks
      </button>
    </div>
  )
}


type Props = {
  /** The reference a human reads ("RT-AB12CD"). */
  orderRef: string
  /** Where the optional number lands. Without both, the number box is not offered at all. */
  sellerId?: string
  orderDocId?: string
  sellerName?: string
  /** Anything the caller wants said under the reference (e.g. "This order was already sent."). */
  note?: string
  onClose: () => void
  closeDisabled?: boolean
  closeLabel?: string
}

export default function OrderSentCard({
  orderRef,
  sellerId,
  orderDocId,
  sellerName,
  note,
  onClose,
  closeDisabled = false,
  closeLabel = 'Close',
}: Props) {
  const [settled, setSettled] = useState(false)

  return (
    <div>
      <div style={{ width: '56px', height: '56px', borderRadius: '50%', background: '#12210d', border: `2px solid ${green}`, display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 14px', fontSize: 24 }}>
        📦
      </div>
      <h3 style={{ color: '#fff', fontWeight: '800', fontSize: 18, margin: '0 0 4px', textAlign: 'left' }}>
        Order sent — the shop has it
      </h3>
      <p style={{ color: '#888', fontSize: 13, margin: '0 0 6px', textAlign: 'left', lineHeight: 1.5 }}>
        {sellerName || 'The seller'} has your order and will confirm it in your rachett chat. Pay cash when it arrives.
      </p>
      {orderRef && (
        <p style={{ color: green, fontWeight: 800, fontSize: 14, margin: '0 0 4px', textAlign: 'left', letterSpacing: 0.5 }}>{orderRef}</p>
      )}
      {note && <p style={{ color: '#ffb020', fontSize: 12, margin: '0 0 4px', textAlign: 'left' }}>{note}</p>}

      {sellerId && orderDocId && (
        <OrderContactAsk
          sellerId={sellerId}
          orderDocId={orderDocId}
          sellerName={sellerName}
          onSettled={() => setSettled(true)}
        />
      )}

      {settled && (
        <p style={{ margin: '12px 0 0', color: '#bbb', fontSize: 13, lineHeight: 1.5, textAlign: 'left' }}>
          Your order is sent.
        </p>
      )}

      <button
        type="button"
        onClick={onClose}
        disabled={closeDisabled}
        style={{ width: '100%', marginTop: 14, padding: 12, background: 'transparent', color: '#888', border: '1px solid #333', borderRadius: 10, cursor: closeDisabled ? 'default' : 'pointer', fontSize: 14, fontWeight: 700 }}>
        {closeLabel}
      </button>
    </div>
  )
}

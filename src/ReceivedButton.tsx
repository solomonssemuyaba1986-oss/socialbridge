/**
 * The **I got it** button — one tap, on the buyer's own order, wherever the order is shown.
 *
 * It is the same write on My Orders and on the order's own page (`receivedMark.ts`): `receivedAt`
 * and `receivedBy: 'buyer'`, once. The words are the buyer's, not the shop's — "Order coming" is
 * answered by "I got it", and the tap is what gives the optional rating something to stand on.
 */
import { useState } from 'react'
import { canMarkReceived, markOrderReceived } from './receivedMark'
import { green } from './productCardUtils'

type Props = {
  sellerId: string
  orderId: string
  order: { status?: string; checkoutState?: string; receivedAt?: unknown }
  /** Told after the server accepted the tick — the row can offer the rating next. */
  onMarked?: (receivedAt: number) => void
  /** Tuck it in under a border, as the rows do. */
  flush?: boolean
}

export default function ReceivedButton({ sellerId, orderId, order, onMarked, flush = true }: Props) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  if (!canMarkReceived(order)) return null

  const tap = async () => {
    setBusy(true)
    setError('')
    const at = Date.now()
    const ok = await markOrderReceived({ sellerId, orderId, receivedAt: at })
    setBusy(false)
    if (!ok) {
      setError('That did not go through. Check your connection and try again.')
      return
    }
    onMarked?.(at)
  }

  return (
    <div style={flush ? { borderTop: '1px solid #222', marginTop: 10, paddingTop: 10 } : undefined}>
      <button
        type="button"
        onClick={() => void tap()}
        disabled={busy}
        style={{
          width: '100%',
          padding: '11px',
          background: '#16240c',
          color: green,
          border: `1px solid ${green}`,
          borderRadius: 10,
          fontWeight: 800,
          fontSize: 13,
          cursor: busy ? 'wait' : 'pointer',
          opacity: busy ? 0.7 : 1,
        }}
      >
        {busy ? 'Saving…' : '📦 I got it'}
      </button>
      <p style={{ margin: '6px 0 0', color: '#777', fontSize: 11, lineHeight: 1.5 }}>
        Say so once it is in your hands — it closes the order for you, and it lets you rate the seller.
      </p>
      {error && <p role="alert" style={{ margin: '6px 0 0', color: '#ff6b6b', fontSize: 12 }}>{error}</p>}
    </div>
  )
}

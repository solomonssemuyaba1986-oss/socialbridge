/**
 * **"I got it"** — the buyer's own word that the thing arrived.
 *
 * The rule already exists and is deliberately narrow (`firestore.rules`, the `receivedAt` branch):
 * the buyer writes `receivedAt` + `receivedBy: 'buyer'` on their own published order, **once**, and
 * nothing else — never `status`. That keeps the shop's completion rate and the 48-hour return window
 * the seller's own business, while giving a rating something true to stand on: `sellers/{id}/ratings`
 * accepts `receivedAt > 0` as proof of purchase, so a COD buyer can rate the seller without the shop
 * ever having marked anything.
 *
 * Pure predicates here; the one write is at the bottom.
 */
import { doc, setDoc } from 'firebase/firestore'
import { db } from './firebase'

/** The order as this file needs to see it. */
export interface ReceivedSubject {
  status?: string
  checkoutState?: string
  receivedAt?: unknown
  cancelledBy?: string
  buyerGuest?: boolean
}

/** The words that mean somebody called it off — no "I got it" on an order that never came. */
const CALLED_OFF_WORDS = new Set(['cancelled', 'canceled', 'cancelled_by_buyer', 'cancelled_by_seller', 'declined', 'rejected', 'out_of_stock'])

/**
 * May the buyer say **I got it** on this order?
 *
 * Yes on a real (published, not called off) order that has not been answered yet. No on a draft
 * (`checkoutState: 'paying'`) — there is nothing to receive — and no twice: the field is
 * write-once, so a second tap would be refused by the rules rather than by us.
 */
export function canMarkReceived(order: ReceivedSubject | null | undefined): boolean {
  if (!order) return false
  if (order.checkoutState === 'paying') return false
  if (order.receivedAt) return false
  const word = String(order.status || '').trim().toLowerCase()
  if (CALLED_OFF_WORDS.has(word)) return false
  return true
}

/** Has the buyer already said so? Read by the row and by the detail page alike. */
export function didReceive(order: ReceivedSubject | null | undefined): boolean {
  return Boolean(order?.receivedAt)
}

/**
 * Write the tick. Returns `true` only when the server accepted it — a refusal is shown to the
 * buyer as "that did not go through", never swallowed, because they just told us something
 * happened and are owed an answer.
 */
export async function markOrderReceived(opts: {
  sellerId: string
  orderId: string
  /** The buyer's clock; defaults to now. */
  receivedAt?: number
}): Promise<boolean> {
  const at = opts.receivedAt && opts.receivedAt > 0 ? opts.receivedAt : Date.now()
  try {
    await setDoc(
      doc(db, 'sellers', opts.sellerId, 'orders', opts.orderId),
      { receivedAt: at, receivedBy: 'buyer' },
      { merge: true },
    )
    return true
  } catch (err) {
    console.warn('Could not record that the buyer received the order:', err)
    return false
  }
}

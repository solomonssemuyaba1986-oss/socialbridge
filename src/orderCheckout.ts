/**
 * The one action a buyer takes when there is no online rail to pay on: send the order and pay the
 * seller on delivery.
 *
 * This used to be a Cloud Function (`publishCashOrder` in `functions/index.js`) reached with
 * `httpsCallable`. rachett runs on the Firebase Spark plan, so no function is deployed and every
 * "Send order" died on the callable. The same transition now happens **in the browser**, pinned by
 * the pay-on-delivery clause in `firestore.rules` (`sellers/{id}/orders/{orderId}`):
 *
 *  - only the buyer of the draft may write it (`buyerUid == request.auth.uid`);
 *  - only while it is still a hidden draft (`checkoutState: 'paying'`, no `publishedAt`) — so the
 *    publish is claimed exactly once and can never be reversed;
 *  - only the publish fields, with these values, and nothing else: the status, the price, the lines
 *    and who owns the order cannot move, so this is the publish boundary and not a general edit;
 *  - a draft whose payment is already in flight or done (`paymentStatus` of `initiated` or
 *    `completed`) is refused on the client side, exactly as the callable refused it.
 *
 * What the callable did after the transition is done here too, in the same breath (best-effort —
 * the order is already the shop's by then): the order bubble in the buyer↔seller thread
 * (`createOrderConversation`; the conversation rules already let a participant write in their own
 * thread as themselves) and the product's `orderCount` +1 (the `products` rule allows any
 * signed-in non-seller to move it up by exactly one).
 */
import { doc, getDoc, serverTimestamp, updateDoc } from 'firebase/firestore'
import { db } from './firebase'
import { createOrderConversation, incrementProductOrderCount } from './createBuyerOrder'
import { orderLinesOf, orderQuantityNumber, type OrderLineSource } from './orderLines'

export interface CashOrderResult {
  /** The reference a human reads ("RT-AB12CD") — the order document holds it as `orderId`. */
  orderId: string
  orderStatus: string
  /** True only for the call that actually moved the draft; a retry answers false. */
  published: boolean
}

type StoredOrder = OrderLineSource & {
  orderId?: string
  buyerUid?: string
  buyerName?: string
  status?: string
  checkoutState?: string
  publishedAt?: unknown
  paymentStatus?: string
}

/**
 * Publish the draft as a pay-on-delivery order. Safe to call twice: the rules claim the publish
 * once (`checkoutState == 'paying'`), and the second answer is the same order.
 */
export async function publishCashOrder(sellerId: string, orderDocId: string): Promise<CashOrderResult> {
  const ref = doc(db, 'sellers', sellerId, 'orders', orderDocId)
  const snap = await getDoc(ref)
  if (!snap.exists()) throw new Error('We could not find that order.')
  const order = snap.data() as StoredOrder
  const orderId = String(order.orderId || orderDocId)
  const state = String(order.checkoutState || '')
  const alreadySent: CashOrderResult = {
    orderId,
    orderStatus: String(order.status || 'pending'),
    published: false,
  }

  if (state === 'abandoned') throw new Error('This checkout expired. Start the order again.')
  if (state !== 'paying' || order.publishedAt) return alreadySent
  if (order.paymentStatus === 'completed' || order.status === 'paid') {
    throw new Error('This order is already paid.')
  }
  if (order.paymentStatus === 'initiated') {
    throw new Error('A payment for this order is still on your phone. Finish or wait for it, then try again.')
  }

  try {
    await updateDoc(ref, {
      checkoutState: 'published',
      publishedAt: serverTimestamp(),
      publishedBy: 'buyer',
      read: false,
      paymentMethod: 'cash',
      paymentStatus: 'pay_on_delivery',
      paymentUpdatedAt: serverTimestamp(),
    })
  } catch (err) {
    // A second tap racing the first: the other call already published it, which is the same answer.
    const again = await getDoc(ref).catch(() => null)
    const fresh = again?.exists() ? (again.data() as StoredOrder) : null
    if (fresh && fresh.checkoutState !== 'paying') return alreadySent
    throw err
  }

  await announce(sellerId, order, orderDocId, orderId)
  return { orderId, orderStatus: 'pending', published: true }
}

/**
 * What the shop is told, the moment the order is the shop's: the order bubble in the buyer↔seller
 * thread (so it lands in their Inbox and "Track it in your Inbox" works), and one "bought" mark on
 * each product in the order. Never throws — the order is already sent, and a bubble that failed is
 * not a reason to tell the buyer it was not.
 */
async function announce(sellerId: string, order: StoredOrder, orderDocId: string, orderId: string) {
  const lines = orderLinesOf(order)
  const first = lines[0]
  const quantity = orderQuantityNumber(order.quantity)

  if (order.buyerUid) {
    await createOrderConversation({
      sellerId,
      buyerId: String(order.buyerUid),
      sellerName: '',
      buyerName: String(order.buyerName || ''),
      orderId,
      orderDocId,
      productName: String(order.productName || first?.productName || 'Order'),
      productPrice: String(order.productPrice || first?.productPrice || ''),
      quantity: String(quantity),
      ...(order.productId || first?.productId ? { productId: String(order.productId || first?.productId) } : {}),
      // The chip is only meaningful when the order is one product; a bag order names no single one.
      ...(lines.length === 1 && first?.color ? { color: first.color } : {}),
      ...(lines.length === 1 && first?.size ? { size: first.size } : {}),
    })
  }

  const productIds = [...new Set(lines.map(line => line.productId).filter((id): id is string => Boolean(id)))]
  for (const productId of productIds) {
    try {
      const productSnap = await getDoc(doc(db, 'sellers', sellerId, 'products', productId))
      if (!productSnap.exists()) continue
      const current = Number(productSnap.data()?.orderCount)
      if (!Number.isFinite(current)) continue
      await incrementProductOrderCount(sellerId, productId, current)
    } catch (err) {
      console.warn('Order sent, but the product order count failed:', err)
    }
  }
}


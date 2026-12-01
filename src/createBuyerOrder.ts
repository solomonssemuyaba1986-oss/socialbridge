import { collection, doc, setDoc, updateDoc, getDoc, addDoc, serverTimestamp } from 'firebase/firestore'
import { db } from './firebase'
import { getConversationId } from './useConversation'
import { orderBubbleText, variantLabel } from './productSheetUtils'
import type { OrderLine } from './orderLines'
import { referralFields } from './referral'
import { declineMessageFor } from './declineReasons'
import { acceptedMessageFor } from './orderMessages'

export type CheckoutState = 'paying' | 'published' | 'abandoned'

export type BuyerOrderFields = {
  buyerName: string
  buyerUid: string
  /** True when this order was placed by a guest (an anonymous rgID), never for a member. */
  buyerGuest?: boolean
  /** Guest orders carry the phone they verified — that's how the seller reaches them. */
  buyerPhone?: string
  /** True when the buyer proved their phone with an OTP before ordering. */
  verified?: boolean
  productName: string
  productPrice: string
  quantity: string
  deliveryArea: string
  status: 'pending' | 'paid' | 'awaiting_payment'
  /** `true` while the order is a hidden draft; flipped to `false` by the server on publish. */
  read: boolean
  sourcePlatform: string
  createdAt: Date
  paymentMethod?: string
  transactionId?: string
  flwRef?: string
  paymentStatus?: string
  /** Which product the order is for — used to credit product salesCount on fulfillment. */
  productId?: string
  /** A thumbnail for the buyer's own orders list. Older orders have none. */
  productImage?: string
  /**
   * What the buyer chose in the details sheet (`ProductSheet`). Optional because most listings
   * have no colours or sizes to choose from, and old orders predate the sheet entirely.
   */
  color?: string
  size?: string
  /**
   * One shop's lines. A combined bag order keeps `productPrice` as the sum and `quantity` as `1`,
   * so every older reader still computes the right total. `orderLines.ts` is the reader.
   */
  items?: OrderLine[]
  /**
   * `paying` = a hidden draft, visible to the buyer but not the seller. The server changes it to
   * `published` only when the money (or a pay-on-delivery choice) settles. Legacy orders have no
   * field and are treated as published.
   */
  checkoutState?: CheckoutState
  publishedAt?: Date
  /** The buyer's own note to the seller — shown in the thread, never part of the price. */
  buyerNote?: string
}

/**
 * Create the order as a hidden draft, before any money moves.
 *
 * The seller must not be told about an order that has not been paid for. `read: true` keeps it out
 * of their unread badge, and `checkoutState: 'paying'` keeps it out of their list, their stats and
 * analytics. The server publishes it on payment — or when the buyer chooses pay-on-delivery.
 */
export async function createCheckoutOrder(
  sellerId: string,
  fields: Omit<BuyerOrderFields, 'status' | 'read' | 'checkoutState'>,
) {
  return createBuyerOrder(sellerId, {
    ...fields,
    status: 'pending',
    read: true,
    checkoutState: 'paying',
  })
}

/** One Firestore write — buyers are not allowed to patch orders after create (see firestore.rules). */
export async function createBuyerOrder(sellerId: string, fields: BuyerOrderFields) {
  const orderRef = doc(collection(db, 'sellers', sellerId, 'orders'))
  const orderId = `RT-${orderRef.id.slice(0, 6).toUpperCase()}`
  // The door is stamped here rather than at the five checkout call sites: it
  // describes the *visit*, not the screen, and one write point means a checkout
  // added later cannot forget it. Absent words add no keys at all.
  await setDoc(orderRef, { ...fields, ...referralFields(), orderId })
  return { orderRef, orderId }
}

/**
 * Keeps one thread's header fresh — the Inbox row is read from here, whichever side wrote.
 * Returns the conversation id so the caller can drop a message into it.
 */
async function bumpConversationHeader(opts: {
  sellerId: string
  buyerId: string
  /** Optional: a caller that only knows the uids (confirming an order) must never blank
   *  out a name the thread is already showing. */
  sellerName?: string
  buyerName?: string
  senderId: string
  lastMessage: string
}) {
  const conversationId = getConversationId(opts.sellerId, opts.buyerId)
  const convoRef = doc(db, 'conversations', conversationId)
  const convoSnap = await getDoc(convoRef)

  if (!convoSnap.exists()) {
    await setDoc(convoRef, {
      sellerId: opts.sellerId,
      buyerId: opts.buyerId,
      ...(opts.sellerName ? { sellerName: opts.sellerName } : {}),
      ...(opts.buyerName ? { buyerName: opts.buyerName } : {}),
      lastMessage: opts.lastMessage,
      lastMessageAt: serverTimestamp(),
      lastMessageBy: opts.senderId,
      lastMessageStatus: 'sent',
      unreadBySeller: opts.senderId === opts.buyerId,
      unreadBySellerCount: opts.senderId === opts.buyerId ? 1 : 0,
      unreadByBuyer: opts.senderId === opts.sellerId,
      unreadByBuyerCount: opts.senderId === opts.sellerId ? 1 : 0,
    })
  } else {
    const existing = convoSnap.data()
    const patch: Record<string, unknown> = {
      lastMessage: opts.lastMessage,
      lastMessageAt: serverTimestamp(),
      lastMessageBy: opts.senderId,
      lastMessageStatus: 'sent',
      unreadBySeller: opts.senderId === opts.buyerId,
      unreadByBuyer: opts.senderId === opts.sellerId,
    }
    if (opts.senderId === opts.buyerId) patch.unreadBySellerCount = (existing.unreadBySellerCount || 0) + 1
    if (opts.senderId === opts.sellerId) patch.unreadByBuyerCount = (existing.unreadByBuyerCount || 0) + 1
    await updateDoc(convoRef, patch)
  }

  return conversationId
}

/**
 * Creates (or bumps) the buyer↔seller conversation thread with an order bubble,
 * so placed orders actually show up in both Inboxes and "Track it in your Inbox" works.
 */
export async function createOrderConversation(opts: {
  sellerId: string
  buyerId: string
  sellerName: string
  buyerName: string
  orderId: string
  /**
   * The order **document id**. `orderId` above is the reference a human reads ("RT-AB12CD"), and a
   * rating is authorised by looking the *document* up — so the bubble carries both and the rating
   * ask can prove the purchase.
   */
  orderDocId?: string
  productName: string
  productPrice: string
  quantity: string
  /** Which product — the delivered bubble needs it to offer the rating. */
  productId?: string
  /** What they picked in the details sheet, so the thread says "Black / M" and not just "1 ×". */
  color?: string
  size?: string
}) {
  try {
    const text = orderBubbleText(opts.orderId, variantLabel(opts.color, opts.size))
    const conversationId = await bumpConversationHeader({ ...opts, senderId: opts.buyerId, lastMessage: text })

    await addDoc(collection(db, 'conversations', conversationId, 'messages'), {
      senderId: opts.buyerId,
      type: 'order',
      text,
      orderId: opts.orderId,
      ...(opts.orderDocId ? { orderDocId: opts.orderDocId } : {}),
      productId: opts.productId,
      productName: opts.productName,
      productPrice: opts.productPrice,
      quantity: opts.quantity,
      ...(variantLabel(opts.color, opts.size) ? { variant: variantLabel(opts.color, opts.size) } : {}),
      status: 'sent',
      createdAt: serverTimestamp(),
    })
  } catch (err) {
    console.warn('Failed to create order conversation:', err)
  }
}

/**
 * The yes, said where the buyer is already looking.
 *
 * The phone has always posted this (`order_actions_service.dart`: the sentence, then the status);
 * the web used to move the order and say nothing, so a buyer who had just been accepted by a web
 * shop learned it only by opening My orders. The order itself is untouched by this call — the
 * caller writes `status` first, exactly as the decline does, so a thread that cannot take the
 * message can never be the reason an order stays unanswered.
 *
 * A plain message, not an order bubble: the thread already has the `type: 'order'` card from
 * checkout, and a second one would read as a second order. Returns `false` when the thread could
 * not take it, so the shop is told plainly rather than left believing the buyer was told.
 */
export async function postOrderAcceptedMessage(opts: {
  sellerId: string
  buyerId: string
  sellerName?: string
  buyerName?: string
  /** The reference a human reads ("RT-AB12CD"). */
  orderId: string
  /** `pay_on_delivery` — the sentence turns around on the money. */
  cash?: boolean
}): Promise<boolean> {
  try {
    if (!opts.buyerId || opts.buyerId === opts.sellerId) return false
    const text = acceptedMessageFor({ orderId: opts.orderId, cash: opts.cash })
    const conversationId = await bumpConversationHeader({ ...opts, senderId: opts.sellerId, lastMessage: text })

    await addDoc(collection(db, 'conversations', conversationId, 'messages'), {
      senderId: opts.sellerId,
      text,
      // No `type`: this is a sentence, and the thread draws it as one (the phone posts the same).
      // `orderId` is carried so a reader can find the order the sentence is about.
      orderId: opts.orderId,
      status: 'sent',
      createdAt: serverTimestamp(),
    })
    return true
  } catch (err) {
    console.warn('Failed to post the accepted message:', err)
    return false
  }
}

/**
 * The delivery moment. When a seller confirms an order the buyer finds out where they already
 * track it — the thread — and is asked the one question that turns a delivery into a rating.
 * It is the seller's own message, so the buyer's order document stays read-only to them.
 */
export async function postOrderDeliveredMessage(opts: {
  sellerId: string
  buyerId: string
  /** Optional — confirming an order only knows the uid, and the thread already has the name. */
  sellerName?: string
  buyerName?: string
  orderId: string
  /** The order **document id** — what the rating stars hand to the rules as proof of delivery. */
  orderDocId?: string
  productId?: string
  productName?: string
  productPrice?: string
  quantity?: string
}) {
  try {
    if (!opts.buyerId || opts.buyerId === opts.sellerId) return
    const text = `✅ Delivered — Ref: ${opts.orderId}`
    const conversationId = await bumpConversationHeader({ ...opts, senderId: opts.sellerId, lastMessage: text })

    await addDoc(collection(db, 'conversations', conversationId, 'messages'), {
      senderId: opts.sellerId,
      type: 'order',
      text,
      orderId: opts.orderId,
      ...(opts.orderDocId ? { orderDocId: opts.orderDocId } : {}),
      // Marks this as the *delivery* bubble (the read-receipt field `status` is taken),
      // which is what makes the rating stars appear for the buyer.
      orderStatus: 'fulfilled',
      productId: opts.productId,
      productName: opts.productName,
      productPrice: opts.productPrice,
      quantity: opts.quantity,
      status: 'sent',
      createdAt: serverTimestamp(),
    })
  } catch (err) {
    console.warn('Failed to post the delivered message:', err)
  }
}

/**
 * "Please rate this order" — the seller's own nudge, posted into the thread the buyer is already
 * reading rather than sent anywhere new.
 *
 * It is a message of its own type (`reviewAsk`) carrying the order **document id**, because that is
 * what turns the bubble into a rating the buyer can leave with one tap: the thread renders the
 * stars (`RatePrompt`), and the write it makes is authorised by the very order being asked about.
 * The seller may ask once per order — `reviewAskedAt` is write-once in `firestore.rules` — which is
 * what keeps this a nudge rather than a campaign.
 */
export async function postReviewRequestMessage(opts: {
  sellerId: string
  buyerId: string
  sellerName?: string
  buyerName?: string
  /** The reference a human reads ("RT-AB12CD"). Display only. */
  orderId: string
  /** The order document id — what the stars need to prove the purchase. */
  orderDocId: string
  productId?: string
  productName?: string
}): Promise<boolean> {
  try {
    if (!opts.buyerId || opts.buyerId === opts.sellerId || !opts.orderDocId) return false
    const text = `⭐ How was ${opts.productName || 'your order'}? Rate it — one tap.`
    const conversationId = await bumpConversationHeader({ ...opts, senderId: opts.sellerId, lastMessage: text })

    await addDoc(collection(db, 'conversations', conversationId, 'messages'), {
      senderId: opts.sellerId,
      type: 'reviewAsk',
      text,
      orderId: opts.orderId,
      orderDocId: opts.orderDocId,
      productId: opts.productId,
      productName: opts.productName,
      status: 'sent',
      createdAt: serverTimestamp(),
    })
    return true
  } catch (err) {
    // The ask is a courtesy: if the thread cannot take it, the seller is told so plainly and the
    // order itself is left exactly as it was.
    console.warn('Failed to post the rating request:', err)
    return false
  }
}

/**
 * The refusal, said where the buyer is already looking.
 *
 * A shop that cannot fill an order used to go quiet: the status changed, the buyer's row said
 * "Declined", and the *why* lived in a field nobody had opened the thread to read. This posts the
 * same reason into the buyer↔seller thread — with the product, so the bubble is about the thing they
 * ordered — which is also the thread's Inbox preview. The order itself is unchanged by this call:
 * the caller writes `status`/`cancelReason` first, and a thread that cannot take the message must
 * never be the reason an order stays open.
 */
export async function postOrderDeclinedMessage(opts: {
  sellerId: string
  buyerId: string
  sellerName?: string
  buyerName?: string
  /** The reference a human reads ("RT-AB12CD"). */
  orderId: string
  /** The order **document id** — what the buyer's row and rating look the order up by. */
  orderDocId?: string
  productId?: string
  productName?: string
  productPrice?: string
  productImage?: string
  quantity?: number | string
  /** The chip the shop chose and the sentence it added (`declineReasons.cancelReasonFor`). */
  reason: string
  /** The wire word for the bubble: `declined` or `out_of_stock`. */
  status?: string
}): Promise<boolean> {
  try {
    if (!opts.buyerId || opts.buyerId === opts.sellerId) return false
    const text = declineMessageFor({
      orderId: opts.orderId,
      productName: opts.productName,
      quantity: opts.quantity,
      reason: opts.reason,
    })
    const conversationId = await bumpConversationHeader({ ...opts, senderId: opts.sellerId, lastMessage: text })

    await addDoc(collection(db, 'conversations', conversationId, 'messages'), {
      senderId: opts.sellerId,
      type: 'order',
      text,
      orderId: opts.orderId,
      ...(opts.orderDocId ? { orderDocId: opts.orderDocId } : {}),
      // Says what the bubble *is* — the same field the delivered bubble uses. Not `fulfilled`, so
      // no rating stars appear: there is nothing to rate.
      orderStatus: opts.status || 'declined',
      ...(opts.productId ? { productId: opts.productId } : {}),
      ...(opts.productName ? { productName: opts.productName } : {}),
      ...(opts.productPrice ? { productPrice: opts.productPrice } : {}),
      // The product's photo, so the bubble is about the thing they ordered and not a bare sentence.
      ...(opts.productImage ? { productImage: opts.productImage } : {}),
      ...(opts.quantity ? { quantity: String(opts.quantity) } : {}),
      status: 'sent',
      createdAt: serverTimestamp(),
    })
    return true
  } catch (err) {
    console.warn('Failed to post the declined message:', err)
    return false
  }
}

export async function incrementProductOrderCount(
  sellerId: string,
  productId: string,
  currentCount: number
) {
  // Guests can't bump this (the rule needs an account) — never let it break their order.
  try {
    await updateDoc(doc(db, 'sellers', sellerId, 'products', productId), {
      orderCount: currentCount + 1,
    })
  } catch (err) {
    console.warn('Could not bump product order count:', err)
  }
}

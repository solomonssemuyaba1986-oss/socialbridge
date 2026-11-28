/**
 * Which shelf of the shop's Orders screen an order belongs on — the web's copy of the phone's
 * `lib/utils/order_tab.dart` and of the one refinement `SellerOrder.tab` adds to it.
 *
 * The two apps write the same documents, so they must not read them as two different lists: the
 * phone's Orders screen offers **New, Paid, Delivered, Cancelled, Out of stock**, and this page
 * used to offer *All, Pending, Confirmed, Out of Stock* — two vocabularies over one collection,
 * which is why an order the phone accepted (or sent out) had no chip and no button on the web, and
 * why a cancelled one lived nowhere. These five words are now the only ones either app says.
 *
 * **Total by construction.** Every status lands on exactly one tab, including words this app has
 * never seen (`accepted`, `dispatched`, `needs_details`, whatever the next client writes), which
 * land on New. An order can never be invisible.
 *
 * Pure: no Firebase, no React — `_order_tabs_check.cjs` drives it with strings and nothing else.
 */

export type OrderTabKey = 'new' | 'paid' | 'delivered' | 'cancelled' | 'out_of_stock'

export interface OrderTab {
  /** What the list is filtered by. */
  key: OrderTabKey
  /** The word on the chip — the phone's `OrderTab.label`, character for character. */
  label: string
}

/** The five chips, in the phone's own order (`OrderTab.values`). */
export const ORDER_TABS: readonly OrderTab[] = [
  { key: 'new', label: 'New' },
  { key: 'paid', label: 'Paid' },
  { key: 'delivered', label: 'Delivered' },
  { key: 'cancelled', label: 'Cancelled' },
  { key: 'out_of_stock', label: 'Out of stock' },
] as const

/**
 * The chips this page draws: **New, Delivered, Cancelled, Out of stock**.
 *
 * `paid` is deliberately absent, not deleted — pawaPay has no live keys, cash on delivery is this
 * MVP's only payment, and a COD order never becomes paid by the rail, so the chip would sit at
 * zero for ever. `ORDER_TABS`, `tabFor`, `orderTab` and `tabCounts` keep the word and its rules;
 * putting the chip back is adding it to this list.
 */
export const SHOWN_ORDER_TABS: readonly OrderTab[] = ORDER_TABS.filter(tab => tab.key !== 'paid')

/** What the page says when a shelf is empty — the phone's own sentences, one per tab. */
export const ORDER_TAB_EMPTY: Record<OrderTabKey, string> = {
  new: 'A new order appears here the moment a buyer sends one.',
  paid: 'An order moves here when the money arrives. Pay-on-delivery orders never do — hand those over from New.',
  delivered: 'Delivered orders are the ones that count towards your completion rate.',
  cancelled: 'Orders you decline end up here, with the reason the buyer was given.',
  out_of_stock: 'Declining an order because the shelf was empty files it here, apart from your own decisions.',
}

function word(value: unknown): string {
  return String(value === null || value === undefined ? '' : value).trim()
}

/**
 * `"Paid  "`, `"PAYMENT-RECEIVED"` and `"payment_received"` as one word: lower case, runs of
 * punctuation collapsed to a single underscore, no underscore at either end — the phone's
 * `normaliseOrderStatus`, so the two apps compare the same strings.
 */
export function normaliseOrderStatus(status: unknown): string {
  const lower = word(status).toLowerCase()
  if (!lower) return ''
  return lower.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
}

/** Statuses that mean the money moved. */
const PAID_STATUSES = new Set(['paid', 'payment_received', 'payment_confirmed', 'payed'])

/** Rails that record the money themselves, whichever word the order's own status uses. */
const SETTLED_PAYMENT = new Set(['paid', 'successful', 'completed', 'settled'])

/** The shop said yes, and the money has not necessarily arrived. */
const ACCEPTED_STATUSES = new Set(['accepted', 'awaiting_payment', 'confirmed'])

/** Handed over. */
const DELIVERED_STATUSES = new Set(['fulfilled', 'delivered', 'completed'])

/** What a reader needs of an order to file it. Both flows write both words. */
export interface OrderTabFields {
  status?: string
  paymentStatus?: string
}

/** The money is in — by the order's status, or by the rail's own record. */
export function isPaidOrder(order: OrderTabFields | null | undefined): boolean {
  if (PAID_STATUSES.has(normaliseOrderStatus(order?.status))) return true
  return SETTLED_PAYMENT.has(normaliseOrderStatus(order?.paymentStatus))
}

/** The shop said yes (in any of the words the two clients use for it). */
export function isAcceptedOrder(order: OrderTabFields | null | undefined): boolean {
  return ACCEPTED_STATUSES.has(normaliseOrderStatus(order?.status))
}

/** The status word alone — not the payment fields. */
export function isDeliveredOrder(order: OrderTabFields | null | undefined): boolean {
  return DELIVERED_STATUSES.has(normaliseOrderStatus(order?.status))
}


/** The tab a status belongs on. Never null: see the note at the top. */
export function tabFor(status: unknown): OrderTabKey {
  switch (normaliseOrderStatus(status)) {
    case 'paid':
    case 'payment_received':
    case 'payment_confirmed':
    case 'payed':
      return 'paid'
    case 'fulfilled':
    case 'delivered':
    case 'completed':
      return 'delivered'
    case 'cancelled':
    case 'canceled':
    case 'cancelled_by_buyer':
    case 'canceled_by_buyer':
    case 'cancelled_by_seller':
    case 'canceled_by_seller':
    case 'declined':
    case 'rejected':
    case 'refunded':
      return 'cancelled'
    case 'out_of_stock':
    case 'outofstock':
      return 'out_of_stock'
    default:
      // `pending`, `accepted`, `awaiting_payment`, `confirmed`, `dispatched`, `needs_details`,
      // and every word nobody has written yet.
      return 'new'
  }
}

/**
 * Which tab this order sits on, counted the way the phone counts it.
 *
 * The one refinement over `tabFor`: an **accepted order that was also paid** files under Paid,
 * not New. `tabFor('accepted')` alone says "still the shop's outstanding work", which is a lie
 * for one whose money already arrived. Cash on delivery is untouched — `pay_on_delivery` is not
 * paid, so an accepted COD order stays in New until it is delivered.
 */
export function orderTab(order: OrderTabFields | null | undefined): OrderTabKey {
  if (isPaidOrder(order) && isAcceptedOrder(order)) return 'paid'
  return tabFor(order?.status)
}

export type OrderTabCounts = Record<OrderTabKey, number>

/**
 * How many orders sit on each tab, in `ORDER_TABS` order — one walk, so a badge can never
 * disagree with the list underneath it. Zero is counted, and simply not drawn.
 */
export function tabCounts(orders: (OrderTabFields | null | undefined)[] | null | undefined): OrderTabCounts {
  const counts: OrderTabCounts = { new: 0, paid: 0, delivered: 0, cancelled: 0, out_of_stock: 0 }
  if (!Array.isArray(orders)) return counts
  for (const order of orders) counts[orderTab(order)] += 1
  return counts
}

/** One order, as far as the chip is concerned. */
export interface OrderBadgeFields extends OrderTabFields {
  /** Set when the shop sent it out — the phone stamps `dispatchedAt` alongside the status. */
  dispatchedAt?: { toDate?: () => Date } | unknown | null
}

/** Left the shop: the status word, or the timestamp the phone's dispatch write stamps. */
export function isDispatchedOrder(order: OrderBadgeFields | null | undefined): boolean {
  if (normaliseOrderStatus(order?.status) === 'dispatched') return true
  return Boolean(order && order.dispatchedAt)
}

/**
 * The chip's few words: `NEW`, `ACCEPTED`, `PAID`, `ON THE WAY`, `DELIVERED`, `CANCELLED`,
 * `OUT OF STOCK` — the phone's `SellerOrder.badge`, so one order reads the same on both.
 *
 * A paid order is never "Pending", and the most recent true thing wins: a delivered order outranks
 * the money that paid for it, and one on its way says so whether or not the money came.
 */
export function orderBadge(order: OrderBadgeFields | null | undefined): string {
  const tab = orderTab(order)
  if (tab === 'out_of_stock') return 'OUT OF STOCK'
  if (tab === 'cancelled') return 'CANCELLED'
  if (isDeliveredOrder(order)) return 'DELIVERED'
  if (isDispatchedOrder(order) && !isPaidOrder(order)) return 'ON THE WAY'
  if (isPaidOrder(order)) return 'PAID'
  if (isAcceptedOrder(order)) return 'ACCEPTED'
  return 'NEW'
}

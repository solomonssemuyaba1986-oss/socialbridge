/**
 * One order, as one line in the Inbox.
 *
 * The Inbox used to speak only about messages. An order that arrived was a number on the 📦 Orders
 * shortcut and nothing else, so a seller who lives in the Inbox had to go hunting — and a buyer had
 * nothing at all to read after placing one. This is the one sentence each side reads, and it is
 * **derived from the order itself** rather than posted as a notification: the orders the Inbox
 * already listens to are live, so accepting an order anywhere (here, the Orders page, the phone)
 * rewrites the line by itself. Nothing to send, nothing to go stale.
 *
 * The words are the seller's own side of the move: "You accepted this order." — said after the
 * accept, never before it.
 *
 * Pure on purpose (no React, no Firebase): `_order_inbox_check.cjs` pins every sentence.
 */
import { normaliseOrderStatus } from './orderTabs.ts'
import { nameLabel } from './buyerName.ts'

/** The few fields a line needs. Both `SellerOrder` and `BuyerOrder` carry them. */
export interface InboxOrderFields {
  /** Who placed it. Run through `nameLabel`, so it never reads "Buyer" or "undefined". */
  buyerName?: string
  status?: string
  /** Who called it off, when the order says — a buyer cancelling is not the shop declining. */
  cancelledBy?: string
  /** True when the order was placed without an account (an rgID). */
  buyerGuest?: boolean
  /** The seller's own unread flag — written `false` when the order is published, `true` by any move. */
  read?: boolean
}

const ACCEPTED = new Set(['accepted', 'confirmed', 'awaiting_payment'])
const DECLINED = new Set(['cancelled', 'canceled', 'declined', 'rejected', 'refunded', 'cancelled_by_seller', 'canceled_by_seller'])
const DELIVERED = new Set(['fulfilled', 'delivered', 'completed'])
const CALLED_OFF_BY_BUYER = new Set(['cancelled_by_buyer', 'canceled_by_buyer'])

/**
 * What the **seller** reads on an order in their Inbox.
 *
 * A new order is the buyer's news — "{name} placed an order." — and every answer the shop gives
 * replaces it with the shop's own word, so the list can be read once and understood: no "NEW" left
 * behind on something already answered, and no button offered on something already filed.
 */
export function sellerOrderLine(order: InboxOrderFields | null | undefined): string {
  const who = nameLabel(order?.buyerName)
  const status = normaliseOrderStatus(order?.status)
  if (status === 'out_of_stock') return 'You marked this out of stock.'
  if (CALLED_OFF_BY_BUYER.has(status) || (order?.cancelledBy === 'buyer' && DECLINED.has(status))) {
    return 'The buyer cancelled this order.'
  }
  if (DECLINED.has(status)) return 'You declined this order.'
  if (DELIVERED.has(status)) return 'You marked this delivered.'
  if (status === 'dispatched') return 'You dispatched this order.'
  if (ACCEPTED.has(status)) return 'You accepted this order.'
  return `${who} placed an order.`
}

/**
 * What the **buyer** reads on their own order in their Inbox.
 *
 * Their own move, in their own words — "You placed an order." — plus, once the shop has answered,
 * the one fact they came to check. Never a status code, never a blank.
 */
export function buyerOrderLine(order: InboxOrderFields | null | undefined): string {
  const status = normaliseOrderStatus(order?.status)
  const placed = 'You placed an order.'
  if (ACCEPTED.has(status)) return `${placed} The shop accepted it.`
  if (status === 'out_of_stock') return `${placed} It was out of stock.`
  if (status === 'dispatched') return `${placed} It is on the way.`
  if (DELIVERED.has(status)) return `${placed} It was delivered.`
  if (CALLED_OFF_BY_BUYER.has(status) || order?.cancelledBy === 'buyer') return `${placed} You cancelled it.`
  if (DECLINED.has(status)) return `${placed} The shop declined it.`
  return placed
}

/**
 * Is this order something the seller has not looked at yet?
 *
 * The same flag the 📦 Orders badge counts: `read` is written `false` when the buyer publishes the
 * order and `true` by the first move the shop makes on it (`orderActions` on the phone,
 * `OrderHistory.updateOrderStatus` on the web). A draft is not an order and never reaches here.
 */
export function isSellerOrderUnread(order: InboxOrderFields | null | undefined): boolean {
  return order?.read !== true
}

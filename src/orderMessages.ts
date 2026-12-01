/**
 * The sentences a shop posts into the buyer's thread when it moves an order along.
 *
 * The phone writes the same words (`lib/services/order_actions_service.dart`): every move is a
 * message first and a status second, so a buyer is never left with a changed document and nothing
 * in the chat to explain it. Accepting used to be the one move the web made silently — the seller's
 * order changed and the buyer, who tracks that order in this very thread, heard nothing.
 *
 * Cash on delivery is this MVP's only rail, so an accepted COD order does not ask for a payment: it
 * says what actually happens next — somebody brings it, and the money is handed over at the door.
 * Asking a COD buyer to "send the payment" asked them for something they can only do in person.
 *
 * Pure: no Firebase, no React — `_order_messages_check.cjs` drives it with strings.
 */

/**
 * What an accept says. `cash` is `pay_on_delivery` (`orderPayment.ts`); there is no other rail yet,
 * and an order without the flag is written the older way — "send the payment" — because that is
 * what a prepaid order truthfully asks for.
 *
 * The reference is optional: an accept made from a document with no human reference still says
 * something true ("Your order is accepted") rather than "Order undefined accepted".
 */
export function acceptedMessageFor(opts: { orderId?: string; cash?: boolean }): string {
  const reference = String(opts.orderId || '').trim()
  const head = reference ? `Order ${reference} accepted` : 'Your order is accepted'
  return opts.cash
    ? `${head}. It is in hand — I will bring it to you, and you pay at the door.`
    : `${head}. It is in hand — send the payment and I will get it to you.`
}

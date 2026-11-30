/**
 * Why a shop turned an order down — the words, and the one sentence the buyer is left with.
 *
 * The MVP rule is that a decline is never a wall and never a mystery: the shop picks a reason,
 * may add a sentence of its own, and that reason is written onto the order (`cancelReason`, which
 * the buyer's own list already reads) **and** posted into the thread the buyer already tracks the
 * order in. So a buyer who asked "where is my order?" finds the answer where they asked it.
 *
 * Pure: no Firebase, no React — the columns and the sentence are the same on any surface.
 */

/** The chips the shop chooses from. `Something else` still needs its own sentence. */
export const DECLINE_REASONS = [
  'Out of stock',
  'We cannot deliver there',
  'The price changed',
  'Something else',
] as const

export type DeclineReason = (typeof DECLINE_REASONS)[number]

/**
 * The longest reason `firestore.rules` accepts on an order
 * (`!('cancelReason' in …) || ….size() <= 140`) — the same 140 the buyer's review comment gets,
 * because both are one line on a card.
 */
export const MAX_CANCEL_REASON = 140

/** The longest free sentence a shop may add (the note, before it is joined to the reason). */
export const MAX_DECLINE_NOTE = 120

/**
 * The status a decline writes. Only "out of stock" keeps its own word: the buyer's phone draws a
 * different sentence for it ("Out of stock" rather than "Declined"), and the shelf being empty is
 * not a decision about the buyer.
 */
export function statusForDecline(reason: DeclineReason): 'out_of_stock' | 'declined' {
  return reason === 'Out of stock' ? 'out_of_stock' : 'declined'
}

/**
 * What is still missing before the decline may be sent, or `''` when it may.
 *
 * `Something else` with no words is exactly the wall this feature exists to remove, so it is the
 * one chip that requires a sentence of its own.
 */
export function declineNoteProblem(reason: DeclineReason | '' | null | undefined, note: string): string {
  if (!reason) return 'Say why you cannot take this order — the buyer sees it.'
  const words = String(note || '').trim()
  if (reason === 'Something else' && !words) {
    return 'Add a sentence — "Something else" alone does not tell the buyer anything.'
  }
  if (words.length > MAX_DECLINE_NOTE) {
    return `Keep it to ${MAX_DECLINE_NOTE} characters so the buyer reads it on one line.`
  }
  return ''
}

/**
 * The stored `cancelReason`: the chip, then the shop's own sentence. Capped at
 * {@link MAX_CANCEL_REASON}, so the write can never be refused for being too long.
 */
export function cancelReasonFor(reason: DeclineReason, note: string): string {
  const words = String(note || '').trim()
  const full = words ? `${reason} — ${words}` : reason
  return full.slice(0, MAX_CANCEL_REASON)
}

/**
 * The bubble posted into the buyer↔seller thread: the order, the product, the reason, and the one
 * fact the buyer needs ("nothing was charged"). One line, because it is also the Inbox preview.
 *
 * `reason` is the **composed** sentence (`cancelReasonFor`): the chip, and the shop's own words if
 * it added any. `productName` and `quantity` are optional — a decline made from an old order still
 * says something true rather than "undefined".
 */
export function declineMessageFor(opts: {
  orderId: string
  productName?: string
  quantity?: number | string
  reason: string
}): string {
  const reference = String(opts.orderId || '').trim()
  const quantity = Number(opts.quantity || 0)
  const name = String(opts.productName || '').trim()
  const product = name ? `${quantity > 1 ? `${quantity} × ` : ''}${name}` : ''
  const why = String(opts.reason || '').trim() || 'the shop could not take it'
  const head = reference ? `${reference} not accepted` : 'Your order was not accepted'
  return `❌ ${head}${product ? ` · ${product}` : ''} · ${why}. Nothing was charged — write here if you want something else.`
}

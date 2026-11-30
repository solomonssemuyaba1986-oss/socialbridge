/**
 * The buyer's own shelves — the web's copy of the phone's `lib/utils/buyer_tab.dart` and of
 * `BuyerOrder` in `lib/models/buyer_order.dart` (its `statusLabel`, `tone`, `headline`,
 * `subtitle`, `orderedOn` and `priceText`).
 *
 * The phone's **My orders** tab offers **All, Waiting, Paid, Delivered, Cancelled**, and the web
 * page offered *Active / Past* with its own sentences ("Waiting for the seller", "Not available").
 * One order, two vocabularies — the same mistake `orderTabs.ts` fixed for the shop's side. These
 * five words, and the sentences below, are now the only ones either app says about a buyer's order.
 *
 * **Total by construction.** Every status lands on exactly one tab — including words neither app
 * has seen yet, which land on Waiting (the phone's default), so an order somebody placed is never
 * invisible to them.
 *
 * Pure: no Firebase, no React — `_my_orders_check.cjs` drives it with strings and nothing else.
 */
import { isPaidOrder, normaliseOrderStatus } from './orderTabs'

export type BuyerTabKey = 'all' | 'waiting' | 'paid' | 'delivered' | 'cancelled'

export interface BuyerTab {
  /** What the list is filtered by. */
  key: BuyerTabKey
  /** The word on the chip — the phone's `BuyerTab.label`, character for character. */
  label: string
}

/**
 * The five chips, in the phone's own order (`BuyerTab.values`).
 *
 * **All** is first and is the default: a buyer opening their orders wants the whole list, so the
 * tabs are a way to narrow it, never a way to hide things from them.
 */
export const BUYER_TABS: readonly BuyerTab[] = [
  { key: 'all', label: 'All' },
  { key: 'waiting', label: 'Waiting' },
  { key: 'paid', label: 'Paid' },
  { key: 'delivered', label: 'Delivered' },
  { key: 'cancelled', label: 'Cancelled' },
] as const

/**
 * The chips the page actually draws: **All, Waiting, Delivered, Cancelled**.
 *
 * `paid` is deliberately absent, not deleted. pawaPay has no live keys yet, so nothing on the rail
 * can settle and a Paid chip would be a permanent zero; cash on delivery is this MVP's only
 * payment. `BUYER_TABS`, the `paid` key, `buyerTabOf` and the checks in `_my_orders_check.cjs` all
 * stay exactly as they are — putting the chip back is adding it to this list.
 */
export const SHOWN_BUYER_TABS: readonly BuyerTab[] = BUYER_TABS.filter(tab => tab.key !== 'paid')

/** The words that mean somebody called it off — the buyer, the shop, or the shelf. */
const CALLED_OFF_WORDS = new Set([
  'cancelled',
  'canceled',
  'cancelled_by_buyer',
  'canceled_by_buyer',
  'cancelled_by_seller',
  'canceled_by_seller',
  'declined',
  'rejected',
  'out_of_stock',
  'outofstock',
])

/** The money moved, by the order's own status. */
const PAID_WORDS = new Set(['paid', 'payment_received', 'payment_confirmed', 'payed'])

/** Handed over. */
const DELIVERED_WORDS = new Set(['fulfilled', 'delivered', 'completed'])

/** The shop has said nothing yet. */
export const BUYER_PENDING_WORDS = new Set(['pending', 'placed', 'new'])

/** Everything a reader needs of an order to file it, colour it and name it. */
export interface BuyerOrderFields {
  status?: string
  paymentStatus?: string
  paymentMethod?: string
  /** `paying` marks a hidden draft the buyer saved and never sent. */
  checkoutState?: string
  cancelledBy?: string
  guestConfirmedAt?: unknown
  dispatchedAt?: unknown
  receivedAt?: unknown
}

/**
 * The tab a status belongs on — the phone's `buyerTabFor`, switch for switch.
 *
 * `paid` is the rail's own record (`isPaidOrder`), passed in because an order whose status still
 * says `accepted` can have been paid online, and a buyer looking for "what I have paid for" should
 * find it there. Called off and delivered win over it, exactly as they do on the phone.
 */
export function buyerTabFor(status: unknown, paid = false): BuyerTabKey {
  const word = normaliseOrderStatus(status)
  if (CALLED_OFF_WORDS.has(word)) return 'cancelled'
  if (DELIVERED_WORDS.has(word)) return 'delivered'
  if (PAID_WORDS.has(word)) return 'paid'
  // `pending`, `accepted`, `shipped`, `on_the_way`, and every word nobody has written yet: still
  // somebody's outstanding promise.
  return paid ? 'paid' : 'waiting'
}

/** The tab one whole order belongs on — status first, then the rail's record. */
export function buyerTabOf(order: BuyerOrderFields | null | undefined): BuyerTabKey {
  return buyerTabFor(order?.status, isPaidOrder(order))
}

export type BuyerTabCounts = Record<BuyerTabKey, number>

/**
 * How many orders sit on each tab. One walk, so a count on a chip can never disagree with the list
 * under it — `all` is counted for every order, whatever shelf it lands on.
 */
export function buyerTabCounts(
  orders: readonly (BuyerOrderFields | null | undefined)[],
): BuyerTabCounts {
  const counts: BuyerTabCounts = { all: 0, waiting: 0, paid: 0, delivered: 0, cancelled: 0 }
  for (const order of orders) {
    counts.all += 1
    counts[buyerTabOf(order)] += 1
  }
  return counts
}

/** The sentence under an empty shelf — the phone's own words, with the chip that is not empty. */
export function buyerTabEmpty(label: string): string {
  return `Nothing on ${label} yet. Everything you have ordered is on All.`
}

/**
 * Was this order ever sent to a shop?
 *
 * A draft is written first (`checkoutState: 'paying'`) and only becomes a real order when the
 * server publishes it. The draft is the buyer's own document, so it appears in their own list — and
 * calling it "waiting for the shop" would be a lie about a shop that has not been told anything.
 */
export function isSentBuyerOrder(order: BuyerOrderFields | null | undefined): boolean {
  return order?.checkoutState !== 'paying'
}

/** The money is in — by the status, or by the rail's own record. */
export function isPaidBuyerOrder(order: BuyerOrderFields | null | undefined): boolean {
  return isPaidOrder(order)
}

/** Handed over, in either of the words the two clients use. */
export function isDeliveredBuyerOrder(order: BuyerOrderFields | null | undefined): boolean {
  return DELIVERED_WORDS.has(normaliseOrderStatus(order?.status))
}

/** **On the way** — the state in which the three-digit code is live. */
export function isDispatchedBuyerOrder(order: BuyerOrderFields | null | undefined): boolean {
  return normaliseOrderStatus(order?.status) === 'dispatched' || Boolean(order?.dispatchedAt)
}

/** Called off by anyone, including the shop marking it out of stock. */
export function isCalledOffBuyerOrder(order: BuyerOrderFields | null | undefined): boolean {
  return CALLED_OFF_WORDS.has(normaliseOrderStatus(order?.status))
}

/** The buyer already said yes from their own list. */
export function guestConfirmedBuyerOrder(order: BuyerOrderFields | null | undefined): boolean {
  return Boolean(order?.guestConfirmedAt) || normaliseOrderStatus(order?.status) === 'confirmed'
}

/** The buyer called it off themselves, rather than the shop declining it. */
export function cancelledByGuestOrder(order: BuyerOrderFields | null | undefined): boolean {
  return String(order?.cancelledBy || '').trim().toLowerCase() === 'guest'
}

/** The buyer said it arrived from their own phone. */
export function receivedBuyerOrder(order: BuyerOrderFields | null | undefined): boolean {
  return Boolean(order?.receivedAt)
}

/**
 * **Cash on delivery**: a real order whose money is still in the buyer's pocket.
 *
 * True only for an order that was actually sent and has not been paid: a draft has no rail yet, and
 * an order whose payment landed is no longer COD.
 */
export function payOnDeliveryOf(order: BuyerOrderFields | null | undefined): boolean {
  if (!isSentBuyerOrder(order) || isPaidBuyerOrder(order)) return false
  return (
    normaliseOrderStatus(order?.paymentMethod) === 'cash' ||
    normaliseOrderStatus(order?.paymentStatus) === 'pay_on_delivery'
  )
}

/** The four things a status line can be, for colour and nothing else. */
export type BuyerTone = 'pending' | 'moving' | 'done' | 'dead'

/**
 * The colour of the pill: what the buyer is owed, not what the status is called.
 *
 * Grey while the shop has said nothing, blue once it is moving, green once it is handed over, red
 * when it was called off — the phone's `OrderTone`, and the same four tones the shop's own order
 * cards use, so one status never wears two colours on either side of the market.
 */
export function buyerToneOf(order: BuyerOrderFields | null | undefined): BuyerTone {
  if (!isSentBuyerOrder(order)) return 'pending'
  if (isDeliveredBuyerOrder(order)) return 'done'
  if (isCalledOffBuyerOrder(order)) return 'dead'
  // A buyer's own yes, and a shop's dispatch, are both "moving" — and both are facts a status word
  // may not yet spell out on an older document.
  if (guestConfirmedBuyerOrder(order) || isDispatchedBuyerOrder(order)) return 'moving'
  const word = normaliseOrderStatus(order?.status)
  if (!word || word === 'pending' || word === 'new' || word === 'placed') return 'pending'
  return 'moving'
}

export interface BuyerStatus {
  /** The status in a sentence, not a database word. */
  text: string
  tone: BuyerTone
}

/**
 * The status in a sentence — `BuyerOrder.statusLabel`, word for word.
 *
 * Who called it off changes the sentence, not the colour: "Cancelled by you" is what a buyer needs
 * to read on their own cancellation, and the same status without it reads as if the shop had
 * refused them.
 */
export function buyerStatusOf(order: BuyerOrderFields | null | undefined): BuyerStatus {
  const word = normaliseOrderStatus(order?.status)
  const tone = buyerToneOf(order)
  if (!isSentBuyerOrder(order)) return { text: 'Not sent yet', tone }
  if (cancelledByGuestOrder(order)) return { text: 'Cancelled by you', tone }
  // A yes the buyer gave themselves: the shop has not accepted it *yet*, so "Waiting for the shop"
  // would be asking them for the thing they just did.
  if (guestConfirmedBuyerOrder(order) && (!word || BUYER_PENDING_WORDS.has(word))) {
    return { text: 'Confirmed - waiting for the shop', tone }
  }
  switch (word) {
    case '':
    case 'pending':
    case 'placed':
    case 'new':
      // **Order coming** — the buyer's word for a sent order nobody has answered yet.
      //
      // "Waiting for the shop" asked them to picture the shop's queue; "Order coming" is the
      // promise they were given when they tapped *Send order*, and it is the line they tap to say
      // "I got it". `new` is folded in here on purpose: to the buyer, a shop that has not opened
      // the order and one that has seen it but said nothing are the same fact.
      return { text: 'Order coming', tone }
    case 'confirmed':
    case 'accepted':
      return { text: 'Confirmed', tone }
    case 'processing':
    case 'packed':
      return { text: 'Being packed', tone }
    case 'shipped':
    case 'dispatched':
    case 'on_the_way':
    case 'out_for_delivery':
      return { text: 'On the way', tone }
    case 'delivered':
    case 'fulfilled':
    case 'completed':
      return { text: 'Delivered', tone }
    case 'paid':
    case 'payment_received':
    case 'payment_confirmed':
      return { text: 'Paid', tone }
    case 'out_of_stock':
      return { text: 'Out of stock', tone }
    case 'cancelled':
    case 'canceled':
    case 'cancelled_by_buyer':
    case 'canceled_by_buyer':
    case 'cancelled_by_seller':
    case 'canceled_by_seller':
      return { text: 'Cancelled', tone }
    case 'declined':
    case 'rejected':
      return { text: 'Declined', tone }
    default: {
      // A word we do not know is still the shop's word: print it plainly rather than inventing a
      // friendlier one.
      const spaced = word.replace(/_/g, ' ').trim()
      if (!spaced) return { text: 'Waiting for the shop', tone }
      return { text: spaced.charAt(0).toUpperCase() + spaced.slice(1), tone }
    }
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** Currencies whose minor unit *is* the unit — a UGX price is never written "20,000.00". */
const ZERO_DECIMAL = new Set([
  'UGX', 'TZS', 'RWF', 'BIF', 'KMF', 'DJF', 'GNF', 'JPY', 'KRW', 'VND', 'XOF', 'XAF', 'CLP', 'ISK',
  'PYG',
])

/** 3500 → "3,500". */
export function groupThousands(value: number): string {
  return Math.round(value).toLocaleString('en-US')
}

/** "just now", "5 min ago", "3 hours ago", "2 days ago", "3 weeks ago" — `timeAgo`. */
export function timeAgoWords(millis: number | null | undefined, now = Date.now()): string {
  if (!millis || millis <= 0) return ''
  const diff = now - millis
  const minute = 60 * 1000
  const hour = 60 * minute
  const day = 24 * hour
  if (diff < 0) return 'just now'
  if (diff < minute) return 'just now'
  if (diff < hour) return `${Math.floor(diff / minute)} min ago`
  if (diff < day) {
    const hours = Math.floor(diff / hour)
    return hours === 1 ? '1 hour ago' : `${hours} hours ago`
  }
  if (diff < 7 * day) {
    const days = Math.floor(diff / day)
    return days === 1 ? 'yesterday' : `${days} days ago`
  }
  if (diff < 30 * day) {
    const weeks = Math.floor(diff / (7 * day))
    return weeks === 1 ? '1 week ago' : `${weeks} weeks ago`
  }
  if (diff < 365 * day) {
    const months = Math.floor(diff / (30 * day))
    return months === 1 ? '1 month ago' : `${months} months ago`
  }
  const years = Math.floor(diff / (365 * day))
  return years === 1 ? '1 year ago' : `${years} years ago`
}

/** "12 Nov", or "12 Nov 2025" once the date is in another year — `shortDate`. */
export function shortDateWords(millis: number | null | undefined, now = Date.now()): string {
  if (!millis || millis <= 0) return ''
  const date = new Date(millis)
  const today = new Date(now)
  const day = `${date.getDate()} ${MONTHS[date.getMonth()]}`
  return date.getFullYear() === today.getFullYear() ? day : `${day} ${date.getFullYear()}`
}

/**
 * "Ordered 12 Nov" — the date itself, which is what the row shows, falling back to "Ordered 3 hours
 * ago" on an order whose date cannot be read, and '' with no date at all.
 *
 * Absolute rather than relative wherever it can be: "Ordered 12 Nov" is a fact a buyer can check
 * against their own memory, while "Ordered 7 weeks ago" is arithmetic they have to do.
 */
export function buyerOrderedOn(millis: number | null | undefined, now = Date.now()): string {
  const day = shortDateWords(millis, now)
  if (day) return `Ordered ${day}`
  const ago = timeAgoWords(millis, now)
  return ago ? `Ordered ${ago}` : ''
}

/** The reference on the row: the stored `RT-AB12CD`, else the six characters of the document id. */
export function buyerReference(reference: unknown, documentId: unknown): string {
  const stored = String(reference === null || reference === undefined ? '' : reference).trim()
  if (stored) return stored
  const id = String(documentId === null || documentId === undefined ? '' : documentId).trim()
  if (!id) return ''
  const head = id.slice(0, 6).toUpperCase()
  return /^RT-/.test(head) ? head : `RT-${head}`
}

/** What the row is called: the product, never a bare reference. */
export function buyerHeadline(productName: string | undefined, reference: string): string {
  const name = String(productName || '').trim()
  return name || `Order ${reference}`.trim()
}

/** "Keiko - RT-AB12CD - 2 items". The line count only when there is more than one. */
export function buyerSubtitle(opts: {
  shopName?: string
  reference?: string
  lineCount?: number
}): string {
  const parts: string[] = []
  const shop = String(opts.shopName || '').trim()
  if (shop) parts.push(shop)
  const reference = String(opts.reference || '').trim()
  if (reference) parts.push(reference)
  const lines = Number(opts.lineCount || 0)
  if (lines > 1) parts.push(`${lines} items`)
  return parts.join(' - ')
}

/** "UGX 35,000  x2  Black / M" — the faint facts line under the subtitle. */
export function buyerFacts(opts: {
  price?: string | null
  quantity?: number
  variant?: string
}): string {
  const facts: string[] = []
  const price = String(opts.price || '').trim()
  if (price) facts.push(price)
  const quantity = Number(opts.quantity || 0)
  if (quantity > 1) facts.push(`x${quantity}`)
  const variant = String(opts.variant || '').trim()
  if (variant) facts.push(variant)
  return facts.join('  ')
}

/**
 * What the order is worth: the exact pair when the document carries `amountMinor` + `currency`,
 * else the `productPrice` string the web checkout has always written ("UGX 35,000"). `null` when
 * nothing was priced — never the word "free".
 */
export function buyerPriceText(
  amountMinor: unknown,
  currency: unknown,
  price: unknown,
): string | null {
  const minor = Number(amountMinor)
  const code = String(currency || '').trim().toUpperCase()
  if (code && Number.isFinite(minor) && minor > 0) {
    const decimals = ZERO_DECIMAL.has(code) ? 0 : 2
    const value = minor / 10 ** decimals
    return `${code} ${value.toLocaleString('en-US', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    })}`
  }
  const raw = Number(String(price === null || price === undefined ? '' : price).replace(/[^0-9.]/g, ''))
  if (!Number.isFinite(raw) || raw <= 0) return null
  return `UGX ${groupThousands(raw)}`
}


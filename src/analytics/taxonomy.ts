/**
 * The rachett event taxonomy — the single place that says what we record.
 *
 * Every event name and every property it is allowed to carry lives here, so:
 *  - a typo like `trackEvent('prodcut_viewed')` becomes a compile error;
 *  - the shape of each event is documented instead of guessed;
 *  - the training-data exporter and the analytics report read the same list.
 *
 * Rules of the house:
 *  - snake_case names; past tense for things that happened (`bag_added`).
 *  - props carry IDs, counts, categories and money strings — **never** names,
 *    phone numbers, emails, delivery addresses or message text
 *    (see DATA_COLLECTION.md §8). Keep values to JSON scalars.
 *  - `*_viewed` = the person acted (opened it); `*_impression` = it was simply
 *    on screen. Keeping those apart is what makes funnels honest.
 *
 * NOTE: `search_performed`, `product_viewed`, `product_surveyed`, `store_visited`,
 * `category_browsed`, `order_placed` and `message_sent` are the names already
 * being written before this file existed — legacy callers keep working.
 */
export const EVENT_PROPS = {
  // ── Session & acquisition ────────────────────────────────────────────────
  session_start: ['entry', 'returning'],
  page_viewed: ['route', 'title'],
  first_touch_captured: ['had_previous'],
  signin_wall_shown: ['action', 'surface'],
  signin_wall_passed: ['action', 'surface', 'method'],
  signin_completed: ['method', 'role'],
  signup_completed: ['method', 'role'],
  signout: ['role'],
  role_selected: ['role'],

  // ── What we call a buyer ─────────────────────────────────────────────────────────────────
  // The one-time ask: where it appeared, whether we had a suggestion worth accepting, and where
  // the name they kept came from — the social account, the email, or their own typing.
  buyer_name_prompt_shown: ['hasSuggestion', 'surface'],
  buyer_name_saved: ['source', 'wasSuggestion', 'surface'],
  buyer_name_skipped: ['surface'],

  // ── Who a person is ──────────────────────────────────────────────────────────────────────
  // The one-time age & gender ask. It is required, so these two events *are* the funnel: asked
  // once, answered once, and `changed` is true when somebody corrected an answer they had already
  // given. The values are categories ("25-34", "female") — the same rule as everywhere else in
  // this file: never a name, a number or anything that identifies a person (DATA_COLLECTION §8).
  demographics_prompt_shown: ['surface'],
  demographics_answered: ['ageBand', 'gender', 'surface', 'changed'],
  // What a buyer wants to see. The optional onboarding pick: how many shelves, which ones (as one
  // pipe-separated category string), whether they skipped, and whether they changed an earlier
  // answer. Category names only — the same rule as everywhere else: no person in the props.
  interests_prompt_shown: ['surface'],
  interests_saved: ['count', 'categories', 'skipped', 'changed', 'surface'],
  store_created: ['sellerId', 'slug', 'country', 'hasLogo', 'logoSource'],
  phone_verification_sent: ['country', 'method'],
  phone_verified: ['country', 'method'],
  // ── Account strength, reminders and contact discovery ────────────────────────────────────────
  // Facts about an account, never about a person: which methods exist, whether the market is
  // phone-first, and whether a reminder was due. No number, name or email ever enters these.
  account_strength_viewed: ['methods', 'hasPhone', 'hasEmail', 'african', 'nudgeDue'],
  account_strength_prompt_shown: ['missing', 'surface', 'african', 'due'],
  account_email_added: ['method'],
  contacts_prompt_shown: ['surface'],
  // `checked` = distinct valid numbers in the request; `matched` = friends found. Neither is a
  // number, and `consent` records that the person opened the picker and shared.
  contacts_lookup_finished: ['surface', 'checked', 'matched', 'consent'],
  contacts_lookup_failed: ['surface', 'reason'],
  contacts_invite_shared: ['surface', 'channel'],

  // ── Discovery ────────────────────────────────────────────────────────────
  browse_viewed: ['category', 'storeCount'],
  feed_page_loaded: ['page', 'count'],
  category_browsed: ['category'],
  sort_changed: ['sortBy', 'surface'],
  rail_tapped: ['rail', 'position'],
  shuffle_tapped: [],
  store_visited: ['sellerId', 'slug', 'productCount', 'channel'],
  store_edited: ['sellerId', 'fields'],
  // The shop's face. Fired on every logo upload (setup or Edit Store) so we can later ask
  // the one question this feature exists to answer: do shops that look like shops stay?
  // `failed` is true when the upload itself failed — a seller who *tried* is not the same
  // as a seller who never saw the button.
  store_logo_added: ['source', 'surface', 'failed'],

  // ── Nearby (its own surface, never mixed into Browse) ────────────────────
  nearby_viewed: ['areaSet', 'rangeKm', 'sortMode', 'sellerCount'],
  nearby_results: ['count', 'sellerCount', 'areaSet', 'rangeKm', 'sortMode', 'category'],
  nearby_sort_changed: ['sortMode', 'previousSortMode', 'resultCount'],
  nearby_range_changed: ['rangeKm', 'previousRangeKm', 'preset', 'resultCount'],
  nearby_area_set: ['method', 'hadArea'],
  nearby_store_opened: ['sellerId', 'slug', 'distanceKm'],

  // ── Search ───────────────────────────────────────────────────────────────
  search_performed: ['query', 'surface', 'resultCount', 'zeroResult', 'category', 'sortBy'],
  search_suggestion_clicked: ['query', 'suggestion', 'kind', 'surface'],
  recent_search_clicked: ['query', 'surface'],
  search_cleared: ['surface', 'hadQuery'],
  // The dead end, handled: nothing matched what they typed and they tapped the correction we offered
  // from a real listing ("sneekers" → "sneakers"). The clearest signal that search failed and recovered.
  search_correction_tapped: ['query', 'suggestion', 'surface'],

  // ── Care (the tickets that make the return policy real) ──────────────────
  care_ticket_sent: ['issue', 'topic', 'photos', 'hasOrder'],
  // The top of the care funnel: how many reached the sheet, and whether they had an order to hang
  // the ticket on. (Whether it *landed* is `care_ticket_sent`, fired by `careTickets.ts`.)
  care_sheet_viewed: ['hasOrder', 'issue'],

  // ── Returns (the policy in `returnPolicy.ts`, wired to the screens) ──────
  // `return_sheet_viewed` carries the one number worth watching: `canOpen`. A buyer who reaches the
  // sheet and is told no is not a failure of the buyer — it is the window, a missing delivery date
  // or a seller decision, and each of those is our problem to see.
  return_sheet_viewed: ['orderId', 'canOpen'],
  return_requested: ['orderId', 'reason', 'fault'],
  // The buyer's own two states, and nothing else: photo sent, or the request withdrawn.
  return_updated: ['orderId', 'state'],
  // The seller's half: photos_needed · approved · declined · refunded · completed.
  return_decided: ['orderId', 'state', 'hasNote'],
  returns_viewed: ['count', 'openReturns'],

  // ── History (Browse's own list and Nearby's own list — never merged, never an account) ──
  // `bucket` is the interval it was opened from: today · yesterday · past 3 days · this week ·
  // last week · this month · last month.
  history_entry_opened: ['surface', 'bucket'],
  history_cleared: ['surface', 'count'],

  // ── Products ─────────────────────────────────────────────────────────────
  product_impression: ['productId', 'sellerId', 'surface', 'position'],
  product_viewed: ['productId', 'sellerId', 'sellerSlug', 'surface', 'position', 'category'],
  product_surveyed: ['productId', 'sellerId', 'sellerSlug', 'surface'],
  product_previewed: ['productId', 'imageIndex'],
  product_shared: ['productId', 'sellerId', 'channel', 'surface'],
  product_out_of_stock_seen: ['productId', 'sellerId'],

  // ♥ Likes — universal, one vote per account. `source` says whether the vote came from a
  // card tap or the post-purchase "Did you love it?" prompt.
  product_liked: ['productId', 'sellerId', 'surface', 'source'],
  product_unliked: ['productId', 'sellerId', 'surface', 'source'],

  // The details sheet: the whole product (photos, colour, size) and Buy, without a page load.
  // `closed` is the honest half — `action: 'none'` is someone who looked and left, and
  // `dwellMs` is how long it held them. Compare sheet → order latency with store → order.
  product_sheet_opened: ['productId', 'sellerId', 'surface', 'hasVariants'],
  product_sheet_closed: ['productId', 'surface', 'dwellMs', 'action'],

  // ── Comments on a product (reviews) ──────────────────────────────────────────────────────
  // Written only after delivery, by a buyer the order itself proves. `score` is the star they
  // tapped (1–5: the rating itself, in the event, so the spread is available without reading a
  // single comment), `tags` are the tapped chips (so the *content* of feedback is countable, not
  // just its volume), and `edited` means they corrected their own comment — the counters move by
  // the difference.
  review_posted: ['productId', 'sellerId', 'score', 'hasText', 'hasPhoto', 'tagCount', 'edited', 'surface'],
  // The form itself: opened where, and whether the buyer was even allowed to write (eligibility).
  review_form_opened: ['productId', 'sellerId', 'surface', 'eligible'],
  // The comment list being read — `count` is how many comments it had when they looked.
  review_comments_seen: ['productId', 'count', 'surface'],
  // Asking for a rating, on whichever surface the buyer happens to be (`inbox` = the receipt bubble,
  // `inbox-thread` = under a thread's composer, `orders` = the fallback card on My Orders). Shown vs.
  // answered is the whole question these surfaces exist to answer, and `orderRef` rides along so a
  // support conversation can find the order that was asked about.
  review_prompt_shown: ['productId', 'sellerId', 'surface', 'orderRef'],
  review_prompt_answered: ['productId', 'sellerId', 'surface', 'score'],
  // The seller's own nudge, from their orders screen. `delivered` is whether the ask reached the
  // buyer's chat — false means the seller was told it did not, which is the one failure worth
  // watching here.
  review_requested: ['orderId', 'productId', 'delivered'],

  // ── Bag (the only "save" we have today) ──────────────────────────────────
  bag_opened: ['size'],
  bag_added: ['productId', 'sellerId', 'price', 'surface', 'bagSize'],
  bag_removed: ['productId', 'sellerId', 'price', 'surface', 'bagSize'],
  bag_quantity_changed: ['productId', 'from', 'to'],
  bag_cleared: ['size'],
  bag_abandoned: ['size', 'idleMinutes'],
  checkout_started: ['size', 'sellerCount'],
  // The empty bag, which used to be the only screen in the app that just said "no".
  // `shown` says what the page managed to offer (`near` = the shelf came from shops within reach of
  // their area), and the two taps separate the shelves that mean different things: their own trail
  // working vs. us having to choose for them.
  bag_empty_shelf_shown: ['recentCount', 'suggestionCount', 'near'],
  bag_empty_recent_opened: ['productId', 'hasSlug'],
  bag_empty_suggestion_opened: ['productId', 'why'],

  // ── Messaging ────────────────────────────────────────────────────────────
  conversation_opened: ['conversationId', 'counterpartRole', 'threadType', 'unread'],
  message_sent: ['conversationId', 'senderRole', 'productId', 'sellerId', 'hasPhoto', 'isQuickReply', 'length', 'surface', 'channel'],
  seller_first_response: ['conversationId', 'latencyMinutes', 'productId'],
  // Drafts: typed but never sent. `resumed` fires when an Inbox draft row is opened.
  message_draft_started: ['conversationId', 'surface', 'productId', 'sellerId', 'length'],
  message_draft_resumed: ['conversationId', 'surface', 'ageMinutes'],
  message_draft_abandoned: ['conversationId', 'surface', 'length'],
  quick_reply_created: ['count', 'length'],
  image_uploaded: ['kind', 'surface', 'failed'],

  // ── Orders ───────────────────────────────────────────────────────────────
  order_placed: ['orderId', 'productId', 'sellerId', 'price', 'quantity', 'bagSize', 'channel', 'surface'],
  order_viewed: ['orderId', 'status'],
  // The buyer's own orders list — how many orders they saw gathered in one place.
  buyer_orders_viewed: ['count'],
  order_status_changed: ['orderId', 'from', 'to', 'latencyMinutes', 'productId'],
  order_deleted: ['orderId', 'status'],
  // Reserved for the buyer-side actions that don't exist yet (plan M5 — they
  // need an order-update rule only a seller has today):
  order_cancelled: ['orderId', 'by', 'reason'],
  order_completed: ['orderId', 'by', 'latencyMinutes'],
  // The To-deliver card's **Message** button: a shop writing to the buyer about an order it has
  // already accepted — the step between "yes" and the parcel being handed over.
  order_message_opened: ['orderId', 'productId'],

  // The post-purchase ♥ question, asked on a delivered row of My Orders — the product's own like
  // tally, not a comment. `answer: 'no'` is the only place a "not loved" ever shows up; nothing
  // public is written for it. (The star rating has its own events above.)
  love_prompt_shown: ['orderId', 'productId'],
  love_prompt_answered: ['orderId', 'productId', 'answer'],

  // ── Seller operations ────────────────────────────────────────────────────
  product_created: ['productId', 'category', 'hasImage', 'price'],
  product_updated: ['productId', 'fields'],
  product_deleted: ['productId'],
  stock_toggled: ['productId', 'outOfStock'],
  published_toggled: ['productId', 'published'],
  bulk_upload_finished: ['count', 'failed'],
  store_link_copied: ['sellerId', 'surface'],
  store_shared: ['sellerId', 'channel', 'surface'],
  qr_viewed: ['sellerId'],
  // The Marketing page: one door, and what a seller does inside it. `product_link_copied` is the
  // sibling of `store_link_copied` for a single product; the QR is counted where it is made, in the
  // seller's head, because that is the number that predicts a parcel coming back.
  marketing_opened: ['productCount'],
  product_link_copied: ['productId', 'sellerId', 'surface'],
  qr_downloaded: ['sellerId', 'surface'],
  qr_printed: ['sellerId', 'surface'],
  promote_card_used: ['card', 'surface'],
  feedback_submitted: ['category', 'role', 'source'],
  // The after-use ask: shown, dismissed, and whether it earned an answer.
  feedback_prompt_shown: ['actions'],
  feedback_prompt_dismissed: ['actions'],

  // ── Health ───────────────────────────────────────────────────────────────
  error_shown: ['kind', 'message'],
} as const

export type EventName = keyof typeof EVENT_PROPS
/** Values an event property may hold — JSON scalars only. */
export type EventPropValue = string | number | boolean | null | undefined
export type EventProps = Record<string, EventPropValue>

export function isKnownEvent(name: string): name is EventName {
  return Object.prototype.hasOwnProperty.call(EVENT_PROPS, name)
}

/** Vite injects `import.meta.env`; guard so plain Node (tests, scripts) is fine. */
const isDev = Boolean(import.meta.env?.DEV)

/**
 * Keeps only the properties this event may carry. Unknown keys are dropped
 * (and logged in dev), so one stray field can never quietly reshape the
 * event lake.
 */
export function pickAllowedProps(name: EventName, props?: EventProps): EventProps {
  if (!props) return {}
  const allowed: readonly string[] = EVENT_PROPS[name]
  const out: EventProps = {}
  for (const key of allowed) {
    const value = props[key]
    if (value !== undefined) out[key] = value
  }
  const dropped = Object.keys(props).filter(key => !allowed.includes(key))
  if (dropped.length > 0 && isDev) {
    console.warn(`[analytics] ${name}: dropped prop(s) not in the taxonomy →`, dropped)
  }
  return out
}

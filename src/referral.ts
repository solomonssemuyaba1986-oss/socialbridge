/**
 * The words a seller's link carried, kept until an order can be filed under them.
 *
 * `analytics/source.ts` already answers "which channel was this visit?" for
 * analytics, and `detectPlatform` writes that answer onto an order as
 * `sourcePlatform: 'Instagram'`. That is a good, coarse answer — but it loses the
 * two words a seller's own marketing page hands out: `utm_campaign` (which shop)
 * and `utm_content` (which listing). Both are written by
 * `rachett/lib/services/marketing_links.dart`, and both are what the seller's
 * "Doors that brought orders" count reads back.
 *
 * So this module is deliberately dumb and literal: it copies the four `utm_*`
 * words onto the order exactly as they arrived, lowercased and capped, and it
 * never invents one. An order with no words gets no fields — a query for
 * `utmSource == "instagram"` should not have to also exclude `""`.
 *
 * **Why storage.** The words arrive on the landing URL (`/store/keiko?utm_…`)
 * and the buyer may browse for ten minutes before checking out, by which time
 * the address bar says `/checkout`. `rememberReferral()` runs once, at load, and
 * keeps the first set of words for the rest of the tab (sessionStorage, so a new
 * visit with no link is never credited to last week's post). Every checkout then
 * reads them through `referralFields()`.
 */

export type ReferralWords = {
  /** `utm_source` — the app the seller posted in (`instagram`). */
  source: string
  /** `utm_medium` — `social` or `messaging`. */
  medium: string
  /** `utm_campaign` — which campaign; our links put the shop's handle here. */
  campaign: string
  /** `utm_content` — which listing, when the link points at one. */
  content: string
}

/** Long enough for any real word, short enough that a hostile link cannot bloat a document. */
const MAX_WORD = 80

/** One key per tab: the door that brought this visit, not the last one ever. */
const STORAGE_KEY = 'rachett.referral'

const EMPTY: ReferralWords = { source: '', medium: '', campaign: '', content: '' }

function clean(value: string | null): string {
  if (!value) return ''
  return value.trim().toLowerCase().slice(0, MAX_WORD)
}

/** The words on this exact query string. `?source=` counts as `utm_source`, the same as `detectSource`. */
export function wordsFrom(search: string): ReferralWords {
  const params = new URLSearchParams(search)
  const source = params.get('utm_source') || params.get('source')
  return {
    source: clean(source),
    medium: clean(params.get('utm_medium')),
    campaign: clean(params.get('utm_campaign')),
    content: clean(params.get('utm_content')),
  }
}

/** Did the link say anything at all? */
export function isBlank(words: ReferralWords): boolean {
  return !words.source && !words.medium && !words.campaign && !words.content
}

function readStored(): ReferralWords {
  if (typeof window === 'undefined') return EMPTY
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY)
    if (!raw) return EMPTY
    const parsed = JSON.parse(raw) as Partial<ReferralWords>
    return {
      source: clean(parsed.source ?? ''),
      medium: clean(parsed.medium ?? ''),
      campaign: clean(parsed.campaign ?? ''),
      content: clean(parsed.content ?? ''),
    }
  } catch {
    // A private-mode browser or a corrupt value must not break checkout.
    return EMPTY
  }
}

/**
 * Called once, before the first render: keeps the words this visit arrived with.
 *
 * Two rules, both of them lessons from last-click attribution:
 *  - words already stored win, so a buyer who clicks around the market does not
 *    overwrite where they came from with the page they happen to be on;
 *  - a visit that arrives with no words stores nothing, so a typed address is
 *    never credited to an earlier post.
 */
export function rememberReferral(search?: string): ReferralWords {
  if (typeof window === 'undefined') return EMPTY
  const stored = readStored()
  if (!isBlank(stored)) return stored
  const landed = wordsFrom(search ?? window.location.search)
  if (isBlank(landed)) return EMPTY
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(landed))
  } catch {
    // Storage refused (private mode, quota): the words are still returned, and
    // the order placed on this very page still gets them.
  }
  return landed
}

/** The words to write onto an order right now: what the tab remembers, else what the URL says. */
export function currentReferral(search?: string): ReferralWords {
  const stored = readStored()
  if (!isBlank(stored)) return stored
  return wordsFrom(search ?? (typeof window === 'undefined' ? '' : window.location.search))
}

/**
 * The order fields for the door this buyer came through, ready to spread into a
 * `setDoc`. Absent words are absent fields.
 *
 * Names match rachett's `SellerOrder` model exactly (`utmSource`, `utmMedium`,
 * `utmCampaign`, `utmContent`), because the phone's marketing page counts them.
 */
export function referralFields(search?: string): Record<string, string> {
  const words = currentReferral(search)
  return {
    ...(words.source ? { utmSource: words.source } : {}),
    ...(words.medium ? { utmMedium: words.medium } : {}),
    ...(words.campaign ? { utmCampaign: words.campaign } : {}),
    ...(words.content ? { utmContent: words.content } : {}),
  }
}

import type { CSSProperties } from 'react'
import {
  formatRatingValue,
  hasRating,
  isTopRated,
  ratingCountLabel,
  sellerRatingOf,
  TOP_RATED_LABEL,
  TOP_RATED_MIN_AVG,
  TOP_RATED_MIN_COUNT,
  type RatingSource,
} from './sellerRatingUtils'

const green = '#adff2f'

/** The Top rated words: solid rachett green, dark ink on it, the same shape the phone draws. */
const topRatedStyle: CSSProperties = {
  background: green,
  color: '#000',
  borderRadius: '999px',
  padding: '1px 9px',
  fontSize: '11px',
  fontWeight: 900,
  letterSpacing: '0.2px',
  whiteSpace: 'nowrap',
  lineHeight: 1.6,
}

type Props = {
  /**
   * Anything carrying the shop's two fields: the seller document itself, a product row a caller has
   * joined the shop onto, a store tile. Nothing renders when the shop has no rating yet.
   */
  source?: RatingSource | null
  /** `pill` — the bordered chip a card wears · `line` — plain words, for one place with room. */
  variant?: 'pill' | 'line'
  /**
   * Show the tally beside the stars. `false` leaves `★ 4.7` alone — a product card showing a
   * *shop's* rollup may quote the average (it is the shop's name on that row) but not the shop's
   * count, which is a number about every listing the shop has, not this one.
   */
  showCount?: boolean
  /** The noun being counted, singular: "buyer rating" → "12 buyer ratings". `line` only. */
  word?: string
  style?: CSSProperties
}

/**
 * A rating, drawn one way — `★ 4.7 (12)` on a card, `★ 4.7 · 12 buyer ratings` on the storefront.
 *
 * One component, so the same shop can never be ★ 4.7 on Browse and 4.8 in its own shop: the number
 * comes from the seller document (`recomputeSellerRating`, Cloud Functions), the reading rule from
 * `sellerRatingUtils.ts`, and the shape from here. Nothing is drawn for a shop nobody has rated —
 * an absent average beats an invented 0.0.
 *
 * `source` is whatever carries the two fields. For a shop that is the seller document; a product
 * card hands over the listing's *own* counters first (`cardRatingSource`), and only says "shop" when
 * the listing has no stars of its own.
 */
function SellerRating({ source, variant = 'pill', showCount = true, word = 'rating', style }: Props) {
  const rating = sellerRatingOf(source)
  if (!hasRating(rating)) return null
  const value = formatRatingValue(rating.avg)

  if (variant === 'line') {
    // The one place with room for the words: the storefront's trust line. A card
    // keeps the pill alone -- "Top rated" on every tile would be a word repeated
    // until it stopped being read, and the claim belongs to the shop, not to the
    // listing a card happens to be showing.
    const top = isTopRated(rating)
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', ...style }}>
        <span style={{ color: green, fontSize: '15px', fontWeight: 800 }}>
          ★ {value} · {ratingCountLabel(rating.count, word)}
        </span>
        {top && (
          <span
            title={`${TOP_RATED_MIN_AVG} stars or more, from at least ${TOP_RATED_MIN_COUNT} ${word}s`}
            style={topRatedStyle}
          >
            {TOP_RATED_LABEL}
          </span>
        )}
      </span>
    )
  }

  return (
    <span
      title={showCount ? `${value} out of 5, from ${ratingCountLabel(rating.count, word)}` : `${value} out of 5`}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 3,
        flexShrink: 0,
        background: 'rgba(173,255,47,0.10)',
        border: `1px solid ${green}`,
        color: green,
        borderRadius: '999px',
        padding: '1px 7px',
        fontSize: '11px',
        fontWeight: 800,
        lineHeight: 1.6,
        whiteSpace: 'nowrap',
        ...style,
      }}
    >
      ★ {value}
      {showCount && <span style={{ color: '#999', fontWeight: 700 }}>({rating.count})</span>}
    </span>
  )
}

export default SellerRating

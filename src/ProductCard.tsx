import { useRef, useState } from 'react'
import { cardRatingSource, formatBagCount, green, productImages, type CardProduct } from './productCardUtils'
import { NEW_SELLER_LABEL } from './sellerAge'
import { useDataSaver } from './dataSaverLive'
import LikePill from './LikePill'
import SellerRating from './SellerRating'
import { useImpression } from './analytics/useImpression'

type Props = {
  p: CardProduct
  /** Pinned to the top-left of the photo — "1.3 km" or "~3 km" when approximate. */
  distanceLabel?: string
  /**
   * The shop opened within the last three days (`sellerAge.ts`). A white badge on the photo — the
   * quiet, factual counterpart to the seller's own "New on rachett" line, and a reason to look at
   * a shop nobody has rated yet rather than scroll past it.
   */
  newSeller?: boolean
  inBag: boolean
  bagged: number
  isMine?: boolean
  /** True when you have unsent words waiting for this seller — the card says so. */
  hasDraft?: boolean
  /** ♥ Have *you* voted for it (the tally itself is global). */
  liked?: boolean
  /** ♥ The universal tally, shown far right of the name. */
  likeCount?: number
  /** Omit for your own product — nobody may love their own listing. */
  onToggleLike?: () => void
  /** Which page this card is on — stamped on impressions and taps. */
  surface?: string
  onOpen: () => void
  /** Kept for callers that already pass it; the card's double-tap is the ♥ now. */
  onPreview?: () => void
  /** Opens the details sheet — colour, size, all the photos, and Buy, without a page load. */
  onDetails: () => void
  onToggleBag: () => void
  onMessage: () => void
  onOrder: () => void
  /** Out of stock only: leave a request in the chat for the seller to notify them. */
  onNotifyBack?: () => void
}

/**
 * The product card used on Browse and Nearby — same bag toggle, swipeable
 * photos ("2/3" counter), seller line and Message / Buy Now buttons.
 * Nearby simply passes a `distanceLabel` so each card shows how far it is.
 */
function ProductCard({
  p,
  distanceLabel,
  newSeller,
  inBag,
  bagged,
  isMine,
  hasDraft,
  liked,
  likeCount,
  onToggleLike,
  surface = 'nearby',
  onOpen,
  onDetails,
  onToggleBag,
  onMessage,
  onOrder,
  onNotifyBack,
}: Props) {
  // Counts one `product_impression` the moment this card is half on screen.
  const cardRef = useRef<HTMLDivElement | null>(null)
  useImpression(cardRef, { productId: p.id, sellerId: p.sellerId }, { surface })
  const saver = useDataSaver()
  const [imgIndex, setImgIndex] = useState(0)
  const swipeStart = useRef<{ x: number; y: number } | null>(null)
  const suppressClick = useRef(false)
  const clickTimer = useRef<number | null>(null)
  const imgs = productImages(p)
  const idx = Math.min(imgIndex, Math.max(0, imgs.length - 1))
  /**
   * Where the left-hand stack ends: 📍 distance first, then 📝 Draft, then this badge. Computed
   * rather than guessed so the three can never sit on top of each other on a card that has all
   * of them.
   */
  const newSellerTop = 6 + (distanceLabel ? 24 : 0) + (hasDraft ? 24 : 0)
  /** The one rating pill this card wears: the listing's own stars, else the shop's (see the util). */
  const stars = cardRatingSource(p)

  /**
   * Single tap → open the store. Double tap → ♥, the gesture people already use on social apps.
   *
   * A buyer's own listing has nothing to love, so a double tap there simply opens it. The short
   * timer is what lets one tap still mean one thing: a second tap inside 240 ms cancels the store
   * navigation and becomes a like instead.
   */
  const handleCardClick = () => {
    if (clickTimer.current !== null) {
      window.clearTimeout(clickTimer.current)
      clickTimer.current = null
      if (!isMine && onToggleLike) onToggleLike()
      else onOpen()
      return
    }
    clickTimer.current = window.setTimeout(() => {
      clickTimer.current = null
      onOpen()
    }, 240)
  }

  return (
    <div
      ref={cardRef}
      style={{
        background: '#1a1a1a',
        borderRadius: '12px',
        overflow: 'hidden',
        border: '1px solid #222',
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <div onClick={handleCardClick} style={{ cursor: 'pointer', position: 'relative' }}>
        {distanceLabel && (
          <div style={{ position: 'absolute', top: '6px', left: '6px', background: 'rgba(0,0,0,0.7)', color: green, border: `1px solid ${green}`, padding: '2px 7px', borderRadius: '8px', fontSize: '11px', fontWeight: '800', zIndex: 2, backdropFilter: 'blur(4px)', lineHeight: 1.4, whiteSpace: 'nowrap' }}>
            📍 {distanceLabel}
          </div>
        )}
        {hasDraft && (
          <div style={{ position: 'absolute', top: distanceLabel ? '30px' : '6px', left: '6px', background: 'rgba(0,0,0,0.7)', color: '#b026ff', border: '1px solid #b026ff', padding: '2px 7px', borderRadius: '8px', fontSize: '11px', fontWeight: '800', zIndex: 2, backdropFilter: 'blur(4px)', lineHeight: 1.4, whiteSpace: 'nowrap' }}>
            📝 Draft
          </div>
        )}
        {newSeller && !isMine && (
          <div
            title="This shop opened in the last three days"
            style={{ position: 'absolute', top: newSellerTop, left: '6px', background: '#fff', color: '#000', padding: '2px 7px', borderRadius: '8px', fontSize: '11px', fontWeight: 900, letterSpacing: '0.2px', zIndex: 2, lineHeight: 1.4, whiteSpace: 'nowrap', boxShadow: '0 1px 4px rgba(0,0,0,0.35)', textTransform: 'uppercase' }}
          >
            {NEW_SELLER_LABEL}
          </div>
        )}
        <button
          onClick={(e) => { e.stopPropagation(); onToggleBag() }}
          style={{ position: 'absolute', top: '6px', right: '6px', background: inBag ? '#1a3a1a' : 'rgba(0,0,0,0.65)', color: '#fff', border: inBag ? `1px solid ${green}` : '1px solid rgba(255,255,255,0.25)', borderRadius: '8px', padding: '2px 7px', cursor: 'pointer', fontSize: '11px', fontWeight: '700', zIndex: 2, display: 'flex', alignItems: 'center', gap: '3px', backdropFilter: 'blur(4px)', lineHeight: 1.4, whiteSpace: 'nowrap' }}
        >
          🛍️ {formatBagCount(bagged)}
        </button>
        {(p.salesCount || 0) > 0 && (
          <div style={{ position: 'absolute', top: '30px', right: '6px', background: 'rgba(0,0,0,0.65)', color: '#fff', border: '1px solid rgba(173,255,47,0.4)', borderRadius: '8px', padding: '2px 7px', fontSize: '11px', fontWeight: '700', zIndex: 2, display: 'flex', alignItems: 'center', gap: '3px', backdropFilter: 'blur(4px)', lineHeight: 1.4, whiteSpace: 'nowrap' }}>
            ✓ {formatBagCount(p.salesCount || 0)} bought
          </div>
        )}

        {imgs.length <= 1 ? (
          <img
            src={saver.image(imgs[0] || 'https://placehold.co/300x200/1a1a1a/333333')}
            alt={p.name}
            /* The saver already decided the width; the browser still gets told it may wait. */
            loading="lazy" decoding="async"
            style={{ width: '100%', height: 160, objectFit: 'cover', display: 'block', opacity: p.outOfStock ? 0.5 : 1 }}
          />
        ) : (
          <div
            onPointerDown={(e) => { swipeStart.current = { x: e.clientX, y: e.clientY } }}
            onPointerUp={(e) => {
              const s = swipeStart.current
              swipeStart.current = null
              if (s && Math.abs(e.clientX - s.x) > 10 && Math.abs(e.clientX - s.x) > Math.abs(e.clientY - s.y)) {
                suppressClick.current = true
              }
            }}
            onClick={(e) => {
              if (suppressClick.current) {
                suppressClick.current = false
                e.stopPropagation()
              }
            }}
            onScroll={(e) => {
              const el = e.currentTarget
              const i = Math.round(el.scrollLeft / el.clientWidth)
              setImgIndex(prev => (prev === i ? prev : i))
            }}
            style={{ display: 'flex', overflowX: 'auto', scrollSnapType: 'x mandatory', cursor: 'pointer', position: 'relative' }}
          >
            {imgs.map((img, i) => (
              <img
                key={`${p.id}-${i}`}
                src={saver.image(img)}
                alt={p.name}
                draggable={false}
                /* The photo on screen loads now; the ones behind a swipe wait until they are asked for.
                   That alone is most of the saving on a feed of four-photo products. */
                loading={i === 0 ? 'eager' : 'lazy'}
                decoding="async"
                style={{ width: '100%', flex: '0 0 100%', height: 160, objectFit: 'cover', scrollSnapAlign: 'start', opacity: p.outOfStock ? 0.5 : 1 }}
              />
            ))}
            <div style={{ position: 'absolute', bottom: '6px', right: '6px', background: 'rgba(0,0,0,0.6)', color: '#fff', padding: '2px 7px', borderRadius: '12px', fontSize: '10px', fontWeight: '700', zIndex: 2, backdropFilter: 'blur(4px)', lineHeight: 1.4 }}>
              {idx + 1}/{imgs.length}
            </div>
          </div>
        )}

        <div style={{ padding: '12px' }}>
          {/* The name on the left, the ♥ pinned to the far right of the same line. */}
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, marginBottom: 4 }}>
            <p style={{ margin: 0, flex: 1, minWidth: 0, fontWeight: '700', fontSize: '14px', color: '#fff', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</p>
            <LikePill liked={Boolean(liked)} count={likeCount || 0} onToggle={isMine ? undefined : onToggleLike} />
          </div>
          {/* The shop's name, and one pill beside it: the listing's own stars when buyers have rated
              this listing, the shop's when they have not — never two. The tally rides along only
              when the number is the listing's own; a shop's count is the shop's, and this card is
              not the place to claim it. */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, margin: '0 0 8px', minWidth: 0 }}>
            <span style={{ color: '#555', fontSize: '12px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.businessName}</span>
            <SellerRating source={stars} showCount={stars.own} />
          </div>
          {/* Price on the left, Details on the right — one tap to the whole product, and
              the page never leaves. */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <p style={{ margin: 0, fontWeight: '800', color: green, fontSize: '14px' }}>UGX {p.price}</p>
            <button
              onClick={(e) => { e.stopPropagation(); onDetails() }}
              aria-label={`See details for ${p.name}`}
              style={{ flexShrink: 0, padding: '4px 10px', background: '#222', color: '#ddd', border: '1px solid #333', borderRadius: '999px', fontSize: '11px', fontWeight: '700', cursor: 'pointer', whiteSpace: 'nowrap', lineHeight: 1.5 }}
            >
              ⓘ Details
            </button>
          </div>
        </div>
      </div>

      {!p.outOfStock && (isMine ? (
        <div style={{ padding: '0 12px 12px' }}>
          <div style={{ padding: '8px', background: '#111', color: '#666', borderRadius: '8px', fontSize: '11px', textAlign: 'center', border: '1px dashed #333' }}>
            This is your product
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', gap: '6px', padding: '0 12px 12px' }}>
          <button
            onClick={(e) => { e.stopPropagation(); onMessage() }}
            style={{ flex: 1, padding: '8px', background: '#222', color: '#fff', border: '1px solid #333', borderRadius: '8px', fontWeight: '700', cursor: 'pointer', fontSize: '12px' }}
          >
            💬 Message
          </button>
          <button
            onClick={(e) => { e.stopPropagation(); onOrder() }}
            style={{ flex: 1, padding: '8px', background: green, color: '#000', border: 'none', borderRadius: '8px', fontWeight: '700', cursor: 'pointer', fontSize: '12px' }}
          >
            Buy Now
          </button>
        </div>
      ))}

      {p.outOfStock && (
        <div style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.76)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontWeight: 700, fontSize: '13px', textAlign: 'center', padding: '10px' }}>
          <div>
            <div style={{ marginBottom: 8 }}>Out of Stock</div>
            {!isMine && onNotifyBack && (
              <button
                onClick={e => { e.stopPropagation(); onNotifyBack() }}
                style={{ padding: '8px 12px', background: green, color: '#000', border: 'none', borderRadius: 999, fontWeight: 800, cursor: 'pointer', fontSize: 11.5 }}
              >
                🔔 Notify me if back
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export default ProductCard

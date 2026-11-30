import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { doc, getDoc, setDoc } from 'firebase/firestore'
import { db, auth } from './firebase'
import { useBuyerOrders, type BuyerOrder } from './useBuyerOrders'
import { countNewOrders, isOrderNew, orderAge, orderTotal, wasUpdatedAfterPlacing } from './buyerOrderUtils'
import {
  BUYER_TABS,
  SHOWN_BUYER_TABS,
  buyerHeadline,
  buyerReference,
  buyerStatusOf,
  buyerTabCounts,
  buyerTabEmpty,
  buyerTabOf,
  isDeliveredBuyerOrder,
  type BuyerTabCounts,
  type BuyerTabKey,
  type BuyerTone,
} from './buyerTabs'
import { green, toMillis } from './productCardUtils'
import { useBag } from './useBag'
import { variantLabel } from './productSheetUtils'
import { lineVariantWords, orderLinesOf, orderLinesTotal } from './orderLines'
import ReviewForm from './ReviewForm'
import RatePrompt from './RatePrompt'
import ReceivedButton from './ReceivedButton'
import { getMyReview, markRatingAsked, wasRatingAsked } from './useProductReviews'
import { canReview, shouldNudgeRating, type Review } from './reviewUtils'
import { useProductLikes } from './useProductLikes'
import LikePill from './LikePill'
import LovePrompt from './LovePrompt'
import { notify } from './notifications'
import { trackEvent } from './analytics'
import { returnIsOpen, returnStateWords } from './returnPolicy'
import { deliveredAtMsOf, returnLineForOrder } from './returnView'
import { useNow } from './useNow'
import ReturnSheet from './ReturnSheet'
import GuestOrderActions from './GuestOrderActions'
import { guestLabel, isGuestNow } from './guest'

/**
 * The pill's colours, by what the buyer is owed rather than by the status word — the phone's
 * `OrderTone` as four tones, so the same status never wears two colours across the two apps.
 */
const TONES: Record<BuyerTone, { bg: string; fg: string; border: string }> = {
  /** The shop has said nothing yet. */
  pending: { bg: '#1a1a1a', fg: '#999', border: '#333' },
  /** Confirmed, packed or on the way. */
  moving: { bg: '#0d1a26', fg: '#3399ff', border: '#1d3a4a' },
  /** Handed over. */
  done: { bg: '#12210d', fg: green, border: '#2f4a1a' },
  /** Called off — by the buyer, the shop, or the shelf. */
  dead: { bg: '#241010', fg: '#ff6b6b', border: '#4a1d1d' },
}

/** ↩️ A return speaks in its own tones (`returnStateWords`) — waiting, good, bad or done. */
const RETURN_TONES: Record<'waiting' | 'good' | 'bad' | 'done', { bg: string; fg: string; border: string }> = {
  waiting: { bg: '#241f0c', fg: '#ffcc33', border: '#4a3d12' },
  good: { bg: '#12210d', fg: green, border: '#2f4a1a' },
  bad: { bg: '#241010', fg: '#ff6b6b', border: '#4a1d1d' },
  done: { bg: '#1a1a1a', fg: '#888', border: '#333' },
}

export interface ShopInfo {
  name: string
  slug: string
  logo: string
}

/** Firestore timestamps → plain milliseconds, in the shape the order helpers expect. */
function orderChangedTimes(order: BuyerOrder): { createdAt: number; updatedAt: number } {
  const placedMs = toMillis(order.createdAt) ?? 0
  return { createdAt: placedMs, updatedAt: toMillis(order.updatedAt) ?? placedMs }
}

interface NoticeProps {
  icon: string
  title: string
  body: string
  action?: { label: string; onClick: () => void }
}

/** The one card used for "no orders", "couldn't load", "setting switched off". */
function Notice({ icon, title, body, action }: NoticeProps) {
  return (
    <div style={{ background: '#1a1a1a', border: '1px solid #262626', borderRadius: 14, padding: '28px 20px', textAlign: 'center' }}>
      <div style={{ fontSize: 30, marginBottom: 10 }}>{icon}</div>
      <p style={{ margin: '0 0 6px', fontWeight: 800, fontSize: 16, color: '#fff' }}>{title}</p>
      <p style={{ margin: '0 auto 16px', color: '#888', fontSize: 13, maxWidth: 460, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{body}</p>
      {action && (
        <button
          onClick={action.onClick}
          style={{ padding: '11px 20px', background: green, color: '#000', border: 'none', borderRadius: 10, fontWeight: 800, fontSize: 14, cursor: 'pointer' }}
        >
          {action.label}
        </button>
      )}
    </div>
  )
}

/**
 * 📦 My Orders — every order this buyer has placed, from every shop, in one list.
 *
 * The seller already had an orders screen (`/orders`); the buyer had to dig through chats.
 * Read-only on purpose: nothing here changes an order, so no safety rule had to be widened.
 */
function BuyerOrders() {
  const navigate = useNavigate()
  const { orders, loading, error, hasMore, loadMore, reload } = useBuyerOrders()
  const { addToBag, isInBag } = useBag()
  const { isLiked, toggleLike } = useProductLikes()
  /** Which of the phone's five shelves is showing. `all` first: a buyer wants their whole list. */
  const [tab, setTab] = useState<BuyerTabKey>('all')
  const [shops, setShops] = useState<Map<string, ShopInfo>>(new Map())
  /**
   * When this person last opened their orders. Read **first**, then moved forward — so the
   * dots they see right now describe their previous visit instead of vanishing under them.
   */
  const [seenAt, setSeenAt] = useState(0)
  /** The order whose comment form is open, and the comment they already wrote (edit mode). */
  const [reviewTarget, setReviewTarget] = useState<{ order: BuyerOrder; existing: Review | null } | null>(null)
  /** Order ids we just commented on, so the row says so without another read. */
  const [commented, setCommented] = useState<string[]>([])
  const [reviewBusy, setReviewBusy] = useState('')
  /** The order whose ↩️ sheet is open — the return, and the way out to rachett care. */
  const [returnTarget, setReturnTarget] = useState<BuyerOrder | null>(null)
  const uid = auth.currentUser?.uid || ''

  /**
   * 📦 **I got it** — written on the row itself, then two things follow.
   *
   * The list is reloaded so the row stops asking (the tick is write-once), and the **optional**
   * comment form opens on the very order it was about: a buyer who has the thing in their hands is
   * exactly the person whose words are worth reading. They may close it without a word — the rating
   * itself is one tap and the comment is theirs to skip.
   */
  const handleReceived = (order: BuyerOrder, receivedAt: number) => {
    void reload()
    if (!order.productId || !order.sellerId) return
    void openReview({ ...order, receivedAt })
  }

  /**
   * Opening the form: the order's own status decides whether they may write at all (delivered
   * only, or the buyer's own **I got it**), and one read finds a comment they already made so it
   * opens ready to edit.
   */
  const openReview = async (order: BuyerOrder) => {
    if (!order.productId || !order.sellerId || reviewBusy) return
    setReviewBusy(order.id)
    try {
      const existing = await getMyReview(order.sellerId, order.productId)
      const gate = canReview({
        orderStatus: order.status,
        receivedAt: Number(order.receivedAt || 0),
        alreadyReviewed: Boolean(existing),
        isSeller: order.sellerId === uid,
      })
      if (!gate.ok && !existing) {
        alert(gate.reason)
        return
      }
      setReviewTarget({ order, existing })
    } finally {
      setReviewBusy('')
    }
  }

  useEffect(() => {
    if (!uid) return
    let cancelled = false
    getDoc(doc(db, 'users', uid))
      .then(snap => {
        if (cancelled) return
        setSeenAt(Number(snap.data()?.ordersSeenAt) || 0)
        // Next visit compares against now.
        return setDoc(doc(db, 'users', uid), { ordersSeenAt: Date.now() }, { merge: true })
      })
      .catch(err => console.warn('Could not read when the orders were last seen:', err))
    return () => { cancelled = true }
  }, [uid])

  /** One read per *distinct* shop (usually a handful), remembered for the rest of the visit. */
  useEffect(() => {
    const wanted = [...new Set(orders.map(o => o.sellerId))].filter(id => id && !shops.has(id))
    if (wanted.length === 0) return
    let cancelled = false
    Promise.all(wanted.map(async id => {
      try {
        const data = (await getDoc(doc(db, 'sellers', id))).data() || {}
        return {
          id,
          info: {
            name: (data.businessName as string) || 'Shop',
            slug: (data.slug as string) || '',
            logo: (data.logoUrl as string) || '',
          },
        }
      } catch {
        // A shop that no longer exists must not break the whole list.
        return { id, info: { name: 'Shop', slug: '', logo: '' } }
      }
    })).then(found => {
      if (cancelled) return
      setShops(prev => {
        const next = new Map(prev)
        found.forEach(({ id, info }) => next.set(id, info))
        return next
      })
    })
    return () => { cancelled = true }
  }, [orders, shops])

  /** One walk for the chips, so a count can never disagree with the list beneath it. */
  const counts = useMemo(() => buyerTabCounts(orders), [orders])
  const visible = useMemo(() => orders.filter(o => buyerTabOf(o) === tab), [orders, tab])
  /** Orders that changed (or arrived) since this person last opened the page. */
  const updatedCount = countNewOrders(orders.map(orderChangedTimes), seenAt)

  /**
   * Who gets asked "did you love it?". Only the newest delivered order — asking it on five
   * rows at once would be a nag and would fire the same event five times.
   */
  const promptedOrderId = useMemo(
    () => orders.find(o => buyerTabOf(o) === 'delivered' && o.productId && o.orderId)?.id || '',
    [orders],
  )

  /**
   * The quiet fallback: one order that was delivered a few days ago and is still unrated.
   *
   * The receipt asked first, the thread asked second — this is for the buyer who never went back to
   * either. One order only (a nudge on every row would be a nag), and never on a row the ♥ question
   * is already asking about.
   *
   * All of it happens in the effect rather than in a render: "three days old" is a fact about *now*,
   * and the two reads that can veto the offer — "we have asked before?" (the marker is written once
   * and kept forever) and "they rated it on another screen?" — cannot be guessed at while drawing.
   * The rule itself is the pure half (`shouldNudgeRating`); this is only its plumbing.
   */
  const [ratingNudge, setRatingNudge] = useState<BuyerOrder | null>(null)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const now = Date.now()
      const order = uid
        ? orders.find(o => Boolean(o.productId) && Boolean(o.sellerId) && shouldNudgeRating({
            orderStatus: o.status,
            deliveredAtMs: deliveredAtMsOf(o),
            hasRated: commented.includes(o.id),
            alreadyAsked: false,
            isSeller: o.sellerId === uid,
            now,
          })) || null
        : null
      if (!order?.productId) {
        if (!cancelled) setRatingNudge(null)
        return
      }
      const asked = await wasRatingAsked(order.id)
      const existing = asked ? null : await getMyReview(order.sellerId, order.productId)
      if (cancelled) return
      if (asked || existing) {
        setRatingNudge(null)
        return
      }
      setRatingNudge(order)
      // Marked the moment it is shown: the card is offered once, and never comes back.
      void markRatingAsked(order.id, 'orders')
    })()
    return () => { cancelled = true }
  }, [uid, orders, commented])

  useEffect(() => {
    if (orders.length > 0) trackEvent('buyer_orders_viewed', { count: orders.length })
  }, [orders.length])

  const openShop = (order: BuyerOrder) => {
    trackEvent('order_viewed', { orderId: order.orderId || order.id, status: order.status })
    const slug = shops.get(order.sellerId)?.slug
    if (slug) navigate(`/store/${slug}`)
  }

  const buyAgain = (order: BuyerOrder) => {
    if (!order.productId) return
    const shop = shops.get(order.sellerId)
    if (!isInBag(order.productId)) {
      addToBag({
        productId: order.productId,
        productName: order.productName || 'Product',
        productPrice: order.productPrice || '',
        imageUrl: order.productImage || '',
        sellerSlug: shop?.slug || '',
        sellerId: order.sellerId,
        businessName: shop?.name || 'Shop',
      })
    }
    navigate('/bag')
  }

  /**
   * The ♥ on a delivered row. No count rides along: this page never loaded the product doc, and
   * the hook refuses to invent a tally — the heart flips, the real number waits for a card.
   */
  const toggleLove = (order: BuyerOrder) => {
    if (!order.productId) return
    void toggleLike({ sellerId: order.sellerId, productId: order.productId, surface: 'orders' })
      .then(res => { if (res.failed) alert(notify.likeFailed) })
  }

  return (
    <div className="rt-page rt-has-tabs" style={{ minHeight: '100vh', background: '#0f0f0f', fontFamily: 'sans-serif', color: '#fff', padding: '20px 16px 60px' }}>
      <div style={{ maxWidth: 720, margin: '0 auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
          <h1 style={{ margin: '0 0 4px', fontSize: 22, fontWeight: 800 }}>📦 My Orders</h1>
          {/* The policy, the tickets, and where a return goes when the seller goes quiet. */}
          <button onClick={() => navigate('/returns')}
            style={{ padding: '8px 12px', background: '#1a1a1a', color: '#ffcc33', border: '1px solid #4a3d12', borderRadius: 10, fontWeight: 700, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap' }}>
            ↩️ Returns & care
          </button>
        </div>
        <p style={{ margin: '0 0 16px', color: '#888', fontSize: 13 }}>
          {loading
            ? 'Loading your orders…'
            : orders.length === 0
              ? 'Everything you order will show up here.'
              : `${orders.length} order${orders.length === 1 ? '' : 's'}${counts.waiting > 0 ? ` · ${counts.waiting} waiting` : ''}${updatedCount > 0 ? ` · ${updatedCount} updated` : ''}`}
        </p>

        {isGuestNow() && (
          <p style={{ margin: '-8px 0 16px', color: '#ffcc33', fontSize: 12, fontWeight: 700 }}>
            👤 {guestLabel(uid)} · no account needed. Say yes or no and get your handover code right on the order below.
          </p>
        )}

        {error ? (
          <Notice
            icon={error === 'setup' ? '⚙️' : '📡'}
            title={error === 'setup' ? 'One setting still needs switching on' : "Couldn't reach your orders"}
            body={error === 'setup'
              ? 'Your orders exist — Firebase just refuses to gather them until two settings are switched on. Run these once in your terminal, then tap Try again:\n\nnpm run deploy:rules\nnpm run deploy:indexes'
              : 'Check your connection and try again — your orders are safe.'}
            action={{ label: 'Try again', onClick: reload }}
          />
        ) : loading ? (
          <p style={{ color: '#555', fontSize: 14 }}>Loading your orders…</p>
        ) : orders.length === 0 ? (
          <Notice
            icon="🧺"
            title="No orders yet"
            body="When you order from a shop it lands here, with what you paid and whether it has arrived."
            action={{ label: 'Browse products', onClick: () => navigate('/browse') }}
          />
        ) : (
          <OrdersBody
            orders={visible}
            tab={tab}
            counts={counts}
            emptyWord={BUYER_TABS.find(t => t.key === tab)?.label || 'All'}
            hasMore={hasMore && tab === 'all'}
            shops={shops}
            promptedOrderId={promptedOrderId}
            askRatingId={ratingNudge?.id || ''}
            seenAt={seenAt}
            isLiked={isLiked}
            isInBag={isInBag}
            onFilter={setTab}
            onOpenShop={openShop}
            onBuyAgain={buyAgain}
            onToggleLove={toggleLove}
            onChat={() => navigate('/inbox')}
            onLoadMore={loadMore}
            onReview={(order) => void openReview(order)}
            onReturn={setReturnTarget}
            onReceived={handleReceived}
            onRated={(order) => {
              // The row knows what it just did, without another read: the fallback card goes, the
              // row's own button turns into "✓ Your comment".
              setRatingNudge(null)
              setCommented(prev => (prev.includes(order.id) ? prev : [...prev, order.id]))
            }}
            reviewBusyId={reviewBusy}
            reviewedIds={commented}
          />
        )}
      </div>

      {/* "How was it?" — opened from a delivered order, and nowhere else. */}
      {reviewTarget && reviewTarget.order.productId && (
        <ReviewForm
          key={reviewTarget.order.id}
          sellerId={reviewTarget.order.sellerId}
          productId={reviewTarget.order.productId}
          orderId={reviewTarget.order.id}
          orderRef={reviewTarget.order.orderId}
          productName={reviewTarget.order.productName}
          businessName={shops.get(reviewTarget.order.sellerId)?.name}
          productImage={reviewTarget.order.productImage}
          variant={variantLabel(reviewTarget.order.color, reviewTarget.order.size)}
          existing={reviewTarget.existing}
          surface="orders"
          onClose={() => setReviewTarget(null)}
          onPosted={() => {
            const id = reviewTarget.order.id
            setCommented(prev => (prev.includes(id) ? prev : [...prev, id]))
          }}
        />
      )}

      {/* ↩️ One order's return: the seven days, the reasons, the 48-hour clock — and one tap to
          rachett care once the seller's time is up. The shop's name rides along, because a photo
          sent from here lands in the buyer↔seller chat. */}
      {returnTarget && (
        <ReturnSheet
          order={returnTarget}
          shopName={shops.get(returnTarget.sellerId)?.name}
          returnTo="/my-orders"
          onClose={() => setReturnTarget(null)}
        />
      )}
    </div>
  )
}

interface OrdersBodyProps {
  orders: BuyerOrder[]
  /** Which of the phone's five shelves is showing. */
  tab: BuyerTabKey
  /** How many orders sit on each chip. */
  counts: BuyerTabCounts
  /** The word on the showing chip — for the empty-shelf sentence. */
  emptyWord: string
  hasMore: boolean
  shops: Map<string, ShopInfo>
  promptedOrderId: string
  /** The order the three-day fallback card is asking about, if any. */
  askRatingId: string
  /** When the person last looked — anything changed after this gets a ● NEW. */
  seenAt: number
  isLiked: (productId: string) => boolean
  isInBag: (productId: string) => boolean
  onFilter: (tab: BuyerTabKey) => void
  onOpenShop: (order: BuyerOrder) => void
  onBuyAgain: (order: BuyerOrder) => void
  onToggleLove: (order: BuyerOrder) => void
  onChat: () => void
  onLoadMore: () => void
  /** Opens the comment form for a delivered order. */
  onReview: (order: BuyerOrder) => void
  /** Opens the ↩️ sheet — the return policy, and the one tap out to rachett care. */
  onReturn: (order: BuyerOrder) => void
  /** Told when a rating was left from a row, so the row can say so without another read. */
  onRated: (order: BuyerOrder) => void
  /** The buyer said **I got it** on a row — the tick is written, the optional rating opens. */
  onReceived: (order: BuyerOrder, receivedAt: number) => void
  /** The order whose comment form is being prepared, if any. */
  reviewBusyId: string
  /** Orders commented on in this session — so the row can say so without another read. */
  reviewedIds: string[]
}

/** The chips + the list. Split out so the page above stays readable. */
function OrdersBody({
  orders,
  tab,
  counts,
  emptyWord,
  hasMore,
  shops,
  promptedOrderId,
  askRatingId,
  seenAt,
  isLiked,
  isInBag,
  onFilter,
  onOpenShop,
  onBuyAgain,
  onToggleLove,
  onChat,
  onLoadMore,
  onReview,
  onReturn,
  onRated,
  onReceived,
  reviewBusyId,
  reviewedIds,
}: OrdersBodyProps) {
  /** One clock for the whole list: a running return's 48 hours should not freeze at load. */
  const now = useNow()

  return (
    <>
      {/* The phone's own five chips, in its own order — All, Waiting, Paid, Delivered, Cancelled —
          each wearing the number of orders that sit on it. */}
      <div className="rt-filters" style={{ display: 'flex', gap: 8, marginBottom: 16, overflowX: 'auto' }}>
        {SHOWN_BUYER_TABS.map(chip => {
          const on = tab === chip.key
          return (
            <button
              key={chip.key}
              onClick={() => onFilter(chip.key)}
              aria-pressed={on}
              style={{
                padding: '8px 14px',
                borderRadius: 999,
                border: `1px solid ${on ? green : '#333'}`,
                background: on ? '#1a2a1a' : '#1a1a1a',
                color: on ? green : '#ccc',
                fontWeight: 700,
                fontSize: 13,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              {chip.label}
              {/* A nought beside a word is noise the eye learns to skip — the phone's rule. */}
              {counts[chip.key] > 0 && (
                <span style={{ marginLeft: 6, fontWeight: 800, opacity: on ? 1 : 0.75 }}>
                  {counts[chip.key]}
                </span>
              )}
            </button>
          )
        })}
      </div>

      {orders.length === 0 ? (
        <p style={{ color: '#666', fontSize: 14 }}>{buyerTabEmpty(emptyWord)}</p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {orders.map(order => {
            const times = orderChangedTimes(order)
            return (
              <OrderRow
                key={order.id}
                order={order}
                shop={shops.get(order.sellerId)}
                liked={Boolean(order.productId && isLiked(order.productId))}
                inBag={Boolean(order.productId && isInBag(order.productId))}
                /* One question per row, at most: the ⭐ fallback takes precedence over the ♥
                   prompt, because it is about the order that has just arrived. */
                askLove={order.id === promptedOrderId && order.id !== askRatingId}
                askRating={order.id === askRatingId}
                placedMs={times.createdAt}
                changedMs={times.updatedAt}
                now={now}
                isNew={isOrderNew(times, seenAt)}
                onOpenShop={() => onOpenShop(order)}
                onBuyAgain={() => onBuyAgain(order)}
                onToggleLove={() => onToggleLove(order)}
                onChat={onChat}
                onReview={() => onReview(order)}
                onRated={() => onRated(order)}
                onReceived={receivedAt => onReceived(order, receivedAt)}
                onReturn={() => onReturn(order)}
                reviewBusy={reviewBusyId === order.id}
                reviewed={reviewedIds.includes(order.id)}
              />
            )
          })}
        </div>
      )}

      {hasMore && (
        <button
          onClick={onLoadMore}
          style={{ width: '100%', marginTop: 16, padding: 12, background: '#1a1a1a', color: '#ccc', border: '1px solid #333', borderRadius: 10, fontWeight: 700, fontSize: 13, cursor: 'pointer' }}
        >
          Show older orders
        </button>
      )}
    </>
  )
}

interface OrderRowProps {
  order: BuyerOrder
  shop?: ShopInfo
  liked: boolean
  inBag: boolean
  /** The one delivered row that gets asked "did you love it?". */
  askLove: boolean
  /** The one delivered row the quiet three-day fallback asks for a ⭐ rating on. */
  askRating: boolean
  /** Milliseconds — when it was ordered, and when it last changed. */
  placedMs: number
  changedMs: number
  /** Right now, in ms — what a running return's 48 hours are measured against. */
  now: number
  /** Changed after this person last looked at the list. */
  isNew: boolean
  onOpenShop: () => void
  onBuyAgain: () => void
  onToggleLove: () => void
  onChat: () => void
  /** Opens the comment form — only ever shown on a delivered order. */
  onReview: () => void
  /** Opens the ↩️ sheet: the return, or the way out to rachett care. */
  onReturn: () => void
  /** Told when a rating was left from this row, so the card goes and the row knows. */
  onRated: () => void
  /** **I got it** was written for this order — the row stops asking and the rating opens. */
  onReceived: (receivedAt: number) => void
  /** A read is in flight for this row (finding a comment they may have already written). */
  reviewBusy?: boolean
  /** They just commented on this order in this session. */
  reviewed?: boolean
}

/** One order: what it was, what it cost, which shop, and where it has got to. */
function OrderRow({
  order,
  shop,
  liked,
  inBag,
  askLove,
  askRating,
  placedMs,
  changedMs,
  now,
  isNew,
  onOpenShop,
  onBuyAgain,
  onToggleLove,
  onChat,
  onReview,
  onReturn,
  onRated,
  onReceived,
  reviewBusy,
  reviewed,
}: OrderRowProps) {
  const reference = buyerReference(order.orderId, order.id)
  const status = buyerStatusOf(order)
  const tone = TONES[status.tone]
  const age = orderAge(changedMs || null)
  const updated = wasUpdatedAfterPlacing({ createdAt: placedMs, updatedAt: changedMs })
  const lines = orderLinesOf(order)
  const quantity = lines.reduce((sum, line) => sum + line.quantity, 0) || (Number(order.quantity) || 1)
  const total = lines.length > 0 ? orderLinesTotal(lines) : orderTotal(order.productPrice, order.quantity)
  const delivered = isDeliveredBuyerOrder(order)
  /** ↩️ The return on this order, if any: its words, its tone, and whether it is still running. */
  const returnWords = returnStateWords(order.returnState, 'buyer')
  const returnTone = RETURN_TONES[returnWords?.tone || 'waiting']
  const liveReturn = returnIsOpen(order.returnState)

  return (
    <div style={{ background: '#1a1a1a', border: '1px solid #222', borderRadius: 14, padding: 14 }}>
      <div style={{ display: 'flex', gap: 12 }}>
        {order.productImage ? (
          <img src={order.productImage} alt="" style={{ width: 64, height: 64, borderRadius: 10, objectFit: 'cover', flexShrink: 0, background: '#111' }} />
        ) : (
          <div style={{ width: 64, height: 64, borderRadius: 10, background: '#111', border: '1px solid #262626', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 22, flexShrink: 0 }}>🛍️</div>
        )}

        <div style={{ flex: 1, minWidth: 0 }}>
          {/* The name opens the order, as tapping a row does on the phone. */}
          <Link
            to={`/my-orders/${order.sellerId}/${order.id}`}
            style={{ display: 'block', fontWeight: 700, fontSize: 14, color: '#fff', textDecoration: 'none', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
          >
            {buyerHeadline(order.productName, reference)}
          </Link>
          <p style={{ margin: '3px 0 0', color: green, fontWeight: 800, fontSize: 13 }}>
            {lines.length > 1 ? `${lines.length} items` : `UGX ${order.productPrice || '—'}${quantity > 1 ? ` × ${quantity}` : ''}`}
            {lines.length === 1 && lineVariantWords(lines[0]) && <span style={{ color: '#ddd' }}> · {lineVariantWords(lines[0])}</span>}
            {lines.length === 1 && !lineVariantWords(lines[0]) && variantLabel(order.color, order.size) && <span style={{ color: '#ddd' }}> · {variantLabel(order.color, order.size)}</span>}
          </p>
          {lines.length > 1 && (
            <div style={{ margin: '4px 0 0' }}>
              {lines.map((line, index) => (
                <p key={`${line.productId || line.productName}-${index}`} style={{ margin: '1px 0', color: '#999', fontSize: 12 }}>
                  {line.quantity} × {line.productName}{lineVariantWords(line) ? ` · ${lineVariantWords(line)}` : ''}
                </p>
              ))}
            </div>
          )}
          {total > 0 && (
            <p style={{ margin: '2px 0 0', color: '#777', fontSize: 12 }}>Total UGX {total.toLocaleString()}</p>
          )}
          <button
            onClick={onOpenShop}
            disabled={!shop?.slug}
            style={{ background: 'transparent', border: 'none', color: shop?.slug ? '#99a' : '#666', padding: 0, marginTop: 5, fontSize: 12, textAlign: 'left', cursor: shop?.slug ? 'pointer' : 'default' }}
          >
            🏪 {shop?.name || 'Shop'}{shop?.slug ? ' →' : ''}
          </button>
        </div>

        <div style={{ textAlign: 'right', flexShrink: 0 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: tone.bg, color: tone.fg, border: `1px solid ${tone.border}`, borderRadius: 999, padding: '3px 9px', fontSize: 11, fontWeight: 800, whiteSpace: 'nowrap' }}>
            {status.text}
          </span>
          {reference && <p style={{ margin: '6px 0 0', color: '#555', fontSize: 11 }}>{reference}</p>}
          {age && <p style={{ margin: '2px 0 0', color: '#555', fontSize: 11 }}>{updated ? `Updated ${age}` : `Placed ${age}`}</p>}
          {isNew && (
            <p style={{ margin: '4px 0 0', color: '#ff4458', fontSize: 10, fontWeight: 800, letterSpacing: '0.4px' }}>● NEW</p>
          )}
        </div>
      </div>

      {/* 🎟️ The guest's own two answers and the three digits at the door. A member's order
          renders nothing here (`buyerGuest` is absent), which is why the same row can serve both. */}
      <GuestOrderActions
        order={{
          id: order.id,
          sellerId: order.sellerId,
          status: order.status,
          placedMs,
          createdAt: order.createdAt,
          buyerGuest: order.buyerGuest,
          guestConfirmedAt: order.guestConfirmedAt,
          handoverVerifiedAt: order.handoverVerifiedAt,
          receivedAt: order.receivedAt,
        }}
      />

      {/* 📦 **I got it** — the buyer's own answer to "Order coming". One tap, written on their own
          order (`receivedAt` + `receivedBy`), and it is what the optional rating stands on. Shown
          for a member and a guest alike: the rules accept either, and the label is the same word. */}
      <ReceivedButton
        sellerId={order.sellerId}
        orderId={order.id}
        order={order}
        onMarked={onReceived}
      />

      {/* ⭐ The three-day fallback: a delivery that is a few days old and still unrated. One tap and
          the rating is in — no form, no page to visit. Offered once per order, ever
          (`users/{uid}/ratingAsks/{orderId}`), and never on a row the ♥ question is asking on. */}
      {askRating && order.productId && (
        <div style={{ borderTop: '1px solid #222', marginTop: 10, paddingTop: 2 }}>
          <RatePrompt
            sellerId={order.sellerId}
            productId={order.productId}
            orderId={order.id}
            orderRef={order.orderId}
            productName={order.productName}
            surface="orders"
            prompt="How was it? One tap — it takes 5 seconds."
            onRated={onRated}
          />
        </div>
      )}

      {askLove && order.productId && (
        <div style={{ borderTop: '1px solid #222', marginTop: 10, paddingTop: 2 }}>
          <LovePrompt
            sellerId={order.sellerId}
            productId={order.productId}
            productName={order.productName}
            orderId={order.orderId || order.id}
          />
        </div>
      )}

      {/* Delivered → they get to say what it was like. Nothing at all before that, because
          before delivery there is nothing honest to say. */}
      {delivered && order.productId && (
        <button
          onClick={onReview}
          disabled={reviewBusy}
          style={{ width: '100%', marginTop: 10, padding: '10px', background: reviewed ? '#16240c' : '#222', color: reviewed ? green : '#fff', border: `1px solid ${reviewed ? green : '#333'}`, borderRadius: 10, fontWeight: 700, fontSize: 13, cursor: reviewBusy ? 'wait' : 'pointer' }}
        >
          {reviewBusy ? 'Checking…' : reviewed ? '✓ Your comment' : '💬 Leave a comment'}
        </button>
      )}

      {/* ↩️ Where a return stands, and the way in. On a delivery that went wrong this is the first
          thing a buyer looks for, so it is offered on every order — the sheet explains the rest. */}
      {returnWords && (
        <p style={{ margin: '10px 0 0', padding: '7px 9px', borderRadius: 8, background: returnTone.bg, border: `1px solid ${returnTone.border}`, color: returnTone.fg, fontSize: 12, lineHeight: 1.5 }}>
          {returnLineForOrder(order, now)}
        </p>
      )}
      <button
        onClick={onReturn}
        style={{ width: '100%', marginTop: 10, padding: '10px', background: liveReturn ? '#241f0c' : '#222', color: liveReturn ? '#ffcc33' : '#fff', border: `1px solid ${liveReturn ? '#4a3d12' : '#333'}`, borderRadius: 10, fontWeight: 700, fontSize: 13, cursor: 'pointer' }}
      >
        {liveReturn
          ? '↩️ Return in progress — open it'
          : delivered
            ? '↩️ Return or get help'
            : '🧭 Something wrong with this order?'}
      </button>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 12 }}>
        <button
          onClick={onChat}
          style={{ flex: 1, padding: '9px', background: '#222', color: '#fff', border: '1px solid #333', borderRadius: 9, fontWeight: 700, fontSize: 12, cursor: 'pointer' }}
        >
          💬 Ask the seller
        </button>
        {order.productId && (
          <button
            onClick={onBuyAgain}
            style={{ flex: 1, padding: '9px', background: green, color: '#000', border: 'none', borderRadius: 9, fontWeight: 700, fontSize: 12, cursor: 'pointer' }}
          >
            {inBag ? '🛒 In your bag' : '🛒 Buy again'}
          </button>
        )}
        {/* Everything the row could not hold — the quantity, the colour, the reference to quote. */}
        <Link
          to={`/my-orders/${order.sellerId}/${order.id}`}
          style={{ flex: 1, padding: '9px', background: '#222', color: '#fff', border: '1px solid #333', borderRadius: 9, fontWeight: 700, fontSize: 12, textAlign: 'center', textDecoration: 'none' }}
        >
          Details
        </Link>
        {order.productId && delivered && !askLove && (
          <LikePill liked={liked} count={0} onToggle={onToggleLove} />
        )}
      </div>
    </div>
  )
}

export default BuyerOrders


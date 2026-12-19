import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useSellerOrders, type SellerOrder } from './useSellerOrders.ts'
import { postOrderAcceptedMessage, postOrderDeclinedMessage, postOrderDeliveredMessage, postReviewRequestMessage } from './createBuyerOrder'
import {
  DECLINE_REASONS,
  MAX_DECLINE_NOTE,
  cancelReasonFor,
  declineNoteProblem,
  statusForDecline,
  type DeclineReason,
} from './declineReasons'
import { updateDoc, doc, deleteDoc, increment, serverTimestamp } from 'firebase/firestore'
import { db } from './firebase'
import { trackEvent } from './analytics'
import ConfirmDialog from './ConfirmDialog'
import Sidebar from './Sidebar'
import SellerTabs from './SellerTabs'
import { variantLabel } from './productSheetUtils'
import { lineVariantWords, orderLinesOf, orderLinesTotal } from './orderLines'
import { paymentBadge, paymentSummary, paidCount } from './orderPayment'
import {
  MAX_RETURN_NOTE,
  returnIsOpen,
  returnReason,
  returnStateWords,
  sellerAnswerWords,
  sellerDecisionProblem,
  sellerReturnPatch,
  type SellerReturnState,
} from './returnPolicy'
import { useNow } from './useNow'
// The shelves are the phone's own (`lib/utils/order_tab.dart`), so the two apps cannot disagree
// about what "New" means — or about where an order the phone accepted is supposed to appear.
import { ORDER_TAB_EMPTY, SHOWN_ORDER_TABS, orderBadge, orderTab, tabCounts, type OrderTabKey } from './orderTabs'

const green = '#adff2f'

function formatDate(createdAt: SellerOrder['createdAt']): string {
  if (createdAt?.toDate) return createdAt.toDate().toLocaleString()
  return 'Just now'
}

/**
 * The chip an order wears — the phone's `SellerOrder.badge` (`src/orderTabs.ts`), so one order
 * reads the same on the phone and here: NEW · ACCEPTED · PAID · ON THE WAY · DELIVERED ·
 * CANCELLED · OUT OF STOCK. The colours stay this page's own; the words do not.
 */
function ticket(order: SellerOrder): { text: string; color: string; bg: string } {
  const text = orderBadge(order)
  if (text === 'PAID' || text === 'DELIVERED') return { text, color: green, bg: '#1a2a1a' }
  if (text === 'ACCEPTED' || text === 'ON THE WAY') return { text, color: '#ffb020', bg: '#241d0a' }
  if (text === 'CANCELLED' || text === 'OUT OF STOCK') return { text, color: '#ff4444', bg: '#2a1a1a' }
  return { text, color: '#888', bg: '#222' }
}

// A cash order wears cyan, so a shop can see at a glance which orders it hands
// over and collects for. The phone draws the same pill in `MarketColors.cod`.
const COD_CYAN = '#22d3ee'

/**
 * Cash at the door — the phone's `SellerOrder.payOnDelivery`.
 *
 * `pay_on_delivery` is what the cash checkout writes to `paymentStatus` (see
 * `orderPayment.ts`), and `paymentMethod` carries the buyer's own word; either
 * one is enough, because older orders were written before the other existed.
 */
function isCodOrder(order: SellerOrder): boolean {
  const status = String(order.paymentStatus ?? '').toLowerCase().replace(/[^a-z]+/g, '_')
  const method = String(order.paymentMethod ?? '').toLowerCase()
  return status === 'pay_on_delivery' || method.includes('cash') || method.includes('delivery')
}

/**
 * What the money says, when the chip above does not already say it: a payment on its way, one that
 * failed, or cash at the door. A paid order's own line is `paymentSummary`, further down.
 */
function moneyWords(order: SellerOrder): string {
  const badge = paymentBadge(order)
  if (!badge || badge.tone === 'paid') return ''
  return badge.text
}

function platformMeta(platform?: string) {
  const key = (platform || 'web').toLowerCase()
  if (key.includes('whatsapp')) return { icon: '💬', label: 'WhatsApp' }
  if (key.includes('instagram')) return { icon: '📸', label: 'Instagram' }
  if (key.includes('tiktok')) return { icon: '🎵', label: 'TikTok' }
  if (key.includes('telegram')) return { icon: '✈️', label: 'Telegram' }
  if (key.includes('twitter')) return { icon: '🐦', label: 'Twitter' }
  if (key.includes('facebook')) return { icon: '📘', label: 'Facebook' }
  if (key.includes('email')) return { icon: '✉️', label: 'Email' }
  if (key.includes('web')) return { icon: '🌐', label: 'Web' }
  return { icon: '🌐', label: platform || 'Web' }
}



/**
 * ↩️ The seller's side of the policy: every answer that is an answer.
 *
 * Approve, ask for a photo, or refuse with a reason — the three the 48-hour clock accepts. The
 * states themselves come from `returnPolicy.ts` (`SELLER_RETURN_STATES`), and `firestore.rules`
 * refuses anything else, so this list can only ever offer what the write will accept.
 */
function returnActions(state: string | undefined): { state: SellerReturnState; label: string }[] {
  switch (state) {
    case 'requested':
    case 'photos_sent':
      return [
        { state: 'photos_needed', label: '📷 Ask for a photo' },
        { state: 'approved', label: '✓ Approve the return' },
        { state: 'declined', label: '✕ Decline — with a reason' },
      ]
    case 'photos_needed':
      return [
        { state: 'approved', label: '✓ Approve the return' },
        { state: 'declined', label: '✕ Decline — with a reason' },
      ]
    case 'approved':
      // The item is on its way back: the last two words are how it ended.
      return [
        { state: 'refunded', label: '💸 Money sent back' },
        { state: 'completed', label: '✓ Item back — done' },
      ]
    case 'declined':
      // A decision is not a wall: the seller may look again.
      return [{ state: 'approved', label: '✓ Approve after all' }]
    default:
      return []
  }
}

function OrderHistory() {
  const navigate = useNavigate()
  const { orders, loading, userId } = useSellerOrders()
  /** The phone's five shelves, New first because that is the work (`OrderTab.fresh`). */
  const [filter, setFilter] = useState<OrderTabKey>('new')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<SellerOrder | null>(null)
  /** What the seller has typed under each return, keyed by order id — one box per return. */
  const [returnNotes, setReturnNotes] = useState<Record<string, string>>({})
  /** A refusal without a reason is a wall, so the words are checked before the write. */
  const [returnProblem, setReturnProblem] = useState<{ id: string; text: string } | null>(null)
  const [returnBusy, setReturnBusy] = useState(false)
  /** The order whose rating ask is being posted — so the button cannot be tapped twice. */
  const [reviewAskBusy, setReviewAskBusy] = useState('')
  /**
   * The order being accepted: the status write and the sentence into the buyer's thread are two
   * writes, and a second tap in between would post the sentence twice.
   */
  const [acceptBusy, setAcceptBusy] = useState('')
  /**
   * ✕ The decline sheet: which order, the chip the shop chose, and the sentence it added. A decline
   * without a reason is a wall, so the reason is picked (and, for "Something else", typed) before
   * the order can be filed away — see `declineReasons.ts` for the words and the cap.
   */
  const [declineTarget, setDeclineTarget] = useState<SellerOrder | null>(null)
  const [declineReason, setDeclineReason] = useState<DeclineReason | ''>('')
  const [declineNote, setDeclineNote] = useState('')
  const [declineProblem, setDeclineProblem] = useState('')
  const [declineBusy, setDeclineBusy] = useState(false)
  const now = useNow()

  /**
   * The seller's own half of one order move: the status, the reason when there is one, and whatever
   * else the same write carries. `false` when the write did not happen, so a caller that also tells
   * the buyer (accept) never says "accepted" about an order it could not move.
   */
  const updateOrderStatus = async (
    orderId: string,
    status: string,
    cancelReason?: string,
    /**
     * Extra facts the same write carries — the delivery moment and, on a cash order, the money that
     * changed hands at the door. Spread last so a caller can never be silently ignored.
     */
    extra?: Record<string, unknown>,
  ): Promise<boolean> => {
    if (!userId) return false
    const order = orders.find(o => o.id === orderId)
    const wasFulfilled = order?.status === 'fulfilled'
    try {
      // `updatedAt` is what the buyer's own orders list reads: it turns "Placed 4h ago" into
      // "Updated 2h ago" and lights the ● NEW dot for a buyer who has looked before.
      // `cancelReason` rides along when the shop says why — the phone writes the same field,
      // and the buyer's row reads it rather than guessing.
      await updateDoc(doc(db, 'sellers', userId, 'orders', orderId), {
        status,
        read: true,
        updatedAt: serverTimestamp(),
        ...(cancelReason ? { cancelReason } : {}),
        ...(extra || {}),
      })
    } catch (err) {
      console.error('Failed to update order status:', err)
      return false
    }
    // How long the buyer waited, and what the seller did — the core of seller
    // fulfilment behaviour. (`fulfilled` is our confirmation; there is no
    // separate delivered/completed step yet, so nothing is invented here.)
    const placedAt = order?.createdAt?.toDate ? order.createdAt.toDate().getTime() : 0
    trackEvent('order_status_changed', {
      orderId,
      from: order?.status || 'pending',
      to: status,
      latencyMinutes: placedAt ? Math.max(0, Math.round((Date.now() - placedAt) / 60000)) : undefined,
      productId: order?.productId,
    })
    // A real sale only when an order FIRST becomes fulfilled — never on repeats.
    if (!wasFulfilled && status === 'fulfilled' && order) {
      // One combined bag order can contain several products; each one's "bought" number moves.
      const soldProductIds = [...new Set(
        orderLinesOf(order)
          .map(line => line.productId)
          .filter((id): id is string => Boolean(id)),
      )]
      for (const productId of soldProductIds) {
        try {
          await updateDoc(doc(db, 'sellers', userId, 'products', productId), { salesCount: increment(1) })
        } catch (err) {
          console.warn('Failed to bump product salesCount:', err)
        }
      }
    }
    // The buyer finds out where they already track the order — and that bubble is where they
    // are asked for a rating: the stars, one tap, on the very order the delivery proves.
    // Confirming twice never asks twice.
    if (!wasFulfilled && status === 'fulfilled' && order?.buyerUid) {
      await postOrderDeliveredMessage({
        sellerId: userId,
        buyerId: order.buyerUid,
        buyerName: order.buyerName,
        orderId: order.orderId || orderId,
        // The document id, not the reference a human reads: the rating is authorised by looking
        // this very order up in the rules.
        orderDocId: orderId,
        productId: order.productId,
        productName: order.productName,
        productPrice: order.productPrice,
        quantity: String(order.quantity ?? '1'),
      })
    }
    return true
  }

  /**
   * ✓ **Accept** — the yes, and the sentence that goes with it.
   *
   * The status write is `updateOrderStatus` (`accepted` + `acceptedAt`, the phone's
   * `order_actions_service.dart` accept); this adds the half the web was missing: the buyer being
   * told, in the thread they already track the order in. Cash on delivery turns the sentence around
   * — there is no payment to send, only a handover to expect — which is `isCodOrder`'s job, not a
   * separate button.
   *
   * The two writes are ordered the way the phone orders them, but not coupled: a thread that cannot
   * take the message must never leave the order unanswered, so the status is written first and the
   * shop is told plainly when the words did not reach the buyer.
   */
  const acceptOrder = async (order: SellerOrder) => {
    if (!userId || acceptBusy) return
    setAcceptBusy(order.id)
    try {
      const moved = await updateOrderStatus(order.id, 'accepted', undefined, { acceptedAt: serverTimestamp() })
      let posted = false
      if (moved && order.buyerUid) {
        posted = await postOrderAcceptedMessage({
          sellerId: userId,
          buyerId: order.buyerUid,
          buyerName: order.buyerName,
          orderId: order.orderId || order.id,
          cash: isCodOrder(order),
        })
      }
      if (moved && order.buyerUid && !posted) {
        alert('The order is accepted — but the buyer’s chat could not be reached. They will still see it in My orders.')
      }
    } finally {
      setAcceptBusy('')
    }
  }

  /**
   * ⇢ **Dispatch** — the handover, and on a cash order the money.
   *
   * The phone's Dispatch opens the delivery page (code, cash, done); the web's is the same one
   * write. It used to be a bare `fulfilled`, which left a delivered cash order with no record of
   * *when* it arrived or *how much* was collected — `cashCollectedAmount` was parsed and never
   * written. Now the same write carries the delivery moment, and for cash on delivery the collection
   * too, so the record matches what happened at the door.
   *
   * `updateOrderStatus` still does the rest: the `salesCount` bump and the ✅ bubble that asks the
   * buyer for a rating.
   */
  const dispatchOrder = (order: SellerOrder) => {
    const cash = isCodOrder(order)
    const at = Date.now()
    const total = orderLinesTotal(orderLinesOf(order))
    void updateOrderStatus(order.id, 'fulfilled', undefined, {
      deliveredAt: at,
      ...(cash ? { cashCollectedAt: at, cashCollectedAmount: total } : {}),
    })
  }

  /**
   * ✕ Opening the decline sheet, with a chip already chosen when the shop tapped "Out of stock".
   * The order is **not** touched here: nothing is written until the reason is sent.
   */
  const openDecline = (order: SellerOrder, reason: DeclineReason | '' = '') => {
    setDeclineTarget(order)
    setDeclineReason(reason)
    setDeclineNote('')
    setDeclineProblem('')
  }

  /**
   * ✕ The refusal itself: the chip and the shop's sentence onto the order (`cancelReason`, which the
   * buyer's own list reads), then the same words into the buyer↔seller thread — with the product, so
   * the bubble is about the thing they ordered.
   *
   * The order write happens first and on its own: if the thread cannot take the message the buyer
   * still sees the reason on their order, and the shop is told plainly rather than left believing a
   * message went out.
   */
  const submitDecline = async () => {
    const order = declineTarget
    if (!userId || !order || declineBusy) return
    const problem = declineNoteProblem(declineReason, declineNote)
    if (problem) {
      setDeclineProblem(problem)
      return
    }
    const reason = declineReason as DeclineReason
    setDeclineBusy(true)
    setDeclineProblem('')
    const cancelReason = cancelReasonFor(reason, declineNote)
    try {
      await updateOrderStatus(order.id, statusForDecline(reason), cancelReason)
      let posted = false
      if (order.buyerUid) {
        posted = await postOrderDeclinedMessage({
          sellerId: userId,
          buyerId: order.buyerUid,
          buyerName: order.buyerName,
          orderId: order.orderId || order.id,
          orderDocId: order.id,
          productId: order.productId,
          productName: order.productName,
          productPrice: order.productPrice,
          productImage: order.productImage,
          quantity: String(order.quantity ?? '1'),
          reason: cancelReason,
          status: statusForDecline(reason),
        })
      }
      trackEvent('order_cancelled', {
        orderId: order.orderId || order.id,
        by: 'seller',
        reason: cancelReasonFor(reason, declineNote).slice(0, 60),
      })
      setDeclineTarget(null)
      setDeclineReason('')
      setDeclineNote('')
      if (!posted) {
        alert('The order is cancelled and the reason is on it — but the buyer’s chat could not be reached. They will still see it in My orders.')
      }
    } catch (err) {
      console.error('Could not decline the order:', err)
      setDeclineProblem('That did not go through. Check your connection and try again.')
    } finally {
      setDeclineBusy(false)
    }
  }

  /**
   * ⭐ "Please rate this order."
   *
   * The seller's own nudge, for a delivery that has gone quiet. `reviewAskedAt` is written first
   * and is write-once in `firestore.rules`, so it is the record that this order has been asked
   * about — and the message into the thread is the ask the buyer can actually answer, with the
   * stars and one tap. If the ask cannot reach the thread the seller is told plainly rather than
   * left believing a nudge went out.
   */
  const requestRating = async (order: SellerOrder) => {
    if (!userId || reviewAskBusy || !order.buyerUid) return
    setReviewAskBusy(order.id)
    try {
      await updateDoc(doc(db, 'sellers', userId, 'orders', order.id), { reviewAskedAt: Date.now() })
      const posted = await postReviewRequestMessage({
        sellerId: userId,
        buyerId: order.buyerUid,
        buyerName: order.buyerName,
        orderId: order.orderId || order.id,
        orderDocId: order.id,
        productId: order.productId,
        productName: order.productName,
      })
      trackEvent('review_requested', { orderId: order.id, productId: order.productId, delivered: posted })
      if (!posted) alert('That ask could not reach the buyer’s chat. The order is unchanged — try again.')
    } catch (err) {
      console.error('Could not ask for a rating:', err)
      alert('That did not go through. Check your connection and try again.')
    } finally {
      setReviewAskBusy('')
    }
  }

  /**
   * The seller's answer to a return. `firestore.rules` accepts exactly three fields on a delivered
   * order — `returnState`, `returnNote`, `returnDecidedAt` — and **nothing else**, so no `updatedAt`
   * rides along: answering a return must never move the delivery date the seven days are counted
   * from. `sellerReturnPatch` builds those three, and throws on any state that is not the seller's.
   */
  const decideReturn = async (order: SellerOrder, state: SellerReturnState) => {
    if (!userId) return
    const note = returnNotes[order.id] || ''
    const problem = sellerDecisionProblem(state, note)
    if (problem) {
      setReturnProblem({ id: order.id, text: problem })
      return
    }
    setReturnBusy(true)
    setReturnProblem(null)
    try {
      const patch: Record<string, unknown> = { ...sellerReturnPatch(state, Date.now(), note) }
      await updateDoc(doc(db, 'sellers', userId, 'orders', order.id), patch)
      trackEvent('return_decided', { orderId: order.orderId || order.id, state, hasNote: note.trim() !== '' })
      setReturnNotes(prev => ({ ...prev, [order.id]: '' }))
    } catch (err) {
      console.error('Return decision failed:', err)
      setReturnProblem({ id: order.id, text: 'That did not go through. Check your connection and try again.' })
    } finally {
      setReturnBusy(false)
    }
  }

  const handleDeleteOrder = async () => {
    if (!userId || !deleteTarget) return
    try {
      await deleteDoc(doc(db, 'sellers', userId, 'orders', deleteTarget.id))
      trackEvent('order_deleted', { orderId: deleteTarget.id, status: deleteTarget.status })
    } catch (err) {
      console.error('Delete order failed:', err)
      alert('Could not delete this order. Try again.')
    } finally {
      setDeleteTarget(null)
    }
  }

  // One walk for the chips and the list they sit above: `tabCounts` files every order exactly
  // once, and `orderTab` is the same arithmetic the phone's card uses — so the number on "New" can
  // never disagree with the orders underneath it, and an order the phone accepted (or sent out)
  // is waiting here rather than missing.
  const counts = tabCounts(orders)
  const filtered = orders.filter(o => orderTab(o) === filter)

  const selected = filtered.find(o => o.id === selectedId) ?? null
  // A paid order is counted out loud, because that is the number this page is opened for.
  const paidAlreadyCount = paidCount(orders)

  if (loading) {
    return (
      <div className="rt-page" style={{ minHeight: '100vh', background: '#0f0f0f', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <p style={{ color: '#555', fontFamily: 'sans-serif' }}>Loading orders...</p>
      </div>
    )
  }

  return (
    <div className="rt-page rt-shell" style={{ minHeight: '100vh', background: '#0f0f0f', fontFamily: 'sans-serif', color: '#fff', display: 'flex' }}>
      <Sidebar />
      {/* The phone's navigation — same five places, same badges, hidden on desktop by CSS. */}
      <SellerTabs />

      <div className="rt-main rt-has-tabs" style={{ width: '100%', marginLeft: 'var(--seller-nav-width, 260px)', transition: 'margin-left 0.22s ease', padding: '24px 28px', minHeight: '100vh' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
          <div>
            <h1 style={{ margin: 0, fontSize: '20px', fontWeight: '800' }}>Orders</h1>
            <p style={{ margin: '4px 0 0', color: '#888', fontSize: '13px' }}>
              {paidAlreadyCount > 0
                ? `${counts.new} new — ${paidAlreadyCount} paid.`
                : `${counts.new} new — every order, whichever way it came.`}
            </p>
          </div>
          <button onClick={() => navigate('/dashboard')}
            style={{ background: '#111', border: '1px solid #222', color: '#fff', borderRadius: '12px', padding: '10px 16px', cursor: 'pointer', fontSize: '13px' }}>
            Back to Dashboard
          </button>
        </div>

        {/* The phone's chip row, word for word (`OrderTab.values`): My orders · New · Paid ·
            Delivered · Cancelled · Out of stock. Nothing at zero — a nought beside a word is noise
            a shop learns to ignore. */}
        <div className="rt-filters" style={{ display: 'flex', gap: '8px', padding: '0 0 16px', overflowX: 'auto' }}>
          {/* The other half of the same person: the orders this shop placed as a buyer. The page
              already exists at /my-orders; the phone keeps it on this row, and so does this one. */}
          <button onClick={() => navigate('/my-orders')}
            style={{
              padding: '8px 16px', borderRadius: '20px', whiteSpace: 'nowrap',
              border: '1px solid #333', background: 'transparent', color: '#aaa',
              fontWeight: '500', cursor: 'pointer', fontSize: '13px',
            }}>
            👤 My orders
          </button>
          {SHOWN_ORDER_TABS.map(f => (
            <button key={f.key} onClick={() => { setFilter(f.key); setSelectedId(null) }}
              style={{
                padding: '8px 16px', borderRadius: '20px', whiteSpace: 'nowrap',
                border: `1px solid ${filter === f.key ? green : '#333'}`,
                background: filter === f.key ? green : 'transparent',
                color: filter === f.key ? '#000' : '#aaa',
                fontWeight: filter === f.key ? '700' : '500', cursor: 'pointer', fontSize: '13px',
              }}>
              {f.label}
              {counts[f.key] > 0 && (
                <span style={{ marginLeft: 6, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', minWidth: 20, height: 20, padding: '0 6px', borderRadius: 999, background: filter === f.key ? '#000' : '#333', color: filter === f.key ? green : '#fff', fontSize: 11, fontWeight: 700 }}>
                  {counts[f.key]}
                </span>
              )}
            </button>
          ))}
        </div>

        <div className="rt-container" style={{ maxWidth: '720px', margin: 0, padding: 0 }}>
          {filtered.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '80px 20px', background: '#1a1a1a', borderRadius: '12px', border: '1px dashed #333' }}>
              {/* Each shelf is a different promise, so each gets the phone's own sentence: "no
                  orders" on the Cancelled tab would be a small lie. */}
              <p style={{ color: '#666', fontSize: '15px', lineHeight: 1.6, margin: 0 }}>{ORDER_TAB_EMPTY[filter]}</p>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {filtered.map(o => {
                const st = ticket(o)
                const isSelected = selectedId === o.id
                const pm = platformMeta(o.sourcePlatform)
                const lines = orderLinesOf(o)
                const itemCount = lines.reduce((sum, line) => sum + line.quantity, 0) || Number(o.quantity) || 1
                // What the money says about this order — empty unless it is actually in.
                const payLine = paymentSummary(o)
                // …and what it says when it is not: on its way, failed, or cash at the door.
                const money = moneyWords(o)
                // ↩️ A return is a clock the seller is on, not a detail — so it gets its own line.
                const sellerNow = returnStateWords(o.returnState, 'seller')
                const reasonNow = returnReason(o.returnReason)
                const returnClock = returnIsOpen(o.returnState)
                  ? sellerAnswerWords(Number(o.returnRequestedAt) || 0, now)
                  : null
                const actions = o.status === 'fulfilled' ? returnActions(o.returnState) : []
                return (
                  <div key={o.id}>
                    <div
                      onClick={() => {
                        const opening = !isSelected
                        setSelectedId(opening ? o.id : null)
                        if (opening) trackEvent('order_viewed', { orderId: o.id, status: o.status })
                      }}
                      style={{
                        background: isSelected ? '#1a2a1a' : '#1a1a1a',
                        borderRadius: isSelected && selected ? '12px 12px 0 0' : '12px',
                        padding: '16px',
                        border: `1px solid ${isSelected ? green : '#222'}`,
                        cursor: 'pointer',
                      }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <p style={{ margin: '0 0 4px', fontWeight: '700', fontSize: '15px' }}>{o.buyerName}</p>
                          {(o.buyerPhone || o.buyerEmail) && (
                            <p style={{ margin: '0 0 4px', color: '#aaa', fontSize: '12px', fontWeight: '700' }}>
                              {o.buyerPhone ? `📞 ${o.buyerPhone}` : ''}
                              {o.buyerPhone && o.buyerEmail ? ' · ' : ''}
                              {o.buyerEmail ? `✉️ ${o.buyerEmail}` : ''}
                            </p>
                          )}
                          <p style={{ margin: 0, color: '#888', fontSize: '13px' }}>
                            {lines.length > 1 ? `${lines.length} items · ${itemCount} units` : `${o.productName} × ${o.quantity}`}
                            {lines.length === 1 && lineVariantWords(lines[0]) && <span style={{ color: '#ddd', fontWeight: 700 }}> · {lineVariantWords(lines[0])}</span>}
                            {lines.length === 1 && !lineVariantWords(lines[0]) && variantLabel(o.color, o.size) && <span style={{ color: '#ddd', fontWeight: 700 }}> · {variantLabel(o.color, o.size)}</span>}
                          </p>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '6px' }}>
                            <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '22px', height: '22px', borderRadius: '999px', background: '#111', border: '1px solid #222', fontSize: '14px' }}>
                              {pm.icon}
                            </span>
                            <span style={{ color: '#666', fontSize: '12px' }}>{pm.label}</span>
                          </div>
                        </div>
                        <div style={{ textAlign: 'right', flexShrink: 0, marginLeft: '12px' }}>
                          {/* A cash order is stamped in cyan before anything else on the card,
                              so the shop can pick out what it has to collect for. */}
                          {isCodOrder(o) && (
                            <div style={{ marginBottom: '6px' }}>
                              <span style={{ display: 'inline-block', padding: '2px 8px', borderRadius: '999px', background: 'rgba(34,211,238,0.14)', border: '1px solid rgba(34,211,238,0.55)', color: COD_CYAN, fontSize: '10px', fontWeight: '800', letterSpacing: '0.2px' }}>
                                💵 CASH ON DELIVERY
                              </span>
                            </div>
                          )}
                          <p style={{ margin: '0 0 6px', color: green, fontSize: '13px', fontWeight: '700' }}>UGX {o.productPrice}</p>
                          <span style={{ background: st.bg, color: st.color, padding: '3px 10px', borderRadius: '20px', fontSize: '11px', fontWeight: '600' }}>
                            {st.text}
                          </span>
                          {money && (
                            <div style={{ marginTop: '6px', color: '#ffb020', fontSize: '11px', fontWeight: '700' }}>{money}</div>
                          )}
                          {sellerNow && (
                            <div style={{ marginTop: '6px', color: returnClock?.late ? '#ff4444' : '#ffb020', fontSize: '11px', fontWeight: '700' }}>
                              {sellerNow.icon} {sellerNow.text}{returnClock?.late ? ' · late' : ''}
                            </div>
                          )}
                        </div>
                      </div>
                      <p style={{ margin: '8px 0 0', color: '#444', fontSize: '11px' }}>{formatDate(o.createdAt)}</p>
                      {payLine && (
                        <p style={{ margin: '6px 0 0', color: green, fontSize: '12px', fontWeight: '700' }}>{payLine}</p>
                      )}
                    </div>

                    {isSelected && selected && (
                      <div style={{
                        background: '#111', border: `1px solid ${green}`, borderTop: 'none',
                        borderRadius: '0 0 12px 12px', padding: '16px', marginBottom: '8px',
                      }}>
                        {o.deliveryArea && <p style={{ margin: '0 0 8px', color: '#888', fontSize: '13px' }}>📍 {o.deliveryArea}</p>}
                        {o.orderId && <p style={{ margin: '0 0 8px', color: '#666', fontSize: '13px' }}>#{o.orderId}</p>}
                        <p style={{ margin: '0 0 4px', color: '#888', fontSize: '13px' }}>Channel: {pm.icon} {pm.label}</p>
                        {lines.length > 1 && (
                          <div style={{ margin: '0 0 6px', padding: '8px 10px', background: '#161616', border: '1px solid #262626', borderRadius: 8 }}>
                            {lines.map((line, index) => (
                              <p key={`${line.productId || line.productName}-${index}`} style={{ margin: '1px 0', color: '#ccc', fontSize: 12 }}>
                                {line.quantity} × {line.productName}{lineVariantWords(line) ? ` · ${lineVariantWords(line)}` : ''}
                              </p>
                            ))}
                          </div>
                        )}
                        <p style={{ margin: '0 0 4px', color: green, fontSize: '13px', fontWeight: '700' }}>
                          Total: UGX {orderLinesTotal(lines).toLocaleString()}
                        </p>
                        {payLine && (
                          <p style={{ margin: '0 0 4px', color: green, fontSize: '13px', fontWeight: '700' }}>{payLine}</p>
                        )}
                        {o.paymentNote && (
                          <p style={{ margin: '0 0 4px', color: '#ffb020', fontSize: '12px' }}>{o.paymentNote}</p>
                        )}
                        <p style={{ margin: '0 0 16px', color: '#555', fontSize: '12px' }}>Placed {formatDate(o.createdAt)}</p>

                        {/* The phone's card, word for word: on a new order, **Accept** and
                            **Decline** — and a cash order gets a third, **Dispatch**, which is the
                            door itself (the phone's Dispatch opens the delivery page; on the web
                            that page is one write, `fulfilled` plus the delivery and cash facts).
                            Decline now asks **why** before it writes: a refusal without a reason is
                            a wall, and that reason is both shown on the buyer's order and posted
                            into their thread. Out of stock opens the same sheet with its chip
                            already chosen, because "the shelf was empty" is its own word. */}
                        {declineTarget?.id === o.id ? (
                          <div style={{ background: '#1a1010', border: '1px solid #4a1d1d', borderRadius: 10, padding: 12, marginBottom: 8 }}>
                            <p style={{ margin: '0 0 8px', color: '#ffb3b3', fontSize: 13, fontWeight: 800 }}>
                              Why can’t you take this order? The buyer sees this.
                            </p>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                              {DECLINE_REASONS.map(reason => (
                                <button
                                  key={reason}
                                  type="button"
                                  onClick={() => { setDeclineReason(reason); setDeclineProblem('') }}
                                  style={{
                                    padding: '7px 10px',
                                    borderRadius: 999,
                                    cursor: 'pointer',
                                    fontSize: 12,
                                    fontWeight: 700,
                                    background: declineReason === reason ? '#ff4444' : 'transparent',
                                    color: declineReason === reason ? '#000' : '#ffb3b3',
                                    border: `1px solid ${declineReason === reason ? '#ff4444' : '#4a1d1d'}`,
                                  }}
                                >
                                  {reason}
                                </button>
                              ))}
                            </div>
                            <textarea
                              value={declineNote}
                              onChange={event => { setDeclineNote(event.target.value); setDeclineProblem('') }}
                              maxLength={MAX_DECLINE_NOTE}
                              placeholder={declineReason === 'Something else' ? 'Say it in your own words — this is what they read' : 'Anything to add? (optional)'}
                              style={{ width: '100%', boxSizing: 'border-box', minHeight: 60, padding: 9, borderRadius: 8, border: '1px solid #333', background: '#111', color: '#fff', fontSize: 12, marginBottom: 6, resize: 'vertical' }}
                            />
                            <p style={{ margin: '0 0 8px', color: '#666', fontSize: 11 }}>
                              {declineNote.length}/{MAX_DECLINE_NOTE} · it opens a chat with them, with the product and this reason
                            </p>
                            {declineProblem && (
                              <p role="alert" style={{ margin: '0 0 8px', color: '#ffb3b3', fontSize: 12 }}>{declineProblem}</p>
                            )}
                            <div style={{ display: 'flex', gap: 8 }}>
                              <button
                                type="button"
                                onClick={() => void submitDecline()}
                                disabled={declineBusy}
                                style={{ flex: 1, padding: 10, background: '#ff4444', color: '#000', border: 'none', borderRadius: 8, cursor: declineBusy ? 'default' : 'pointer', fontSize: 12, fontWeight: 800, opacity: declineBusy ? 0.6 : 1 }}
                              >
                                {declineBusy ? 'Sending…' : 'Send the reason'}
                              </button>
                              <button
                                type="button"
                                onClick={() => { setDeclineTarget(null); setDeclineProblem('') }}
                                disabled={declineBusy}
                                style={{ padding: '10px 14px', background: 'transparent', color: '#888', border: '1px solid #333', borderRadius: 8, cursor: 'pointer', fontSize: 12, fontWeight: 700 }}
                              >
                                Keep it
                              </button>
                            </div>
                          </div>
                        ) : (
                        (orderTab(o) === 'new' || orderTab(o) === 'paid') && (
                          <div className="rt-order-actions" style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                            {orderTab(o) === 'paid' || !['accepted', 'confirmed', 'awaiting_payment'].includes(String(o.status || '').toLowerCase()) ? (
                              <button onClick={() => void acceptOrder(o)} disabled={acceptBusy === o.id}
                                style={{ flex: '1 1 30%', padding: '10px', background: green, color: '#000', border: 'none', borderRadius: '8px', cursor: acceptBusy === o.id ? 'default' : 'pointer', fontSize: '12px', fontWeight: '700', opacity: acceptBusy === o.id ? 0.6 : 1 }}>
                                {acceptBusy === o.id ? 'Accepting…' : '✓ Accept'}
                              </button>
                            ) : null}
                            {isCodOrder(o) && (
                              <button onClick={() => dispatchOrder(o)}
                                style={{ flex: '1 1 30%', padding: '10px', background: COD_CYAN, color: '#000', border: 'none', borderRadius: '8px', cursor: 'pointer', fontSize: '12px', fontWeight: '800' }}>
                                ⇢ Dispatch
                              </button>
                            )}
                            <button onClick={() => openDecline(o)}
                              style={{ flex: '1 1 30%', padding: '10px', background: 'transparent', color: '#ff4444', border: '1px solid #ff4444', borderRadius: '8px', cursor: 'pointer', fontSize: '12px', fontWeight: '700' }}>
                              ✕ Decline
                            </button>
                            <button onClick={() => openDecline(o, 'Out of stock')}
                              style={{ flex: '1 1 30%', padding: '10px', background: 'transparent', color: '#888', border: '1px solid #333', borderRadius: '8px', cursor: 'pointer', fontSize: '12px', fontWeight: '600' }}>
                              Out of stock
                            </button>
                          </div>
                        )
                        )}

                        {/* ⭐ Ask for a rating. Only a delivered order can be rated at all, and the ask
                            lands in the thread the buyer already reads — as the stars, one tap. The
                            field is write-once (`firestore.rules`), so the button becomes the record
                            that this buyer has already been asked. */}
                        {o.status === 'fulfilled' && o.buyerUid && (
                          <button onClick={() => void requestRating(o)} disabled={Boolean(o.reviewAskedAt) || reviewAskBusy === o.id}
                            style={{ width: '100%', padding: '10px', marginBottom: '8px', background: o.reviewAskedAt ? '#16240c' : '#222', color: o.reviewAskedAt ? green : '#fff', border: `1px solid ${o.reviewAskedAt ? green : '#333'}`, borderRadius: '8px', cursor: o.reviewAskedAt || reviewAskBusy === o.id ? 'default' : 'pointer', fontSize: '12px', fontWeight: '700' }}>
                            {o.reviewAskedAt
                              ? '⭐ Rating requested'
                              : reviewAskBusy === o.id
                                ? 'Asking…'
                                : '⭐ Ask for a rating'}
                          </button>
                        )}

                        {/* ↩️ The buyer's return, and the seller's half of the promise: answer
                            within 48 hours. Silence is not an answer — it hands the whole thing to
                            rachett care, with the order and the reason attached. */}
                        {o.status === 'fulfilled' && o.returnState && (
                          <div style={{ background: '#101010', border: '1px solid #333', borderRadius: '10px', padding: '12px', marginBottom: '8px' }}>
                            <p style={{ margin: '0 0 4px', color: green, fontSize: '13px', fontWeight: '800' }}>
                              {sellerNow?.icon} {sellerNow?.text}
                            </p>
                            <p style={{ margin: '0 0 4px', color: '#ddd', fontSize: '12px' }}>
                              {reasonNow?.label || 'A return'}
                              {' · '}
                              {reasonNow?.fault === 'buyer' ? 'the buyer covers the trip back' : 'you cover the trip back'}
                            </p>
                            {o.returnNote && (
                              <p style={{ margin: '0 0 4px', color: '#aaa', fontSize: '12px', fontStyle: 'italic' }}>“{o.returnNote}”</p>
                            )}
                            {returnClock?.text && (
                              <p style={{ margin: '0 0 8px', color: returnClock.late ? '#ff4444' : '#888', fontSize: '12px', lineHeight: 1.5 }}>{returnClock.text}</p>
                            )}

                            {actions.length > 0 && (
                              <>
                                <textarea
                                  value={returnNotes[o.id] || ''}
                                  maxLength={MAX_RETURN_NOTE}
                                  onChange={e => setReturnNotes(prev => ({ ...prev, [o.id]: e.target.value }))}
                                  placeholder="A note for the buyer: what you need, or why you are refusing."
                                  style={{ width: '100%', minHeight: '58px', padding: '10px', borderRadius: '8px', border: '1px solid #333', background: '#0f0f0f', color: '#fff', fontSize: '12px', resize: 'vertical', boxSizing: 'border-box' }}
                                />
                                <div className="rt-order-actions" style={{ display: 'flex', gap: '8px', marginTop: '8px', flexWrap: 'wrap' }}>
                                  {actions.map(a => (
                                    <button key={a.state} onClick={() => void decideReturn(o, a.state)} disabled={returnBusy}
                                      style={{ flex: '1 1 auto', padding: '10px', background: a.state === 'declined' ? 'transparent' : green, color: a.state === 'declined' ? '#ff4444' : '#000', border: a.state === 'declined' ? '1px solid #ff4444' : 'none', borderRadius: '8px', cursor: returnBusy ? 'wait' : 'pointer', fontSize: '12px', fontWeight: '700' }}>
                                      {a.label}
                                    </button>
                                  ))}
                                </div>
                              </>
                            )}
                            {returnProblem?.id === o.id && (
                              <p style={{ margin: '8px 0 0', color: '#ff4444', fontSize: '12px', lineHeight: 1.5 }}>{returnProblem.text}</p>
                            )}
                          </div>
                        )}

                        <button onClick={() => setDeleteTarget(o)}
                          style={{ width: '100%', padding: '10px', background: 'transparent', color: '#ff4444', border: '1px solid #ff4444', borderRadius: '8px', cursor: 'pointer', fontSize: '12px', fontWeight: '600', marginTop: '8px' }}>
                          🗑️ Delete order
                        </button>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={!!deleteTarget}
        title="Delete this order?"
        message="This permanently removes the order. You can't undo this."
        confirmLabel="Delete"
        cancelLabel="Keep order"
        onConfirm={handleDeleteOrder}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  )
}

export default OrderHistory
import { useEffect, useRef, useState, useMemo, type ChangeEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { useConversation } from './useConversation'
import QuickRepliesPanel from './QuickRepliesPanel'
import { createCheckoutOrder } from './createBuyerOrder'
import { orderPriceNumber, orderQuantityNumber, type OrderLine } from './orderLines'
import { auth } from './firebase'
import { notify } from './notifications'
import { useDraft } from './useDraft'
import { uploadImageToCloudinary } from './uploadImage'
import { trackEvent } from './analytics'
import { toMillis } from './productCardUtils'
import { useSellerPresence } from './presence'
import { useBuyerName } from './useBuyerName'
import { nameLabel } from './buyerName'
import ProductPreview from './ProductPreview'
import RatePrompt from './RatePrompt'
import ReviewForm from './ReviewForm'
import { type Score } from './reviewUtils'
import OrderSentCard from './OrderSentCard'
import { publishCashOrder } from './orderCheckout'
import { useSellerStats } from './useSellerStats'
import SellerTrustBadges from './SellerTrustBadges'

const green = '#adff2f'

/** Consecutive photos from one sender inside this window collapse into a single cluster. */
const PHOTO_CLUSTER_WINDOW_MS = 3 * 60 * 1000

type Props = {
  sellerId: string
  buyerId: string
  sellerName?: string
  buyerName?: string
  productName?: string
  productPrice?: string
  productImage?: string
  productId?: string
}

export default function ConversationPanel({ sellerId, buyerId, sellerName, buyerName, productName, productPrice, productImage, productId }: Props) {
  const { messages, loading, sendMessage, sendImageBatch, conversationId } = useConversation(sellerId, buyerId)
  /** Where an order notice goes: the shop's own shelf, or the buyer's receipt. */
  const navigate = useNavigate()
  /** Who I am on this thread — decides the draft's counterpart and sender role. */
  const meIsSeller = Boolean(auth.currentUser?.uid) && auth.currentUser?.uid === sellerId
  /**
   * 🟢 Is the shop around? Read from the seller's own document (`presence.ts`), which is public and
   * already joined by half the market. A seller does not need to be told they are here, so the
   * listener is off for them — and an old shop with no `lastSeen` simply shows nothing.
   */
  const sellerPresence = useSellerPresence(sellerId, !meIsSeller)
  /** The shop's badges, so a buyer can see the seller's record without leaving the thread. */
  const { stats: sellerStats } = useSellerStats(sellerId)
  const { text, setText, clearDraft } = useDraft(
    conversationId ? `convo_${conversationId}` : 'none',
    {
      sellerId,
      buyerId,
      counterpartName: meIsSeller ? (buyerName || 'Buyer') : (sellerName || 'Seller'),
      counterpartRole: meIsSeller ? 'buyer' : 'seller',
      // The product rides along so a draft left here still says what it's about.
      productId,
      productName,
      productPrice,
      productImage,
    },
    { surface: 'inbox' },
  )
  const [showQuickReplies, setShowQuickReplies] = useState(false)
  const [showOrderModal, setShowOrderModal] = useState(false)
  const [buyerNameOrder, setBuyerNameOrder] = useState('')
  /** The buyer's own name, for the order form they fill in from inside a chat. */
  const myName = useBuyerName()
  const shownBuyerName = buyerNameOrder.trim() || myName.name
  const [quantity, setQuantity] = useState('1')
  const [deliveryArea, setDeliveryArea] = useState('')
  const [orderMessage, setOrderMessage] = useState('')
  const [orderSuccess, setOrderSuccess] = useState(false)
  const [orderRef, setOrderRef] = useState('')
  /** The Firestore document id — what the publish writes; `orderRef` is the human RT-XXXXXX. */
  const [orderDocIdForPay, setOrderDocIdForPay] = useState('')
  /**
   * The quantity the order was actually placed for. The form's own box is cleared once the order is
   * in, so without this the payment step would price a 3-item order as a 1-item one.
   */
  const [placedQuantity, setPlacedQuantity] = useState('1')
  /**
   * A product bubble can be about something other than the thread's current listing (a stock
   * request, or what the seller quoted earlier). When Buy is tapped on that bubble, this carries
   * *that* product into the same in-chat checkout.
   */
  const [orderBubble, setOrderBubble] = useState<{
    productId?: string
    productName?: string
    productPrice?: string
    productImage?: string
    quantity?: string
  } | null>(null)
  /** A draft is being written, or it is being shown to the shop ("Telling the shop…"). */
  const [publishing, setPublishing] = useState(false)
  const [sendError, setSendError] = useState('')
  const [publishNote, setPublishNote] = useState('')
  const [feedbackMessage, setFeedbackMessage] = useState('')
  const [feedbackType, setFeedbackType] = useState<'success' | 'error' | 'info'>('success')
  const [feedbackVisible, setFeedbackVisible] = useState(false)
  const listRef = useRef<HTMLDivElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [uploadingImage, setUploadingImage] = useState(false)
  const [pendingImages, setPendingImages] = useState<string[]>([])
  const [previewImage, setPreviewImage] = useState<string | null>(null)
  /**
   * A star tapped in the thread, and the buyer then wanted to say more: opens the full form with
   * that star already chosen, so the same question is never asked twice.
   */
  const [rateMore, setRateMore] = useState<{ orderId: string; orderRef?: string; productId: string; productName?: string; score?: Score } | null>(null)

  const showFeedback = (msg: string, type: 'success' | 'error' | 'info' = 'success') => {
    setFeedbackMessage(msg)
    setFeedbackType(type)
    setFeedbackVisible(true)
  }

  useEffect(() => {
    if (!feedbackVisible) return
    const timeoutId = window.setTimeout(() => setFeedbackVisible(false), 4500)
    return () => window.clearTimeout(timeoutId)
  }, [feedbackVisible])

  const handleBuyNow = async () => {
    if (!shownBuyerName.trim()) {
      showFeedback(notify.orderNameRequired, 'error')
      return
    }
    // The name they type here becomes the one every seller calls them — once, quietly.
    void myName.rememberIfNew(shownBuyerName, 'checkout')
    if (!deliveryArea.trim()) {
      showFeedback(notify.orderDeliveryRequired, 'error')
      return
    }
    const item = orderBubble ?? {
      productId,
      productName,
      productPrice,
      productImage,
      quantity,
    }
    if (!item.productName || !item.productPrice) {
      showFeedback(notify.orderSellerNotFound, 'error')
      return
    }
    const orderQuantity = item.quantity || quantity || '1'
    const qty = orderQuantityNumber(orderQuantity)
    const line: OrderLine = {
      ...(item.productId ? { productId: item.productId } : {}),
      productName: item.productName,
      productPrice: item.productPrice,
      quantity: qty,
      ...(item.productImage ? { productImage: item.productImage } : {}),
    }

    // A draft that already exists is a *retry*: publish that one rather than writing a second.
    if (orderDocIdForPay) {
      await publishDraft(orderDocIdForPay)
      return
    }
    setPublishing(true)
    setSendError('')
    try {
      const { orderRef: orderDocRef, orderId } = await createCheckoutOrder(sellerId, {
        buyerName: shownBuyerName.trim(),
        buyerUid: buyerId,
        productName: item.productName,
        productPrice: item.productPrice,
        ...(item.productId ? { productId: item.productId } : {}),
        productImage: item.productImage || '',
        quantity: String(qty),
        deliveryArea,
        items: [line],
        ...(orderMessage.trim() ? { buyerNote: orderMessage.trim() } : {}),
        sourcePlatform: 'Chat',
        createdAt: new Date(),
      })

      setOrderRef(orderId || '')
      setOrderDocIdForPay(orderDocRef.id)
      setPlacedQuantity(String(qty))
      setPublishing(false)
      // Pay on delivery, sent at once: the shop sees the order the moment the buyer taps.
      await publishDraft(orderDocRef.id)
    } catch (err) {
      console.error('Order error:', err)
      setPublishing(false)
      showFeedback(notify.orderFailed, 'error')
    }
  }

  /**
   * Show the draft to the shop as a pay-on-delivery order. The draft is kept if this fails, so
   * "Send order" again publishes the same order instead of writing a second one.
   */
  const publishDraft = async (docId: string) => {
    setPublishing(true)
    setSendError('')
    try {
      const sent = await publishCashOrder(sellerId, docId)
      if (sent.orderId) setOrderRef(sent.orderId)
      setPublishNote(sent.published ? '' : 'This order was already sent.')
      setOrderSuccess(true)
      // The form is cleared; the card stays open on the acknowledgement.
      setBuyerNameOrder(''); setQuantity('1'); setDeliveryArea(''); setOrderMessage('')
      handleOrderComplete()
    } catch (err) {
      console.warn('Order publish failed:', err)
      const why = String((err as { message?: string })?.message || '')
      setSendError(why && why.length <= 200 ? why : 'We could not send the order to the shop just now. Try again.')
    } finally {
      setPublishing(false)
    }
  }

  /** Close the order sheet — and start it clean, unless the draft is being shown to the shop. */
  const closeOrderSheet = () => {
    if (publishing) return
    setShowOrderModal(false)
    setOrderSuccess(false)
    setOrderRef('')
    setOrderDocIdForPay('')
    setOrderBubble(null)
    setPlacedQuantity('1')
    setSendError('')
    setPublishNote('')
    setBuyerNameOrder(''); setQuantity('1'); setDeliveryArea(''); setOrderMessage('')
  }

  /** Fired once, after the payment sheet has genuinely sent the order. */
  const handleOrderComplete = () => {
    trackEvent('order_placed', {
      productId: orderBubble?.productId || productId,
      productName: orderBubble?.productName || productName || '',
      sellerId,
      price: orderBubble?.productPrice || productPrice || '',
      quantity: placedQuantity,
      channel: 'chat',
      surface: 'inbox',
    })
  }

  // Role-based quick replies: sellers see seller replies, buyers see buyer questions
  const isSellerViewing = auth.currentUser?.uid === sellerId

  /** One `conversation_opened` per thread per mount — the top of the chat funnel. */
  const openedRef = useRef(false)
  useEffect(() => {
    if (openedRef.current || !conversationId) return
    openedRef.current = true
    trackEvent('conversation_opened', {
      conversationId,
      counterpartRole: isSellerViewing ? 'buyer' : 'seller',
      threadType: 'conversation',
    })
  }, [conversationId, isSellerViewing])

  useEffect(() => {
    const el = listRef.current
    if (!el || loading) return
    // Always snap straight to the latest message — no scroll animation
    el.scrollTop = el.scrollHeight
  }, [messages, loading])

  // Consecutive photo-only messages (same sender, within the window) become one compact cluster.
  const clusters = useMemo(() => {
    const isPhotoOnly = (m: any) =>
      m.type === 'image' && m.imageUrl && !(m.text && m.text !== '📷 Photo')
    const result: ({ kind: 'images'; messages: any[] } | { kind: 'single'; message: any })[] = []
    for (const m of messages) {
      if (!isPhotoOnly(m)) {
        result.push({ kind: 'single', message: m })
        continue
      }
      const prev = result[result.length - 1]
      if (prev && prev.kind === 'images' && prev.messages.length > 0) {
        const last = prev.messages[prev.messages.length - 1]
        const t1 = last.createdAt?.toDate?.()?.getTime() || 0
        const t2 = m.createdAt?.toDate?.()?.getTime() || 0
        if (last.senderId === m.senderId && t2 - t1 <= PHOTO_CLUSTER_WINDOW_MS) {
          prev.messages.push(m)
          continue
        }
      }
      result.push({ kind: 'images', messages: [m] })
    }
    return result
  }, [messages])

  const handleSend = async (newText?: string) => {
    const messageText = (newText !== undefined ? newText : text).trim()
    if (!messageText && pendingImages.length === 0) return
    const senderId = auth.currentUser?.uid
    if (!senderId) return
    if (!sellerId || !buyerId || sellerId === buyerId) {
      // No silent failures: a draft with nowhere to go must say so.
      showFeedback('This chat has no one to send to yet — open the product and tap Message again.', 'error')
      return
    }
    if (senderId === sellerId && senderId === buyerId) {
      showFeedback("You can't message your self.", 'error')
      return
    }
    /**
     * The product rides on the *first* message of a thread, so whoever receives it
     * knows what the message is about without asking.
     */
    const productOpts = (!loading && messages.length === 0 && (productId || productName))
      ? { productId, productName, productPrice, productImage }
      : undefined
    try {
      if (pendingImages.length > 0) {
        await sendImageBatch(senderId, pendingImages, messageText || '📷 Photo', sellerName || 'Seller', buyerName || 'Buyer')
      } else {
        const sent = await sendMessage(senderId, messageText, sellerName || 'Seller', buyerName || 'Buyer', productOpts)
        if (!sent) {
          showFeedback('This chat has no one to send to yet — open the product and tap Message again.', 'error')
          return
        }
      }
      clearDraft()
      setPendingImages([])
      setShowQuickReplies(false)

      const senderRole = senderId === sellerId ? 'seller' : 'buyer'
      trackEvent('message_sent', {
        conversationId,
        senderRole,
        productId,
        sellerId,
        hasPhoto: pendingImages.length > 0,
        isQuickReply: newText !== undefined,
        length: messageText.length,
        surface: 'inbox',
      })

      /**
       * How fast a seller answers is the trust metric nothing else can fake:
       * measured from the buyer's first message to this first reply.
       */
      if (senderRole === 'seller' && !messages.some(m => m.senderId === sellerId)) {
        const firstBuyerMessage = messages.find(m => m.senderId === buyerId)
        const sentAt = toMillis(firstBuyerMessage?.createdAt)
        trackEvent('seller_first_response', {
          conversationId,
          productId,
          latencyMinutes: sentAt ? Math.max(0, Math.round((Date.now() - sentAt) / 60000)) : undefined,
        })
      }
    } catch (err) {
      console.error('Failed to send conversation message:', err)
      showFeedback(notify.messageFailed, 'error')
    }
  }

  const handleQuickReply = async (reply: string) => {
    setText(reply)
    await handleSend(reply)
  }

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = '' // allow re-selecting the same file
    if (!file) return
    setUploadingImage(true)
    try {
      const url = await uploadImageToCloudinary(file)
      setPendingImages(prev => [...prev, url]) // stage it — nothing is sent until you hit Send
      trackEvent('image_uploaded', { kind: 'chat', surface: 'inbox', failed: false })
    } catch (err) {
      console.error('Photo upload failed:', err)
      trackEvent('image_uploaded', { kind: 'chat', surface: 'inbox', failed: true })
      showFeedback(notify.messageFailed, 'error')
    } finally {
      setUploadingImage(false)
    }
  }

  /**
   * The order this thread is still owed a rating for.
   *
   * The delivery bubble is where the receipt lands, so the stars belong there — but a thread that
   * has moved on ("thanks, it arrived") buries that bubble, and the buyer is still standing right
   * here. So the same one-tap ask is offered once more under the composer, and only then: while the
   * receipt is the last thing said, the bubble above already asks and there is nothing to repeat.
   *
   * Whether there is anything left to ask is `RatePrompt`'s own business — it reads the buyer's
   * comment first — so this only has to find the order.
   */
  const ratingAsk = useMemo(() => {
    if (meIsSeller) return null
    // Untyped rows on purpose: the thread's messages are a union (text · order · reviewAsk · image)
    // and only the order ones carry what this needs — the same shape the renderer above reads.
    const rows = messages as Array<Record<string, unknown>>
    const delivered = rows.filter(m => m.orderStatus === 'fulfilled' && m.productId && m.orderDocId)
    if (delivered.length === 0) return null
    const newest = delivered[delivered.length - 1]
    const last = rows[rows.length - 1]
    if (last && last.id === newest.id) return null
    return newest as { orderDocId: string; orderId?: string; productId: string; productName?: string }
  }, [messages, meIsSeller])

  /** What the in-chat checkout is currently selling: a bubble's product, or the thread's own. */
  const activeOrderProduct = orderBubble ?? {
    productId,
    productName,
    productPrice,
    productImage,
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <div style={{ borderBottom: '1px solid #222', paddingBottom: 12 }}>
        {/* The other person, not yourself: this header used to print the buyer's own name back to
            them, and a thread is only useful if it says who is on the other end. */}
        <div style={{ fontWeight: 800, fontSize: 18, color: '#fff' }}>{nameLabel(meIsSeller ? buyerName : sellerName)}</div>
        <div style={{ fontSize: 13, color: '#888', marginTop: 4 }}>
          Chat with {meIsSeller ? (buyerName || 'the buyer') : (sellerName || 'the seller')}
        </div>
        <SellerTrustBadges
          size="sm"
          realSeller={sellerStats.realSellerBadge}
          realSellerStatus={sellerStats.realSellerBadgeStatus}
          reliableSeller={sellerStats.reliableSellerBadge}
          reliableSellerStatus={sellerStats.reliableSellerBadgeStatus}
          style={{ marginTop: 8 }}
        />
        {/* 🟢 Active-seller badge — the one thing a buyer wants to know before waiting on an
            answer. Shown only when the shop has ever said hello, so "unknown" never reads as
            "offline". */}
        {!meIsSeller && sellerPresence.known && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
            <span
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 6,
                padding: '3px 10px', borderRadius: 999,
                fontSize: 12, fontWeight: 800, lineHeight: 1.5,
                background: sellerPresence.online ? '#12210d' : '#1a1a1a',
                color: sellerPresence.online ? green : '#999',
                border: `1px solid ${sellerPresence.online ? green : '#333'}`,
              }}
              title={sellerPresence.online ? 'This seller is in their shop right now' : 'When this seller was last in their shop'}
            >
              <span
                aria-hidden="true"
                style={{ width: 7, height: 7, borderRadius: '50%', background: sellerPresence.online ? green : '#555', flexShrink: 0 }}
              />
              {sellerPresence.label}
            </span>
            <span style={{ color: '#666', fontSize: 12 }}>
              {sellerPresence.online ? 'Your message will reach them now.' : 'They will see your message when they are back.'}
            </span>
          </div>
        )}
        {productName && productImage && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginTop: '12px', padding: '10px', background: '#111', borderRadius: '10px', border: '1px solid #222' }}>
            <img src={productImage} alt={productName}
              style={{ width: '48px', height: '48px', borderRadius: '8px', objectFit: 'cover' }} />
            <div>
              <div style={{ fontWeight: 700, fontSize: '13px', color: '#fff' }}>{productName}</div>
              {productPrice && <div style={{ fontWeight: 800, fontSize: '13px', color: green }}>UGX {productPrice}</div>}
            </div>
          </div>
        )}
      </div>

      <div ref={listRef} className="rt-thread" style={{ maxHeight: 420, overflowY: 'auto', padding: 12, background: '#0a0a0a', borderRadius: 14, border: '1px solid #222', display: 'flex', flexDirection: 'column', gap: 12 }}>
        {loading ? (
          <>
            <style>{`
              @keyframes rt-shimmer {
                0% { opacity: 0.4 }
                50% { opacity: 1 }
                100% { opacity: 0.4 }
              }
            `}</style>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 4 }}>
              {[0, 1, 2, 3].map(i => (
                <div key={i} style={{ display: 'flex', justifyContent: i % 2 === 0 ? 'flex-start' : 'flex-end' }}>
                  <div style={{ width: '60%', height: 34, borderRadius: 12, background: 'rgba(173,255,47,0.07)', animation: 'rt-shimmer 1.6s linear infinite' }} />
                </div>
              ))}
            </div>
          </>
        ) : messages.length === 0 ? (
          <div style={{ color: '#666', textAlign: 'center', padding: '12px 0' }}>
            {text.trim() ? '📝 Your draft is ready — hit Send when you are.' : 'No messages yet'}
          </div>
        ) : (
          clusters.map((c: any, ci: number) => {
            if (c.kind === 'images' && c.messages.length > 1) {
              const last = c.messages[c.messages.length - 1]
              const isSeller = last.senderId === sellerId
              const isMe = last.senderId === auth.currentUser?.uid
              const borderColor = isSeller ? '#3399ff' : '#ff4444'
              const senderName = isMe ? 'Me' : (isSeller ? (sellerName || 'Seller') : (buyerName || 'Buyer'))
              const senderIcon = isMe ? '👤' : (isSeller ? '🏪' : '👤')
              const status = last.status || 'sent'
              const statusInfo = { sent: { color: '#adff2f', label: 'Sent' }, delivered: { color: '#3399ff', label: 'Delivered' }, seen: { color: '#00e5ff', label: 'Seen' } }[status as 'sent' | 'delivered' | 'seen'] || { color: '#adff2f', label: 'Sent' }
              const cols = Math.min(c.messages.length, 3)
              return (
                <div key={`img-${ci}`} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ fontSize: 12, color: borderColor, fontWeight: 600 }}>{senderIcon} {senderName}</div>
                  <div style={{ display: 'grid', gridTemplateColumns: `repeat(${cols}, 1fr)`, gap: 6, maxWidth: cols === 1 ? 240 : 360 }}>
                    {c.messages.map((m: any) => (
                      <img key={m.id} src={m.imageUrl} alt="photo" onClick={() => setPreviewImage(m.imageUrl)}
                        style={{ width: '100%', aspectRatio: '1', objectFit: 'cover', borderRadius: 10, border: `1px solid ${borderColor}`, cursor: 'zoom-in' }} />
                    ))}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 11, color: '#666' }}>
                    <span>{last.createdAt?.toDate ? last.createdAt.toDate().toLocaleString() : 'Now'}</span>
                    {isMe && <span style={{ color: statusInfo.color, fontWeight: 700 }}>{statusInfo.label}</span>}
                  </div>
                </div>
              )
            }
            const m = c.kind === 'images' ? c.messages[0] : c.message
            if (m.type === 'order') {
              // A delivered bubble is the seller's "✓ Confirm" reaching the buyer — the only
              // place they learn the order is done — so the rating belongs right here: the stars,
              // one tap, authorised by this very order (`orderDocId`).
              const delivered = m.orderStatus === 'fulfilled'
              /**
               * A shop that cannot fill an order says so *in this thread*
               * (`postOrderDeclinedMessage` → `declineReasons.declineMessageFor`), and that bubble
               * is the last word the buyer has on the order — so it must not keep the green of a
               * fresh purchase, nor promise that somebody will confirm anything. "Out of stock"
               * keeps its own words, as it does on the buyer's orders list: an empty shelf is not
               * a decision about the buyer.
               */
              const declinedWord = m.orderStatus === 'out_of_stock'
                ? 'Out of stock'
                : m.orderStatus === 'declined'
                  ? 'Not accepted'
                  : ''
              const declined = declinedWord !== ''
              const tone = declined
                ? { border: '#4a1d1d', bg: '#1a1010', fg: '#ff6b6b', icon: '❌' }
                : { border: green, bg: '#12210d', fg: green, icon: delivered ? '✅' : '📦' }
              const askToRate = delivered && !meIsSeller && Boolean(m.productId) && Boolean(m.orderDocId)
              /**
               * 📦 **The order, as one small line in the thread.**
               *
               * An order used to be a card in the chat and a row of its own in the Inbox — the same
               * order in three places, and a shop with thirty orders had thirty "rows" to scroll
               * past before it could find a person. Now the thread says the one thing the other
               * person needs to know — "{name} placed an order." — and a tap opens the order
               * itself: the shop's shelf (`/orders?order=<doc id>`, the card already open, with
               * Accept / Decline, or Call / Message once accepted) or the buyer's own receipt.
               *
               * A delivered or refused order is not this line: those carry state the buyer acts on
               * (the stars to rate, "nothing was charged"), so they keep the card below.
               */
              const orderDocId = typeof m.orderDocId === 'string' ? m.orderDocId : ''
              const openOrder = () => {
                if (!orderDocId) return
                navigate(meIsSeller
                  ? `/orders?order=${encodeURIComponent(orderDocId)}`
                  : `/my-orders/${encodeURIComponent(sellerId)}/${encodeURIComponent(orderDocId)}`)
              }
              const noticeWho = meIsSeller ? `${nameLabel(buyerName)} placed an order.` : 'You placed an order.'
              if (!delivered && !declined) {
                return (
                  <div key={m.id} style={{ display: 'flex', justifyContent: 'center', margin: '4px 0' }}>
                    <button
                      type="button"
                      onClick={openOrder}
                      disabled={!orderDocId}
                      title={orderDocId ? 'Open the order' : undefined}
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '7px 12px', borderRadius: 999, background: '#141414', border: '1px solid #2a2a2a', color: '#ddd', fontSize: 12, fontWeight: 700, cursor: orderDocId ? 'pointer' : 'default' }}
                    >
                      <span>📦</span>
                      <span>{noticeWho}</span>
                      {orderDocId && <span style={{ color: green, fontWeight: 900 }}>›</span>}
                    </button>
                  </div>
                )
              }
              return (
                <div key={m.id} style={{ display: 'flex', justifyContent: 'center', margin: '4px 0' }}>
                  <div style={{ background: tone.bg, border: `1px solid ${tone.border}`, borderRadius: '12px', padding: '12px 16px', maxWidth: '90%', textAlign: 'center' }}>
                    <div style={{ fontSize: 18 }}>{tone.icon}</div>
                    <div style={{ fontWeight: 800, fontSize: 13, color: tone.fg }}>
                      {declined ? declinedWord : delivered ? 'Delivered' : 'Order Placed'}
                    </div>
                    {/* The same tap the fresh notice offers: a delivered or refused order still
                        opens, so the buyer can read it (or rate it) and the shop can find it. */}
                    <button
                      type="button"
                      onClick={openOrder}
                      disabled={!orderDocId}
                      style={{ background: 'transparent', border: 'none', padding: 0, marginTop: 4, font: 'inherit', fontSize: 12, color: '#fff', fontWeight: 700, cursor: orderDocId ? 'pointer' : 'default' }}
                    >
                      Ref: {m.orderId || 'RT-...'}{orderDocId ? ' ›' : ''}
                    </button>
                    <div style={{ fontSize: 12, color: '#aaa', marginTop: 2 }}>
                      {m.productName} · UGX {m.productPrice} × {m.quantity}
                      {m.variant && <span style={{ color: '#ddd', fontWeight: 700 }}> · {m.variant}</span>}
                    </div>
                    {m.buyerNote && (
                      <div style={{ marginTop: 6, padding: '6px 8px', background: '#0d1909', border: '1px solid #2f4a1a', borderRadius: 8, color: '#cbd5c0', fontSize: 12, lineHeight: 1.5, textAlign: 'left' }}>
                        “{m.buyerNote}”
                      </div>
                    )}
                    {declined ? (
                      // The one fact a decline owes the buyer: nothing was taken from them. The
                      // shop's own reason is already in the sentence above (`declineMessageFor`).
                      <div style={{ fontSize: 11, color: '#888', marginTop: 6 }}>
                        Nothing was charged — the shop’s reason is in the message above.
                      </div>
                    ) : delivered ? (
                      askToRate ? (
                        <RatePrompt
                          sellerId={sellerId}
                          productId={m.productId}
                          orderId={m.orderDocId}
                          orderRef={m.orderId}
                          productName={m.productName}
                          surface="inbox"
                          onWriteMore={score => setRateMore({
                            orderId: m.orderDocId,
                            orderRef: m.orderId,
                            productId: m.productId,
                            productName: m.productName,
                            score,
                          })}
                        />
                      ) : (
                        <div style={{ fontSize: 11, color: '#888', marginTop: 6 }}>Delivered 🎉</div>
                      )
                    ) : (
                      <div style={{ fontSize: 11, color: '#888', marginTop: 6 }}>{sellerName || 'The seller'} will confirm in your Inbox</div>
                    )}
                  </div>
                </div>
              )
            }
            if (m.type === 'reviewAsk') {
              // The seller's "please rate it", rendered as the thing it asks for: the stars, right
              // in the thread the buyer is already reading. Only the buyer gets them — the seller
              // sees their own ask waiting.
              const mine = m.senderId === auth.currentUser?.uid
              return (
                <div key={m.id} style={{ display: 'flex', justifyContent: 'center', margin: '4px 0' }}>
                  <div style={{ background: '#141414', border: '1px solid #2a2a2a', borderRadius: 12, padding: '12px 16px', maxWidth: '90%', textAlign: 'center' }}>
                    <div style={{ fontSize: 12, color: '#ccc', lineHeight: 1.5 }}>{m.text}</div>
                    {!mine && m.productId && m.orderDocId ? (
                      <RatePrompt
                        sellerId={sellerId}
                        productId={m.productId}
                        orderId={m.orderDocId}
                        orderRef={m.orderId}
                        productName={m.productName}
                        surface="inbox"
                        prompt="Tap a star — it takes a second."
                        onWriteMore={score => setRateMore({
                          orderId: m.orderDocId,
                          orderRef: m.orderId,
                          productId: m.productId,
                          productName: m.productName,
                          score,
                        })}
                      />
                    ) : (
                      <div style={{ fontSize: 11, color: '#666', marginTop: 6 }}>
                        {mine ? 'Waiting for the buyer to rate it.' : 'Open the product to rate it.'}
                      </div>
                    )}
                  </div>
                </div>
              )
            }
            if (m.type === 'image' && m.imageUrl) {
              const isSeller = m.senderId === sellerId
              const isMe = m.senderId === auth.currentUser?.uid
              const senderName = isMe ? 'Me' : (isSeller ? (sellerName || 'Seller') : (buyerName || 'Buyer'))
              const senderIcon = isMe ? '👤' : (isSeller ? '🏪' : '👤')
              const status = m.status || 'sent'
              const statusInfo = { sent: { color: '#adff2f', label: 'Sent' }, delivered: { color: '#3399ff', label: 'Delivered' }, seen: { color: '#00e5ff', label: 'Seen' } }[status as 'sent' | 'delivered' | 'seen'] || { color: '#adff2f', label: 'Sent' }
              return (
                <div key={m.id} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ fontSize: 12, color: isSeller ? '#3399ff' : '#ff4444', fontWeight: 600 }}>{senderIcon} {senderName}</div>
                  <img src={m.imageUrl} alt="photo" onClick={() => setPreviewImage(m.imageUrl)}
                    style={{ maxWidth: '75%', borderRadius: 12, border: `1px solid ${isSeller ? '#3399ff' : '#ff4444'}`, cursor: 'zoom-in', alignSelf: 'flex-start' }} />
                  {m.text && m.text !== '📷 Photo' && (
                    <div style={{ maxWidth: '75%', background: '#111', color: '#eee', padding: '10px 14px', borderRadius: '4px 12px 12px 12px', borderTop: '1px solid #222', borderRight: '1px solid #222', borderBottom: '1px solid #222', borderLeft: `4px solid ${isSeller ? '#3399ff' : '#ff4444'}`, fontSize: 14, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                      {m.text}
                    </div>
                  )}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 11, color: '#666' }}>
                    <span>{m.createdAt?.toDate ? m.createdAt.toDate().toLocaleString() : 'Now'}</span>
                    {isMe && <span style={{ color: statusInfo.color, fontWeight: 700 }}>{statusInfo.label}</span>}
                  </div>
                </div>
              )
            }
            if (m.type === 'product' || m.productName) {
              const isSeller = m.senderId === sellerId
              const isMe = m.senderId === auth.currentUser?.uid
              const borderColor = isSeller ? '#3399ff' : '#ff4444'
              const senderName = isMe ? 'Me' : (isSeller ? (sellerName || 'Seller') : (buyerName || 'Buyer'))
              const senderIcon = isMe ? '👤' : (isSeller ? '🏪' : '👤')
              const status = m.status || 'sent'
              const statusInfo = { sent: { color: '#adff2f', label: 'Sent' }, delivered: { color: '#3399ff', label: 'Delivered' }, seen: { color: '#00e5ff', label: 'Seen' } }[status as 'sent' | 'delivered' | 'seen'] || { color: '#adff2f', label: 'Sent' }
              const img = m.productImage || m.imageUrl || ''
              return (
                <div key={m.id} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ fontSize: 12, color: borderColor, fontWeight: 600 }}>{senderIcon} {senderName}</div>
                  <div style={{ alignSelf: 'flex-start', width: 'fit-content', maxWidth: '85%', background: '#111', border: `1px solid ${borderColor}`, borderRadius: '4px 12px 12px 12px', padding: 10, display: 'flex', gap: 10, alignItems: 'center', cursor: 'pointer' }} onClick={() => img && setPreviewImage(img)}>
                    {img && (
                      <img src={img} alt={m.productName || 'product'} style={{ width: 56, height: 56, borderRadius: 8, objectFit: 'cover', flexShrink: 0 }} />
                    )}
                    <div style={{ minWidth: 0 }}>
                      <div style={{ color: '#fff', fontWeight: 700, fontSize: 13 }}>
                        🛍️ {m.productName || 'Product'}
                        {m.variant && <span style={{ color: green, fontWeight: 800 }}> · {m.variant}</span>}
                      </div>
                      {m.productPrice && <div style={{ color: green, fontWeight: 800, fontSize: 13, marginTop: 2 }}>UGX {m.productPrice}</div>}
                    </div>
                  </div>
                  {!meIsSeller && m.productName && m.productPrice && (
                    <button
                      onClick={() => {
                        setOrderBubble({
                          productId: m.productId,
                          productName: m.productName,
                          productPrice: m.productPrice,
                          productImage: m.productImage || m.imageUrl,
                          quantity: String(m.quantity || '1'),
                        })
                        setShowOrderModal(true)
                      }}
                      style={{ alignSelf: 'flex-start', padding: '7px 14px', background: green, color: '#000', border: 'none', borderRadius: 999, fontWeight: 800, fontSize: 12, cursor: 'pointer' }}
                    >
                      ⚡ Buy now
                    </button>
                  )}
                  {m.text && m.text !== '🛍️ Product' && m.text !== '📷 Photo' && (
                    <div style={{ maxWidth: '85%', background: '#111', color: '#eee', padding: '10px 14px', borderRadius: '4px 12px 12px 12px', borderTop: '1px solid #222', borderRight: '1px solid #222', borderBottom: '1px solid #222', borderLeft: `4px solid ${borderColor}`, fontSize: 14, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{m.text}</div>
                  )}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 11, color: '#666' }}>
                    <span>{m.createdAt?.toDate ? m.createdAt.toDate().toLocaleString() : 'Now'}</span>
                    {isMe && <span style={{ color: statusInfo.color, fontWeight: 700 }}>{statusInfo.label}</span>}
                  </div>
                </div>
              )
            }
            const status = m.status || 'sent'
            const statusStyles: Record<string, { color: string; label: string }> = {
              sent: { color: '#adff2f', label: 'Sent' },
              delivered: { color: '#3399ff', label: 'Delivered' },
              seen: { color: '#00e5ff', label: 'Seen' },
            }
            const statusInfo = statusStyles[status] || statusStyles.sent
            const isSeller = m.senderId === sellerId
            const isMe = m.senderId === auth.currentUser?.uid
            const borderColor = isSeller ? '#3399ff' : '#ff4444'
            const senderName = isMe ? 'Me' : (isSeller ? (sellerName || 'Seller') : (buyerName || 'Buyer'))
            const senderIcon = isMe ? '👤' : (isSeller ? '🏪' : '👤')
            return (
              <div key={m.id} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ fontSize: 12, color: borderColor, fontWeight: 600 }}>{senderIcon} {senderName}</div>
                <div style={{ alignSelf: 'flex-start', width: 'fit-content', maxWidth: '80%', background: '#111', color: '#eee', padding: '14px', borderRadius: '4px 12px 12px 12px', borderTop: '1px solid #222', borderRight: '1px solid #222', borderBottom: '1px solid #222', borderLeft: `4px solid ${borderColor}`, fontSize: 14, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                  {m.text}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 11, color: '#666' }}>
                  <span>{m.createdAt?.toDate ? m.createdAt.toDate().toLocaleString() : 'Now'}</span>
                  {isMe && (
                    <span style={{ color: statusInfo.color, fontWeight: 700 }}>{statusInfo.label}</span>
                  )}
                </div>
              </div>
            )
          })
        )}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <button onClick={() => setShowQuickReplies(prev => !prev)} style={{ width: 46, height: 46, borderRadius: 16, background: '#222', border: '1px solid #333', color: '#fff', cursor: 'pointer', fontSize: 24, lineHeight: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>+</button>
          <button onClick={() => fileInputRef.current?.click()} disabled={uploadingImage}
            style={{ width: 46, height: 46, borderRadius: 16, background: uploadingImage ? '#333' : '#222', border: '1px solid #333', color: uploadingImage ? '#888' : '#fff', cursor: uploadingImage ? 'not-allowed' : 'pointer', fontSize: 20, lineHeight: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            {uploadingImage ? '⏳' : '📎'}
          </button>
          <input ref={fileInputRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={handleFileChange} />
          <input value={text} onChange={e => setText(e.target.value)} placeholder="Write a reply..." style={{ flex: 1, padding: '14px 16px', borderRadius: 16, border: '1px solid #333', background: '#101010', color: '#fff', minHeight: 46 }} />
          <button onClick={() => handleSend()} disabled={uploadingImage}
            style={{ background: uploadingImage ? '#3a4d2a' : '#adff2f', color: '#000', padding: '13px 22px', borderRadius: 16, border: 'none', fontWeight: 700, cursor: uploadingImage ? 'not-allowed' : 'pointer' }}>Send</button>
        </div>
        {pendingImages.length > 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, background: '#111', border: '1px solid #333', borderRadius: 12, padding: 8 }}>
            <div style={{ display: 'flex', gap: 6, overflowX: 'auto' }}>
              {pendingImages.map((url, i) => (
                <div key={i} style={{ position: 'relative', flexShrink: 0 }}>
                  <img src={url} alt="photo" style={{ width: 56, height: 56, borderRadius: 8, objectFit: 'cover' }} />
                  <button onClick={() => setPendingImages(prev => prev.filter((_, j) => j !== i))} disabled={uploadingImage}
                    style={{ position: 'absolute', top: -6, right: -6, background: '#ff4444', border: 'none', color: '#fff', borderRadius: '50%', width: 18, height: 18, cursor: uploadingImage ? 'not-allowed' : 'pointer', fontSize: 10, lineHeight: 1 }}>✕</button>
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ color: '#888', fontSize: 12, lineHeight: 1.4 }}>
                {uploadingImage ? 'Uploading photo…' : `${pendingImages.length} photo${pendingImages.length > 1 ? 's' : ''} — sends together.`}
              </span>
              <button onClick={() => setPendingImages([])} disabled={uploadingImage}
                style={{ padding: '4px 10px', background: 'transparent', color: '#ff6666', border: '1px solid #553333', borderRadius: 8, cursor: uploadingImage ? 'not-allowed' : 'pointer', fontSize: 12 }}>
                Clear all
              </button>
            </div>
          </div>
        ) : uploadingImage ? (
          <p style={{ margin: 0, color: '#888', fontSize: 12 }}>Uploading photo…</p>
        ) : null}

        {showQuickReplies && (
          <QuickRepliesPanel isSeller={isSellerViewing} onPick={handleQuickReply} />
        )}

        {/* Send order — only for the buyer, and without ever leaving this chat. Pay on delivery. */}
        {auth.currentUser && auth.currentUser.uid === buyerId && buyerId !== sellerId && productName && productPrice && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <button
              onClick={() => {
                setOrderBubble(null)
                setShowOrderModal(true)
              }}
              style={{ width: '100%', padding: '14px', background: green, color: '#000', border: 'none', borderRadius: '12px', fontWeight: 800, cursor: 'pointer', fontSize: '15px' }}
            >
              ⚡ Send order — UGX {productPrice}
            </button>
            <p style={{ margin: 0, color: '#777', fontSize: 11, textAlign: 'center' }}>
              Pay cash on delivery. The order and the receipt stay in this conversation.
            </p>
          </div>
        )}

        {/* The rating, asked where the buyer already is. The receipt above asked first, so this one
            appears only once the thread has moved past it — and only while they have not rated. */}
        {ratingAsk && (
          <div style={{ background: '#111', border: '1px solid #222', borderRadius: 12, padding: '10px 12px' }}>
            <RatePrompt
              sellerId={sellerId}
              productId={ratingAsk.productId}
              orderId={ratingAsk.orderDocId}
              orderRef={ratingAsk.orderId}
              productName={ratingAsk.productName}
              surface="inbox-thread"
              prompt={`How was ${ratingAsk.productName || 'your order'}?`}
              onWriteMore={score => setRateMore({
                orderId: ratingAsk.orderDocId,
                orderRef: ratingAsk.orderId,
                productId: ratingAsk.productId,
                productName: ratingAsk.productName,
                score,
              })}
            />
          </div>
        )}
      </div>

      {/* Feedback Toast */}
      {feedbackVisible && (
        <div style={{ position: 'fixed', top: '20px', left: '50%', transform: 'translateX(-50%)', zIndex: 2000, maxWidth: '400px', width: '90%', padding: '14px 16px', borderRadius: '14px', border: `1px solid ${feedbackType === 'success' ? '#2f8' : feedbackType === 'error' ? '#f55' : '#55d'}`, background: feedbackType === 'success' ? '#122a0d' : feedbackType === 'error' ? '#2a0d0d' : '#0d122a', color: '#fff', fontSize: '14px', textAlign: 'center' }}>
          {feedbackMessage}
        </div>
      )}

      {/* Full-screen photo preview */}
      {previewImage && (
        <ProductPreview images={[previewImage]} startIndex={0} onClose={() => setPreviewImage(null)} />
      )}

      {/* The rest of the comment — chips, words, a photo — for a buyer who tapped a star in the
          thread and then wanted to say more. The star they tapped is already chosen, so the form
          never asks the same question twice. */}
      {rateMore && (
        <ReviewForm
          key={rateMore.orderId}
          sellerId={sellerId}
          productId={rateMore.productId}
          orderId={rateMore.orderId}
          orderRef={rateMore.orderRef}
          productName={rateMore.productName}
          initialScore={rateMore.score}
          surface="inbox"
          onClose={() => setRateMore(null)}
        />
      )}

      {/* Order Modal */}
      {showOrderModal && (
        <div className="rt-modal-overlay" onClick={closeOrderSheet}
          style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.85)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '20px' }}>
          <div className="rt-modal-box" onClick={e => e.stopPropagation()}
            style={{ background: '#1a1a1a', borderRadius: '16px', padding: '28px', width: '100%', maxWidth: '400px', border: '1px solid #222', textAlign: 'center' }}>
            {orderSuccess ? (
              <OrderSentCard
                orderRef={orderRef}
                sellerId={sellerId}
                orderDocId={orderDocIdForPay}
                sellerName={sellerName}
                note={publishNote}
                onClose={closeOrderSheet}
                closeDisabled={publishing}
              />
            ) : (
              <>
                <h3 style={{ margin: '0 0 4px', fontSize: '18px', fontWeight: '800', color: '#fff', textAlign: 'left' }}>
                  Order {activeOrderProduct.productName}
                </h3>
                <p style={{ margin: '0 0 6px', color: green, fontSize: '14px', fontWeight: '700', textAlign: 'left' }}>
                  UGX {activeOrderProduct.productPrice} each
                </p>
                <p style={{ margin: '0 0 20px', color: '#777', fontSize: 12, textAlign: 'left' }}>
                  Pay cash on delivery. The seller confirms the order right here in this chat.
                </p>
                <input placeholder="Your name" value={shownBuyerName} onChange={e => setBuyerNameOrder(e.target.value)}
                  style={{ width: '100%', padding: '12px', borderRadius: '8px', border: '1px solid #333', marginBottom: '6px', boxSizing: 'border-box', fontSize: '14px', background: '#111', color: '#fff' }} />
                <p style={{ margin: '0 0 12px', color: '#777', fontSize: 12, textAlign: 'left' }}>
                  Sellers see you as <strong style={{ color: green }}>{nameLabel(shownBuyerName)}</strong>
                </p>
                <input placeholder="Quantity" value={quantity} onChange={e => setQuantity(e.target.value)} type="number" min="1"
                  style={{ width: '100%', padding: '12px', borderRadius: '8px', border: '1px solid #333', marginBottom: '24px', boxSizing: 'border-box', fontSize: '14px', background: '#111', color: '#fff' }} />
                <input placeholder="Delivery area e.g. Nakawa, Kampala" value={deliveryArea} onChange={e => setDeliveryArea(e.target.value)}
                  style={{ width: '100%', padding: '12px', borderRadius: '8px', border: '1px solid #333', marginBottom: '24px', boxSizing: 'border-box', fontSize: '14px', background: '#111', color: '#fff' }} />
                <textarea placeholder="Write a message to the seller (optional)" value={orderMessage} onChange={e => setOrderMessage(e.target.value)}
                  style={{ width: '100%', minHeight: '100px', padding: '12px', borderRadius: '8px', border: '1px solid #333', marginBottom: '24px', boxSizing: 'border-box', fontSize: '14px', background: '#111', color: '#fff', resize: 'vertical' }} />
                {sendError && (
                  <p role="alert" style={{ margin: '0 0 10px', padding: '9px 11px', borderRadius: 10, background: '#2a0d0d', border: '1px solid #f55', color: '#ffb3b3', fontSize: 12, lineHeight: 1.5, textAlign: 'left' }}>
                    {sendError}
                  </p>
                )}
                <button onClick={handleBuyNow}
                  disabled={publishing}
                  style={{ width: '100%', padding: '14px', background: green, color: '#000', border: 'none', borderRadius: '8px', fontWeight: 800, cursor: publishing ? 'wait' : 'pointer', opacity: publishing ? 0.7 : 1, fontSize: '15px', marginBottom: '12px' }}>
                  {publishing ? 'Telling the shop…' : `Send order · UGX ${(orderPriceNumber(activeOrderProduct.productPrice || '') * orderQuantityNumber(quantity)).toLocaleString('en-US')}`}
                </button>
                <button onClick={closeOrderSheet}
                  style={{ width: '100%', padding: '12px', background: 'transparent', color: '#555', border: '1px solid #222', borderRadius: '8px', cursor: 'pointer', fontSize: '14px' }}>
                  Cancel
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

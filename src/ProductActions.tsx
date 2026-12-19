import { useRef, useState, type ChangeEvent } from 'react'
import { auth } from './firebase'
import { ensureGuest, guestOrderFields, GuestError } from './guest'
import { createCheckoutOrder } from './createBuyerOrder'
import { publishCashOrder } from './orderCheckout'
import GuestLoginPrompt from './GuestLoginPrompt'
import { orderPriceNumber, orderQuantityNumber, type OrderLine } from './orderLines'
import { useDraft } from './useDraft'
import { uploadImageToCloudinary } from './uploadImage'
import { getConversationId, sendConversationMessage } from './useConversation'
import { notify } from './notifications'
import { useBuyerName } from './useBuyerName'
import { nameLabel } from './buyerName'
import { detectSource } from './tracking'
import { trackEvent } from './analytics'
import QuickRepliesPanel from './QuickRepliesPanel'
import { green, type CardProduct } from './productCardUtils'
import { variantLabel, type Variant } from './productSheetUtils'

type Props = {
  orderProduct: CardProduct | null
  messageProduct: CardProduct | null
  onCloseOrder: () => void
  onCloseMessage: () => void
  /** What the buyer picked in the details sheet — shown back to them and carried onto the order. */
  orderVariant?: Variant
  messageVariant?: Variant
  /** How many the details sheet was set to, so the form opens at that number instead of "1". */
  orderQuantity?: string
  /** Which page opened these modals — stamped on order/message events. */
  surface?: string
}

/**
 * The Order + Message modals shared by Browse and Nearby — same fields, same
 * drafts, quick replies and photo attach. The host page only owns which product
 * is open.
 *
 * An order is pay-on-delivery and sent the moment the buyer taps: the draft is
 * written and `publishCashOrder` runs in the same breath, so the shop has it at
 * once. A guest is then offered "Please log in" over the acknowledgement
 * (`GuestLoginPrompt`) — never before the order.
 */
export default function ProductActions({
  orderProduct,
  messageProduct,
  onCloseOrder,
  onCloseMessage,
  orderVariant,
  messageVariant,
  orderQuantity,
  surface = 'nearby',
}: Props) {
  /** What sellers call this buyer — pre-filled at checkout, remembered once they use it. */
  const myName = useBuyerName()
  const [buyerName, setBuyerName] = useState('')
  const [quantity, setQuantity] = useState(orderQuantity || '1')
  const [deliveryArea, setDeliveryArea] = useState('')
  const [orderMessage, setOrderMessage] = useState('')
  /**
   * The name field starts pre-filled with what they chose (or what we suggest from their account),
   * but their typing always wins — no effect, no flicker.
   */
  const shownName = buyerName.trim() || myName.name
  const [orderSuccess, setOrderSuccess] = useState(false)
  /** The draft order behind the acknowledgement — Firestore id for the server, `RT-…` for the buyer. */
  const [orderDocId, setOrderDocId] = useState('')
  const [orderRef, setOrderRef] = useState('')
  /** The anonymous uid the order was placed under, so the popup can ask them to keep it. */
  const [guestUid, setGuestUid] = useState('')
  /** A draft is being written, or it is being published to the shop. */
  const [placing, setPlacing] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [sendError, setSendError] = useState('')
  const [publishNote, setPublishNote] = useState('')
  const [showQuickReplies, setShowQuickReplies] = useState(false)
  const [photoUrl, setPhotoUrl] = useState('')
  const [photoUploading, setPhotoUploading] = useState(false)
  const photoFileRef = useRef<HTMLInputElement | null>(null)
  /** One thread, one draft — product-keyed until the uid is known, so nothing is lost. */
  const draftUid = auth.currentUser?.uid ?? ''
  const messageDraftKey = messageProduct
    ? (draftUid && messageProduct.sellerId
        ? `convo_${getConversationId(messageProduct.sellerId, draftUid)}`
        : `product_${messageProduct.id}`)
    : 'none'
  const {
    text: messageText,
    setText: setMessageText,
    draft: draftMsg,
    clearDraft: clearMsgDraft,
    saveNow: saveMsgDraft,
  } = useDraft(
    messageDraftKey,
    messageProduct
      ? {
          sellerId: messageProduct.sellerId || '',
          buyerId: draftUid,
          counterpartName: messageProduct.businessName || 'Seller',
          counterpartRole: 'seller',
          productId: messageProduct.id,
          productName: messageProduct.name,
          productPrice: messageProduct.price,
          productImage: messageProduct.imageUrl,
          sellerSlug: messageProduct.sellerSlug,
        }
      : undefined,
    { surface },
  )

  const closeOrder = () => {
    // Closing while the request is in the air would lose the only place the reference is shown.
    if (placing || publishing) return
    setOrderSuccess(false)
    setOrderDocId('')
    setOrderRef('')
    setGuestUid('')
    setSendError('')
    setPublishNote('')
    onCloseOrder()
  }

  const closeMessageModal = () => {
    // Flush before the key changes to 'none' — a last-millisecond draft must survive.
    saveMsgDraft()
    setShowQuickReplies(false)
    setPhotoUrl('')
    onCloseMessage()
  }

  const handleOrder = async () => {
    // No wall, no password. The tap that means something is the sign-up: a visitor gets a real
    // uid (the five-character rgID the phone gives them) and the order is theirs from then on.
    // `ensureGuest` never mints over a session, so a member and an existing guest both pass through.
    let user = auth.currentUser
    if (!user) {
      try {
        user = await ensureGuest()
      } catch (err) {
        alert(err instanceof GuestError ? err.message : 'Could not open a session. Try again.')
        return
      }
    }
    if (orderProduct && orderProduct.sellerId === user.uid) {
      alert(notify.messageSelfBlock)
      return
    }
    if (!orderProduct) return
    if (!shownName.trim()) {
      alert('Add your name so the seller knows who is buying.')
      return
    }
    if (!deliveryArea.trim()) {
      alert('Add a delivery area so the seller knows where to send it.')
      return
    }
    // The name they just confirmed at checkout becomes what every seller calls them, once.
    void myName.rememberIfNew(shownName, 'checkout')
    const sourcePlatform = detectSource()
    const qty = orderQuantityNumber(quantity)
    const line: OrderLine = {
      productId: orderProduct.id,
      productName: orderProduct.name,
      productPrice: orderProduct.price,
      quantity: qty,
      ...(orderProduct.imageUrl ? { productImage: orderProduct.imageUrl } : {}),
      ...(orderVariant?.color ? { color: orderVariant.color } : {}),
      ...(orderVariant?.size ? { size: orderVariant.size } : {}),
    }
    // A draft that already exists is a *retry*: publish that one rather than writing a second.
    if (orderDocId) {
      await publishDraft(orderProduct.sellerId, orderDocId, String(qty))
      return
    }

    setPlacing(true)
    setSendError('')
    try {
      const { orderRef: orderDoc, orderId } = await createCheckoutOrder(orderProduct.sellerId, {
        buyerName: shownName.trim(),
        buyerUid: user.uid,
        // Only ever written when it is true: a member's order stays what it always was.
        ...guestOrderFields(user),
        productName: orderProduct.name,
        productPrice: orderProduct.price,
        productId: orderProduct.id,
        productImage: orderProduct.imageUrl || '',
        quantity: String(qty),
        deliveryArea: deliveryArea.trim(),
        ...(orderVariant?.color ? { color: orderVariant.color } : {}),
        ...(orderVariant?.size ? { size: orderVariant.size } : {}),
        items: [line],
        ...(orderMessage.trim() ? { buyerNote: orderMessage.trim() } : {}),
        sourcePlatform,
        createdAt: new Date(),
      })
      setOrderDocId(orderDoc.id)
      setOrderRef(orderId)
      setGuestUid(user.isAnonymous ? user.uid : '')
      setPlacing(false)
      // Pay on delivery, sent at once: the shop sees the order the moment the buyer taps, and
      // nothing on this client waits for a payment rail it does not have.
      await publishDraft(orderProduct.sellerId, orderDoc.id, String(qty))
    } catch (err) {
      console.error('Order failed:', err)
      setPlacing(false)
      setSendError('We could not save the order. Check your connection and try again.')
    }
  }

  /**
   * Show the draft to the shop as a pay-on-delivery order. The draft is kept if this fails, so
   * "Send order" again publishes the same order instead of writing a second one.
   */
  const publishDraft = async (sellerId: string, docId: string, qty: string) => {
    setPublishing(true)
    setSendError('')
    try {
      const sent = await publishCashOrder(sellerId, docId)
      setPublishNote(sent.published ? '' : 'This order was already sent.')
      setOrderSuccess(true)
      // The form is cleared; the card stays open on the acknowledgement.
      setBuyerName('')
      setQuantity('1')
      setDeliveryArea('')
      setOrderMessage('')
      handleOrderComplete(qty)
    } catch (err) {
      console.warn('Order publish failed:', err)
      const why = String((err as { message?: string })?.message || '')
      setSendError(why && why.length <= 200 ? why : 'We could not send the order to the shop just now. Try again.')
    } finally {
      setPublishing(false)
    }
  }

  /** Fired once, after the order is genuinely sent. */
  const handleOrderComplete = (qty: string) => {
    if (!orderProduct) return
    trackEvent('order_placed', {
      productId: orderProduct.id,
      sellerId: orderProduct.sellerId,
      price: orderProduct.price,
      quantity: qty,
      channel: detectSource(),
      surface,
    })
  }

  const handleSendMessage = async () => {
    if ((!messageText.trim() && !photoUrl) || !messageProduct) return
    // Asking is not a privilege: a guest asks, and the shop answers in the same thread.
    // The tap is the sign-up: `ensureGuest` mints nothing over a session already open.
    let user = auth.currentUser
    if (!user) {
      try {
        user = await ensureGuest()
      } catch (err) {
        alert(err instanceof GuestError ? err.message : 'Could not open a session. Try again.')
        return
      }
    }

    if (messageProduct.sellerId === user.uid) {
      alert(notify.messageSelfBlock)
      return
    }

    // One flow, member or guest: it lands in the shared conversation with the seller.
    try {
      const buyerUid = user.uid
      await sendConversationMessage(
        messageProduct.sellerId,
        buyerUid,
        buyerUid,
        messageText.trim() || (photoUrl ? '📷 Photo' : '🛍️ Product'),
        messageProduct.businessName || 'Seller',
        shownName || myName.label,
        {
          ...(photoUrl ? { imageUrl: photoUrl, type: 'image' } : {}),
          productId: messageProduct.id,
          productName: messageProduct.name,
          productPrice: messageProduct.price,
          productImage: messageProduct.imageUrl,
          color: messageVariant?.color,
          size: messageVariant?.size,
        },
      )
      trackEvent('message_sent', {
        productId: messageProduct.id,
        sellerId: messageProduct.sellerId,
        hasPhoto: Boolean(photoUrl),
        length: messageText.trim().length,
        surface,
        channel: detectSource(),
      })
      clearMsgDraft()
      closeMessageModal()
      alert('Message sent! The seller will reply soon.')
    } catch (err) {
      console.error('Message error:', err)
      alert('Failed to send message. Try again.')
    }
  }

  const handlePhoto = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setPhotoUploading(true)
    try {
      const url = await uploadImageToCloudinary(file)
      setPhotoUrl(url)
    } catch (err) {
      console.error('Photo upload failed:', err)
      alert('Could not upload that photo. Try another one.')
    } finally {
      setPhotoUploading(false)
    }
  }

  return (
    <>
      {/* ── Order modal ─────────────────────────────────────────────── */}
      {orderProduct && (
        <div className="rt-modal-overlay" onClick={closeOrder}
          style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.85)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px', overflowY: 'auto' }}>
          <div onClick={e => e.stopPropagation()}
            style={{ background: '#1a1a1a', borderRadius: '16px', padding: '28px', width: '100%', maxWidth: '400px', border: '1px solid #222', textAlign: 'center' }}>
            {orderSuccess ? (
              <div>
                <div style={{ width: '56px', height: '56px', borderRadius: '50%', background: '#12210d', border: `2px solid ${green}`, display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 14px', fontSize: 24 }}>
                  📦
                </div>
                <h3 style={{ color: '#fff', fontWeight: '800', fontSize: 18, margin: '0 0 4px', textAlign: 'left' }}>Order sent — the shop has it</h3>
                <p style={{ color: '#888', fontSize: 13, margin: '0 0 6px', textAlign: 'left', lineHeight: 1.5 }}>
                  {orderProduct.businessName || 'The seller'} has your order and will confirm it in your rachett chat.
                  {' '}Pay cash when it arrives.
                </p>
                {orderRef && (
                  <p style={{ color: green, fontWeight: 800, fontSize: 14, margin: '0 0 4px', textAlign: 'left', letterSpacing: 0.5 }}>{orderRef}</p>
                )}
                {publishNote && <p style={{ color: '#ffb020', fontSize: 12, margin: '0 0 4px', textAlign: 'left' }}>{publishNote}</p>}
                {guestUid && (
                  <GuestLoginPrompt
                    guestUid={guestUid}
                    sellerId={orderProduct.sellerId}
                    orderDocId={orderDocId}
                    orderKeys={orderDocId ? [`${orderProduct.sellerId}/${orderDocId}`] : []}
                  />
                )}
                <button onClick={closeOrder}
                  disabled={placing || publishing}
                  style={{ width: '100%', marginTop: 14, padding: 12, background: 'transparent', color: '#888', border: '1px solid #333', borderRadius: 10, cursor: placing || publishing ? 'default' : 'pointer', fontSize: 14, fontWeight: 700 }}>
                  Close
                </button>
              </div>
            ) : (
              <>
                <h3 style={{ margin: '0 0 4px', fontSize: '18px', fontWeight: '800', color: '#fff', textAlign: 'left' }}>
                  Order {orderProduct.name}
                </h3>
                <p style={{ margin: '0 0 24px', color: green, fontSize: '14px', fontWeight: '700', textAlign: 'left' }}>
                  UGX {orderProduct.price} each
                  {variantLabel(orderVariant?.color, orderVariant?.size) && (
                    <span style={{ color: '#ddd' }}> · {variantLabel(orderVariant?.color, orderVariant?.size)}</span>
                  )}
                </p>
                {orderProduct.imageUrl && (
                  <img src={orderProduct.imageUrl} alt={orderProduct.name}
                    style={{ width: '100%', height: '120px', objectFit: 'cover', borderRadius: '10px', marginBottom: '16px' }} />
                )}
                <input placeholder="Your name" value={shownName} onChange={e => setBuyerName(e.target.value)}
                  style={{ width: '100%', padding: '12px', borderRadius: '8px', border: '1px solid #333', marginBottom: '6px', boxSizing: 'border-box', fontSize: '14px', background: '#111', color: '#fff' }} />
                <p style={{ margin: '0 0 12px', color: '#777', fontSize: 12, textAlign: 'left' }}>
                  Sellers see you as <strong style={{ color: green }}>{nameLabel(shownName)}</strong>
                  {myName.confirmed ? '' : ' — change it if you like, we\'ll remember it.'}
                </p>
                <input placeholder="Quantity" value={quantity} onChange={e => setQuantity(e.target.value)} type="number" min="1"
                  style={{ width: '100%', padding: '12px', borderRadius: '8px', border: '1px solid #333', marginBottom: '12px', boxSizing: 'border-box', fontSize: '14px', background: '#111', color: '#fff' }} />
                <input placeholder="Delivery area e.g. Nakawa, Kampala" value={deliveryArea} onChange={e => setDeliveryArea(e.target.value)}
                  style={{ width: '100%', padding: '12px', borderRadius: '8px', border: '1px solid #333', marginBottom: '12px', boxSizing: 'border-box', fontSize: '14px', background: '#111', color: '#fff' }} />
                <textarea placeholder="Write a message to the seller (optional)" value={orderMessage} onChange={e => setOrderMessage(e.target.value)}
                  style={{ width: '100%', minHeight: '80px', padding: '12px', borderRadius: '8px', border: '1px solid #333', marginBottom: '20px', boxSizing: 'border-box', fontSize: '14px', background: '#111', color: '#fff', resize: 'vertical' }} />
                <p style={{ margin: '0 0 10px', color: '#777', fontSize: 12, textAlign: 'left' }}>
                  No account needed. We keep the order for you and give you a code to track it.
                </p>
                {sendError && (
                  <p role="alert" style={{ margin: '0 0 10px', padding: '9px 11px', borderRadius: 10, background: '#2a0d0d', border: '1px solid #f55', color: '#ffb3b3', fontSize: 12, lineHeight: 1.5, textAlign: 'left' }}>
                    {sendError}
                  </p>
                )}
                <button onClick={handleOrder}
                    disabled={placing || publishing}
                    style={{ width: '100%', padding: '14px', background: green, color: '#000', border: 'none', borderRadius: '8px', fontWeight: '700', cursor: placing || publishing ? 'wait' : 'pointer', opacity: placing || publishing ? 0.7 : 1, fontSize: '15px', marginBottom: '12px' }}>
                    {placing ? 'Sending…' : publishing ? 'Telling the shop…' : `Send order · UGX ${(orderPriceNumber(orderProduct.price) * orderQuantityNumber(quantity)).toLocaleString('en-US')}`}
                  </button>
                <button onClick={closeOrder}
                  style={{ width: '100%', padding: '12px', background: 'transparent', color: '#555', border: '1px solid #222', borderRadius: '8px', cursor: 'pointer', fontSize: '14px' }}>
                  Cancel
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* ── Message modal ───────────────────────────────────────────── */}
      {messageProduct && (
        <div className="rt-modal-overlay" onClick={closeMessageModal}
          style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.85)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px', overflowY: 'auto' }}>
          <div onClick={e => e.stopPropagation()}
            style={{ background: '#1a1a1a', borderRadius: '16px', padding: '24px', width: '100%', maxWidth: '400px', border: '1px solid #222', textAlign: 'center', maxHeight: '92vh', overflowY: 'auto' }}>
            <h3 style={{ margin: '0 0 16px', fontSize: '17px', fontWeight: '800', color: '#fff' }}>
              Message {messageProduct.businessName}
            </h3>

            <div style={{ marginBottom: '16px', padding: '12px', background: '#111', borderRadius: '8px', border: '1px solid #333' }}>
              <img src={messageProduct.imageUrl || 'https://placehold.co/300x120/1a1a1a/333333'} alt={messageProduct.name}
                style={{ width: '100%', height: '120px', objectFit: 'cover', borderRadius: '6px', marginBottom: '8px' }} />
              <p style={{ margin: '0 0 4px', fontWeight: '700', fontSize: '13px', color: '#fff', textAlign: 'left' }}>{messageProduct.name}</p>
              <p style={{ margin: 0, color: green, fontSize: '13px', fontWeight: '700', textAlign: 'left' }}>UGX {messageProduct.price}</p>
              {variantLabel(messageVariant?.color, messageVariant?.size) && (
                <p style={{ margin: '2px 0 0', color: '#ddd', fontSize: '13px', fontWeight: '700', textAlign: 'left' }}>
                  {variantLabel(messageVariant?.color, messageVariant?.size)}
                </p>
              )}
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-start', marginBottom: showQuickReplies ? '12px' : '16px' }}>
              <button onClick={() => setShowQuickReplies(!showQuickReplies)}
                style={{ padding: '6px 12px', background: showQuickReplies ? '#1a2a1a' : '#111', color: green, border: `1px solid ${green}`, borderRadius: '20px', cursor: 'pointer', fontSize: '12px', fontWeight: '700', display: 'flex', alignItems: 'center', gap: '5px' }}>
                ⚡ Quick replies {showQuickReplies ? '▲' : '▼'}
              </button>
            </div>
            {showQuickReplies && (
              <div style={{ marginBottom: '16px' }}>
                <QuickRepliesPanel onPick={q => { setMessageText(q); setShowQuickReplies(false) }} />
              </div>
            )}

            <>
              {draftMsg && (
                  <span style={{ color: '#888', fontSize: 12, fontWeight: 700, display: 'block', marginBottom: 4 }}>📝 Saved as a draft — it stays in your Inbox until you send or cancel.</span>
                )}
                <textarea placeholder="Write your message..." value={messageText} onChange={e => setMessageText(e.target.value)}
                  style={{ width: '100%', minHeight: '100px', padding: '12px', borderRadius: '8px', border: '1px solid #333', marginBottom: '8px', boxSizing: 'border-box', fontSize: '14px', background: '#111', color: '#fff', resize: 'vertical' }} />
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: '20px' }}>
                  <button onClick={() => photoFileRef.current?.click()} disabled={photoUploading}
                    style={{ padding: '8px 12px', background: '#222', color: '#fff', border: '1px solid #333', borderRadius: '8px', cursor: photoUploading ? 'not-allowed' : 'pointer', fontSize: '12px', fontWeight: 700, whiteSpace: 'nowrap' }}>
                    {photoUploading ? '⏳ Uploading…' : '📎 Add photo'}
                  </button>
                  <input ref={photoFileRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={handlePhoto} />
                  {photoUrl && (
                    <div style={{ position: 'relative' }}>
                      <img src={photoUrl} alt="photo" style={{ width: 48, height: 48, borderRadius: 8, objectFit: 'cover' }} />
                      <button onClick={() => setPhotoUrl('')} style={{ position: 'absolute', top: -6, right: -6, background: '#ff4444', border: 'none', color: '#fff', borderRadius: '50%', width: 18, height: 18, cursor: 'pointer', fontSize: 11, lineHeight: 1 }}>✕</button>
                    </div>
                  )}
                </div>
                <button onClick={handleSendMessage}
                  style={{ width: '100%', padding: '14px', background: green, color: '#000', border: 'none', borderRadius: '8px', fontWeight: '700', cursor: 'pointer', fontSize: '15px', marginBottom: '12px' }}>
                  Send Message
                </button>
            </>

            <button onClick={() => { clearMsgDraft(); setPhotoUrl(''); setShowQuickReplies(false); onCloseMessage() }}
              style={{ width: '100%', padding: '12px', background: 'transparent', color: '#555', border: '1px solid #222', borderRadius: '8px', cursor: 'pointer', fontSize: '14px' }}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </>
  )
}

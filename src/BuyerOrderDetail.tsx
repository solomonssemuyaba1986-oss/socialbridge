/**
 * 🧾 One order, read-only: everything the row could not hold — the web's copy of the phone's
 * `lib/screens/order_detail_screen.dart`.
 *
 * Reached from **Details** on My orders. It shows what the buyer agreed to — the thing, the
 * quantity, the colour, the money, and how it is being paid for — plus the reference to quote if
 * they ever have to ask a shop about it. It is deliberately not a second editor: an order already
 * with a shop is changed by talking to that shop, and a button here that quietly rewrote a document
 * would be a page arguing with the shop's own record.
 *
 * The order is read from `sellers/{sellerId}/orders/{orderId}` — the path the route carries, so a
 * refresh, a bookmark or a second tab opens the same order instead of an empty page.
 */
import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { doc, getDoc } from 'firebase/firestore'
import { db } from './firebase'
import { lineVariantWords, orderLinesOf, type OrderLine } from './orderLines'
import {
  buyerHeadline,
  buyerPriceText,
  buyerReference,
  buyerStatusOf,
  isDeliveredBuyerOrder,
  isPaidBuyerOrder,
  isSentBuyerOrder,
  payOnDeliveryOf,
  timeAgoWords,
} from './buyerTabs'
import ReceivedButton from './ReceivedButton'
import { didReceive } from './receivedMark'
import { green } from './productCardUtils'

/** The order document as this page reads it — the fields both clients write, and no more. */
interface DetailOrder {
  orderId?: string
  productName?: string
  productPrice?: string
  productImage?: string
  amountMinor?: number
  currency?: string
  quantity?: number | string
  items?: Partial<OrderLine>[]
  color?: string
  size?: string
  status?: string
  paymentStatus?: string
  paymentMethod?: string
  checkoutState?: string
  createdAt?: unknown
  buyerUid?: string
  /** The buyer's own **I got it** — written by `receivedMark.ts`, write-once. */
  receivedAt?: unknown
}

function toMs(value: unknown): number {
  if (value && typeof value === 'object' && typeof (value as { toMillis?: () => number }).toMillis === 'function') {
    return (value as { toMillis: () => number }).toMillis()
  }
  if (value instanceof Date) return value.getTime()
  if (typeof value === 'number') return value
  return 0
}

/** The money, in the buyer's own terms: what it costs and how it is paid — the phone's line. */
function paymentLine(order: DetailOrder): string {
  if (!isSentBuyerOrder(order)) return 'Not sent to the shop yet'
  if (isPaidBuyerOrder(order)) return 'Paid'
  if (payOnDeliveryOf(order)) return 'Cash on delivery · pay when it arrives'
  if (isDeliveredBuyerOrder(order)) return 'Delivered'
  return 'Not paid yet'
}

export default function BuyerOrderDetail() {
  const { sellerId = '', orderId = '' } = useParams()
  const [order, setOrder] = useState<DetailOrder | null>(null)
  const [shopName, setShopName] = useState('')
  const [loading, setLoading] = useState(true)
  const [failure, setFailure] = useState('')
  const [copied, setCopied] = useState(false)
  /** Bumped after **I got it** is written, so the page re-reads its own order. */
  const [version, setVersion] = useState(0)

  useEffect(() => {
    let live = true
    void (async () => {
      setLoading(true)
      setFailure('')
      try {
        const snap = await getDoc(doc(db, 'sellers', sellerId, 'orders', orderId))
        if (!live) return
        if (!snap.exists()) {
          setOrder(null)
          setFailure('This order is not on the shop’s list any more.')
          return
        }
        setOrder(snap.data() as DetailOrder)
        try {
          const shop = await getDoc(doc(db, 'sellers', sellerId))
          if (live) {
            setShopName(String((shop.data() as { businessName?: unknown })?.businessName || ''))
          }
        } catch {
          // A shop we cannot read is still a shop: "the shop" is an honest name for it.
        }
      } catch (err) {
        if (!live) return
        setFailure(
          String((err as { code?: string })?.code || '') === 'permission-denied'
            ? 'This browser is not allowed to read this order yet. The latest rules have to be published first.'
            : 'That order could not be opened. Try again.',
        )
      } finally {
        if (live) setLoading(false)
      }
    })()
    return () => {
      live = false
    }
  }, [sellerId, orderId, version])

  const reference = buyerReference(order?.orderId, orderId)

  /** The reference, one tap from the clipboard — the phone's Copy button, and its confirmation. */
  const copyReference = async () => {
    try {
      await navigator.clipboard.writeText(reference)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2200)
    } catch {
      setCopied(false)
    }
  }

  if (loading) {
    return (
      <div className="rt-page rt-has-tabs" style={PAGE}>
        <div style={{ maxWidth: 720, margin: '0 auto', color: '#8c8c8c', fontSize: 13 }}>
          Opening this order…
        </div>
      </div>
    )
  }

  if (!order) {
    return (
      <div className="rt-page rt-has-tabs" style={PAGE}>
        <div style={{ maxWidth: 720, margin: '0 auto' }}>
          <BackLink />
          <h1 style={{ margin: '10px 0 6px', fontSize: 22, fontWeight: 800 }}>Your order</h1>
          <p style={{ margin: 0, color: '#8c8c8c', fontSize: 13, lineHeight: 1.6 }}>
            {failure || 'This order could not be opened.'}
          </p>
        </div>
      </div>
    )
  }

  const lines = orderLinesOf(order)
  const quantity = lines.reduce((sum, line) => sum + line.quantity, 0) || 1
  const variant = lines.length === 1 ? lineVariantWords(lines[0]) : ''
  const price = buyerPriceText(order.amountMinor, order.currency, order.productPrice)
  const createdAt = toMs(order.createdAt)
  const status = buyerStatusOf(order)
  const shop = shopName || 'the shop'
  const ago = timeAgoWords(createdAt)

  return (
    <div className="rt-page rt-has-tabs" style={PAGE}>
      <div style={{ maxWidth: 720, margin: '0 auto' }}>
        <BackLink />
        <h1 style={{ margin: '10px 0 12px', fontSize: 22, fontWeight: 800 }}>
          {reference ? `Order ${reference}` : 'Your order'}
        </h1>

        {/* The thing itself, and every fact the document actually carries. */}
        <div style={CARD}>
          <div style={{ display: 'flex', gap: 11, alignItems: 'flex-start' }}>
            <div style={THUMB}>
              {order.productImage ? (
                <img
                  src={order.productImage}
                  alt=""
                  style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                />
              ) : (
                <span style={{ color: '#555', fontSize: 18 }}>🖼️</span>
              )}
            </div>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 700, lineHeight: 1.25 }}>
                {buyerHeadline(order.productName, reference)}
              </div>
              <div style={{ marginTop: 4, color: '#8c8c8c', fontSize: 11.5 }}>Sold by {shop}</div>
            </div>
          </div>

          {lines.length > 1 && (
            <div style={{ marginTop: 10, borderTop: '1px solid #232323', paddingTop: 8 }}>
              {lines.map((line, index) => (
                <p key={`${line.productId || line.productName}-${index}`} style={LINE}>
                  {line.quantity} × {line.productName}
                  {lineVariantWords(line) ? ` · ${lineVariantWords(line)}` : ''}
                </p>
              ))}
            </div>
          )}

          <div style={{ marginTop: 12 }}>
            <Fact label="Status" value={status.text} />
            <Fact label="Payment" value={paymentLine(order)} />
            {variant && <Fact label="Chosen" value={variant} />}
            <Fact label="Quantity" value={String(quantity)} />
            {price && <Fact label="Total" value={price} />}
            {ago && <Fact label="Placed" value={ago} />}
          </div>
        </div>

        {/* The reference, one tap from the clipboard. */}
        <div
          style={{
            ...CARD,
            marginTop: 12,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '6px 6px 6px 12px',
          }}
        >
          <span style={{ color: '#8c8c8c', fontSize: 15 }}>#</span>
          <span style={{ flex: 1, fontSize: 13, fontWeight: 800, letterSpacing: 0.6 }}>
            {reference}
          </span>
          <button type="button" onClick={() => void copyReference()} style={COPY_BTN}>
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>

        {/* 📦 The buyer's own answer to "Order coming": one tap, written on this order. It is also
            what the optional rating stands on, so it lives right above the chat line. */}
        <div style={{ ...CARD, marginTop: 12 }}>
          <ReceivedButton
            sellerId={sellerId}
            orderId={orderId}
            order={order}
            flush={false}
            onMarked={() => setVersion(previous => previous + 1)}
          />
          {didReceive(order) && (
            <p style={{ margin: '6px 0 0', color: green, fontSize: 12, fontWeight: 700 }}>
              ✓ Recorded — you said this one arrived.
            </p>
          )}
        </div>

        <p style={{ margin: '14px 0 0', color: '#8c8c8c', fontSize: 11.5, lineHeight: 1.55 }}>
          {payOnDeliveryOf(order)
            ? `The shop accepts the order first, then brings it. Have ${price || 'the money'} ready — you pay cash at the door, and nothing is charged in this browser.`
            : `Anything about this order is best asked in your chat with ${shop}: the answer stays with the order.`}
        </p>
      </div>
    </div>
  )
}

function BackLink() {
  return (
    <Link to="/my-orders" style={{ color: '#8c8c8c', fontSize: 12.5, textDecoration: 'none' }}>
      ← My orders
    </Link>
  )
}

/** One "label: value" line. The label is quiet; the value is what was asked for. */
function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: 'flex', gap: 8, marginBottom: 6 }}>
      <span style={{ width: 74, flexShrink: 0, color: '#7f7f7f', fontSize: 11.5 }}>{label}</span>
      <span style={{ color: '#fff', fontSize: 12, fontWeight: 700, lineHeight: 1.35 }}>{value}</span>
    </div>
  )
}

const PAGE = {
  minHeight: '100vh',
  background: '#0f0f0f',
  fontFamily: 'sans-serif',
  color: '#fff',
  padding: '20px 16px 60px',
} as const

const CARD = {
  background: '#1a1a1a',
  border: '1px solid #232323',
  borderRadius: 14,
  padding: 12,
} as const

const THUMB = {
  width: 66,
  height: 66,
  flexShrink: 0,
  borderRadius: 10,
  overflow: 'hidden',
  background: '#141414',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
} as const

const LINE = { margin: '1px 0', color: '#999', fontSize: 12 } as const

const COPY_BTN = {
  padding: '8px 14px',
  background: '#222',
  color: '#fff',
  border: '1px solid #333',
  borderRadius: 10,
  fontWeight: 700,
  fontSize: 12.5,
  cursor: 'pointer',
} as const


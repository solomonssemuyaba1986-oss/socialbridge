/**
 * One order's photos, read large — what a seller sees when they tap the picture on a card.
 *
 * The list is the order's own photos first (the buyer's chosen thumbnail and every line's), then
 * the product's other shots once they have been fetched. Beside the picture sits what the order is:
 * who placed it, what they bought, how many, the colour and size they chose, and the price — so the
 * tap answers "what am I handing over" without leaving the page.
 */
import { useEffect, useMemo, useState } from 'react'
import { doc, getDoc } from 'firebase/firestore'
import { db } from './firebase'
import { ColourChips } from './ColourDot'
import { orderLinesOf, orderLinesTotal } from './orderLines'
import { mergePhotos, orderPhotoUrls } from './orderPhotos'
import type { SellerOrder } from './useSellerOrders'

const green = '#adff2f'

function placedWhen(createdAt: SellerOrder['createdAt']): string {
  if (createdAt?.toDate) return createdAt.toDate().toLocaleString()
  return 'Just now'
}

interface Props {
  order: SellerOrder
  /** Whose shop this is — the product photos live under it. */
  sellerId: string
  /** Which photo the seller tapped, so the one they touched is the one that opens. */
  initial?: number
  onClose: () => void
}

export default function OrderPhotoViewer({ order, sellerId, initial = 0, onClose }: Props) {
  const own = useMemo(() => orderPhotoUrls(order), [order])
  /** The product's other photos — fetched once, when the viewer opens. */
  const [extra, setExtra] = useState<string[]>([])
  const photos = useMemo(() => mergePhotos(own, extra), [own, extra])
  const [index, setIndex] = useState(initial)
  const [zoom, setZoom] = useState(false)

  useEffect(() => {
    if (!sellerId) return
    const productIds = [...new Set(
      orderLinesOf(order)
        .map(line => line.productId)
        .filter((id): id is string => Boolean(id)),
    )]
    if (productIds.length === 0) return
    let cancelled = false
    void (async () => {
      const found: string[] = []
      for (const productId of productIds) {
        try {
          const snap = await getDoc(doc(db, 'sellers', sellerId, 'products', productId))
          if (!snap.exists()) continue
          const data = snap.data() as { imageUrl?: unknown; images?: unknown }
          const list = [data.imageUrl, ...(Array.isArray(data.images) ? data.images : [])]
          for (const raw of list) {
            const url = typeof raw === 'string' ? raw.trim() : ''
            if (url && !found.includes(url)) found.push(url)
          }
        } catch (err) {
          console.warn('Order photos: could not read the product', productId, err)
        }
      }
      if (!cancelled) setExtra(found)
    })()
    return () => { cancelled = true }
  }, [order, sellerId])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const lines = orderLinesOf(order)
  const total = orderLinesTotal(lines)
  const at = photos.length > 0 ? Math.min(Math.max(0, index), photos.length - 1) : 0
  const current = photos[at]
  const step = (by: number) => setIndex(() => (at + by + photos.length) % photos.length)

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Order photos"
      onClick={onClose}
      style={{
        position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.86)',
        display: 'flex', alignItems: 'flex-start', justifyContent: 'center',
        padding: '24px 16px', overflowY: 'auto', fontFamily: 'sans-serif', color: '#fff',
      }}
    >
      <div
        onClick={event => event.stopPropagation()}
        style={{ width: '100%', maxWidth: 520, background: '#141414', border: '1px solid #2a2a2a', borderRadius: 16, padding: 16, boxSizing: 'border-box' }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
          <p style={{ margin: 0, fontSize: 14, fontWeight: 800 }}>
            🛍️ {order.productName || lines[0]?.productName || 'Order'}
            {photos.length > 1 ? <span style={{ color: '#888', fontWeight: 600 }}> · {at + 1}/{photos.length}</span> : null}
          </p>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            style={{ background: 'transparent', border: 'none', color: '#888', fontSize: 18, cursor: 'pointer', padding: '2px 6px', lineHeight: 1 }}
          >
            ✕
          </button>
        </div>

        {current ? (
          <>
            <div style={{ position: 'relative', borderRadius: 12, overflow: 'hidden', background: '#000', border: '1px solid #222' }}>
              <img
                src={current}
                alt={order.productName || 'Product photo'}
                onClick={() => setZoom(z => !z)}
                style={{ width: '100%', maxHeight: zoom ? 'none' : '58vh', objectFit: 'contain', display: 'block', cursor: zoom ? 'zoom-out' : 'zoom-in' }}
              />
              {photos.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={() => step(-1)}
                    aria-label="Previous photo"
                    style={{ position: 'absolute', left: 6, top: '50%', transform: 'translateY(-50%)', width: 32, height: 32, borderRadius: '50%', background: 'rgba(0,0,0,0.6)', color: '#fff', border: '1px solid #333', cursor: 'pointer', fontSize: 14 }}
                  >
                    ‹
                  </button>
                  <button
                    type="button"
                    onClick={() => step(1)}
                    aria-label="Next photo"
                    style={{ position: 'absolute', right: 6, top: '50%', transform: 'translateY(-50%)', width: 32, height: 32, borderRadius: '50%', background: 'rgba(0,0,0,0.6)', color: '#fff', border: '1px solid #333', cursor: 'pointer', fontSize: 14 }}
                  >
                    ›
                  </button>
                </>
              )}
            </div>
            {photos.length > 1 && (
              <div style={{ display: 'flex', gap: 6, marginTop: 8, overflowX: 'auto', paddingBottom: 2 }}>
                {photos.map((url, i) => (
                  <button
                    key={`${url}-${i}`}
                    type="button"
                    onClick={() => { setIndex(i); setZoom(false) }}
                    aria-label={`Photo ${i + 1}`}
                    style={{ padding: 0, border: `2px solid ${i === at ? green : '#2a2a2a'}`, borderRadius: 8, background: '#000', cursor: 'pointer', flexShrink: 0, lineHeight: 0 }}
                  >
                    <img src={url} alt="" style={{ width: 52, height: 52, objectFit: 'cover', borderRadius: 6, display: 'block' }} />
                  </button>
                ))}
              </div>
            )}
          </>
        ) : (
          <div style={{ padding: '36px 0', textAlign: 'center', color: '#666', fontSize: 13, border: '1px dashed #2a2a2a', borderRadius: 12 }}>
            No photos on this order.
          </div>
        )}

        <div style={{ marginTop: 14, borderTop: '1px solid #222', paddingTop: 12 }}>
          <p style={{ margin: '0 0 4px', fontSize: 14, fontWeight: 800 }}>{order.buyerName || 'Buyer'}</p>
          {order.buyerPhone && <p style={{ margin: '0 0 8px', color: '#aaa', fontSize: 12, fontWeight: 700 }}>📞 {order.buyerPhone}</p>}
          {lines.map((line, i) => (
            <div key={`${line.productId || line.productName}-${i}`} style={{ padding: '8px 10px', marginBottom: 6, background: '#101010', border: '1px solid #222', borderRadius: 10 }}>
              <p style={{ margin: '0 0 4px', fontSize: 13, fontWeight: 700 }}>
                {line.quantity} × {line.productName}
              </p>
              {(line.color || line.size) && (
                <div style={{ marginBottom: 4 }}>
                  <ColourChips color={line.color} size={line.size} />
                </div>
              )}
              <p style={{ margin: 0, color: green, fontSize: 12, fontWeight: 700 }}>
                UGX {line.productPrice}{line.quantity > 1 ? ` × ${line.quantity}` : ''}
              </p>
            </div>
          ))}
          <p style={{ margin: '6px 0 4px', color: green, fontSize: 13, fontWeight: 800 }}>
            Total: UGX {total.toLocaleString()}
          </p>
          {order.orderId && <p style={{ margin: '0 0 2px', color: '#666', fontSize: 12 }}>#{order.orderId}</p>}
          <p style={{ margin: 0, color: '#555', fontSize: 12 }}>Placed {placedWhen(order.createdAt)}</p>
        </div>
      </div>
    </div>
  )
}

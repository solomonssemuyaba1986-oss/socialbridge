import { useEffect, useState, useRef } from 'react'
import { collection, query, orderBy, onSnapshot } from 'firebase/firestore'
import { onAuthStateChanged } from 'firebase/auth'
import { auth, db } from './firebase'
import { isPublishedOrder, type OrderLine } from './orderLines'

export interface SellerOrder {
  id: string
  buyerName: string
  /** Who placed it — the seller needs it to reach them in the thread. */
  buyerUid?: string
  /** How the shop can ring the buyer. Written at checkout, or by "Please log in" after it. */
  buyerPhone?: string
  /** The buyer's email, when they logged in with Google after sending the order. */
  buyerEmail?: string
  /** True when the buyer proved the phone with a code. */
  verified?: boolean
  /** True when the order was placed without an account (an rgID). */
  buyerGuest?: boolean
  productName: string
  productPrice: string
  quantity: number | string
  /** A combined bag order's lines. Older orders have none. */
  items?: OrderLine[]
  /** `paying` / `abandoned` drafts are not orders this shop received. */
  checkoutState?: string
  deliveryArea?: string
  orderId?: string
  status?: string
  message?: string
  sourcePlatform?: string
  createdAt: { toDate?: () => Date } | null
  read?: boolean
  productId?: string
  /** The product's photo — carried onto the decline bubble so the buyer's thread shows the item. */
  productImage?: string
  /** The colour/size the buyer chose in the details sheet, when they chose one. */
  color?: string
  size?: string
  /**
   * What the online payment recorded about the money. Both flows write these onto the order
   * (`functions/index.js`), and until now nothing read them — a buyer who had paid still showed as
   * "Pending". `orderPayment.ts` is what turns them into words; the harnesses pin the two together.
   */
  paymentProcessor?: string
  paymentStatus?: string
  paymentDepositId?: string
  paymentProvider?: string
  paymentMethod?: string
  paymentAmount?: number
  paymentCurrency?: string
  paymentNote?: string
  paymentInitiatedAt?: { toDate?: () => Date } | null
  paymentUpdatedAt?: { toDate?: () => Date } | null
  paymentAttempts?: number
  /** Set with `status: 'paid'` by the server when the money landed — never by the seller. */
  paidAt?: { toDate?: () => Date } | null
  /**
   * Stamped by every status change. The seller may only write a return decision onto an order that
   * is already `fulfilled`, so on a delivered order the last `updatedAt` *is* the delivery date —
   * which is what the seven days are counted from (`returnView.deliveredAtMsOf`).
   */
  updatedAt?: { toDate?: () => Date } | null
  /**
   * Stamped by the phone's Dispatch write, beside `status: 'dispatched'`. Read only to know an
   * order has left the shop when the status word is not one this page recognises.
   */
  dispatchedAt?: { toDate?: () => Date } | null
  /**
   * ✓ When the shop said yes — the phone's `order_actions_service.dart` accept and this page's
   * `acceptOrder` both stamp it beside `status: 'accepted'`. It is what the To-deliver card reads
   * to say how long the buyer has been waiting for their parcel.
   */
  acceptedAt?: { toDate?: () => Date } | null
  /**
   * ↩️ The return: the buyer's request, and the seller's answer to it. The seller writes only
   * `returnState`, `returnNote` and `returnDecidedAt` (`firestore.rules`) — never `updatedAt`,
   * so answering a return cannot move the delivery date it is counted from.
   */
  returnState?: string
  returnReason?: string
  returnFault?: string
  returnNote?: string
  returnRequestedAt?: number
  returnUpdatedAt?: number
  returnDecidedAt?: number
  /**
   * ⭐ When the seller asked for a rating. Written once and never again (`firestore.rules`), so
   * this is both the record that the ask went out and the reason the button stops offering it.
   * It is not `updatedAt`: asking must not move the delivery date the return window runs from.
   */
  reviewAskedAt?: number
}

export function isUnread(order: SellerOrder): boolean {
  return order.read !== true
}

export function useSellerOrders(onNewUnread?: () => void) {
  const [orders, setOrders] = useState<SellerOrder[]>([])
  const [loading, setLoading] = useState(true)
  const [userId, setUserId] = useState('')
  const prevUnreadRef = useRef<number | null>(null)
  const onNewUnreadRef = useRef(onNewUnread)
  onNewUnreadRef.current = onNewUnread

  useEffect(() => {
    let ordersUnsub: (() => void) | undefined

    const authUnsub = onAuthStateChanged(auth, (user) => {
      ordersUnsub?.()
      if (!user) {
        setOrders([])
        setUserId('')
        setLoading(false)
        prevUnreadRef.current = null
        return
      }

      setUserId(user.uid)
      setLoading(true)

      const q = query(
        collection(db, 'sellers', user.uid, 'orders'),
        orderBy('createdAt', 'desc')
      )

      ordersUnsub = onSnapshot(q, (snap) => {
        // The buyer's unfinished checkout is not an order yet: no list, no badge, no sound.
        const next = snap.docs
          .map(d => ({ id: d.id, ...d.data() } as SellerOrder))
          .filter(order => isPublishedOrder(order))
        const unread = next.filter(isUnread).length

        if (prevUnreadRef.current !== null && unread > prevUnreadRef.current) {
          onNewUnreadRef.current?.()
        }
        prevUnreadRef.current = unread

        setOrders(next)
        setLoading(false)
      })
    })

    return () => {
      authUnsub()
      ordersUnsub?.()
    }
  }, [])

  const unreadCount = orders.filter(isUnread).length

  return { orders, unreadCount, loading, userId }
}

import { useMemo, useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { getDoc, doc, updateDoc } from 'firebase/firestore'
import { db, auth } from './firebase'
import { useSellerMessages, isUnreadMessage, type SellerMessage } from './useSellerMessages'
import { useSellerConversations, type SellerConversation } from './useSellerConversations'
import { useBuyerConversations, type BuyerConversation } from './useBuyerConversations'
import { useSellerOrders, type SellerOrder } from './useSellerOrders'
import { useBuyerOrders, type BuyerOrder } from './useBuyerOrders'
import { buyerOrderLine, isSellerOrderUnread, sellerOrderLine } from './orderInbox'
import { useBuyerName } from './useBuyerName'
import NameStrip from './NameStrip'
import { nameLabel } from './buyerName'
import ConversationPanel from './ConversationPanel'
import DraftResumeSheet from './DraftResumeSheet'
import { getConversationId, markConversationRead } from './useConversation'
import LoadingScreen from './LoadingScreen'
import LoadingBanner from './LoadingBanner'
import { getDraft, useAllDrafts } from './useDraft'
import { draftAge, draftLabel, type DraftMeta } from './draftStore'
import SellerTabs from './SellerTabs'
import { useSellerLive } from './sellerLive'
import { trackEvent } from './analytics'
import { maskPhone } from './rememberedAccount'

const green = '#adff2f'

function formatTime(createdAt: { toDate?: () => Date } | null | undefined): string {
  if (!createdAt?.toDate) return ''
  const d = createdAt.toDate()
  const now = new Date()
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  }
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' })
}

/**
 * Firestore Timestamp / Date / number → ms. An order row sorts beside the threads by this, so it
 * cannot read `NaN` when the field is missing (an order written before `createdAt` existed).
 */
function whenMs(value: unknown): number {
  if (value && typeof value === 'object' && typeof (value as { toDate?: () => Date }).toDate === 'function') {
    return (value as { toDate: () => Date }).toDate().getTime()
  }
  if (value instanceof Date) return value.getTime()
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/** "Today 14:32" or "Dec 22 · 14:32" — the date an order was placed, beside its line. */
function formatWhen(value: unknown): string {
  const ms = whenMs(value)
  if (!ms) return ''
  const d = new Date(ms)
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  if (d.toDateString() === new Date().toDateString()) return `Today ${time}`
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} · ${time}`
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
  return { icon: '🌐', label: 'Web' }
}

const AVATAR_COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#06b6d4']
function avatarColor(name: string): string {
  let hash = 0
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) | 0
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length]
}

type Thread = {
  key: string
  name: string
  avatarText: string
  avatarUrl?: string
  preview: string
  timeValue: number
  timeLabel: string
  unread: boolean
  unreadCount: number
  verified?: boolean
  lastMessageBy?: string
  lastMessageStatus?: string
  hasDraft?: boolean
  platformIcon?: string
  platformLabel?: string
  guestPhone?: string
  kind: 'buyer' | 'seller' | 'guest' | 'sellerOrder' | 'buyerOrder'
  buyerConvo?: BuyerConversation
  sellerConvo?: SellerConversation
  guest?: SellerMessage
  guestMessages?: SellerMessage[]
  /** 📦 An order for this shop — "{name} placed an order.", live off `useSellerOrders`. */
  sellerOrder?: SellerOrder
  /** 🧾 One of my own orders — "You placed an order.", live off `useBuyerOrders`. */
  buyerOrder?: BuyerOrder
  /** A draft with no thread yet — this row is the reminder, not a conversation. */
  draft?: DraftMeta
}
/**
 * Minutes since a draft was last typed. Module scope on purpose: `Date.now()` must
 * not be called from the component render path.
 */
function draftAgeMinutes(at?: number): number | undefined {
  if (!at) return undefined
  return Math.max(0, Math.round((Date.now() - at) / 60000))
}

const isDev = Boolean(import.meta.env?.DEV)

/** Set once the Inbox has shown real data — later visits skip the skeleton. */
let inboxPrimed = false

function Inbox() {
  const navigate = useNavigate()
  const { messages, unreadCount: unreadMessages, loading: messagesLoading } = useSellerMessages()
  const { conversations: sellerConversations, unreadCount: unreadSellerConversations, loading: conversationsLoading } = useSellerConversations()
  const { conversations: buyerConversations, unreadCount: unreadBuyerConversations, loading: buyerConversationsLoading } = useBuyerConversations()
  /** 📦 Both halves of the order story: this shop's orders, and the ones I placed as a buyer. */
  const { orders: sellerOrders } = useSellerOrders()
  const { orders: buyerOrders } = useBuyerOrders()
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  /** What sellers call this person — asked once, here, where a name is about to be seen. */
  const buyerName = useBuyerName()
  const [editingName, setEditingName] = useState(false)
  /** Drafts this person has typed but not sent — device + account. */
  const { drafts: openDrafts, discardDraft } = useAllDrafts()
  const [filter, setFilter] = useState<'all' | 'unread'>('all')
  const [search, setSearch] = useState('')
  const [logoMap, setLogoMap] = useState<Record<string, string>>({})
  /** sellerId -> store link, so an old draft with no slug recorded can still be opened. */
  const [slugMap, setSlugMap] = useState<Record<string, string>>({})
  /** sellerId -> shop name, so a buyer's own order row can say whose order it is. */
  const [shopNames, setShopNames] = useState<Record<string, string>>({})
  /** The draft open in the resume sheet — product, words, one tap from Send. */
  const [resumeTarget, setResumeTarget] = useState<DraftMeta | null>(null)
  const { isSeller, pendingOrdersCount } = useSellerLive()
  // Draft rows refresh themselves — `useAllDrafts` listens to the same event.

  // Fetch store logos for the "other party" in each conversation (if they're rachett sellers)
  useEffect(() => {
    const ids = new Set<string>()
    buyerConversations.forEach(c => { if (c.sellerId) ids.add(c.sellerId) })
    sellerConversations.forEach(c => { if (c.buyerId) ids.add(c.buyerId) })
    // A draft's seller, so its store link can be resolved even with no chat yet.
    openDrafts.forEach(d => { if (d.sellerId) ids.add(d.sellerId) })

    const fetchLogos = async () => {
      const next: Record<string, string> = {}
      const nextSlug: Record<string, string> = {}
      await Promise.all(Array.from(ids).map(async id => {
        try {
          const snap = await getDoc(doc(db, 'sellers', id))
          if (snap.exists()) {
            const data = snap.data()
            if (data.logoUrl) next[id] = data.logoUrl
            if (typeof data.slug === 'string' && data.slug) nextSlug[id] = data.slug
          }
        } catch (err) {
          console.warn('Failed to fetch seller logo:', err)
        }
      }))
      setLogoMap(prev => ({ ...prev, ...next }))
      setSlugMap(prev => ({ ...prev, ...nextSlug }))
    }
    fetchLogos()
  }, [buyerConversations, sellerConversations, openDrafts])

  /**
   * The shops my own orders came from — read once each, only to put the shop's name on its order
   * row. A shop with no name yet simply reads "Your order"; nothing is invented.
   */
  const buyerOrderShopIds = useMemo(
    () => [...new Set(buyerOrders.map(o => o.sellerId).filter(Boolean))],
    [buyerOrders],
  )

  useEffect(() => {
    const missing = buyerOrderShopIds.filter(id => !(id in shopNames))
    if (missing.length === 0) return
    let cancelled = false
    void (async () => {
      const found: Record<string, string> = {}
      const foundLogos: Record<string, string> = {}
      await Promise.all(missing.map(async id => {
        try {
          const snap = await getDoc(doc(db, 'sellers', id))
          if (snap.exists()) {
            const data = snap.data()
            const name = String(data.name || '').trim()
            if (name) found[id] = name
            if (typeof data.logoUrl === 'string' && data.logoUrl) foundLogos[id] = data.logoUrl
          }
        } catch (err) {
          console.warn('Inbox: could not read the shop name', id, err)
        }
      }))
      if (cancelled) return
      if (Object.keys(found).length > 0) setShopNames(prev => ({ ...prev, ...found }))
      if (Object.keys(foundLogos).length > 0) setLogoMap(prev => ({ ...prev, ...foundLogos }))
    })()
    return () => { cancelled = true }
  }, [buyerOrderShopIds, shopNames])

  const threads: Thread[] = useMemo(() => {
    const list: Thread[] = []
    buyerConversations.forEach(c => {
      const dt = getDraft(`convo_${c.id}`)
      list.push({
        key: `buyer-${c.id}`,
        name: c.sellerName || 'Seller',
        avatarText: (c.sellerName || 'S').charAt(0).toUpperCase(),
        avatarUrl: logoMap[c.sellerId],
        preview: dt || `You: ${c.lastMessage || ''}`,
        timeValue: c.lastMessageAt?.toDate?.()?.getTime() || 0,
        timeLabel: formatTime(c.lastMessageAt),
        unread: !!c.unreadByBuyer,
        unreadCount: c.unreadByBuyerCount || (c.unreadByBuyer ? 1 : 0),
        lastMessageBy: c.lastMessageBy,
        lastMessageStatus: c.lastMessageStatus,
        hasDraft: !!dt,
        kind: 'buyer',
        buyerConvo: c,
      })
    })
    sellerConversations.forEach(c => {
      const dt = getDraft(`convo_${c.id}`)
      list.push({
        key: `seller-${c.id}`,
        name: nameLabel(c.buyerName),
        avatarText: nameLabel(c.buyerName).charAt(0).toUpperCase(),
        avatarUrl: logoMap[c.buyerId],
        preview: dt || c.lastMessage || '',
        timeValue: c.lastMessageAt?.toDate?.()?.getTime() || 0,
        timeLabel: formatTime(c.lastMessageAt),
        unread: !!c.unreadBySeller,
        unreadCount: c.unreadBySellerCount || (c.unreadBySeller ? 1 : 0),
        lastMessageBy: c.lastMessageBy,
        lastMessageStatus: c.lastMessageStatus,
        hasDraft: !!dt,
        kind: 'seller',
        sellerConvo: c,
      })
    })
    // Group guest + legacy seller messages by sender so one person = one thread
    const groupedMsgs = new Map<string, SellerMessage[]>()
    messages.forEach(m => {
      const key = m.senderUid || m.id
      const arr = groupedMsgs.get(key) || []
      arr.push(m)
      groupedMsgs.set(key, arr)
    })
    groupedMsgs.forEach((msgs) => {
      msgs.sort((a, b) => (b.createdAt?.toDate?.()?.getTime() || 0) - (a.createdAt?.toDate?.()?.getTime() || 0))
      const latest = msgs[0]
      const unread = msgs.filter(isUnreadMessage)
      const preview = latest.text && latest.text !== '🛍️ Product'
        ? latest.text
        : (latest.productName ? `🛍️ ${latest.productName}` : latest.text)
      list.push({
        key: `msg-${latest.senderUid || latest.id}`,
        name: latest.senderName || 'Guest',
        avatarText: (latest.senderName || 'G').charAt(0).toUpperCase(),
        preview,
        timeValue: latest.createdAt?.toDate?.()?.getTime() || 0,
        timeLabel: formatTime(latest.createdAt),
        unread: unread.length > 0,
        unreadCount: unread.length,
        verified: !!(latest.verified && latest.senderPhone),
        platformIcon: platformMeta(latest.sourcePlatform).icon,
        platformLabel: platformMeta(latest.sourcePlatform).label,
        guestPhone: latest.senderPhone ? maskPhone(latest.senderPhone) : undefined,
        kind: 'guest',
        guest: latest,
        guestMessages: msgs.slice().reverse(), // chronological for display
      })
    })
    /**
     * 📦 Orders are rows here too.
     *
     * The seller reads "{name} placed an order." — and the moment the shop answers anywhere (this
     * Inbox, the Orders page, the phone) the line becomes "You accepted this order." by itself,
     * because it is derived from the order the listener already holds rather than posted as a
     * notification. The buyer reads their own half: "You placed an order."
     */
    sellerOrders.forEach(o => {
      const unread = isSellerOrderUnread(o)
      list.push({
        key: `order-${o.id}`,
        name: o.buyerName || 'Buyer',
        avatarText: '📦',
        preview: sellerOrderLine(o),
        timeValue: whenMs(o.createdAt),
        timeLabel: formatWhen(o.createdAt),
        unread,
        unreadCount: unread ? 1 : 0,
        kind: 'sellerOrder',
        sellerOrder: o,
      })
    })
    buyerOrders.forEach(o => {
      const shop = shopNames[o.sellerId] || 'Your order'
      list.push({
        key: `my-order-${o.sellerId}-${o.id}`,
        name: shop,
        avatarText: shop.charAt(0).toUpperCase(),
        avatarUrl: logoMap[o.sellerId],
        preview: buyerOrderLine(o),
        timeValue: whenMs(o.createdAt),
        timeLabel: formatWhen(o.createdAt),
        // A buyer's own order is not news to them: it is their receipt, and never a badge.
        unread: false,
        unreadCount: 0,
        kind: 'buyerOrder',
        buyerOrder: o,
      })
    })
    /**
     * Drafts with no thread yet. This is the whole point: you tapped Message,
     * wrote something, life happened — so it waits here, one tap from Send, and
     * the seller still knows nothing about it.
     */
    const knownConversationIds = new Set([
      ...buyerConversations.map(c => c.id),
      ...sellerConversations.map(c => c.id),
    ])
    const myUid = auth.currentUser?.uid || ''
    const skippedDrafts: string[] = []
    openDrafts.forEach(d => {
      // Fill in whichever side we are from the signed-in uid, so a draft typed
      // before auth resolved (keyed to the product) still gets its own row.
      const iAmBuyer = d.counterpartRole === 'seller'
      const sellerId = iAmBuyer ? d.sellerId : (d.sellerId || myUid)
      const buyerId = iAmBuyer ? (d.buyerId || myUid) : d.buyerId
      if (!sellerId || !buyerId || sellerId === buyerId) {
        skippedDrafts.push(`${d.conversationId} (no counterpart yet)`)
        return
      }
      const conversationId = getConversationId(sellerId, buyerId)
      // The thread already exists → the draft shows on that thread instead (below).
      if (knownConversationIds.has(conversationId)) return
      list.push({
        key: `draft-${conversationId}`,
        name: d.counterpartName || (iAmBuyer ? 'Seller' : nameLabel(d.counterpartName)),
        avatarText: (d.counterpartName || 'D').charAt(0).toUpperCase(),
        avatarUrl: iAmBuyer ? logoMap[sellerId] : undefined,
        preview: d.text,
        timeValue: d.at || 0,
        timeLabel: draftAge(d),
        unread: false,
        unreadCount: 0,
        hasDraft: true,
        kind: iAmBuyer ? 'buyer' : 'seller',
        draft: { ...d, conversationId, sellerId, buyerId },
      })
    })
    // Your own unfinished messages first — a draft must be impossible to miss.
    list.sort((a, b) => {
      const aDraft = a.draft || a.hasDraft ? 1 : 0
      const bDraft = b.draft || b.hasDraft ? 1 : 0
      if (aDraft !== bDraft) return bDraft - aDraft
      return b.timeValue - a.timeValue
    })
    if (isDev && (openDrafts.length > 0 || list.some(t => t.draft))) {
      console.log(
        `[drafts] inbox: ${list.filter(t => t.draft).length} draft row(s) from ${openDrafts.length} draft(s)`,
        skippedDrafts.length > 0 ? { skipped: skippedDrafts } : '',
      )
    }
    return list
  }, [buyerConversations, sellerConversations, messages, logoMap, openDrafts, sellerOrders, buyerOrders, shopNames])

  /** 📦 An order nobody has answered yet is unread here, exactly as the 📦 Orders badge counts it. */
  const unreadOrders = threads.filter(t => t.kind === 'sellerOrder' && t.unread).length
  const totalUnread = unreadMessages + unreadSellerConversations + unreadBuyerConversations + unreadOrders
  const loading = messagesLoading || conversationsLoading || buyerConversationsLoading
  /**
   * The skeleton is for the first visit in this session only. Afterwards the shell
   * renders instantly and the data streams in — no full-screen loader on every
   * trip back to the Inbox.
   */
  const showInitialLoad = loading && threads.length === 0 && !inboxPrimed

  /**
   * Where a draft should take you when you tap it: its existing thread if there is
   * one, otherwise the draft's own row in the list below. `null` while the draft
   * doesn't know who it's addressed to yet (before sign-in resolved).
   */
  const draftRowKey = (draft: DraftMeta): string | null => {
    const myUid = auth.currentUser?.uid || ''
    const iAmBuyer = draft.counterpartRole === 'seller'
    const sellerId = iAmBuyer ? draft.sellerId : (draft.sellerId || myUid)
    const buyerId = iAmBuyer ? (draft.buyerId || myUid) : draft.buyerId
    if (!sellerId || !buyerId || sellerId === buyerId) return null
    const conversationId = getConversationId(sellerId, buyerId)
    const threadKey = iAmBuyer ? `buyer-${conversationId}` : `seller-${conversationId}`
    if (threads.some(t => t.key === threadKey)) return threadKey
    if (threads.some(t => t.key === `draft-${conversationId}`)) return `draft-${conversationId}`
    return null
  }

  useEffect(() => {
    if (!loading) inboxPrimed = true
  }, [loading])
  const q = search.trim().toLowerCase()
  const qDigits = q.replace(/[^\d+]/g, '')
  const searched = q
    ? threads.filter(t => {
        const name = (t.name || '').toLowerCase()
        const preview = (t.preview || '').toLowerCase()
        const product = (t.guest?.productName || t.draft?.productName || t.sellerOrder?.productName || t.buyerOrder?.productName || '').toLowerCase()
        const rawPhone = (t.guest?.senderPhone || t.sellerOrder?.buyerPhone || '').replace(/[^\d+]/g, '')
        return name.includes(q)
          || preview.includes(q)
          || product.includes(q)
          || (qDigits.length > 0 && rawPhone.includes(qDigits))
      })
    : threads
  const visible = filter === 'unread' ? searched.filter(t => t.unread || !!t.draft || t.key === selectedKey) : searched
  const selected = threads.find(t => t.key === selectedKey) || null

  const openChat = (key: string) => {
    /**
     * 📦 An order row is not a chat. The seller goes straight to the order on the Orders page —
     * the same page, filtered to its shelf and already open, with Accept / Decline / Out of stock
     * on it — and the buyer to the receipt for the order they placed.
     */
    const tapped = threads.find(x => x.key === key)
    if (tapped?.kind === 'sellerOrder' && tapped.sellerOrder) {
      navigate(`/orders?order=${encodeURIComponent(tapped.sellerOrder.id)}`)
      return
    }
    if (tapped?.kind === 'buyerOrder' && tapped.buyerOrder) {
      navigate(`/my-orders/${tapped.buyerOrder.sellerId}/${tapped.buyerOrder.id}`)
      return
    }

    const closing = selectedKey === key
    setSelectedKey(prev => (prev === key ? null : key))
    if (closing) return

    // Opening a draft is the moment the abandoned question gets picked back up.
    const opened = threads.find(x => x.key === key)
    if (opened?.draft) {
      trackEvent('message_draft_resumed', {
        conversationId: opened.draft.conversationId,
        surface: 'inbox',
        ageMinutes: draftAgeMinutes(opened.draft.at),
      })
    }

    // Mark read on open
    const t = threads.find(x => x.key === key)
    if (!t) return
    const myUid = auth.currentUser?.uid
    if (!myUid) return

    if (t.kind === 'buyer' && t.buyerConvo) {
      const c = t.buyerConvo
      markConversationRead(c.id, myUid, c.sellerId, c.buyerId).catch(err => console.warn('mark read failed:', err))
    } else if (t.kind === 'seller' && t.sellerConvo) {
      const c = t.sellerConvo
      markConversationRead(c.id, myUid, c.sellerId, c.buyerId).catch(err => console.warn('mark read failed:', err))
    } else if (t.kind === 'guest' && t.guest && t.guest.read !== true) {
      updateDoc(doc(db, 'sellers', myUid, 'messages', t.guest.id), { read: true }).catch(err => console.warn('mark guest read failed:', err))
    }
  }

  /**
   * "Resume" from the pinned block: the draft opens in its own sheet — product and
   * words already in place, one tap from Send. No hunting for a row first.
   */
  const resumeDraft = (draft: DraftMeta) => {
    // Resolve a store link even for drafts saved before slugs were recorded.
    setResumeTarget({ ...draft, sellerSlug: draft.sellerSlug || slugMap[draft.sellerId] || undefined })
  }

  const chatProps = selected ? (() => {
    if (selected.kind === 'buyer' && selected.buyerConvo) {
      const c = selected.buyerConvo
      return { sellerId: c.sellerId, buyerId: c.buyerId, sellerName: c.sellerName, buyerName: c.buyerName, productName: c.productName, productPrice: c.productPrice, productImage: c.productImage }
    }
    if (selected.kind === 'seller' && selected.sellerConvo) {
      const c = selected.sellerConvo
      return { sellerId: c.sellerId, buyerId: c.buyerId, sellerName: c.sellerName, buyerName: c.buyerName, productName: c.productName, productPrice: c.productPrice, productImage: c.productImage }
    }
    if (selected.guest) {
      const g = selected.guest
      return { sellerId: auth.currentUser?.uid || '', buyerId: g.senderUid, sellerName: 'You', buyerName: g.senderName, productName: g.productName, productPrice: g.productPrice }
    }
    /**
     * A draft row: no conversation exists yet, so both ids and the display names
     * come from the draft itself. Sending from here creates the thread.
     */
    if (selected.draft) {
      const d = selected.draft
      const iAmBuyer = d.counterpartRole === 'seller'
      return {
        sellerId: d.sellerId,
        buyerId: d.buyerId,
        sellerName: iAmBuyer ? d.counterpartName : (auth.currentUser?.displayName || 'You'),
        buyerName: iAmBuyer ? (auth.currentUser?.displayName || nameLabel('')) : d.counterpartName,
        productId: d.productId,
        productName: d.productName,
        productPrice: d.productPrice,
        productImage: d.productImage,
      }
    }
    return null
  })() : null

  return (
    <div className="rt-page rt-has-tabs" style={{ minHeight: '100vh', background: '#0f0f0f', fontFamily: 'sans-serif', color: '#fff' }}>
      {/* The phone's seller navigation. Inbox is a shared screen, so `SellerTabs` decides for itself
          whether the person looking is a seller — a buyer here sees no seller tabs at all. */}
      <SellerTabs />
      <div className="rt-topnav" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '16px 24px', borderBottom: '1px solid #1a1a1a' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <h1 style={{ margin: 0, fontSize: '18px', fontWeight: '800' }}>Inbox</h1>
          {totalUnread > 0 && (
            <div style={{ background: green, color: '#000', borderRadius: '20px', padding: '2px 10px', fontSize: '12px', fontWeight: '800' }}>
              {totalUnread} new
            </div>
          )}
        </div>
        {/* The permanent home for "what we call you": a seller sees this name, so it must be
            changeable from somewhere that isn't a one-time prompt. */}
        {buyerName.uid && (
          <button onClick={() => setEditingName(v => !v)}
            style={{ background: 'transparent', border: 'none', color: editingName ? green : '#888', fontSize: 12, fontWeight: 700, cursor: 'pointer', padding: 0, textAlign: 'right' }}>
            You appear as {buyerName.label} ✏️
          </button>
        )}
      </div>

      <div style={{ maxWidth: '640px', margin: '0 auto', padding: '16px' }}>
        {editingName ? (
          <NameStrip buyerName={buyerName} surface="inbox-header" forceOpen />
        ) : (
          <NameStrip buyerName={buyerName} surface="inbox" />
        )}
        {/* Tabs + quick shortcuts — horizontally scrollable like the Browse categories */}
        <div className="rt-filters" style={{ display: 'flex', gap: '8px', marginBottom: '16px', overflowX: 'auto' }}>
          {(['all', 'unread'] as const).map(t => (
            <button key={t} onClick={() => { setFilter(t); setSelectedKey(null) }}
              style={{ padding: '8px 18px', borderRadius: '999px', border: `1px solid ${filter === t ? green : '#333'}`, background: filter === t ? '#1a2a1a' : '#1a1a1a', color: filter === t ? green : '#aaa', fontWeight: '700', fontSize: '13px', cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0 }}>
              {t === 'all' ? 'All' : `Unread (${totalUnread})`}
            </button>
          ))}

          {/* Quick shortcuts — sellers run their whole store from the Inbox */}
          {isSeller && (
            <>
              <button onClick={() => navigate('/orders')}
                style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '8px 14px', borderRadius: '999px', border: `1px solid ${pendingOrdersCount > 0 ? green : '#333'}`, background: pendingOrdersCount > 0 ? '#1a2a1a' : '#1a1a1a', color: '#fff', fontWeight: '700', fontSize: '13px', cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0 }}>
                📦 Orders
                {pendingOrdersCount > 0 && (
                  <span style={{ background: green, color: '#000', borderRadius: '999px', minWidth: '20px', height: '20px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '11px', fontWeight: '800', padding: '0 6px', boxSizing: 'border-box' }}>
                    {pendingOrdersCount}
                  </span>
                )}
              </button>
              <button onClick={() => navigate('/products')}
                style={{ padding: '8px 14px', borderRadius: '999px', border: '1px solid #333', background: '#1a1a1a', color: '#aaa', fontWeight: '700', fontSize: '13px', cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0 }}>
                🛍️ Products
              </button>
              <button onClick={() => navigate('/analytics')}
                style={{ padding: '8px 14px', borderRadius: '999px', border: '1px solid #333', background: '#1a1a1a', color: '#aaa', fontWeight: '700', fontSize: '13px', cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0 }}>
                📈 Analytics
              </button>
            </>
          )}
        </div>

        {/* Search — name, phone number, or a word in a message */}
        <div style={{ position: 'relative', marginBottom: '16px' }}>
          <span style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: '#555', fontSize: '14px' }}>🔍</span>
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="search"
            style={{ width: '100%', padding: '12px 40px', borderRadius: '12px', border: '1px solid #333', background: '#1a1a1a', color: '#fff', fontSize: '14px', boxSizing: 'border-box', outline: 'none' }}
          />
          {search && (
            <button onClick={() => setSearch('')}
              style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', background: 'transparent', border: 'none', color: '#888', cursor: 'pointer', fontSize: '16px', padding: '4px' }}>✕</button>
          )}
        </div>

        {/* How many matched — a number keeps people searching instead of giving up */}
        {search.trim() && (
          <p style={{ margin: '-6px 0 16px', color: '#888', fontSize: 13 }}>
            🔍 <strong style={{ color: searched.length > 0 ? green : '#fff', fontSize: 15 }}>
              {searched.length} conversation{searched.length === 1 ? '' : 's'}
            </strong>
            {' for '}<strong style={{ color: '#fff' }}>“{search.trim()}”</strong>
            {filter === 'unread' && visible.length !== searched.length ? ` · ${visible.length} unread` : ''}
          </p>
        )}

        {/* Unsent messages — pinned at the top, in every state, impossible to miss */}
        {openDrafts.length > 0 && (
          <div style={{ marginBottom: '16px', border: '1px solid #2a1a3a', borderRadius: '14px', overflow: 'hidden', background: '#14101a' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 14px', borderBottom: '1px solid #241a33' }}>
              <strong style={{ color: '#b026ff', fontSize: '13px', fontWeight: '800' }}>📝 Drafts ({openDrafts.length})</strong>
              <span style={{ color: '#888', fontSize: '11px' }}>only you can see these · they read it when you tap Send</span>
            </div>
            {openDrafts.map(draft => {
              return (
                <div key={draft.conversationId} style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '10px 14px', borderTop: '1px solid #1d1626' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: '13px', fontWeight: '700', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {draftLabel(draft)}
                      {draft.counterpartName ? <span style={{ color: '#aaa', fontWeight: 600 }}> · {draft.counterpartName}</span> : null}
                    </div>
                    <div style={{ color: '#b026ff', fontSize: '12px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{draft.text}</div>
                    <div style={{ color: '#666', fontSize: '11px' }}>{draftAge(draft) || 'just now'}</div>
                  </div>
                  <button onClick={() => resumeDraft(draft)}
                    style={{ padding: '6px 12px', borderRadius: '999px', border: '1px solid #b026ff', background: '#b026ff', color: '#000', fontWeight: '800', fontSize: '12px', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                    Resume
                  </button>
                  <button onClick={() => discardDraft(draft.conversationId)}
                    style={{ padding: '6px 12px', borderRadius: '999px', border: '1px solid #333', background: 'transparent', color: '#888', fontWeight: '700', fontSize: '12px', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                    Discard
                  </button>
                </div>
              )
            })}
            {/* Why a draft isn't a row — the answer on screen, not in the console */}
            {isDev && (
              <div style={{ padding: '6px 14px', borderTop: '1px solid #1d1626', color: '#555', fontSize: '10px', fontFamily: 'monospace', wordBreak: 'break-all' }}>
                dev · {openDrafts.length} parsed · raw keys: {(() => {
                  try {
                    const raw = Object.keys(window.localStorage).filter(k => k.startsWith('rachett_draft'))
                    return raw.length > 0 ? raw.join(', ') : 'none'
                  } catch { return 'unreadable' }
                })()}
                {openDrafts.filter(d => !draftRowKey(d)).length > 0
                  ? ` · no chat yet: ${openDrafts.filter(d => !draftRowKey(d)).map(d => d.conversationId).join(', ')}`
                  : ''}
              </div>
            )}
          </div>
        )}

          {showInitialLoad ? (
            <LoadingScreen inline variant="rows" message="Loading your conversations..." />
          ) : loading && threads.length === 0 ? (
            <LoadingBanner message="Loading…" compact />
          ) : visible.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '80px 20px' }}>
            <div style={{ fontSize: '48px', marginBottom: '16px' }}>{search ? '🔍' : (filter === 'unread' ? '🎉' : '📭')}</div>
            <p style={{ color: '#555', fontSize: '15px' }}>{search ? `No results for "${search}"` : (filter === 'unread' ? 'No unread messages' : 'No messages yet')}</p>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {visible.map(t => {
              const isSelected = selectedKey === t.key
              return (
                <div key={t.key} id={`thread-${t.key}`}>
                  <div onClick={() => openChat(t.key)}
                    style={{ display: 'flex', alignItems: 'center', gap: '12px', background: isSelected ? '#1a2a1a' : '#1a1a1a', borderRadius: isSelected ? '12px 12px 0 0' : '12px', padding: '14px 16px', border: `1px solid ${isSelected ? green : '#222'}`, cursor: 'pointer' }}>
                    <div style={{ position: 'relative', flexShrink: 0 }}>
                      {t.avatarUrl ? (
                        <img src={t.avatarUrl} alt={t.name}
                          style={{ width: '48px', height: '48px', borderRadius: '50%', objectFit: 'cover', border: `2px solid ${isSelected ? green : '#333'}` }} />
                      ) : (
                        <div style={{ width: '48px', height: '48px', borderRadius: '50%', background: avatarColor(t.name), display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontWeight: '800', fontSize: '18px' }}>
                          {t.avatarText}
                        </div>
                      )}
                      {t.platformIcon && (
                        <div style={{ position: 'absolute', bottom: '-2px', right: '-2px', background: '#0f0f0f', borderRadius: '50%', width: '20px', height: '20px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '11px', border: '1px solid #333' }}>
                          {t.platformIcon}
                        </div>
                      )}
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                        <p style={{ margin: 0, fontWeight: '700', fontSize: '15px', color: '#fff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {t.name}
                          {t.kind === 'guest' && (
                            <span style={{ display: 'inline-flex', alignItems: 'center', marginLeft: '8px', background: '#2a2a2a', color: '#ccc', fontSize: '10px', fontWeight: '700', padding: '2px 8px', borderRadius: '999px', border: '1px solid #444' }}>👤 GUEST</span>
                          )}
                          {t.verified && (
                            <span style={{ display: 'inline-flex', alignItems: 'center', marginLeft: '8px', background: '#0d2a0d', color: green, fontSize: '10px', fontWeight: '700', padding: '2px 8px', borderRadius: '999px', border: `1px solid ${green}` }}>✓</span>
                          )}
                        </p>
                        <span style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
                          <span style={{ color: '#555', fontSize: '11px' }}>{t.timeLabel}</span>
                          {t.draft && (
                            <button
                              onClick={e => { e.stopPropagation(); discardDraft(t.draft!.conversationId) }}
                              title="Discard this draft"
                              style={{ background: 'transparent', border: 'none', color: '#666', cursor: 'pointer', fontSize: '13px', padding: '2px 6px', lineHeight: 1 }}>
                              ✕
                            </button>
                          )}
                        </span>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                        <p style={{ margin: '2px 0 0', color: t.hasDraft ? '#b026ff' : (t.unread ? '#fff' : '#888'), fontSize: '13px', fontWeight: t.unread ? 700 : 400, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flex: 1 }}>
                          {t.hasDraft && <span style={{ color: '#b026ff', fontWeight: 800 }}>📝 Draft: </span>}
                          {t.preview}
                        </p>
                        {t.lastMessageBy === auth.currentUser?.uid && t.lastMessageStatus && !t.hasDraft && (
                          <span title={t.lastMessageStatus} style={{ flexShrink: 0, color: t.lastMessageStatus === 'seen' ? '#00e5ff' : '#8fd14f', fontSize: '12px', fontWeight: 800 }}>
                            {t.lastMessageStatus === 'sent' ? '✓' : '✓✓'}
                          </span>
                        )}
                        {t.unreadCount > 0 && (
                          <div style={{ background: green, color: '#000', borderRadius: '999px', minWidth: '20px', height: '20px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '11px', fontWeight: '800', padding: '0 6px', flexShrink: 0, boxSizing: 'border-box' }}>
                            {t.unreadCount}
                          </div>
                        )}
                      </div>
                      {t.guestPhone && (
                        <p style={{ margin: '2px 0 0', color: '#555', fontSize: '11px' }}>
                          {t.platformLabel ? `via ${t.platformLabel}` : ''}{t.platformLabel ? ' · ' : ''}📱 {t.guestPhone}
                        </p>
                      )}
                    </div>
                  </div>

                  {isSelected && chatProps && (
                    <div style={{ background: '#111', border: `1px solid ${green}`, borderTop: 'none', borderRadius: '0 0 12px 12px', padding: '16px', marginBottom: '8px' }}>
                      {selected?.kind === 'guest' && selected.guest && (() => {
                        const msgs = selected.guestMessages && selected.guestMessages.length > 0 ? selected.guestMessages : [selected.guest]
                        return (
                          <div style={{ marginBottom: '12px', padding: '12px', background: '#1a1a1a', borderRadius: '10px', border: '1px solid #2a2a2a' }}>
                            {msgs.map((g: SellerMessage, gi: number) => (
                              <div key={g.id || gi} style={{ marginBottom: gi < msgs.length - 1 ? 10 : 0, paddingBottom: gi < msgs.length - 1 ? 10 : 0, borderBottom: gi < msgs.length - 1 ? '1px solid #222' : 'none' }}>
                                {g.productName && (
                                  <div style={{ color: green, fontSize: 12, fontWeight: 700, marginBottom: 4 }}>
                                    🛍️ {g.productName}{g.productPrice ? ` · UGX ${g.productPrice}` : ''}
                                  </div>
                                )}
                                {g.imageUrl && (
                                  <img src={g.imageUrl} alt="buyer photo" onClick={() => window.open(g.imageUrl, '_blank')}
                                    style={{ width: '100%', maxHeight: 180, objectFit: 'cover', borderRadius: 8, marginBottom: 6, cursor: 'zoom-in' }} />
                                )}
                                <p style={{ margin: '0 0 4px', color: '#ccc', fontSize: '13px', lineHeight: 1.5 }}>{g.text && g.text !== '🛍️ Product' ? g.text : ''}</p>
                                <p style={{ margin: 0, color: '#555', fontSize: '11px' }}>
                                  {g.createdAt?.toDate ? g.createdAt.toDate().toLocaleString() : ''}{g.sourcePlatform ? ` · ${platformMeta(g.sourcePlatform).label}` : ''}
                                </p>
                              </div>
                            ))}
                            <p style={{ margin: '8px 0 0', color: '#555', fontSize: '12px' }}>
                              Guest buyer{selected.guestPhone ? ` · 📱 ${selected.guestPhone}` : ''} · Replies stay in rachett
                            </p>
                          </div>
                        )
                      })()}
                      <ConversationPanel {...chatProps} />
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Resume: the product and your words, already in the box */}
      {resumeTarget && (
        <DraftResumeSheet
          draft={resumeTarget}
          onClose={() => setResumeTarget(null)}
          onSent={(conversationId) => {
            setResumeTarget(null)
            // If the thread now has a row, open it so the message can be seen leaving.
            const buyerKey = `buyer-${conversationId}`
            const sellerKey = `seller-${conversationId}`
            const key = threads.some(t => t.key === buyerKey) ? buyerKey
              : threads.some(t => t.key === sellerKey) ? sellerKey
              : ''
            if (key) openChat(key)
          }}
        />
      )}
    </div>
  )
}

export default Inbox


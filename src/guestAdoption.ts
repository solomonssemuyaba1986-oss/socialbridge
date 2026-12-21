/**
 * Bringing a guest's things across to the account they just signed in to.
 *
 * Two calls, both owned by the server or by the rules:
 *
 *  - `adoptGuestData` (functions/index.js) re-homes the orders, the inbox and the hearts when the
 *    person signed in to an account that *already existed* — Firebase gave them that account's uid
 *    and the guest uid is left behind. A browser may not rewrite `buyerUid` or `buyerId`
 *    (`firestore.rules`), so only the callable can do it. The guest's own ID token is the proof
 *    that the guest was theirs.
 *  - `attachOrderContact` writes the phone or the email onto the order that was just sent, through
 *    the buyer's own clause in the rules (`buyerPhone`, `buyerEmail`, `verified`, `contactAddedAt`
 *    and nothing else). A failure here costs a contact on a card, never the order.
 */
import { doc, updateDoc } from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import { db, functions } from './firebase'

export interface GuestAdoptionResult {
  adopted: boolean
  orders: number
  conversations: number
  likes: number
}

interface GuestAdoptionRequest {
  guestUid: string
  guestIdToken: string
  orderKeys?: string[]
}

const adoptCall = httpsCallable<GuestAdoptionRequest, GuestAdoptionResult>(functions, 'adoptGuestData')

const NOTHING: GuestAdoptionResult = { adopted: false, orders: 0, conversations: 0, likes: 0 }

/**
 * Re-home what the guest left behind. Never throws: a refused or missing callable leaves the
 * guest's documents exactly where they were — a member sees their own orders, which is what they
 * expect, and the next sign-in can try again.
 */
export async function adoptGuestData(request: GuestAdoptionRequest): Promise<GuestAdoptionResult> {
  if (!request.guestUid || !request.guestIdToken) return NOTHING
  try {
    const result = await adoptCall(request)
    const data = result.data || ({} as Partial<GuestAdoptionResult>)
    return {
      adopted: Boolean(data.adopted),
      orders: Number(data.orders) || 0,
      conversations: Number(data.conversations) || 0,
      likes: Number(data.likes) || 0,
    }
  } catch (err) {
    console.warn('Could not bring the guest data across:', err)
    return NOTHING
  }
}

const PHONE_E164 = /^\+\d{8,15}$/
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/**
 * Put the contact the buyer gave on the order they just sent. The rules accept exactly these four
 * fields on the buyer's own order, and only ever flip `verified` to true.
 *
 * `proved` is the caller's word that a code was checked: `GuestLoginPrompt` has just verified one,
 * the "Order sent" card has not. A number typed without a code still lets the shop ring — it just
 * does not claim to have been proved, so `verified` is written for the OTP path only.
 */
export async function attachOrderContact(
  sellerId: string,
  orderDocId: string,
  contact: { phone?: string; email?: string; proved?: boolean },
): Promise<boolean> {
  if (!sellerId || !orderDocId) return false
  const patch: Record<string, unknown> = { contactAddedAt: Date.now() }
  if (contact.phone && PHONE_E164.test(contact.phone)) {
    patch.buyerPhone = contact.phone
    if (contact.proved) patch.verified = true
  }
  if (contact.email && EMAIL_SHAPE.test(contact.email)) patch.buyerEmail = contact.email
  if (!('buyerPhone' in patch) && !('buyerEmail' in patch)) return false
  try {
    await updateDoc(doc(db, 'sellers', sellerId, 'orders', orderDocId), patch)
    return true
  } catch (err) {
    console.warn('Could not add the contact to the order:', err)
    return false
  }
}

const { onCall, onRequest, HttpsError } = require('firebase-functions/v2/https')
const { onDocumentWritten, onDocumentCreated } = require('firebase-functions/v2/firestore')
const { onSchedule } = require('firebase-functions/v2/scheduler')
const { defineSecret } = require('firebase-functions/params')
const admin = require('firebase-admin')
const { Resend } = require('resend')
const pesapal = require('./pesapal')
const pawapay = require('./pawapay')
const pawapayRules = require('./pawapayRules')
const pawapaySignatures = require('./pawapaySignatures')
const sellerStats = require('./sellerStats')
const orderDraft = require('./orderDraft')
const { decideOutcome, amountAgrees } = require('./paymentRules')
const { orderTotal } = require('./orderAmount')
const crypto = require('crypto')

admin.initializeApp()
const db = admin.firestore()

const RESEND_API_KEY = defineSecret('RESEND_API_KEY')
const RESEND_FROM_EMAIL = defineSecret('RESEND_FROM_EMAIL')

const CODE_TTL_MS = 10 * 60 * 1000 // 10 minutes

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex')
}

function docIdForEmail(email) {
  return sha256(email).slice(0, 32)
}

/**
 * Send a 6-digit recovery code to a seller's recovery email.
 * The code is stored hashed with a 10-minute expiry.
 */
exports.sendRecoveryCode = onCall(
  { secrets: [RESEND_API_KEY, RESEND_FROM_EMAIL] },
  async (request) => {
    const email = typeof request.data?.email === 'string'
      ? request.data.email.trim().toLowerCase()
      : ''
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new HttpsError('invalid-argument', 'Enter a valid email address')
    }

    // Only allow recovery for a real account: a seller store OR a Firebase Auth user
    const sellers = await db.collection('sellers').where('recoveryEmail', '==', email).limit(1).get()
    let accountFound = !sellers.empty

    if (!accountFound) {
      try {
        await admin.auth().getUserByEmail(email)
        accountFound = true
      } catch (err) {
        // user doesn't exist in auth — accountFound stays false
      }
    }

    if (!accountFound) {
      throw new HttpsError('not-found', 'No account found with that email.')
    }

    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0')

    await db.collection('recoveries').doc(docIdForEmail(email)).set({
      email,
      codeHash: sha256(code),
      expiresAt: admin.firestore.Timestamp.fromMillis(Date.now() + CODE_TTL_MS),
      verified: false,
      attempts: 0,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    })

    const resend = new Resend(RESEND_API_KEY.value())
    await resend.emails.send({
      from: RESEND_FROM_EMAIL.value(),
      to: email,
      subject: 'Your rachett recovery code',
      text: `Your rachett recovery code is ${code}.\n\nIt expires in 10 minutes. If you didn't request this, you can ignore this email.`,
    })

    return { ok: true }
  }
)

/**
 * Verify a recovery code entered by the user.
 */
exports.verifyRecoveryCode = onCall(async (request) => {
  const email = typeof request.data?.email === 'string'
    ? request.data.email.trim().toLowerCase()
    : ''
  const code = typeof request.data?.code === 'string' ? request.data.code.trim() : ''

  if (!email || !/^\d{6}$/.test(code)) {
    throw new HttpsError('invalid-argument', 'Enter the 6-digit code')
  }

  const ref = db.collection('recoveries').doc(docIdForEmail(email))
  const snap = await ref.get()
  if (!snap.exists) {
    throw new HttpsError('not-found', 'No recovery request found. Request a new code.')
  }

  const data = snap.data()
  const expiresAt = data.expiresAt?.toMillis?.() || 0
  if (expiresAt < Date.now()) {
    throw new HttpsError('deadline-exceeded', 'This code expired. Request a new one.')
  }

  if (sha256(code) !== data.codeHash) {
    await ref.update({ attempts: admin.firestore.FieldValue.increment(1) })
    throw new HttpsError('unauthenticated', 'Incorrect code. Try again.')
  }

  await ref.update({ verified: true })
  return { ok: true, email }
})

/* ─── Pesapal payments ───────────────────────────────────────────────────────────────────────
 *
 * Three functions, and the shape of a payment is:
 *
 *   pesapalStartPayment   the buyer taps Pay        → a redirect link to Pesapal
 *   pesapalIpn            Pesapal tells *us*        → the source of truth (server to server)
 *   pesapalPaymentStatus  "did it actually work?"   → what the page a buyer returns to asks
 *
 * The keys never leave here: `functions/pesapal.js` reads them from secrets and talks to Pesapal.
 * Nothing in the app can mark an order paid — only these, and only from what Pesapal says.
 */

const PESAPAL_CONSUMER_KEY = defineSecret('PESAPAL_CONSUMER_KEY')
const PESAPAL_CONSUMER_SECRET = defineSecret('PESAPAL_CONSUMER_SECRET')
const PESAPAL_IPN_ID = defineSecret('PESAPAL_IPN_ID')

/** Live unless something says otherwise — Pesapal's sandbox is a deliberate opt-in. */
const PESAPAL_ENV = process.env.PESAPAL_ENV || 'live'
const PAYMENT_CURRENCY = process.env.PESAPAL_CURRENCY || 'UGX'
const PAYMENT_COUNTRY = process.env.PESAPAL_COUNTRY || 'UG'
/** Billing is invoice detail only; the buyer's own email/phone is used whenever we have it. */
const PAYMENT_BILLING_EMAIL = process.env.PESAPAL_BILLING_EMAIL || 'rachettcommerce@gmail.com'
const PAYMENT_BILLING_PHONE = process.env.PESAPAL_BILLING_PHONE || '0700000000'
/** Where Pesapal sends the buyer back. Only this path matters — the origin comes from the request. */
const PAYMENT_RETURN_PATH = '/pay/return'
/** One document per payment attempt. Server-only: `firestore.rules` never mentions it. */
const PAYMENTS = 'payments'
const PAYMENT_NOT_CONFIGURED = 'Payment is not configured yet. Contact support.'

function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function pesapalCredentials() {
  return {
    consumerKey: PESAPAL_CONSUMER_KEY.value(),
    consumerSecret: PESAPAL_CONSUMER_SECRET.value(),
    env: PESAPAL_ENV,
  }
}

/** Keys *and* the registered IPN — without the IPN id a payment could never be confirmed. */
function paymentsConfigured() {
  return pesapal.isConfigured(pesapalCredentials()) && Boolean(PESAPAL_IPN_ID.value())
}

/**
 * Where the buyer comes back to. The origin is taken from the request itself (a browser sets it and
 * page scripts cannot forge it) or from `APP_URL`, never from anything the caller sent — otherwise
 * a payment could be pointed at somebody else's page.
 */
function paymentReturnUrl(request, cancelled) {
  const configured = text(process.env.APP_URL)
  const headers = (request && request.rawRequest && request.rawRequest.headers) || {}
  const origin = (configured || text(headers.origin)).replace(/\/+$/, '')
  if (!/^https?:\/\/[^/]+$/i.test(origin)) {
    throw new HttpsError('failed-precondition', 'We could not work out where to send you back.')
  }
  return `${origin}${PAYMENT_RETURN_PATH}${cancelled ? '?cancelled=1' : ''}`
}

/** What Pesapal wants as `billing_address`. Invoice detail — never a card number. */
function billingAddressFor(order, buyerEmail) {
  const name = text(order && order.buyerName)
  const parts = name.split(/\s+/).filter(Boolean)
  const firstName = parts[0] || 'rachett buyer'
  return {
    email_address: text(buyerEmail) || PAYMENT_BILLING_EMAIL,
    phone_number: text(order && order.buyerPhone) || PAYMENT_BILLING_PHONE,
    country_code: PAYMENT_COUNTRY,
    first_name: firstName,
    middle_name: '',
    last_name: parts.slice(1).join(' ') || firstName,
    line_1: '',
    line_2: '',
    city: '',
    state: '',
    postal_code: '',
    zip_code: '',
  }
}

/**
 * Start a payment for one of the buyer's own orders. The order decides the amount, the order decides
 * who may pay it, and Pesapal decides where the buyer goes next.
 */
exports.pesapalStartPayment = onCall(
  { secrets: [PESAPAL_CONSUMER_KEY, PESAPAL_CONSUMER_SECRET, PESAPAL_IPN_ID] },
  async (request) => {
    const uid = request.auth && request.auth.uid
    if (!uid) throw new HttpsError('unauthenticated', 'Sign in to pay for an order.')
    if (!paymentsConfigured()) throw new HttpsError('failed-precondition', PAYMENT_NOT_CONFIGURED)

    const sellerId = text(request.data && request.data.sellerId)
    const orderId = text(request.data && request.data.orderId)
    if (!sellerId || !orderId) {
      throw new HttpsError('invalid-argument', 'We could not find that order.')
    }

    const orderRef = db.collection('sellers').doc(sellerId).collection('orders').doc(orderId)
    const snap = await orderRef.get()
    if (!snap.exists) throw new HttpsError('not-found', 'We could not find that order.')

    const order = snap.data()
    if (order.buyerUid !== uid) {
      throw new HttpsError('permission-denied', 'That order belongs to someone else.')
    }
    if (order.status === 'paid' || order.paymentStatus === 'completed') {
      throw new HttpsError('failed-precondition', 'This order is already paid.')
    }
    if (order.checkoutState === 'abandoned') {
      throw new HttpsError('failed-precondition', 'This checkout expired. Start the order again.')
    }

    // The amount comes from the order's own arithmetic (`orderAmount.js`), never from the browser.
    const totals = orderTotal(order)
    const amount = totals ? pesapal.toPesapalAmount(totals.total, PAYMENT_CURRENCY) : null
    if (!amount) throw new HttpsError('failed-precondition', 'This order has no price we can charge.')

    const reference = pesapal.buildPaymentReference()
    const callbackUrl = paymentReturnUrl(request, false)
    const buyerEmail = request.auth.token && request.auth.token.email

    const created = await pesapal.submitOrder({
      ...pesapalCredentials(),
      id: reference,
      amount,
      currency: PAYMENT_CURRENCY,
      description: `rachett order ${text(order.orderId) || orderId}`,
      callbackUrl,
      cancellationUrl: paymentReturnUrl(request, true),
      notificationId: PESAPAL_IPN_ID.value(),
      billing: billingAddressFor(order, buyerEmail),
    })

    const orderTrackingId = text(created.order_tracking_id)
    const now = admin.firestore.FieldValue.serverTimestamp()

    await db.collection(PAYMENTS).doc(reference).set({
      reference,
      orderTrackingId,
      sellerId,
      orderId,
      buyerUid: uid,
      buyerName: text(order.buyerName),
      amount,
      currency: PAYMENT_CURRENCY,
      status: 'initiated',
      callbackUrl,
      createdAt: now,
      updatedAt: now,
    })

    // The order is *not* paid — this only records that a payment exists. `status` is left exactly as
    // the seller had it (still `pending`), so nothing in the app can read a payment as a delivery.
    await orderRef.set({
      paymentStatus: 'initiated',
      paymentReference: reference,
      paymentTrackingId: orderTrackingId,
      paymentMethod: 'Pesapal',
      paymentAmount: amount,
      paymentCurrency: PAYMENT_CURRENCY,
      paymentInitiatedAt: now,
      paymentUpdatedAt: now,
      paymentAttempts: admin.firestore.FieldValue.increment(1),
    }, { merge: true })

    return {
      redirectUrl: text(created.redirect_url),
      orderTrackingId,
      reference,
      amount,
      currency: PAYMENT_CURRENCY,
    }
  }
)

/**
 * The one place a payment is ever decided. Both the IPN and the "did it work?" check come through
 * here, so the two can never disagree — and four rules hold, whatever arrives:
 *
 *   1. the status always comes from Pesapal itself, never from a URL or a request body
 *   2. a completed payment for the wrong amount is flagged for a person, not applied
 *   3. applying the same status twice changes nothing (Pesapal retries IPNs by design)
 *   4. a late FAILED after a COMPLETED never un-pays an order
 */
async function verifyPaymentStatus(payment, reference) {
  const orderTrackingId = text(payment && payment.orderTrackingId)
  if (!orderTrackingId) {
    throw new HttpsError('failed-precondition', 'That payment has no tracking id yet.')
  }

  const status = await pesapal.getTransactionStatus({ ...pesapalCredentials(), orderTrackingId })
  const mapped = pesapal.mapPesapalStatus(status)

  const orderRef = db.collection('sellers').doc(text(payment.sellerId))
    .collection('orders').doc(text(payment.orderId))
  const orderSnap = await orderRef.get()
  const order = orderSnap.exists ? orderSnap.data() : {}

  const alreadyPaid = order.status === 'paid' || order.paymentStatus === 'completed'
  const mismatch = mapped.paid
    && !pesapal.amountMatches({ amount: payment.amount, currency: payment.currency }, status)

  let resolved = mismatch ? 'review' : mapped.status
  let note = ''
  if (alreadyPaid && resolved !== 'completed') {
    note = `A later ${resolved} status was ignored: this order was already paid.`
    resolved = 'completed'
  }

  const now = admin.firestore.FieldValue.serverTimestamp()
  const method = text(status.payment_method) || 'Pesapal'
  const amountPaid = Number(status.amount) || 0
  const applied = mapped.paid && !mismatch && !alreadyPaid

  await db.collection(PAYMENTS).doc(text(payment.reference) || reference).set({
    status: resolved,
    orderTrackingId,
    method,
    amountPaid,
    currencyPaid: text(status.currency),
    account: text(status.payment_account),
    confirmationCode: text(status.confirmation_code),
    description: text(mapped.description),
    statusCode: mapped.code,
    note,
    checkedAt: now,
    updatedAt: now,
    ...(applied ? { completedAt: now } : {}),
  }, { merge: true })

  if (!orderSnap.exists) {
    return { mapped, status, resolved, applied, alreadyPaid, mismatch, method, amountPaid, orderStatus: null }
  }

  const orderPatch = {
    paymentStatus: resolved,
    paymentMethod: method,
    paymentAmount: amountPaid || Number(payment.amount) || 0,
    paymentCurrency: text(status.currency) || PAYMENT_CURRENCY,
    paymentConfirmationCode: text(status.confirmation_code),
    paymentUpdatedAt: now,
    ...(mismatch ? { paymentNote: 'The amount paid did not match this order.' } : {}),
    ...(note ? { paymentNote: note } : {}),
  }
  if (applied) {
    orderPatch.paidAt = now
    // Only an order still waiting to be dealt with moves to `paid`. A seller who has already
    // delivered keeps their status — money arriving late must not undo their work.
    if (!order.status || order.status === 'pending' || order.status === 'awaiting_payment') {
      orderPatch.status = 'paid'
    }
  }

  // A hidden draft becomes a real order only after the processor says the money landed. The
  // publish helper claims that transition once, so an IPN and a status poll cannot double-notify.
  const shouldPublish = order.checkoutState === 'paying' && resolved === 'completed' && !mismatch
  if (shouldPublish && !orderPatch.status) orderPatch.status = 'paid'
  const published = shouldPublish
    ? await publishDraftOrder(orderRef, order, orderPatch, { allowAbandoned: true })
    : { published: false }
  if (!published.published) await orderRef.set(orderPatch, { merge: true })

  return {
    mapped,
    status,
    resolved,
    applied,
    alreadyPaid,
    mismatch,
    method,
    amountPaid,
    orderStatus: shouldPublish ? (orderPatch.status || 'paid') : (orderPatch.status || order.status || null),
  }
}

/**
 * The IPN: Pesapal calling *us*, server to server — the reason a payment survives a buyer closing
 * the browser. Registered as POST (`pesapal-register-ipn.js`), but a GET is answered as well.
 *
 * The reply is the exact JSON Pesapal documents: `status: 200` means "received and processed",
 * `500` means "we could not process it" — which is what makes Pesapal send it again rather than
 * letting a payment quietly disappear.
 */
exports.pesapalIpn = onRequest(
  { secrets: [PESAPAL_CONSUMER_KEY, PESAPAL_CONSUMER_SECRET] },
  async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {}
    const params = { ...(req.query || {}), ...body }

    let ipn
    try {
      ipn = pesapal.parseIpnParams(params)
    } catch (err) {
      // Not a shape Pesapal documents — somebody else is knocking. Say so, and never retry-loop.
      console.error('[pesapal] IPN we cannot read:', err && err.message)
      res.status(400).send(pesapal.ipnResponse({ ok: false }))
      return
    }

    try {
      const snap = await db.collection(PAYMENTS).doc(ipn.merchantReference).get()
      if (!snap.exists) {
        // Nothing of ours has that reference, and retrying will not change that: accept and move on.
        console.warn('[pesapal] IPN for a reference we do not know:', ipn.merchantReference)
        res.status(200).send(pesapal.ipnResponse({ ...ipn, ok: true }))
        return
      }

      const result = await verifyPaymentStatus(
        { ...snap.data(), reference: ipn.merchantReference },
        ipn.merchantReference
      )
      console.log(
        `[pesapal] IPN ${ipn.merchantReference}: ${result.resolved}`
        + (result.applied ? ' — order marked paid' : '')
      )
      res.status(200).send(pesapal.ipnResponse({ ...ipn, ok: true }))
    } catch (err) {
      // Telling Pesapal it failed is the honest answer: it will send this again.
      console.error('[pesapal] IPN could not be processed:', err && err.message)
      res.status(500).send(pesapal.ipnResponse({ ...ipn, ok: false }))
    }
  }
)

/** An order nobody has tried to pay yet — an honest answer, not an error. */
function noPaymentCheck(order) {
  return {
    status: text(order && order.paymentStatus) || 'none',
    paid: false,
    orderStatus: text(order && order.status) || null,
    amount: null,
    currency: text(order && order.paymentCurrency),
    method: '',
    confirmationCode: '',
    description: '',
    pending: false,
  }
}

/**
 * "Did it actually work?" — asked by the page a buyer returns to, by any later "check my payment"
 * button, and by whoever is on the phone with a buyer. The URL Pesapal returns them on carries no
 * status, so this asks Pesapal directly; it also *applies* the answer, which means a payment still
 * lands correctly even if the IPN never arrived.
 */
exports.pesapalPaymentStatus = onCall(
  { secrets: [PESAPAL_CONSUMER_KEY, PESAPAL_CONSUMER_SECRET] },
  async (request) => {
    const uid = request.auth && request.auth.uid
    if (!uid) throw new HttpsError('unauthenticated', 'Sign in to check a payment.')
    if (!pesapal.isConfigured(pesapalCredentials())) {
      throw new HttpsError('failed-precondition', PAYMENT_NOT_CONFIGURED)
    }

    const reference = text(request.data && request.data.reference)
    let payment = null

    if (reference) {
      const snap = await db.collection(PAYMENTS).doc(reference).get()
      if (!snap.exists) throw new HttpsError('not-found', 'We could not find that payment.')
      payment = { ...snap.data(), reference }
    } else {
      // No reference yet — the order knows the last one it started, if there was one.
      const sellerId = text(request.data && request.data.sellerId)
      const orderId = text(request.data && request.data.orderId)
      if (!sellerId || !orderId) {
        throw new HttpsError('invalid-argument', 'We could not find that order.')
      }
      const orderSnap = await db.collection('sellers').doc(sellerId)
        .collection('orders').doc(orderId).get()
      if (!orderSnap.exists) throw new HttpsError('not-found', 'We could not find that order.')

      const order = orderSnap.data()
      const known = text(order.paymentReference)
      if (!known) return noPaymentCheck(order)

      const snap = await db.collection(PAYMENTS).doc(known).get()
      if (!snap.exists) return noPaymentCheck(order)
      payment = { ...snap.data(), reference: known }
    }

    // The buyer who paid it, or the seller it was paid for. Nobody else — not even by guessing.
    if (payment.buyerUid !== uid && payment.sellerId !== uid) {
      throw new HttpsError('permission-denied', 'That payment belongs to someone else.')
    }

    const result = await verifyPaymentStatus(payment, payment.reference)
    return {
      status: result.resolved,
      paid: result.resolved === 'completed',
      orderStatus: result.orderStatus,
      amount: result.amountPaid || null,
      currency: text(result.status.currency) || text(payment.currency),
      method: result.method,
      confirmationCode: text(result.status.confirmation_code),
      description: text(result.mapped.description),
      pending: result.resolved === 'initiated' || result.resolved === 'unknown',
    }
  }
)

/* ─── pawaPay deposits ────────────────────────────────────────────────────────────────────────
 *
 * Cards go to Pesapal. Mobile money comes here, because Pesapal decides for itself which methods a
 * buyer may use and sends them to its own page — while pawaPay pushes a PIN prompt to the buyer's
 * own phone and lets the buyer stay inside rachett.
 *
 *   pawapayStartDeposit    the buyer picks a rail   → a prompt on their phone, no redirect
 *   pawapayCallback        pawaPay tells us         → the source of truth (signed, server to server)
 *   pawapayPaymentStatus   "did it work?"           → what the buyer's screen polls
 *
 * Nothing here can mark an order paid from a request body: the status comes from pawaPay's own
 * answer, and from nowhere else. Sandbox vs live is one secret plus one word (`PAWAPAY_ENV`).
 */

const PAWAPAY_API_TOKEN = defineSecret('PAWAPAY_API_TOKEN')

/** Sandbox unless somebody says the word `live`: a missing variable must not be able to spend money. */
const PAWAPAY_ENV = process.env.PAWAPAY_ENV || 'sandbox'
const PAWAPAY_CURRENCY = process.env.PAWAPAY_CURRENCY || PAYMENT_CURRENCY

function pawapayCredentials() {
  return { apiToken: PAWAPAY_API_TOKEN.value(), env: PAWAPAY_ENV }
}

function pawapayConfigured() {
  return pawapay.isConfigured(pawapayCredentials())
}

/** Public keys are cached for an hour: they change almost never, and a callback has to be quick. */
let pawapayKeyCache = { fetchedAt: 0, keys: [] }

async function pawapayPublicKeys() {
  const fresh = pawapayKeyCache.keys.length && Date.now() - pawapayKeyCache.fetchedAt < 60 * 60 * 1000
  if (fresh) return pawapayKeyCache.keys
  const keys = await pawapay.getPublicKeys(pawapayCredentials())
  pawapayKeyCache = { fetchedAt: Date.now(), keys: Array.isArray(keys) ? keys : [] }
  return pawapayKeyCache.keys
}

/**
 * Did this seller say they accept this network?
 *
 * The only power a preference can have here: pawaPay decides what its own page offers, so a rail the
 * seller never listed can still be paid — the money is real, and rejecting it would be worse. But the
 * seller gets told, and that is what makes the setting worth having.
 */
async function sellerAcceptsRail(sellerId, provider) {
  try {
    const snap = await db.collection('sellers').doc(text(sellerId)).get()
    const methods = snap.exists ? snap.data().paymentMethods : null
    const enabled = ['mtn', 'airtel'].filter(
      key => methods && methods[key] && methods[key].enabled === true,
    )
    // A shop that has never saved a payment setting is legacy, not a refusal: the old behaviour
    // (allow it, and tell the seller) is still the least harmful reading.
    if (enabled.length === 0) return { known: false, accepts: true }
    const rail = text(provider).toUpperCase()
    return { known: true, accepts: enabled.some(key => rail.includes(key.toUpperCase())) }
  } catch (err) {
    console.warn('[pawapay] could not read paymentMethods:', err && err.message)
    return { known: false, accepts: true }
  }
}

/**
 * Turn a hidden draft into an order the seller can see — once.
 *
 * The buyer's browser cannot do this (`firestore.rules` allows create, never update), and it must
 * not: the moment an order becomes real is the moment the seller is told, and that moment belongs
 * to a payment the server has verified. The transaction claims the publish exactly once, so a
 * callback and a status poll racing each other still produce one bubble and one counter bump.
 */
async function publishDraftOrder(orderRef, order, extraPatch = {}, options = {}) {
  const sellerId = orderRef.parent.parent.id
  const buyerUid = text(order && order.buyerUid)
  if (!buyerUid) return { published: false }
  let published = null
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(orderRef)
    if (!snap.exists) return
    const fresh = snap.data()
    // A payment already in flight must still publish even if the cleanup job marked the draft
    // abandoned a moment earlier — the money is real. A brand-new cash send may not.
    const publishable = fresh.checkoutState === 'paying'
      || (options.allowAbandoned === true && fresh.checkoutState === 'abandoned')
    if (!publishable || fresh.publishedAt) return
    const now = admin.firestore.FieldValue.serverTimestamp()
    tx.set(orderRef, {
      ...extraPatch,
      checkoutState: 'published',
      publishedAt: now,
      publishedBy: 'server',
      read: false,
    }, { merge: true })
    published = { ...fresh, ...extraPatch }
  })
  if (!published) return { published: false }

  try {
    await announcePublishedOrder(sellerId, buyerUid, orderRef.id, published)
    await bumpPublishedOrderCounts(sellerId, published)
  } catch (err) {
    // The order is already published and paid; a chat/counter side effect must not un-pay it.
    console.error('[orders] publish side effects failed:', err && err.message)
  }
  return { published: true }
}

/** The order bubble the seller finds in the thread — the same shape the client used to write. */
async function announcePublishedOrder(sellerId, buyerUid, orderDocId, order) {
  const sellerSnap = await db.collection('sellers').doc(sellerId).get()
  const sellerName = sellerSnap.exists ? text(sellerSnap.data().businessName) : ''
  const conversationId = [sellerId, buyerUid].sort().join('_')
  const convoRef = db.collection('conversations').doc(conversationId)
  const convoSnap = await convoRef.get()
  const message = orderDraft.orderBubbleText(order, text(order.orderId) || orderDocId)
  const now = admin.firestore.FieldValue.serverTimestamp()
  const lines = orderDraft.itemsOf(order)
  const first = lines[0] || {}
  const variant = lines.length === 1 ? orderDraft.variantWords(first) : ''

  if (!convoSnap.exists) {
    await convoRef.set({
      sellerId,
      buyerId: buyerUid,
      ...(sellerName ? { sellerName } : {}),
      ...(order.buyerName ? { buyerName: text(order.buyerName) } : {}),
      lastMessage: message,
      lastMessageAt: now,
      lastMessageBy: buyerUid,
      lastMessageStatus: 'sent',
      unreadBySeller: true,
      unreadBySellerCount: 1,
      unreadByBuyer: false,
      unreadByBuyerCount: 0,
    })
  } else {
    await convoRef.set({
      lastMessage: message,
      lastMessageAt: now,
      lastMessageBy: buyerUid,
      lastMessageStatus: 'sent',
      unreadBySeller: true,
      unreadBySellerCount: admin.firestore.FieldValue.increment(1),
    }, { merge: true })
  }

  await db.collection('conversations').doc(conversationId).collection('messages').add({
    senderId: buyerUid,
    type: 'order',
    text: message,
    orderId: text(order.orderId) || orderDocId,
    orderDocId,
    ...(first.productId ? { productId: first.productId } : {}),
    productName: text(order.productName),
    productPrice: text(order.productPrice),
    quantity: text(order.quantity) || '1',
    ...(variant ? { variant } : {}),
    ...(lines.length > 0 ? { items: lines } : {}),
    ...(text(order.buyerNote) ? { buyerNote: text(order.buyerNote) } : {}),
    status: 'sent',
    createdAt: now,
  })
}

/** "Bought" is per product, and one combined order can credit several products. */
async function bumpPublishedOrderCounts(sellerId, order) {
  const lines = orderDraft.itemsOf(order)
  const productIds = [...new Set(
    lines.map(line => text(line.productId)).filter(Boolean),
  )]
  for (const productId of productIds) {
    try {
      const ref = db.collection('sellers').doc(sellerId).collection('products').doc(productId)
      const snap = await ref.get()
      if (!snap.exists) continue
      await ref.update({ orderCount: admin.firestore.FieldValue.increment(1) })
    } catch (err) {
      console.warn('[orders] could not bump product orderCount:', productId, err && err.message)
    }
  }
}

/** The line the wallet shows the buyer, so the prompt is recognisable at a glance. */
function walletMessage(order, orderRef) {
  const name = text(order && order.businessName) || 'rachett'
  return `${name} · ${orderRef}`.slice(0, 100)
}

/**
 * Ask the buyer's wallet for the money.
 *
 * The amount comes from the order document (never from the browser), the network comes from the
 * number itself (pawaPay's `predictProvider`, which hands the number back properly formatted), and
 * the deposit id is ours and fresh per attempt — which is what makes a retry idempotent instead of a
 * second charge.
 */
exports.pawapayStartDeposit = onCall(
  { secrets: [PAWAPAY_API_TOKEN] },
  async (request) => {
    const uid = request.auth && request.auth.uid
    if (!uid) throw new HttpsError('unauthenticated', 'Sign in to pay for this order.')
    if (!pawapayConfigured()) throw new HttpsError('failed-precondition', PAYMENT_NOT_CONFIGURED)

    const sellerId = text(request.data && request.data.sellerId)
    const orderId = text(request.data && request.data.orderId)
    const typedNumber = text(request.data && request.data.phoneNumber)
    if (!sellerId || !orderId) throw new HttpsError('invalid-argument', 'We could not find that order.')
    if (!pawapayRules.isMsisdn(pawapayRules.sanitiseMsisdn(typedNumber))) {
      throw new HttpsError('invalid-argument', 'Enter the full number that will pay, with the country code.')
    }

    const orderRef = db.collection('sellers').doc(sellerId).collection('orders').doc(orderId)
    const snap = await orderRef.get()
    if (!snap.exists) throw new HttpsError('not-found', 'We could not find that order.')
    const order = snap.data()
    if (order.buyerUid !== uid) {
      throw new HttpsError('permission-denied', 'That order belongs to someone else.')
    }
    if (order.status === 'paid' || order.paymentStatus === 'completed') {
      throw new HttpsError('failed-precondition', 'This order is already paid.')
    }
    if (order.checkoutState === 'abandoned') {
      throw new HttpsError('failed-precondition', 'This checkout expired. Start the order again.')
    }

    const totals = orderTotal(order)
    const amount = totals ? pawapay.toAmountString(totals.total, PAWAPAY_CURRENCY) : null
    if (!amount) throw new HttpsError('failed-precondition', 'This order has no price we can charge.')

    const prediction = await pawapay.predictProvider({ ...pawapayCredentials(), phoneNumber: typedNumber })
    if (!pawapayRules.isProviderCode(prediction.provider)) {
      throw new HttpsError('failed-precondition', 'We could not tell which mobile money network that number is on.')
    }
    // The buyer's number picks the network; the seller's saved payment methods decide whether that
    // network is welcome here. This is a real check, not a cosmetic picker in the sheet.
    const rail = await sellerAcceptsRail(sellerId, prediction.provider)
    if (rail.known && !rail.accepts) {
      throw new HttpsError(
        'failed-precondition',
        'That mobile money network is not one this seller accepts. Try a number on the network they listed.',
      )
    }

    const depositId = pawapayRules.buildDepositId(crypto)
    const result = await pawapay.initiateDeposit({
      ...pawapayCredentials(),
      depositId,
      amount,
      currency: PAWAPAY_CURRENCY,
      provider: prediction.provider,
      phoneNumber: prediction.msisdn,
      customerMessage: walletMessage(order, text(order.orderId) || orderId),
      metadata: [{ orderId }, { sellerId }],
    })

    // ACCEPTED means "the prompt is on its way", and REJECTED is final — final because pawaPay said
    // so, never because we assumed it.
    const accepted = Boolean(result.reading && result.reading.final === false)
    const now = admin.firestore.FieldValue.serverTimestamp()

    await db.collection(PAYMENTS).doc(depositId).set({
      processor: 'pawapay',
      reference: depositId,
      depositId,
      sellerId,
      orderId,
      buyerUid: uid,
      buyerName: text(order.buyerName),
      amount: Number(amount),
      currency: PAWAPAY_CURRENCY,
      provider: prediction.provider,
      /** The number the prompt went to. PII, and only what the payment needs. */
      payerPhone: prediction.msisdn,
      status: accepted ? 'initiated' : 'failed',
      vendorStatus: text(result.raw && result.raw.status).toUpperCase(),
      failureCode: pawapayRules.failureCodeFrom(result.raw),
      environment: pawapay.isLive(PAWAPAY_ENV) ? 'live' : 'sandbox',
      createdAt: now,
      updatedAt: now,
    })

    await orderRef.set({
      paymentProcessor: 'pawapay',
      paymentStatus: accepted ? 'initiated' : 'failed',
      paymentDepositId: depositId,
      paymentProvider: prediction.provider,
      paymentMethod: prediction.provider,
      paymentAmount: Number(amount),
      paymentCurrency: PAWAPAY_CURRENCY,
      paymentNote: accepted ? '' : result.failureWords,
      paymentInitiatedAt: now,
      paymentUpdatedAt: now,
      paymentAttempts: admin.firestore.FieldValue.increment(1),
    }, { merge: true })

    if (!accepted) {
      throw new HttpsError('failed-precondition', result.failureWords || 'That payment could not be started.')
    }

    return {
      depositId,
      provider: prediction.provider,
      amount: Number(amount),
      currency: PAWAPAY_CURRENCY,
      status: 'initiated',
      message: 'Check your phone and approve the payment.',
      payerPhone: prediction.msisdn,
    }
  }
)

/**
 * The same four promises as `verifyPaymentStatus`, for the other processor.
 *
 * The decisions themselves live in `paymentRules.js`, so both processors make them identically; what
 * differs is only where the truth comes from — and here it is always pawaPay's own status endpoint,
 * never a callback body.
 */
async function verifyPawaPayDeposit(payment) {
  const depositId = text(payment && payment.depositId) || text(payment && payment.reference)
  if (!depositId) throw new HttpsError('failed-precondition', 'That payment has no deposit id yet.')

  const result = await pawapay.checkDepositStatus({ ...pawapayCredentials(), depositId })
  const reading = result.reading || { status: 'unknown', final: false, label: 'We are checking this payment' }
  const raw = result.raw || {}
  const readback = pawapayRules.depositCallbackFrom(raw)
  const paid = reading.status === 'completed'

  const orderRef = db.collection('sellers').doc(text(payment.sellerId))
    .collection('orders').doc(text(payment.orderId))
  const orderSnap = await orderRef.get()
  const order = orderSnap.exists ? orderSnap.data() : {}

  const decision = decideOutcome({
    providerStatus: reading.status,
    paid,
    amountMatches: paid
      ? amountAgrees(
        { amount: payment.amount, currency: payment.currency },
        readback.amount,
        readback.currency
      )
      : null,
    orderStatus: order.status,
    paymentStatus: order.paymentStatus,
  })

  // The seller's own promise, checked against what actually happened.
  const rail = await sellerAcceptsRail(payment.sellerId, readback.provider || payment.provider)
  const railNote = rail.known && !rail.accepts ? 'Paid with a network this seller had not listed.' : ''
  const note = [decision.note, railNote].filter(Boolean).join(' ')

  const now = admin.firestore.FieldValue.serverTimestamp()
  const method = text(readback.provider) || text(payment.provider)

  await db.collection(PAYMENTS).doc(depositId).set({
    status: decision.resolved,
    vendorStatus: readback.rawStatus,
    method,
    amountPaid: Number(readback.amount) || 0,
    currencyPaid: readback.currency,
    account: readback.phoneNumber,
    confirmationCode: readback.providerTransactionId,
    failureCode: pawapayRules.failureCodeFrom(raw),
    description: result.failureWords,
    note,
    checkedAt: now,
    updatedAt: now,
    ...(decision.applied ? { completedAt: now } : {}),
  }, { merge: true })

  if (!orderSnap.exists) {
    return { reading, resolved: decision.resolved, applied: false, orderStatus: null, method, note }
  }

  const patch = {
    paymentStatus: decision.resolved,
    paymentMethod: method,
    paymentAmount: Number(readback.amount) || Number(payment.amount) || 0,
    paymentCurrency: readback.currency || text(payment.currency),
    paymentUpdatedAt: now,
    ...(decision.mismatch ? { paymentNote: 'The amount paid did not match this order.' } : {}),
    ...(note ? { paymentNote: note } : {}),
  }
  if (decision.applied) {
    patch.paidAt = now
    if (decision.nextOrderStatus) patch.status = decision.nextOrderStatus
  }

  // Same publish boundary as the card flow: the seller is told only once pawaPay's answer is in.
  const shouldPublish = order.checkoutState === 'paying'
    && decision.resolved === 'completed'
    && !decision.mismatch
  if (shouldPublish && !patch.status) patch.status = 'paid'
  const published = shouldPublish
    ? await publishDraftOrder(orderRef, order, patch, { allowAbandoned: true })
    : { published: false }
  if (!published.published) await orderRef.set(patch, { merge: true })

  return {
    reading,
    resolved: decision.resolved,
    applied: decision.applied,
    orderStatus: shouldPublish ? (patch.status || 'paid') : (patch.status || order.status || null),
    method,
    note,
  }
}

/**
 * pawaPay calling us — the endpoint whose URL is registered in their dashboard.
 *
 * It is public by design: Cloud Functions cannot IP-allowlist pawaPay, and their own docs say to keep
 * a callback endpoint out of your application's authentication. So the signature is the only thing
 * that makes a body believable — and this handler treats a body as a *hint* at best:
 *
 *   signed and valid    → we may name the deposit, and still ask pawaPay for the status
 *   signed but invalid  → refused outright (400)
 *   unsigned            → allowed through, but the body is used for exactly one thing: the deposit id
 *                         to look up. The status still comes from our own authenticated call.
 *
 * So a forged callback can never invent a payment; the worst it can do is make us re-check one. And
 * anything we do not recognise is answered 200, so pawaPay stops retrying it (it retries for 15
 * minutes, and a resend is available for 90 days through the dashboard or the API).
 */
exports.pawapayCallback = onRequest(
  { secrets: [PAWAPAY_API_TOKEN] },
  async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {}
    const rawBody = typeof req.rawBody === 'string' ? req.rawBody : JSON.stringify(body)
    const headerValue = (name) => (req.get ? req.get(name) : (req.headers && req.headers[name])) || ''
    const signed = Boolean(headerValue('signature'))

    try {
      if (signed) {
        const verification = pawapaySignatures.verifyCallbackSignature({
          headers: req.headers,
          rawBody,
          method: req.method,
          authority: text(headerValue('host')),
          path: req.path || '/pawapayCallback',
          publicKeys: await pawapayPublicKeys(),
        })
        if (!verification.ok) {
          console.warn('[pawapay] callback refused:', verification.reason)
          res.status(400).json({ ok: false })
          return
        }
      } else {
        // Not fatal — the status is checked with pawaPay either way — but it should not go unnoticed.
        console.warn('[pawapay] unsigned callback: enable signed callbacks in the pawaPay dashboard.')
      }

      if (!pawapayConfigured()) {
        // Asked to confirm something we have no keys for: say so, so pawaPay tries again later.
        res.status(500).json({ ok: false })
        return
      }

      // The body is the deposit itself, but pawaPay wraps their API responses in `{ data: … }` — peel it,
      // so a wrapped callback is read instead of being shrugged off as "no deposit id".
      const callback = pawapayRules.depositCallbackFrom(pawapay.unwrapDeposit(body))
      if (!pawapayRules.isDepositId(callback.depositId)) {
        res.status(200).json({ ok: true, ignored: 'no deposit id' })
        return
      }

      const snap = await db.collection(PAYMENTS).doc(callback.depositId).get()
      if (!snap.exists) {
        console.warn('[pawapay] callback for a deposit we do not know:', callback.depositId)
        res.status(200).json({ ok: true, ignored: 'unknown deposit' })
        return
      }

      const result = await verifyPawaPayDeposit({ ...snap.data(), depositId: callback.depositId })
      console.log(
        `[pawapay] callback ${callback.depositId}: ${result.resolved}`
        + (result.applied ? ' — order marked paid' : '')
      )
      res.status(200).json({ ok: true })
    } catch (err) {
      // "Not delivered" is the honest answer, and it is what makes pawaPay send it again.
      console.error('[pawapay] callback could not be processed:', err && err.message)
      res.status(500).json({ ok: false })
    }
  }
)

/**
 * "Did it work?" — what the buyer's screen polls while they approve the prompt on their phone, and
 * what answers when a callback never arrived. It also *applies* what it finds, so a payment lands
 * correctly either way.
 */
exports.pawapayPaymentStatus = onCall(
  { secrets: [PAWAPAY_API_TOKEN] },
  async (request) => {
    const uid = request.auth && request.auth.uid
    if (!uid) throw new HttpsError('unauthenticated', 'Sign in to check a payment.')
    if (!pawapayConfigured()) throw new HttpsError('failed-precondition', PAYMENT_NOT_CONFIGURED)

    const depositId = text(request.data && request.data.depositId)
    const sellerId = text(request.data && request.data.sellerId)
    const orderId = text(request.data && request.data.orderId)

    let payment = null
    if (depositId) {
      const snap = await db.collection(PAYMENTS).doc(depositId).get()
      if (!snap.exists) throw new HttpsError('not-found', 'We could not find that payment.')
      payment = { ...snap.data(), depositId }
    } else {
      if (!sellerId || !orderId) throw new HttpsError('invalid-argument', 'We could not find that order.')
      const orderSnap = await db.collection('sellers').doc(sellerId)
        .collection('orders').doc(orderId).get()
      if (!orderSnap.exists) throw new HttpsError('not-found', 'We could not find that order.')

      const order = orderSnap.data()
      const known = text(order.paymentDepositId)
      if (!known) return noPaymentCheck(order)

      const snap = await db.collection(PAYMENTS).doc(known).get()
      if (!snap.exists) return noPaymentCheck(order)
      payment = { ...snap.data(), depositId: known }
    }

    // The buyer who paid it, or the seller it was paid for. Nobody else — not even by guessing.
    if (payment.buyerUid !== uid && payment.sellerId !== uid) {
      throw new HttpsError('permission-denied', 'That payment belongs to someone else.')
    }

    const result = await verifyPawaPayDeposit(payment)
    return {
      status: result.resolved,
      paid: result.resolved === 'completed',
      orderStatus: result.orderStatus,
      amount: Number(payment.amount) || null,
      currency: text(payment.currency),
      method: result.method,
      note: result.note,
      pending: result.resolved === 'initiated' || result.resolved === 'unknown',
    }
  }
)

/**
 * The buyer chose to pay on delivery. This is the same publish boundary as a paid order, with one
 * difference: no money has moved, so the order stays `pending` and carries the honest word
 * `pay_on_delivery`.
 *
 * Pay-on-delivery is offered on **every** shop, whether or not it also takes mobile money: the
 * order is a request the seller accepts or declines, and cash at the door is how the phone app has
 * always sent one. Refusing it for a shop with a rail switched on is what left a phone order stuck
 * as an unseen draft, so there is no rail check here any more.
 *
 * A draft with a live or completed online payment is still refused — a buyer must not be able to
 * turn a payment in progress into a delivery promise by tapping a second button.
 */
exports.publishCashOrder = onCall(async (request) => {
  const uid = request.auth && request.auth.uid
  if (!uid) throw new HttpsError('unauthenticated', 'Sign in to send this order.')
  const sellerId = text(request.data && request.data.sellerId)
  const orderId = text(request.data && request.data.orderId)
  if (!sellerId || !orderId) throw new HttpsError('invalid-argument', 'We could not find that order.')

  const orderRef = db.collection('sellers').doc(sellerId).collection('orders').doc(orderId)
  const snap = await orderRef.get()
  if (!snap.exists) throw new HttpsError('not-found', 'We could not find that order.')
  const order = snap.data()
  if (order.buyerUid !== uid) {
    throw new HttpsError('permission-denied', 'That order belongs to someone else.')
  }
  if (order.paymentStatus === 'completed' || order.status === 'paid') {
    throw new HttpsError('failed-precondition', 'This order is already paid.')
  }
  if (order.paymentStatus === 'initiated') {
    throw new HttpsError('failed-precondition', 'A payment for this order is still on your phone. Finish or wait for it before choosing pay on delivery.')
  }
  if (order.checkoutState === 'abandoned') {
    throw new HttpsError('failed-precondition', 'This checkout expired. Start the order again.')
  }
  if (order.checkoutState !== 'paying') {
    return {
      orderId: text(order.orderId) || orderId,
      orderStatus: text(order.status) || 'pending',
      published: false,
    }
  }

  const result = await publishDraftOrder(orderRef, order, {
    paymentMethod: 'cash',
    paymentStatus: 'pay_on_delivery',
    paymentUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
  })
  return {
    orderId: text(order.orderId) || orderId,
    orderStatus: result.published ? 'pending' : (text(order.status) || 'pending'),
    published: result.published,
  }
})


/**
 * Handing a guest's things to the account they just signed in to.
 *
 * A guest orders, chats and hearts things under a real anonymous Firebase uid. When that person
 * later signs in to an account that already existed — a Google account, or a number with an
 * account behind it — Firebase hands them *that* account's uid, and the guest uid is left behind
 * with the orders on it. A browser may not rewrite `buyerUid` or `buyerId` (`firestore.rules`), so
 * this callable is the only thing that can bring them across.
 *
 * Who is asking is proved twice: the caller's own ID token (the account that will own the data)
 * and the guest's ID token (the session that owned it). A guest that has since become a real
 * account is refused — its data is already its own. Every move is idempotent: a document already
 * owned by the account is skipped, so a retry costs nothing.
 *
 * What it does NOT move: a review or rating already written stands under the name that wrote it.
 * Those are a shop's record of a delivery, and rewriting their author is not this call's business.
 */
exports.adoptGuestData = onCall(async (request) => {
  const uid = request.auth && request.auth.uid
  if (!uid) throw new HttpsError('unauthenticated', 'Sign in to keep your orders.')
  const guestUid = text(request.data && request.data.guestUid)
  const guestToken = text(request.data && request.data.guestIdToken)
  if (!guestUid || !guestToken) throw new HttpsError('invalid-argument', 'There is nothing to hand over.')
  const nothing = { adopted: true, orders: 0, conversations: 0, likes: 0 }
  if (guestUid === uid) return nothing

  let decoded
  try {
    decoded = await admin.auth().verifyIdToken(guestToken)
  } catch (err) {
    throw new HttpsError('permission-denied', 'That guest session has expired. Sign in again to keep your orders.')
  }
  if (decoded.uid !== guestUid) {
    throw new HttpsError('permission-denied', 'That guest session belongs to someone else.')
  }

  const guest = await admin.auth().getUser(guestUid).catch(() => null)
  if (!guest) return nothing
  if (guest.phoneNumber || guest.email) {
    throw new HttpsError('failed-precondition', 'That guest already signed in as an account of its own.')
  }

  const now = admin.firestore.FieldValue.serverTimestamp()

  // 1. Orders. The phone sends the keys it wrote down (`sellerId/orderId`), and each one is read
  //    before it moves: only an order this guest really placed can come along.
  let orders = 0
  const keys = Array.isArray(request.data && request.data.orderKeys) ? request.data.orderKeys : []
  for (const key of keys.slice(0, 200)) {
    const parts = String(key || '').split('/')
    if (parts.length !== 2 || !parts[0] || !parts[1]) continue
    const ref = db.collection('sellers').doc(parts[0]).collection('orders').doc(parts[1])
    const snap = await ref.get()
    if (!snap.exists) continue
    if (snap.data().buyerUid !== guestUid) continue
    await ref.update({ buyerUid: uid, adoptedFrom: guestUid, adoptedAt: now })
    orders += 1
  }

  // 2. The inbox: one thread per seller, keyed by `sorted(sellerId, buyerId).join('_')`. A thread
  //    the account already has with the same seller is merged into — the guest's messages are
  //    copied in with their author moved to the account, and the guest's copy is removed.
  let conversations = 0
  const convoSnap = await db.collection('conversations').where('buyerId', '==', guestUid).get()
  for (const convo of convoSnap.docs) {
    const data = convo.data()
    const sellerId = text(data.sellerId)
    if (!sellerId) continue
    const targetId = [sellerId, uid].sort().join('_')
    const targetRef = db.collection('conversations').doc(targetId)
    const targetSnap = await targetRef.get()

    const messages = await convo.ref.collection('messages').get()
    let newest = null
    let fromSeller = 0
    for (const message of messages.docs) {
      const m = message.data()
      const senderId = m.senderId === guestUid ? uid : m.senderId
      if (senderId === sellerId) fromSeller += 1
      const createdAtMs = m.createdAt && typeof m.createdAt.toMillis === 'function' ? m.createdAt.toMillis() : 0
      if (createdAtMs && (!newest || createdAtMs > newest.createdAtMs)) {
        newest = { createdAtMs, text: text(m.text), senderId, createdAt: m.createdAt }
      }
      await targetRef.collection('messages').doc(message.id).set({ ...m, senderId })
    }

    if (!targetSnap.exists) {
      const { buyerId: _buyerId, ...rest } = data
      await targetRef.set({
        ...rest,
        sellerId,
        buyerId: uid,
        ...(newest ? { lastMessage: newest.text, lastMessageBy: newest.senderId } : {}),
        unreadByBuyer: fromSeller > 0,
        unreadByBuyerCount: fromSeller,
        adoptedFrom: guestUid,
        adoptedAt: now,
      })
    } else if (messages.size > 0) {
      await targetRef.set({
        ...(newest ? { lastMessage: newest.text, lastMessageBy: newest.senderId, lastMessageAt: newest.createdAt } : {}),
        ...(fromSeller > 0 ? { unreadByBuyer: true, unreadByBuyerCount: admin.firestore.FieldValue.increment(fromSeller) } : {}),
        adoptedFrom: guestUid,
        adoptedAt: now,
      }, { merge: true })
    }

    for (const message of messages.docs) await message.ref.delete()
    await convo.ref.delete()
    conversations += 1
  }

  // 3. Hearts. `users/{guest}/likes/{productId}` is copied to the account (an id the account
  //    already liked is left as it is) and the guest's copy is removed.
  let likes = 0
  const likesSnap = await db.collection('users').doc(guestUid).collection('likes').get()
  for (const like of likesSnap.docs) {
    const target = db.collection('users').doc(uid).collection('likes').doc(like.id)
    const existing = await target.get()
    if (!existing.exists) {
      await target.set({ ...like.data(), adoptedFrom: guestUid })
      likes += 1
    }
    await like.ref.delete()
  }

  if (orders || conversations || likes) {
    console.log(`[adoption] ${guestUid} -> ${uid}: ${orders} order(s), ${conversations} thread(s), ${likes} heart(s)`)
  }
  return { adopted: true, orders, conversations, likes }
})

/**
 * A checkout that was opened and then abandoned leaves a hidden draft. Nothing can see it, but it
 * should not sit there for ever: after a day it is marked `abandoned` and the buyer's own list
 * stops considering it. This never touches a draft with a payment in progress.
 */
exports.cleanupAbandonedCheckouts = onSchedule('every 6 hours', async () => {
  const cutoffMs = Date.now() - 24 * 60 * 60 * 1000
  try {
    const snap = await db.collectionGroup('orders')
      .where('checkoutState', '==', 'paying')
      .where('createdAt', '<', admin.firestore.Timestamp.fromMillis(cutoffMs))
      .limit(300)
      .get()
    const now = admin.firestore.FieldValue.serverTimestamp()
    let abandoned = 0
    for (const entry of snap.docs) {
      const data = entry.data()
      if (data.paymentStatus === 'initiated' || data.paymentStatus === 'completed') continue
      await entry.ref.set({
        checkoutState: 'abandoned',
        abandonedAt: now,
        read: true,
      }, { merge: true })
      abandoned += 1
    }
    if (abandoned > 0) console.log(`[orders] marked ${abandoned} abandoned checkout(s)`)
  } catch (err) {
    console.error('[orders] abandoned checkout cleanup failed:', err && err.message)
  }
})


/* ─── 💎 Reliable Seller — the two things rachett measures for the badge ────────────────────────
 *
 * The 🟢 Real Seller badge is a profile check: a seller can see for themselves whether they filled
 * the fields in. This badge is not. Both of its questions need data only rachett holds — every
 * order a shop received, and the private buyer↔seller threads — so both are answered here and
 * written to `sellers/{uid}/stats/main`, a document `firestore.rules` locks to the server.
 *
 *   recomputeSellerCompletion   a shop's orders changed → rewrite completed / total / rate
 *   recordSellerFirstResponse   a message arrived, and it is the seller's first reply → fold the
 *                               reply time into the running average (`responseTotalMinutes`)
 *
 * The app reads these numbers and applies the thresholds itself (`src/reliableBadge.ts`); the
 * numbers are the server's, the rule is the app's, and `_reliable_check.cjs` pins them together.
 */

/** `sellers/{sellerId}/stats/main` — the single document the badge and the card both read. */
function statsRef(sellerId) {
  return db.collection('sellers').doc(sellerId).collection('stats').doc('main')
}

/**
 * Recompute a shop's completion numbers from its orders.
 *
 * Every order the shop received is the denominator — cancelled, out-of-stock and still-open ones
 * included — because "did this seller finish what they were asked to?" is the question. The rate
 * is left untouched (`null`) for a shop that has received nothing yet.
 */
exports.recomputeSellerCompletion = onDocumentWritten(
  'sellers/{sellerId}/orders/{orderId}',
  async (event) => {
    const sellerId = event.params.sellerId
    try {
      const snap = await db.collection('sellers').doc(sellerId).collection('orders').get()
      // A hidden draft is not an order the shop received — it must not lower their completion rate.
      const orders = snap.docs
        .map((d) => d.data())
        .filter((order) => orderDraft.isPublishedOrder(order))
      const total = orders.length
      const completed = sellerStats.countCompleted(orders)
      await statsRef(sellerId).set(
        {
          completedOrders: completed,
          totalOrders: total,
          orderCompletionRate: sellerStats.orderCompletionRate(completed, total),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true },
      )
    } catch (err) {
      // Let it retry: a missed trigger would leave the badge stale, and this is cheap to redo.
      console.error('[reliable] completion recompute failed for', sellerId, err && err.message)
      throw err
    }
  },
)

/**
 * Measure a seller's first reply and fold it into their running average.
 *
 * Only the seller's *first* reply in a thread counts, and only once: the thread document is
 * stamped with `firstResponseMinutes` inside the same transaction, so a retried delivery cannot
 * count the same reply twice. Anything that is not the first reply returns without writing.
 */
exports.recordSellerFirstResponse = onDocumentCreated(
  'conversations/{conversationId}/messages/{messageId}',
  async (event) => {
    const conversationId = event.params.conversationId
    const message = event.data.data()
    if (!message || !message.senderId) return

    const convoRef = db.collection('conversations').doc(conversationId)

    try {
      await db.runTransaction(async (tx) => {
        const convoSnap = await tx.get(convoRef)
        if (!convoSnap.exists) return
        const convo = convoSnap.data()
        const sellerId = convo.sellerId
        const buyerId = convo.buyerId
        if (!sellerId || !buyerId) return
        // Only the seller's own words can be a reply, and only the first one per thread counts.
        if (message.senderId !== sellerId) return
        if (convo.firstResponseMinutes != null) return

        const msgsSnap = await tx.get(
          convoRef.collection('messages').orderBy('createdAt', 'asc'),
        )
        const messages = msgsSnap.docs.map((d) => {
          const m = d.data()
          return { senderId: m.senderId, atMillis: millis(m.createdAt) }
        })
        const minutes = sellerStats.firstResponseMinutes(messages, sellerId, buyerId)
        if (minutes === null) return

        const sRef = statsRef(sellerId)
        const statsSnap = await tx.get(sRef)
        const avg = sellerStats.accumulateResponse(
          statsSnap.exists ? statsSnap.data() : null,
          minutes,
        )

        tx.set(convoRef, {
          firstResponseMinutes: minutes,
          firstResponseAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true })
        tx.set(sRef, {
          responsesMeasured: avg.responsesMeasured,
          responseTotalMinutes: avg.responseTotalMinutes,
          avgResponseMinutes: avg.avgResponseMinutes,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true })
      })
    } catch (err) {
      console.error('[reliable] first-response measure failed for', conversationId, err && err.message)
      throw err
    }
  },
)

/** A Firestore timestamp as epoch millis — for measuring the gap between two messages. */
function millis(value) {
  if (!value) return 0
  if (typeof value === 'number') return value
  if (typeof value.toMillis === 'function') return value.toMillis()
  if (typeof value.toDate === 'function') return value.toDate().getTime()
  if (value instanceof Date) return value.getTime()
  return 0
}

/* ─── ⭐ The shop rating — one number, shown everywhere a shop is named ──────────────────────────
 *
 * Browse cards, Nearby cards, the shop page and the details sheet all print the same figure next to
 * a shop's name: the average of every comment that shop has received, with the three taps scored
 * ♥ 5 · 🙂 3 · 👎 1 (`sellerStats.ratingFromReviews`). No browser could produce it — it needs every
 * comment in the shop, and a number a shop could write itself is a number a shop could award
 * itself.
 *
 *   recomputeSellerRating   a comment was written, edited or deleted → recompute the shop's rating
 *
 * **Why the seller document, not `sellers/{uid}/stats/main`.** Every surface already reads the shop
 * document (the card's own shop name comes from it, and the shop page listens to it live), so the
 * rating costs no extra read anywhere. `firestore.rules` now refuses `ratingAvg` / `ratingCount` /
 * `ratingUpdatedAt` from a browser exactly as it refuses `phoneVerified`.
 *
 * **Why a full recompute rather than a delta.** Trigger delivery is at-least-once: a delta can be
 * applied twice and never be corrected. A recompute cannot drift, and it heals — a comment that
 * arrived while this function was down is counted the next time anything in the shop is commented
 * on. `functions/backfill-seller-ratings.js` does the same walk for comments that already exist.
 *
 * **Cost.** One read per product plus one per comment in the shop, per comment written. That is a
 * few dozen reads for a real shop and the price of a number nobody can fake. If shops ever carry
 * hundreds of products, move to a `collectionGroup('reviews')` query — that needs an index in
 * `firestore.indexes.json` and a `sellerId` on every comment.
 */
exports.recomputeSellerRating = onDocumentWritten(
  'sellers/{sellerId}/products/{productId}/reviews/{buyerUid}',
  async (event) => {
    const sellerId = event.params.sellerId
    try {
      // Walk the shop's own products rather than `collectionGroup('reviews')`: the path is already
      // indexed (products are read on every visit anyway), and it needs neither a new index nor a
      // `sellerId` field on every comment, old and new.
      const products = await db.collection('sellers').doc(sellerId).collection('products').get()
      const perProduct = await Promise.all(
        products.docs.map((product) => product.ref.collection('reviews').get()),
      )
      const reviews = perProduct.flatMap((snap) => snap.docs.map((doc) => doc.data()))
      const rating = sellerStats.ratingFromReviews(reviews)
      await db.collection('sellers').doc(sellerId).set(
        {
          ratingAvg: rating.avg,
          ratingCount: rating.count,
          ratingUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true },
      )
    } catch (err) {
      // Let it retry. A missed trigger would leave the rating stale until the shop's next comment,
      // and a recompute is safe to repeat as often as the platform likes.
      console.error('[rating] seller rating recompute failed for', sellerId, err && err.message)
      throw err
    }
  },
)



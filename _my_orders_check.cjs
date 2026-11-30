/**
 * Dev-only harness for the buyer's own shelves (`src/buyerTabs.ts`).
 *
 *   npx tsc --ignoreConfig src/buyerTabs.ts --outDir _dsbuild --module commonjs --target es2020 --skipLibCheck
 *   Move-Item -Force _dsbuild/buyerTabs.js _dsbuild/buyerTabs.cjs
 *   node _my_orders_check.cjs
 *
 * It exists because one order was being read as two lists: the phone's **My orders** offered
 * All · Waiting · Paid · Delivered · Cancelled, and the web's offered *All · Still coming ·
 * Delivered* with its own sentences — so a `paid` order the phone filed under Paid had no chip on
 * the web at all, and "Not available" was said about a status the phone called "Out of stock".
 * The rules below are the ones that have to hold on both apps, word for word.
 */
const assert = require('assert')
const path = require('path')

const {
  BUYER_TABS,
  buyerTabFor,
  buyerTabOf,
  buyerTabCounts,
  buyerTabEmpty,
  buyerStatusOf,
  buyerToneOf,
  buyerReference,
  buyerHeadline,
  buyerSubtitle,
  buyerFacts,
  buyerPriceText,
  buyerOrderedOn,
  timeAgoWords,
  shortDateWords,
  groupThousands,
  isSentBuyerOrder,
  isPaidBuyerOrder,
  isDeliveredBuyerOrder,
  isDispatchedBuyerOrder,
  isCalledOffBuyerOrder,
  payOnDeliveryOf,
} = require(path.join(__dirname, '_dsbuild', 'buyerTabs.cjs'))

let checks = 0
const check = (name, fn) => { fn(); checks++; console.log('  ok  ' + name) }

check('the chips are the phone\'s five words, in the phone\'s order', () => {
  // `lib/utils/buyer_tab.dart` — `BuyerTab.values`, label for label.
  assert.deepStrictEqual(BUYER_TABS.map(t => t.label), ['All', 'Waiting', 'Paid', 'Delivered', 'Cancelled'])
  assert.deepStrictEqual(BUYER_TABS.map(t => t.key), ['all', 'waiting', 'paid', 'delivered', 'cancelled'])
  // The words the web used to say, and must not say again.
  const labels = BUYER_TABS.map(t => t.label)
  for (const gone of ['Still coming', 'Active', 'Past']) {
    assert.strictEqual(labels.includes(gone), false, 'still saying ' + gone)
  }
  assert.ok(buyerTabEmpty('Paid').includes('Paid'))
})

check('every status lands on exactly one shelf — and an unknown word never hides an order', () => {
  assert.strictEqual(buyerTabFor('pending'), 'waiting')
  assert.strictEqual(buyerTabFor('accepted'), 'waiting')
  assert.strictEqual(buyerTabFor('dispatched'), 'waiting')

check('an order paid on the rail is Paid even while its status says accepted', () => {
  assert.strictEqual(buyerTabOf({ status: 'accepted', paymentStatus: 'completed' }), 'paid')
  assert.strictEqual(isPaidBuyerOrder({ status: 'accepted', paymentStatus: 'completed' }), true)
  // Delivered and cancelled win over the money, exactly as they do on the phone.
  assert.strictEqual(buyerTabOf({ status: 'fulfilled', paymentStatus: 'completed' }), 'delivered')
  assert.strictEqual(buyerTabOf({ status: 'cancelled', paymentStatus: 'completed' }), 'cancelled')
})

check('cash on delivery is not paid, and a draft is not the shop\'s promise', () => {
  const cod = { status: 'accepted', paymentMethod: 'Cash' }
  assert.strictEqual(isPaidBuyerOrder(cod), false)
  assert.strictEqual(payOnDeliveryOf(cod), true)
  assert.strictEqual(payOnDeliveryOf({ status: 'accepted', paymentStatus: 'pay_on_delivery' }), true)
  assert.strictEqual(payOnDeliveryOf({ status: 'accepted', paymentStatus: 'completed' }), false)
  // A draft has no rail yet, so it is not COD either.
  assert.strictEqual(payOnDeliveryOf({ status: 'pending', checkoutState: 'paying', paymentMethod: 'cash' }), false)
  assert.strictEqual(isSentBuyerOrder({ checkoutState: 'paying' }), false)
  assert.strictEqual(isSentBuyerOrder({ status: 'pending' }), true)
})

check('the status is a sentence, and who called it off changes the sentence', () => {
  // **Order coming** is the buyer's word for a sent order nobody has answered yet — the promise
  // they were given when they tapped Send order, and the line they answer with "I got it".
  assert.strictEqual(buyerStatusOf({}).text, 'Order coming')
  assert.strictEqual(buyerStatusOf({ status: 'pending' }).text, 'Order coming')
  assert.strictEqual(buyerStatusOf({ status: 'new' }).text, 'Order coming')
  assert.strictEqual(buyerStatusOf({ status: 'accepted' }).text, 'Confirmed')
  assert.strictEqual(buyerStatusOf({ status: 'packed' }).text, 'Being packed')
  assert.strictEqual(buyerStatusOf({ status: 'dispatched' }).text, 'On the way')
  assert.strictEqual(buyerStatusOf({ status: 'on_the_way' }).text, 'On the way')
  assert.strictEqual(buyerStatusOf({ status: 'fulfilled' }).text, 'Delivered')
  assert.strictEqual(buyerStatusOf({ status: 'paid' }).text, 'Paid')
  assert.strictEqual(buyerStatusOf({ status: 'out_of_stock' }).text, 'Out of stock')
  assert.strictEqual(buyerStatusOf({ status: 'cancelled' }).text, 'Cancelled')
  assert.strictEqual(buyerStatusOf({ status: 'cancelled', cancelledBy: 'guest' }).text, 'Cancelled by you')
  assert.strictEqual(buyerStatusOf({ status: 'declined' }).text, 'Declined')
  assert.strictEqual(buyerStatusOf({ status: 'pending', checkoutState: 'paying' }).text, 'Not sent yet')
  // A buyer's own yes is not "waiting for them" twice.
  assert.strictEqual(
    buyerStatusOf({ status: 'pending', guestConfirmedAt: 1 }).text,
    'Confirmed - waiting for the shop',
  )
  // A word we have never seen is printed plainly, not invented into a friendlier one.
  assert.strictEqual(buyerStatusOf({ status: 'ready_for_pickup' }).text, 'Ready for pickup')
})

check('the pill is coloured by what the buyer is owed, not by the status word', () => {
  assert.strictEqual(buyerToneOf({}), 'pending')
  assert.strictEqual(buyerToneOf({ status: 'pending' }), 'pending')
  assert.strictEqual(buyerToneOf({ status: 'accepted' }), 'moving')

check('the counts add up — every order is on All, and on exactly one shelf besides', () => {
  const counts = buyerTabCounts([
    { status: 'pending' },
    { status: 'accepted', paymentStatus: 'completed' },
    { status: 'fulfilled' },
    { status: 'cancelled' },
    null,
    undefined,
  ])
  assert.deepStrictEqual(counts, { all: 6, waiting: 3, paid: 1, delivered: 1, cancelled: 1 })
  const withoutAll = counts.waiting + counts.paid + counts.delivered + counts.cancelled
  assert.strictEqual(withoutAll, counts.all, 'the unknown status is waiting, not invisible')
})

check('the reference, the headline and the subtitle read as the phone reads them', () => {
  assert.strictEqual(buyerReference('RT-AB12CD', 'abc123'), 'RT-AB12CD')
  assert.strictEqual(buyerReference('', 'abcdef123'), 'RT-ABCDEF')
  assert.strictEqual(buyerReference(null, ''), '')
  assert.strictEqual(buyerHeadline('Keiko', 'RT-AB12CD'), 'Keiko')
  assert.strictEqual(buyerHeadline('  ', 'RT-AB12CD'), 'Order RT-AB12CD')
  assert.strictEqual(buyerSubtitle({ shopName: 'Keiko', reference: 'RT-AB12CD', lineCount: 1 }), 'Keiko - RT-AB12CD')
  assert.strictEqual(buyerSubtitle({ shopName: 'Keiko', reference: 'RT-AB12CD', lineCount: 3 }), 'Keiko - RT-AB12CD - 3 items')
  assert.strictEqual(buyerFacts({ price: 'UGX 35,000', quantity: 1 }), 'UGX 35,000')
  assert.strictEqual(buyerFacts({ price: 'UGX 35,000', quantity: 2, variant: 'Black / M' }), 'UGX 35,000  x2  Black / M')
})

check('the money is the exact pair when it exists, the old string when it does not', () => {
  // A UGX price is never written "20,000.00" — the minor unit *is* the unit.
  assert.strictEqual(buyerPriceText(20000, 'UGX', '20000'), 'UGX 20,000')
  assert.strictEqual(buyerPriceText(2000050, 'USD', '20000'), 'USD 20,000.50')
  assert.strictEqual(buyerPriceText(undefined, undefined, '35000'), 'UGX 35,000')
  assert.strictEqual(buyerPriceText(undefined, undefined, 'UGX 35,000'), 'UGX 35,000')
  assert.strictEqual(buyerPriceText(undefined, undefined, ''), null)
  assert.strictEqual(buyerPriceText(0, 'UGX', ''), null)
  assert.strictEqual(groupThousands(3500), '3,500')
})

check('the row says when it was ordered, in dates rather than arithmetic', () => {
  const now = Date.UTC(2026, 10, 28, 9, 0, 0) // 28 Nov 2026
  assert.strictEqual(shortDateWords(Date.UTC(2026, 10, 12, 8), now), '12 Nov')
  assert.strictEqual(shortDateWords(Date.UTC(2025, 10, 12, 8), now), '12 Nov 2025')
  assert.strictEqual(buyerOrderedOn(Date.UTC(2026, 10, 12, 8), now), 'Ordered 12 Nov')
  assert.strictEqual(buyerOrderedOn(0, now), '')
  assert.strictEqual(timeAgoWords(now - 3 * 60 * 60 * 1000, now), '3 hours ago')
  assert.strictEqual(timeAgoWords(now - 26 * 60 * 60 * 1000, now), 'yesterday')
  assert.strictEqual(timeAgoWords(0, now), '')
})

check('the predicates behind the words agree with the words', () => {
  assert.strictEqual(isDeliveredBuyerOrder({ status: 'delivered' }), true)
  assert.strictEqual(isDeliveredBuyerOrder({ status: 'pending' }), false)
  assert.strictEqual(isCalledOffBuyerOrder({ status: 'out_of_stock' }), true)
  assert.strictEqual(isDispatchedBuyerOrder({ status: 'pending', dispatchedAt: 1 }), true)
})

console.log(`\n${checks} checks passed.`)

  assert.strictEqual(buyerToneOf({ status: 'dispatched' }), 'moving')
  assert.strictEqual(buyerToneOf({ status: 'fulfilled' }), 'done')
  assert.strictEqual(buyerToneOf({ status: 'delivered' }), 'done')
  assert.strictEqual(buyerToneOf({ status: 'cancelled' }), 'dead')
  assert.strictEqual(buyerToneOf({ status: 'out_of_stock' }), 'dead')
  // The tone on the status *is* the tone of the row, never a second opinion.
  assert.strictEqual(buyerStatusOf({ status: 'accepted' }).tone, buyerToneOf({ status: 'accepted' }))
})

  assert.strictEqual(buyerTabFor('needs_details'), 'waiting')
  assert.strictEqual(buyerTabFor(''), 'waiting')
  assert.strictEqual(buyerTabFor(undefined), 'waiting')
  assert.strictEqual(buyerTabFor('a_word_from_next_month'), 'waiting')
  assert.strictEqual(buyerTabFor('paid'), 'paid')
  assert.strictEqual(buyerTabFor('payment_received'), 'paid')
  assert.strictEqual(buyerTabFor('fulfilled'), 'delivered')
  assert.strictEqual(buyerTabFor('delivered'), 'delivered')
  assert.strictEqual(buyerTabFor('cancelled'), 'cancelled')
  assert.strictEqual(buyerTabFor('declined'), 'cancelled')
  assert.strictEqual(buyerTabFor('out_of_stock'), 'cancelled')
  assert.strictEqual(buyerTabFor('Out of Stock'), 'cancelled')
})

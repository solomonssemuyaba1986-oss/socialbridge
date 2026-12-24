/**
 * Dev-only harness for the shop's order shelves (`src/orderTabs.ts`).
 *
 *   npx tsc --ignoreConfig src/orderTabs.ts --outDir _dsbuild --module commonjs --target es2020 --skipLibCheck
 *   Move-Item -Force _dsbuild/orderTabs.js _dsbuild/orderTabs.cjs   # package.json is "type": "module"
 *   node _order_tabs_check.cjs
 *
 * It exists because the same documents were read as two different lists: the phone's Orders screen
 * offered New · Paid · Delivered · Cancelled · Out of stock, and the web's offered All · Pending ·
 * Confirmed · Out of Stock — so an order the phone accepted or sent out had no chip on the web and
 * simply vanished from it, and a cancelled one lived nowhere at all. The rules below are the ones
 * that have to hold on both apps, word for word.
 */
const assert = require('assert')
const path = require('path')

const {
  ORDER_TABS,
  SHOWN_ORDER_TABS,
  ORDER_TAB_EMPTY,
  normaliseOrderStatus,
  tabFor,
  orderTab,
  tabCounts,
  shownTab,
  shownTabCounts,
  orderBadge,
} = require(path.join(__dirname, '_dsbuild', 'orderTabs.cjs'))

let checks = 0
const check = (name, fn) => { fn(); checks++; console.log('  ok  ' + name) }

check('the chips are the phone\'s words in the phone\'s order, with To deliver between New and Paid', () => {
  // `lib/utils/order_tab.dart` — `OrderTab.values`, label for label; the web adds To deliver.
  assert.deepStrictEqual(ORDER_TABS.map(t => t.label), ['New', 'To deliver', 'Paid', 'Delivered', 'Cancelled', 'Out of stock'])
  assert.deepStrictEqual(ORDER_TABS.map(t => t.key), ['new', 'to_deliver', 'paid', 'delivered', 'cancelled', 'out_of_stock'])
  // Every tab has something to say when it is empty, and none of them says "filter".
  for (const tab of ORDER_TABS) assert.ok(ORDER_TAB_EMPTY[tab.key].length > 20, tab.key)
  // The two words that were the whole complaint.
  const labels = ORDER_TABS.map(t => t.label)
  for (const gone of ['All', 'Pending', 'Confirmed', 'Out of Stock']) {
    assert.strictEqual(labels.includes(gone), false, 'still saying ' + gone)
  }
})

check('what the page draws: New, To deliver, Delivered, Cancelled, Out of stock', () => {
  // Paid has no chip on the web (pawaPay is gone), and To deliver is the whole point of this change.
  assert.deepStrictEqual(SHOWN_ORDER_TABS.map(t => t.key), ['new', 'to_deliver', 'delivered', 'cancelled', 'out_of_stock'])
  const keys = SHOWN_ORDER_TABS.map(t => t.key)
  assert.ok(keys.indexOf('to_deliver') === keys.indexOf('new') + 1, 'To deliver is not between New and Delivered')
  assert.strictEqual(keys.includes('paid'), false)
})

check('a status is normalised the way the phone normalises it', () => {
  assert.strictEqual(normaliseOrderStatus('  PAID  '), 'paid')
  assert.strictEqual(normaliseOrderStatus('payment-received'), 'payment_received')
  assert.strictEqual(normaliseOrderStatus('Out of stock'), 'out_of_stock')
  assert.strictEqual(normaliseOrderStatus('__accepted__'), 'accepted')
  assert.strictEqual(normaliseOrderStatus(null), '')
  assert.strictEqual(normaliseOrderStatus(undefined), '')
  assert.strictEqual(normaliseOrderStatus(''), '')
})

check('every word the two clients write lands on one shelf — and never falls off', () => {
  assert.strictEqual(tabFor('pending'), 'new')
  // The shop said yes: To deliver — off New the moment Accept is tapped, and never back.
  assert.strictEqual(tabFor('accepted'), 'to_deliver')
  assert.strictEqual(tabFor('awaiting_payment'), 'to_deliver')
  assert.strictEqual(tabFor('confirmed'), 'to_deliver')
  assert.strictEqual(tabFor('dispatched'), 'to_deliver')
  assert.strictEqual(tabFor('needs_details'), 'new')
  assert.strictEqual(tabFor(''), 'new')
  assert.strictEqual(tabFor(undefined), 'new')
  assert.strictEqual(tabFor('a_word_from_next_month'), 'new')
  assert.strictEqual(tabFor('paid'), 'paid')
  assert.strictEqual(tabFor('payed'), 'paid')
  assert.strictEqual(tabFor('payment_confirmed'), 'paid')
  assert.strictEqual(tabFor('fulfilled'), 'delivered')
  assert.strictEqual(tabFor('delivered'), 'delivered')
  assert.strictEqual(tabFor('completed'), 'delivered')
  assert.strictEqual(tabFor('cancelled'), 'cancelled')
  assert.strictEqual(tabFor('declined'), 'cancelled')
  assert.strictEqual(tabFor('rejected'), 'cancelled')
  assert.strictEqual(tabFor('refunded'), 'cancelled')
  assert.strictEqual(tabFor('out_of_stock'), 'out_of_stock')
  assert.strictEqual(tabFor('Out of Stock'), 'out_of_stock')
})

check('an accepted order whose money arrived is Paid — cash on delivery is To deliver', () => {
  // The refinement `SellerOrder.tab` adds: the money moved, so it is not outstanding work.
  assert.strictEqual(orderTab({ status: 'accepted', paymentStatus: 'completed' }), 'paid')
  assert.strictEqual(orderTab({ status: 'accepted', paymentStatus: 'paid' }), 'paid')
  // A phone order is cash at the door: accepted, unpaid, and the parcel still to be handed over.
  assert.strictEqual(orderTab({ status: 'accepted', paymentStatus: 'pay_on_delivery', paymentMethod: 'cash' }), 'to_deliver')
  // The bug this shelf exists for: Accept used to leave the order on New.
  assert.notStrictEqual(orderTab({ status: 'accepted', paymentStatus: 'pay_on_delivery' }), 'new')
  // A finished order stays finished whatever the rail says afterwards.
  assert.strictEqual(orderTab({ status: 'fulfilled', paymentStatus: 'completed' }), 'delivered')
  assert.strictEqual(orderTab({ status: 'cancelled' }), 'cancelled')
  assert.strictEqual(orderTab(null), 'new')
})

check('the counts add up to the list, exactly once each', () => {
  const orders = [
    { status: 'pending' },
    { status: 'accepted' },
    { status: 'accepted', paymentStatus: 'completed' },
    { status: 'paid' },
    { status: 'fulfilled' },
    { status: 'cancelled' },
    { status: 'out_of_stock' },
    { status: 'dispatched' },
    {},
  ]
  const counts = tabCounts(orders)
  assert.deepStrictEqual(counts, { new: 2, to_deliver: 2, paid: 2, delivered: 1, cancelled: 1, out_of_stock: 1 })
  assert.strictEqual(Object.values(counts).reduce((a, b) => a + b, 0), orders.length)
  // The chips' own numbers are the same walk, so a badge can never disagree with its list.
  for (const tab of ORDER_TABS) {
    assert.strictEqual(counts[tab.key], orders.filter(o => orderTab(o) === tab.key).length, tab.key)
  }
  assert.deepStrictEqual(tabCounts([]), { new: 0, to_deliver: 0, paid: 0, delivered: 0, cancelled: 0, out_of_stock: 0 })
  assert.deepStrictEqual(tabCounts(null), { new: 0, to_deliver: 0, paid: 0, delivered: 0, cancelled: 0, out_of_stock: 0 })
})

check('the page files a Paid order on To deliver — nothing can sit on a chip it does not draw', () => {
  // Paid has no chip on the web (pawaPay is gone), so an order filed there waits where the work
  // still is: money in, parcel not yet handed over.
  assert.strictEqual(shownTab({ status: 'accepted', paymentStatus: 'completed' }), 'to_deliver')
  assert.strictEqual(shownTab({ status: 'paid' }), 'to_deliver')
  // Every word the page does draw is its own shelf, untouched.
  const sample = {
    new: { status: 'pending' },
    to_deliver: { status: 'accepted' },
    delivered: { status: 'fulfilled' },
    cancelled: { status: 'cancelled' },
    out_of_stock: { status: 'out_of_stock' },
  }
  for (const tab of SHOWN_ORDER_TABS) assert.strictEqual(shownTab(sample[tab.key]), tab.key, tab.key)
  // …and no order can ever be filed on a shelf the page does not draw.
  const shownKeys = SHOWN_ORDER_TABS.map(t => t.key)
  const orders = [
    { status: 'pending' },
    { status: 'accepted' },
    { status: 'accepted', paymentStatus: 'completed' },
    { status: 'paid' },
    { status: 'fulfilled' },
    { status: 'cancelled' },
    { status: 'out_of_stock' },
    { status: 'dispatched' },
    {},
  ]
  for (const order of orders) assert.ok(shownKeys.includes(shownTab(order)), JSON.stringify(order))
  // The badge's number is the list underneath it: one walk, the same orders, nothing lost.
  const counts = shownTabCounts(orders)
  assert.deepStrictEqual(counts, { new: 2, to_deliver: 4, paid: 0, delivered: 1, cancelled: 1, out_of_stock: 1 })
  assert.strictEqual(Object.values(counts).reduce((a, b) => a + b, 0), orders.length)
  for (const tab of SHOWN_ORDER_TABS) {
    assert.strictEqual(counts[tab.key], orders.filter(o => shownTab(o) === tab.key).length, tab.key)
  }
  assert.deepStrictEqual(shownTabCounts([]), { new: 0, to_deliver: 0, paid: 0, delivered: 0, cancelled: 0, out_of_stock: 0 })
  assert.deepStrictEqual(shownTabCounts(null), { new: 0, to_deliver: 0, paid: 0, delivered: 0, cancelled: 0, out_of_stock: 0 })
})

check('the chip on the card is the phone\'s badge, and a paid order is never "Pending"', () => {
  assert.strictEqual(orderBadge({ status: 'pending' }), 'NEW')
  assert.strictEqual(orderBadge({}), 'NEW')
  assert.strictEqual(orderBadge({ status: 'accepted' }), 'ACCEPTED')
  // An accepted order is on To deliver and says so — never "NEW" again.
  assert.strictEqual(orderBadge({ status: 'awaiting_payment' }), 'ACCEPTED')
  assert.strictEqual(orderBadge({ status: 'confirmed' }), 'ACCEPTED')
  assert.notStrictEqual(orderBadge({ status: 'accepted' }), 'NEW')
  assert.strictEqual(orderBadge({ status: 'paid' }), 'PAID')
  assert.strictEqual(orderBadge({ status: 'accepted', paymentStatus: 'completed' }), 'PAID')
  // Sent out, money not in: the most recent true thing is that it has left.
  assert.strictEqual(orderBadge({ status: 'dispatched' }), 'ON THE WAY')
  assert.strictEqual(orderBadge({ status: 'accepted', dispatchedAt: 1 }), 'ON THE WAY')
  // …but once it is paid, the money is the newer fact worth saying.
  assert.strictEqual(orderBadge({ status: 'dispatched', paymentStatus: 'completed' }), 'PAID')
  assert.strictEqual(orderBadge({ status: 'fulfilled' }), 'DELIVERED')
  assert.strictEqual(orderBadge({ status: 'delivered', paymentStatus: 'completed' }), 'DELIVERED')
  assert.strictEqual(orderBadge({ status: 'cancelled' }), 'CANCELLED')
  assert.strictEqual(orderBadge({ status: 'declined' }), 'CANCELLED')
  assert.strictEqual(orderBadge({ status: 'out_of_stock' }), 'OUT OF STOCK')
  // No underscore and no lower-case word ever reaches a person.
  for (const status of ['pending', 'accepted', 'paid', 'dispatched', 'fulfilled', 'cancelled', 'out_of_stock']) {
    const said = orderBadge({ status })
    assert.strictEqual(said, said.toUpperCase(), status + ' leaked lower case')
    assert.strictEqual(said.includes('_'), false, status + ' leaked its id')
  }
})

console.log('\n' + checks + ' order-tab checks passed')

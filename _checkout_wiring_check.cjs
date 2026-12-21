/**
 * Dev-only harness for the checkout's wiring. It reads source, because the mistake this guards
 * against is one no type checker catches — passing the human `RT-XXXXXX` where pawaPay needs the
 * Firestore document id, creating an order the seller can see before it is paid, or rendering a
 * bag total with no way to pay it.
 *
 *   node _checkout_wiring_check.cjs
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8')
let checks = 0
const check = (name, fn) => { fn(); checks++; console.log('  ok  ' + name) }

const SURFACES = [
  'src/BrowsePage.tsx',
  'src/ProductActions.tsx',
  'src/StorePage.tsx',
  'src/ConversationPanel.tsx',
  'src/BagCheckoutSheet.tsx',
]

check('every purchase surface creates a hidden draft before it can pay', () => {
  for (const file of SURFACES) {
    const src = read(file)
    assert.ok(src.includes('createCheckoutOrder('), `${file} must create a checkout draft`)
    assert.ok(!src.includes('createOrderConversation('), `${file} must not tell the seller before payment`)
    assert.ok(!src.includes('incrementProductOrderCount('), `${file} must leave the counter to the server`)
  }
  const creator = read('src/createBuyerOrder.ts')
  assert.ok(creator.includes("checkoutState: 'paying'"), 'the draft state is missing')
  assert.ok(creator.includes('read: true'), 'the draft must be hidden from the seller badge')
})

check('the chat sends with the order document id, not the receipt reference', () => {
  const src = read('src/ConversationPanel.tsx')
  assert.ok(src.includes('setOrderDocIdForPay(orderDocRef.id)'), 'the document id is never captured')
  assert.ok(src.includes('await publishCashOrder(sellerId, docId)'), 'the in-chat send never publishes the draft')
  assert.ok(!/publishCashOrder\(sellerId,\s*orderRef/.test(src), 'the human RT- reference must not be sent as a document id')
  assert.ok(!src.includes('PawapayCheckout'), 'the chat still mounts an online rail it cannot use')
  assert.ok(src.includes('⚡ Send order'), 'the buyer has no in-chat send button')
  assert.ok(src.includes('<OrderSentCard'), 'the chat never shows the order was sent')
})

check('the bag total has a pay button and the same document-id rule', () => {
  const bag = read('src/BagPage.tsx')
  assert.ok(bag.includes('BagCheckoutSheet'), 'the bag has no grouped checkout sheet')
  assert.ok(bag.includes('onPaidLines={handlePaidLines}'), 'paid lines never leave the bag')
  assert.ok(bag.includes('bagCheckoutLabel(checkoutSummary)'), 'the total has no honest pay label')
  assert.ok(bag.includes('groupBagForCheckout('), 'the bag total is not grouped by shop')

  const sheet = read('src/BagCheckoutSheet.tsx')
  assert.ok(sheet.includes('publishCashOrder(next.sellerId, next.orderDocId)'), 'the bag never publishes the draft')
  assert.ok(sheet.includes('combineOrderLines('), 'the bag send does not show the combined shop order')
  assert.ok(!sheet.includes('PawapayCheckout'), 'the bag still mounts an online rail it cannot use')
  assert.ok(sheet.includes('<OrderContactAsk'), 'the bag never offers the optional number after sending')
})

check('an out-of-stock listing offers a real request, and the bubble can complete the purchase', () => {
  assert.ok(read('src/ProductCard.tsx').includes('🔔 Notify me if back'))
  assert.ok(read('src/BrowsePage.tsx').includes('🔔 Notify me if back'))
  assert.ok(read('src/StorePage.tsx').includes('🔔 Notify me if back'))
  assert.ok(read('src/ProductSheet.tsx').includes('🔔 Notify me when it is back'))
  assert.ok(read('src/ConversationPanel.tsx').includes('⚡ Buy now'))
  assert.ok(read('src/BrowsePage.tsx').includes('Please notify me when'))
  assert.ok(read('src/StorePage.tsx').includes('Please notify me when'))
})

check('the server keeps its own publish path for online money', () => {
  const fn = read('functions/index.js')
  assert.ok(fn.includes('publishDraftOrder'), 'the server publish path is missing')
  assert.ok(fn.includes("checkoutState: 'published'"), 'publishing never changes the state')
  assert.ok(fn.includes('publishedAt'), 'publishing has no idempotency stamp')
  assert.ok(fn.includes('exports.publishCashOrder'), 'there is no pay-on-delivery publish path')
  assert.ok(fn.includes('cleanupAbandonedCheckouts'), 'abandoned drafts are never cleaned up')
  assert.ok(fn.includes('.paymentMethods'), 'the rail check does not read the seller’s real payment settings')
  assert.ok(!fn.includes('paymentPrefs'), 'the unused paymentPrefs field is still being read')
  const rules = read('firestore.rules')
  assert.ok(rules.includes("request.resource.data.checkoutState == 'paying'"), 'a browser can create a visible order')
  assert.ok(rules.includes("resource.data.checkoutState != 'paying'"), 'a seller can touch an unpaid draft')
})

check('the rules publish a pay-on-delivery draft, once, with no Cloud Function', () => {
  const rules = read('firestore.rules')
  // The buyer's publish: only a paying draft, only once, and every value pinned in the rules.
  assert.ok(rules.includes("resource.data.checkoutState == 'paying'"), 'a browser cannot publish a draft')
  assert.ok(rules.includes("request.resource.data.checkoutState == 'published'"), 'publishing never changes the state')
  assert.ok(rules.includes("!('publishedAt' in resource.data)"), 'a published order could be published again')
  assert.ok(rules.includes("request.resource.data.publishedBy == 'buyer'"), 'the publisher is not pinned')
  assert.ok(rules.includes("request.resource.data.paymentMethod == 'cash'"), 'pay on delivery is not pinned')
  assert.ok(rules.includes("request.resource.data.paymentStatus == 'pay_on_delivery'"), 'pay on delivery is not pinned')
  assert.ok(rules.includes("['initiated', 'completed']"), 'a draft with money in flight could be sent as cash')
  const sender = read('src/orderCheckout.ts')
  assert.ok(sender.includes("checkoutState: 'published'"), 'the browser publish does not change the state')
  assert.ok(sender.includes("publishedBy: 'buyer'"), 'the browser publish does not name the buyer as publisher')
  assert.ok(!sender.includes("from 'firebase/functions'"), 'pay on delivery still needs a Cloud Function')
  assert.ok(sender.includes('createOrderConversation('), 'the order bubble is never posted')
  assert.ok(sender.includes('incrementProductOrderCount('), 'the product order count is never bumped')
  // Nothing on the four web surfaces mounts the payment rail any more.
  for (const file of ['src/BrowsePage.tsx', 'src/StorePage.tsx', 'src/ConversationPanel.tsx', 'src/ProductActions.tsx']) {
    assert.ok(!read(file).includes('PawapayCheckout'), `${file} still mounts the online rail`)
    assert.ok(read(file).includes('<OrderSentCard'), `${file} never shows the order was sent`)
  }
})

console.log(`\n  ${checks} checkout-wiring checks passed\n`)

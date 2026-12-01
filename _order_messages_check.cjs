/**
 * Dev-only harness for the sentence an accept posts into the buyer's thread
 * (`src/orderMessages.ts`).
 *
 *   npx tsc --ignoreConfig src/orderMessages.ts --outDir _dsbuild --module commonjs --target es2020 --skipLibCheck
 *   Move-Item -Force _dsbuild/orderMessages.js _dsbuild/orderMessages.cjs   # package.json is "type": "module"
 *   node _order_messages_check.cjs
 *
 * This exists because of one silence, seen from the buyer's side: accepting an order on the web
 * changed the document and said nothing, so the person watching that order in the very thread it
 * lives in never heard. The rules below are the ones that were wrong: that an accept speaks, that a
 * cash order is not asked to "send the payment" it can only hand over at the door, and that an
 * order without a readable reference is never called "Order undefined".
 */
const assert = require('assert')
const path = require('path')

const { acceptedMessageFor } = require(
  path.join(__dirname, '_dsbuild', 'orderMessages.cjs')
)

let checks = 0
const check = (name, fn) => { fn(); checks++; console.log('  ok  ' + name) }

check('an accepted cash order says where the money is handed over', () => {
  const said = acceptedMessageFor({ orderId: 'RT-AB12CD', cash: true })
  assert.ok(said.startsWith('Order RT-AB12CD accepted'), said)
  assert.ok(said.toLowerCase().includes('pay at the door'), said)
  // The reference a person reads aloud is in the sentence.
  assert.ok(said.includes('RT-AB12CD'), said)
  // And it is one complete sentence, not a fragment.
  assert.ok(said.endsWith('.'), said)
  // The lie this replaced: asking a COD buyer to send money they can only
  // hand over in person.
  assert.strictEqual(said.includes('send the payment'), false, said)
})

check('a prepaid order is asked for the payment, because that is what it is', () => {
  const said = acceptedMessageFor({ orderId: 'RT-AB12CD' })
  assert.ok(said.startsWith('Order RT-AB12CD accepted'), said)
  assert.ok(said.includes('send the payment'), said)
  assert.strictEqual(said.includes('pay at the door'), false, said)
  // Explicit false is the same answer as absent: no flag, no cash.
  assert.strictEqual(said, acceptedMessageFor({ orderId: 'RT-AB12CD', cash: false }))
})

check('an order with no reference still says something true', () => {
  for (const orderId of ['', '   ', undefined, null, 0]) {
    const said = acceptedMessageFor({ orderId, cash: true })
    assert.ok(said.startsWith('Your order is accepted'), said)
    // Never the word a template leaks when a field is missing.
    assert.strictEqual(/undefined|null|NaN/.test(said), false, said)
  }
  // The same, on the prepaid branch.
  const prepaid = acceptedMessageFor({})
  assert.ok(prepaid.startsWith('Your order is accepted'), prepaid)
  assert.strictEqual(/undefined|null|NaN/.test(prepaid), false, prepaid)
})

check('the two branches differ in one fact only: the money', () => {
  const cash = acceptedMessageFor({ orderId: 'RT-1', cash: true })
  const prepaid = acceptedMessageFor({ orderId: 'RT-1' })
  assert.notStrictEqual(cash, prepaid)
  // Both start with the same accept, so the buyer reads "accepted" either way.
  const head = 'Order RT-1 accepted. It is in hand — '
  assert.ok(cash.startsWith(head), cash)
  assert.ok(prepaid.startsWith(head), prepaid)
})

console.log('\n' + checks + ' order-message checks passed')

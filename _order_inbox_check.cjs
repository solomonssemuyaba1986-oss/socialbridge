/**
 * Dev-only harness for the Inbox's order lines (`src/orderInbox.ts`) and the photos an order
 * carries (`src/orderPhotos.ts`).
 *
 *   npx tsc --ignoreConfig src/orderInbox.ts src/orderPhotos.ts --outDir _dsbuild --module commonjs --target es2020 --skipLibCheck --rewriteRelativeImportExtensions
 *   Get-ChildItem _dsbuild/orderInbox.js,_dsbuild/orderPhotos.js | Rename-Item -NewName { $_.Name -replace '\.js$','.cjs' }
 *   node _order_inbox_check.cjs
 *
 * It pins the sentences a seller and a buyer read about an order, the words the seller's own
 * actions replace them with, and the photos the Orders page draws from one order.
 */
const assert = require('assert')
const path = require('path')

const { sellerOrderLine, buyerOrderLine, isSellerOrderUnread } = require(path.join(__dirname, '_dsbuild', 'orderInbox.cjs'))
const { orderPhotoUrls, mergePhotos } = require(path.join(__dirname, '_dsbuild', 'orderPhotos.cjs'))

let checks = 0
const check = (name, fn) => { fn(); checks++; console.log('  ok  ' + name) }

check('a new order is the buyer\'s news, in the buyer\'s name', () => {
  assert.strictEqual(sellerOrderLine({ buyerName: 'Aisha Nabukeera', status: 'pending' }), 'Aisha N. placed an order.')
  assert.strictEqual(sellerOrderLine({ buyerName: 'Aisha Nabukeera' }), 'Aisha N. placed an order.')
  assert.strictEqual(sellerOrderLine({ buyerName: 'Aisha', status: 'paid' }), 'Aisha placed an order.')
  // A nameless order never reads "undefined placed an order." — the same fallback every screen uses.
  assert.strictEqual(sellerOrderLine({ status: 'pending' }), 'Verified buyer placed an order.')
  assert.strictEqual(sellerOrderLine(null), 'Verified buyer placed an order.')
})

check('the shop\'s own answer replaces the line — accept, decline, out of stock', () => {
  assert.strictEqual(sellerOrderLine({ buyerName: 'Aisha', status: 'accepted' }), 'You accepted this order.')
  assert.strictEqual(sellerOrderLine({ buyerName: 'Aisha', status: 'confirmed' }), 'You accepted this order.')
  assert.strictEqual(sellerOrderLine({ buyerName: 'Aisha', status: 'cancelled' }), 'You declined this order.')
  assert.strictEqual(sellerOrderLine({ buyerName: 'Aisha', status: 'declined' }), 'You declined this order.')
  assert.strictEqual(sellerOrderLine({ buyerName: 'Aisha', status: 'out_of_stock' }), 'You marked this out of stock.')
  assert.strictEqual(sellerOrderLine({ buyerName: 'Aisha', status: 'fulfilled' }), 'You marked this delivered.')
  assert.strictEqual(sellerOrderLine({ buyerName: 'Aisha', status: 'dispatched' }), 'You dispatched this order.')
  // The buyer calling it off is never the shop's decline.
  assert.strictEqual(sellerOrderLine({ buyerName: 'Aisha', status: 'cancelled_by_buyer' }), 'The buyer cancelled this order.')
  assert.strictEqual(sellerOrderLine({ buyerName: 'Aisha', status: 'cancelled', cancelledBy: 'buyer' }), 'The buyer cancelled this order.')
  // A status nobody has written yet is still an order that arrived.
  assert.strictEqual(sellerOrderLine({ buyerName: 'Aisha', status: 'something_new' }), 'Aisha placed an order.')
})

check('the buyer reads their own move, plus the one fact they came to check', () => {
  assert.strictEqual(buyerOrderLine({ status: 'pending' }), 'You placed an order.')
  assert.strictEqual(buyerOrderLine({}), 'You placed an order.')
  assert.strictEqual(buyerOrderLine({ status: 'accepted' }), 'You placed an order. The shop accepted it.')
  assert.strictEqual(buyerOrderLine({ status: 'out_of_stock' }), 'You placed an order. It was out of stock.')
  assert.strictEqual(buyerOrderLine({ status: 'cancelled' }), 'You placed an order. The shop declined it.')
  assert.strictEqual(buyerOrderLine({ status: 'fulfilled' }), 'You placed an order. It was delivered.')
  assert.strictEqual(buyerOrderLine({ status: 'dispatched' }), 'You placed an order. It is on the way.')
  assert.strictEqual(buyerOrderLine({ status: 'cancelled_by_buyer' }), 'You placed an order. You cancelled it.')
})

check('unread is the seller\'s own flag — the one the Orders badge counts', () => {
  assert.strictEqual(isSellerOrderUnread({ read: false }), true)
  assert.strictEqual(isSellerOrderUnread({}), true)
  assert.strictEqual(isSellerOrderUnread({ read: true }), false)
  assert.strictEqual(isSellerOrderUnread(null), true)
})

check('the photos one order carries — the order\'s own first, each line\'s after', () => {
  assert.deepStrictEqual(orderPhotoUrls(null), [])
  assert.deepStrictEqual(orderPhotoUrls({}), [])
  assert.deepStrictEqual(orderPhotoUrls({ productImage: 'one.jpg', productName: 'Shirt', quantity: 2 }), ['one.jpg'])
  // A bag order: the order thumbnail, then each line's own photo, repeats dropped.
  const bag = {
    productImage: 'first.jpg',
    productName: 'Shirt + 1 more',
    quantity: 1,
    items: [
      { productName: 'Shirt', quantity: 1, productPrice: '1000', productImage: 'first.jpg' },
      { productName: 'Shoes', quantity: 2, productPrice: '2000', productImage: 'second.jpg' },
    ],
  }
  assert.deepStrictEqual(orderPhotoUrls(bag), ['first.jpg', 'second.jpg'])
  // Blank and ragged whitespace are never a tile (the lines' own reader stringifies whatever was
  // stored, so a whitespace photo is the junk that actually reaches this).
  assert.deepStrictEqual(orderPhotoUrls({ productImage: '  ', productName: 'Shirt', quantity: 1, items: [{ productName: 'Shirt', quantity: 1, productPrice: '1', productImage: '   ' }] }), [])
})

check('the product\'s other photos join the order\'s own, without repeating them', () => {
  assert.deepStrictEqual(mergePhotos(['a.jpg'], ['a.jpg', 'b.jpg', 'c.jpg']), ['a.jpg', 'b.jpg', 'c.jpg'])
  assert.deepStrictEqual(mergePhotos(['a.jpg'], 'b.jpg'), ['a.jpg', 'b.jpg'])
  assert.deepStrictEqual(mergePhotos(['a.jpg'], null), ['a.jpg'])
  assert.deepStrictEqual(mergePhotos([], ['x.jpg', ' ', 7]), ['x.jpg'])
})

console.log('\n' + checks + ' order-inbox checks passed')

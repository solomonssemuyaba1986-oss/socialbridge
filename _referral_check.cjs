/**
 * Dev-only harness for the words a seller's link carries (`src/referral.ts`).
 *
 *   node _referral_check.cjs
 *
 * The compile and the rename are done here, the way `_marketing_check.cjs` does them, so the whole
 * check is one command:
 *
 *   npx tsc --ignoreConfig src/referral.ts --outDir _dsbuild --module commonjs --target es2020 --skipLibCheck
 *
 * What it proves, and why each one is worth a check rather than a look:
 *
 *   1. the four words are read exactly as the phone writes them
 *      (`rachett/lib/services/marketing_links.dart`), because the two apps must agree about what
 *      `utm_content` means or the seller's "Doors that brought orders" count counts two things;
 *   2. the first door wins for the life of the tab. A buyer who lands on `/store/keiko?utm_source=
 *      tiktok` and then opens a second shop must not have their order filed under the second shop's
 *      link -- that is the classic last-click mistake, and it over-credits whatever page the buyer
 *      happened to check out from;
 *   3. a visit with no words stores nothing, so a typed address is never credited to last week's
 *      post;
 *   4. blank words become absent fields, not empty strings: the phone's counter reads `utmSource`
 *      and must not have to exclude `""`;
 *   5. `createBuyerOrder` is the one place the words are stamped, and `firestore.rules` still lets
 *      them through -- the create rule does not whitelist keys, and if that ever changes to a
 *      `hasOnly([...])` this check fails here instead of at a buyer's checkout.
 *
 * It reads files and runs the compiled module against a fake `window`. It does not run the app.
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')
const { execSync } = require('child_process')

execSync(
  'npx tsc --ignoreConfig src/referral.ts --outDir _dsbuild --module commonjs --target es2020 --skipLibCheck',
  { stdio: 'inherit' },
)
fs.copyFileSync(path.join(__dirname, '_dsbuild', 'referral.js'), path.join(__dirname, '_dsbuild', 'referral.cjs'))

let checks = 0
const check = (name, fn) => { fn(); checks++; console.log('  ok  ' + name) }

/** A file's text with line endings normalised, so a check about a line holds on Windows too. */
const read = rel => fs.readFileSync(path.join(__dirname, rel), 'utf8').replace(/\r\n/g, '\n')

/** A `window` with a sessionStorage that behaves like the real one, and an address bar we control. */
function fakeWindow(search = '') {
  const store = new Map()
  return {
    location: { search },
    sessionStorage: {
      getItem: key => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => { store.set(key, String(value)) },
      removeItem: key => { store.delete(key) },
    },
  }
}

global.window = fakeWindow('')
const referral = require(path.join(__dirname, '_dsbuild', 'referral.cjs'))

check('the four words, read exactly as the phone writes them', () => {
  const words = referral.wordsFrom(
    '?productId=prod-kikoi&utm_source=Instagram&utm_medium=social&utm_campaign=Keiko-Coffee&utm_content=prod-kikoi',
  )
  assert.deepStrictEqual(words, {
    source: 'instagram',
    medium: 'social',
    campaign: 'keiko-coffee',
    content: 'prod-kikoi',
  })
})

check('`?source=` counts as `utm_source`, the same as detectSource', () => {
  assert.strictEqual(referral.wordsFrom('?source=tiktok').source, 'tiktok')
})

check('nothing on the link is nothing in the words', () => {
  assert.strictEqual(referral.isBlank(referral.wordsFrom('?productId=abc')), true)
})

check('a hostile word is capped, not carried whole into a document', () => {
  const long = 'x'.repeat(400)
  assert.strictEqual(referral.wordsFrom(`?utm_source=${long}`).source.length, 80)
})

check('the words a visit arrived with are the words this tab keeps', () => {
  global.window = fakeWindow('?utm_source=tiktok&utm_campaign=keiko-coffee')
  assert.strictEqual(referral.rememberReferral().source, 'tiktok')

  // The buyer clicks through to another shop, or to a page with no query at all.
  global.window.location.search = ''
  assert.strictEqual(referral.currentReferral().source, 'tiktok')
  assert.strictEqual(referral.currentReferral().campaign, 'keiko-coffee')
})

check('a second tagged landing does not overwrite the first', () => {
  global.window = fakeWindow('?utm_source=instagram')
  referral.rememberReferral()
  global.window.location.search = '?utm_source=facebook'
  assert.strictEqual(referral.rememberReferral().source, 'instagram')
})

check('a visit with no words stores nothing, and is credited to nothing', () => {
  global.window = fakeWindow('?productId=abc')
  const blank = { source: '', medium: '', campaign: '', content: '' }
  assert.deepStrictEqual(referral.rememberReferral(), blank)
  assert.deepStrictEqual(referral.currentReferral(), blank)
})

check('the order carries the words the model reads, and no empties', () => {
  global.window = fakeWindow('?utm_source=whatsapp&utm_medium=messaging&utm_content=prod-kikoi')
  const fields = referral.referralFields()
  assert.deepStrictEqual(fields, {
    utmSource: 'whatsapp',
    utmMedium: 'messaging',
    utmContent: 'prod-kikoi',
  })
  assert.strictEqual('utmCampaign' in fields, false)
})

check('the door is stamped at the one write point, not at five call sites', () => {
  const src = read('src/createBuyerOrder.ts')
  const writes = src.match(/setDoc\(orderRef, \{[^}]*\}\)/g) || []
  assert.strictEqual(writes.length, 1)
  assert.ok(writes[0].includes('...referralFields()'), 'the order write does not carry the referral')
})

check('the visit is remembered before the first render', () => {
  const main = read('src/main.tsx')
  const remembered = main.indexOf('rememberReferral()')
  const rendered = main.indexOf('createRoot(')
  assert.ok(remembered > 0, 'main.tsx never calls rememberReferral')
  assert.ok(rendered > remembered, 'rememberReferral runs after the first render')
})

check('firestore.rules still lets the words onto an order', () => {
  const rules = read('firestore.rules')
  const start = rules.indexOf('match /orders/{orderId} {')
  assert.ok(start > 0, 'the orders block moved')
  const block = rules.slice(start, rules.indexOf('match /', start + 10))
  const create = block.slice(block.indexOf('allow create'), block.indexOf('allow update'))
  assert.ok(!create.includes('hasOnly('), 'the create rule now whitelists keys; utm fields must be added')
  assert.ok(create.includes("request.resource.data.status == 'pending'"))
})

console.log(`\n${checks} checks passed`)

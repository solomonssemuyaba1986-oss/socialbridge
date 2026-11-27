/**
 * Dev-only harness for the web's one sign-in door: `src/AccountSheet.tsx`, the browser half of the
 * phone app's remembered account (`src/rememberedAccount.ts`), and the "is this number already
 * ours?" pre-flight in `src/otpClient.ts`.
 *
 *   npx tsc --ignoreConfig src/rememberedAccount.ts --outDir _dsbuild --module commonjs --target es2020 --skipLibCheck
 *   Move-Item -Force _dsbuild/rememberedAccount.js _dsbuild/rememberedAccount.cjs
 *   node _account_door_check.cjs
 *
 * The important claims, in the order a person meets them:
 *  - the account this browser last used is kept under the *same* keys the phone app writes, so the
 *    two clients never disagree about who was here last;
 *  - it is a hint and nothing more — no token, and a sign-out does not lose the greeting;
 *  - `maskPhone` says `+256 •••• 67`, exactly what `account_strength.dart` says;
 *  - a lookup that fails is "could not check", never "you are not on rachett", and it never stops
 *    the text message;
 *  - the sheet has all four steps, tells the caller once, and the top bar shows it to guests only,
 *    with Feedback in the slot News used to hold.
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = __dirname
const src = file => fs.readFileSync(path.join(ROOT, 'src', file), 'utf8')
const BUILD = path.join(ROOT, '_dsbuild', 'rememberedAccount.cjs')

if (!fs.existsSync(BUILD)) {
  console.error('\n  _dsbuild/rememberedAccount.cjs is missing. Build it first:\n')
  console.error('    npx tsc --ignoreConfig src/rememberedAccount.ts --outDir _dsbuild --module commonjs --target es2020 --skipLibCheck')
  console.error('    Move-Item -Force _dsbuild/rememberedAccount.js _dsbuild/rememberedAccount.cjs\n')
  process.exit(1)
}

let checks = 0
let skipped = 0
const check = (name, fn) => { fn(); checks++; console.log('  ok  ' + name) }
const skip = (name, why) => { skipped++; console.log('  ..  ' + name + ' — SKIPPED: ' + why) }

/** A device with memory: `window.localStorage` and the bare `localStorage` the helpers may use. */
function device() {
  const map = new Map()
  const store = {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(String(key), String(value)) },
    removeItem: key => { map.delete(key) },
    clear: () => map.clear(),
    key: i => [...map.keys()][i] ?? null,
    get length() { return map.size },
    get raw() { return map },
  }
  globalThis.localStorage = store
  globalThis.window = { localStorage: store }
  return store
}

/** One signed-in person, in the shape `rememberAccount` reads off a Firebase `User`. */
const googleUser = {
  email: 'aisha@example.com',
  phoneNumber: null,
  displayName: 'Aisha N.',
  uid: 'uid-aisha',
  photoURL: '',
  providerData: [{ providerId: 'google.com' }],
}

const DAY = 24 * 60 * 60 * 1000

;(() => {
  const account = require(BUILD)

  check('the keys are the phone app’s keys, not new ones', () => {
    const text = src('rememberedAccount.ts')
    const keys = ['rachett_login_email', 'rachett_login_phone', 'rachett_login_name', 'rachett_login_uid', 'rachett_login_at']
    for (const key of keys) assert.ok(text.includes(`'${key}'`), `${key} must be written by the browser too`)
    // Five keys and no sixth: which door an account uses is read off the record, as the phone app
    // reads it, instead of being stored beside it and drifting.
    assert.ok(!text.includes('rachett_login_method'), 'the browser invents no extra key')
    // The phone app is a separate repo. `RACHETT_REPO` says where it is; the two folders that are
    // usually next to this one are tried first, and a missing repo is a skip, never a pass.
    const dart = ['lib', 'services', 'remembered_account.dart']
    const repo = [
      process.env.RACHETT_REPO,
      path.join(ROOT, '..', 'rachett'),
      path.join(ROOT, '..', 'projects', 'rachett'),
    ].filter(Boolean).find(dir => fs.existsSync(path.join(dir, ...dart)))
    if (!repo) return skip('the Dart service writes the same five keys', 'set RACHETT_REPO to the phone app')
    const phone = fs.readFileSync(path.join(repo, ...dart), 'utf8')
    for (const key of keys) {
      assert.ok(phone.includes(key), `the phone app does not write ${key} — the two halves have drifted`)
    }
  })

  check('a number is readable, not published: +256 •••• 67', () => {
    assert.strictEqual(account.maskPhone('+256771234567'), '+256 •••• 67')
    assert.strictEqual(account.maskPhone('+254 712 345 678'), '+254 •••• 78')
    assert.strictEqual(account.maskPhone('0771234567'), '+077 •••• 67', 'a local number keeps its trunk zero instead of inventing a dial code')
    assert.strictEqual(account.maskPhone('12345'), '12345', 'too short to be a number is left alone')
    assert.strictEqual(account.maskPhone(''), 'your number')
    assert.ok(!account.maskPhone('+256771234567').includes('771'), 'the middle of the number never comes back')
  })

  check('the last account survives a sign-out and is never a credential', () => {
    const store = device()
    const saved = account.rememberAccount(googleUser)
    assert.strictEqual(saved.email, 'aisha@example.com')
    assert.strictEqual(account.accountDoor(saved), 'google', 'an address resumes through Google')

    const read = account.readRememberedAccount()
    assert.strictEqual(read.uid, 'uid-aisha')
    assert.strictEqual(read.name, 'Aisha N.')
    assert.ok(read.lastUsed > 0)

    // No token, no id — just the lines a greeting needs.
    assert.deepStrictEqual(
      [...store.raw.keys()].sort(),
      ['rachett_last_user', 'rachett_login_at', 'rachett_login_email', 'rachett_login_name', 'rachett_login_phone', 'rachett_login_uid'],
      'the browser keeps a hint, not a session, and writes no key the phone app does not',
    )

    assert.strictEqual(account.accountLabel(read), 'Aisha N.')
    assert.strictEqual(account.accountDetail(read), 'aisha@example.com')

    account.forgetRememberedAccount()
    assert.strictEqual(account.readRememberedAccount(), null, '"that is not me" has to actually forget')
    assert.strictEqual(store.raw.has('rachett_last_user'), false, 'the one-tap "continue as" hint goes too')
  })

  check('a phone-only account is remembered as the phone door', () => {
    device()
    const saved = account.rememberAccount({
      ...googleUser, email: null, displayName: null, phoneNumber: '+256771234567', uid: 'uid-phone',
    })
    assert.strictEqual(account.accountDoor(saved), 'phone', 'a number-only account resumes through the code, and the lookup can answer for it')
    assert.strictEqual(account.accountLabel(saved), '+256 •••• 67', 'with no name and no address, the number is the name')
    assert.strictEqual(account.accountDetail(saved), '+256 •••• 67')
    assert.strictEqual(account.accountDoorLine(saved).includes('+256 •••• 67'), false, 'a line that would repeat the name is just the time')
  })

  check('a proved number is added to the hint without losing the email door', () => {
    device()
    account.rememberAccount(googleUser)
    const updated = account.rememberPhone('+256771234567')
    assert.strictEqual(updated.email, 'aisha@example.com')
    assert.strictEqual(updated.phone, '+256771234567')
    assert.strictEqual(account.readRememberedAccount().phone, '+256771234567')
    assert.ok(account.accountDoorLine(updated).startsWith('aisha@example.com · '), 'the email stays the door; the number is the second key')
  })

  check('a second key does not change the door: an address still resumes through Google', () => {
    device()
    account.rememberAccount(googleUser)
    const withPhone = account.rememberPhone('+256771234567')
    assert.strictEqual(account.accountDoor(withPhone), 'google', 'the same rule the phone app’s _logInByPhone states')
    assert.strictEqual(account.accountDoor(null), 'google', 'nothing remembered is the ordinary sheet, either door')
  })

  check('nothing stored means nobody was here — and a blocked browser does not throw', () => {
    device()
    assert.strictEqual(account.readRememberedAccount(), null)
    assert.strictEqual(account.accountLabel(null), '')
    assert.strictEqual(account.accountDetail(null), '')
    assert.strictEqual(account.accountDoorLine(null), '')
    assert.strictEqual(account.rememberAccount(null), null)

    Object.defineProperty(globalThis, 'window', { value: {}, configurable: true })
    assert.strictEqual(account.readRememberedAccount(), null, 'no storage is a brand-new visit, not a crash')
    Object.defineProperty(globalThis, 'window', {
      value: { get localStorage() { throw new Error('blocked') } }, configurable: true,
    })
    assert.strictEqual(account.readRememberedAccount(), null, 'a browser that refuses storage is still a browser')
    device()
  })

  check('the time reads like a person said it, and the clock is the caller’s', () => {
    const now = Date.UTC(2026, 2, 20, 12, 0, 0)
    assert.strictEqual(account.lastUsedLine(0), 'last used a while ago')
    assert.strictEqual(account.lastUsedLine(now - 60_000, now), 'last used today')
    assert.strictEqual(account.lastUsedLine(now - DAY, now), 'last used yesterday')
    assert.strictEqual(account.lastUsedLine(now - 3 * DAY, now), 'last used 3 days ago')
    assert.strictEqual(account.lastUsedLine(now - 8 * DAY, now), 'last used a week ago')
    assert.strictEqual(account.lastUsedLine(now - 21 * DAY, now), 'last used 3 weeks ago')
    assert.strictEqual(account.lastUsedLine(now - 40 * DAY, now), 'last used on 8 Feb')
  })

  check('a lookup that fails is "could not check", never "you are not on rachett"', () => {
    const client = src('otpClient.ts')
    assert.ok(/export async function lookupOtp/.test(client), 'the pre-flight lives in the one client')
    assert.ok(/api\/otp\/lookup/.test(client), 'and knocks on the lookup endpoint')
    const reader = client.slice(client.indexOf('export function readLookupResponse'))
    assert.ok(/status >= 200 && status < 300/.test(reader), 'only a real answer is an answer')
    assert.ok(reader.indexOf('known: true') < reader.indexOf('known: false'), 'success is the narrow case, the fallback is the wide one')
    assert.ok(/catch/.test(client.slice(client.indexOf('export async function lookupOtp'))), 'a network failure is answered, not thrown')
  })

  check('the pre-flight can never stop the text message', () => {
    const sheet = src('AccountSheet.tsx')
    const send = sheet.slice(sheet.indexOf('const sendCode'), sheet.indexOf('const checkCode'))
    assert.ok(/door === 'logIn' && !resend/.test(send), 'only the returning door pays for a lookup')
    assert.ok(send.indexOf('lookupOtp(') < send.indexOf('await sendOtp('), 'ask before the SMS is paid for')
    assert.ok(/if \(looked\.known && !looked\.linked\)/.test(send), 'an unchecked number still gets its code — only a known-missing one is stopped')
    assert.ok(/looked\.shop/.test(send), 'a number that is on a shop is told the truth, not "not on rachett"')
    const refusal = send.slice(send.indexOf('if (looked.known'), send.indexOf('smsOtp.listen'))
    assert.ok(/setError\(/.test(refusal) && /return/.test(refusal), 'the refusal is a sentence and a stop, not a silent return')
    assert.ok(/smsOtp\.listen\(\)[\s\S]{0,200}await sendOtp\(/.test(send), 'the WebOTP wait starts on the tap, before the send')
  })

  check('the sheet is four steps, one door, and forgets on close', () => {
    const sheet = src('AccountSheet.tsx')
    for (const step of ['welcome', 'phone', 'code', 'done']) {
      assert.ok(new RegExp(`step === '${step}'`).test(sheet), `the ${step} step must be rendered`)
    }
    assert.ok(/function AccountSheet\(\{ open, \.\.\.rest \}: Props\)/.test(sheet), 'closed means unmounted, which is what makes the reset')
    assert.ok(/if \(!open\) return null/.test(sheet), 'a closed door draws nothing')
    assert.ok(/function AccountSheetBody\(/.test(sheet), 'and the body is where the state lives')
    assert.ok(!/setStep\('welcome'\)\s*\n\s*setDoor\(mode\)/.test(sheet), 'no reset effect: the initial values are the reset')
    assert.ok(/addPhone/.test(sheet), 'the profile can add a number to an account that already exists')
    assert.ok(!/Facebook|Apple|facebookProvider/.test(sheet), 'no dead provider button')
    assert.ok((sheet.match(/Please accept the Terms and Privacy Policy/g) || []).length >= 2, 'both doors ask for consent before anything leaves')
  })

  check('"You are in." reaches the caller exactly once', () => {
    const sheet = src('AccountSheet.tsx')
    assert.ok(/fired = useRef\(false\)/.test(sheet), 'the beat needs a latch')
    assert.strictEqual((sheet.match(/onDone\?\.\(result\)/g) || []).length, 2, 'the timer and the Continue button are the only two ways out')
    assert.ok(/if \(fired\.current\) return/.test(sheet), 'the second one is a no-op')
    assert.ok(/2200/.test(sheet), 'the beat is a moment, not a screen')
  })

  check('the number is the one the server texted, not what is typed later', () => {
    const sheet = src('AccountSheet.tsx')
    assert.ok(/const \[sentTo, setSentTo\]/.test(sheet), 'the sent number is kept')
    assert.ok(/setSentTo\(full\)/.test(sheet), 'and set when the send is accepted')
    assert.ok(/const target = sentTo \|\| fullNumber/.test(sheet), 'the code is checked against it')
    assert.ok(/await verifyOtp\(target, code\)/.test(sheet), 'never against a field that could have been edited')
  })

  check('the events are the taxonomy’s, and none of them carries a person', () => {
    const sheet = src('AccountSheet.tsx')
    assert.ok(!/'signed_in'/.test(sheet), 'the ad-hoc event is gone')
    for (const event of ['signup_completed', 'signin_completed', 'phone_verified', 'phone_verification_sent']) {
      assert.ok(sheet.includes(`'${event}'`), `${event} must be what the sheet reports`)
    }
    assert.ok(/method: door === 'addPhone' \? 'add-phone'/.test(sheet), 'the three phone doors stay apart')
    const props = sheet.match(/trackEvent\('[a-z_]+', \{([^}]*)\}/g) || []
    assert.ok(props.length > 0, 'the sheet reports something')
    assert.ok(!/phone:|number:|email:|uid:/.test(props.join(' ')), 'no number, no address, no uid in an event')
  })

  check('the top bar: Sign in for guests, Feedback where News was', () => {
    const top = src('TopNav.tsx')
    const guest = top.slice(top.indexOf('{(!user || isGuest) && ('), top.indexOf('{user && ('))
    assert.ok(/setShowAccount\(true\)/.test(guest), 'the guest block owns the Sign in button')
    assert.ok(/>\s*Sign in\s*</.test(guest), 'and it says Sign in')
    const signedIn = top.slice(top.indexOf('{user && ('), top.indexOf('{isSeller && ('))
    assert.ok(!/setShowAccount/.test(signedIn), 'a signed-in person is not offered the door again')
    assert.ok(!/📰 News/.test(top), 'the News tab is gone from the bar')
    assert.ok(/navigate\('\/feedback'\)/.test(top), 'and Feedback is in its place')
    assert.ok(/<AccountSheet[\s\S]{0,200}open=\{showAccount\}/.test(top), 'the sheet is mounted once, by the bar')
    assert.ok(/onDone=\{handleAccountDone\}/.test(top), 'and the bar finishes what the person came for')
    assert.ok(/void afterAuth\(\)/.test(top.slice(top.indexOf('const handleAccountDone'))), 'sign-in still lands on their own home')
  })

  console.log(`\n${checks} account-door checks passed${skipped ? ` (${skipped} skipped)` : ''} — one door, two providers, and a hint that is not a key.`)
})()

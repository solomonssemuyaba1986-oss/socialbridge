# My orders — the web, levelled with the phone

The website's **My orders** page now behaves the way the app's does: the same five
chips in the same order, the same sentences for a status, and an order page you can
open, quote and bookmark. This note records what changed, and then what the phone
actually does — buyer's My orders, and the shop's **New** tab — so the web can be
compared against it line by line.

## 1. What changed on the web

| File | What it is |
| --- | --- |
| `src/buyerTabs.ts` | The port of `lib/utils/buyer_tab.dart` + `lib/models/buyer_order.dart` + `lib/utils/market_format.dart`: `BUYER_TABS`, `buyerTabFor/Of`, `buyerTabCounts`, `buyerTabEmpty`, `buyerStatusOf` / `buyerToneOf`, the predicates, and the formatters (`buyerReference`, `buyerHeadline`, `buyerSubtitle`, `buyerFacts`, `buyerPriceText`, `buyerOrderedOn`, `timeAgoWords`, `shortDateWords`, `groupThousands`). |
| `src/BuyerOrders.tsx` | Now driven by those: `tab` state (`all` by default), per-chip counts, `visible = orders.filter(o => buyerTabOf(o) === tab)`, status pill coloured by tone rather than by word, and a **Details** link on every row. |
| `src/BuyerOrderDetail.tsx` | New, read-only order page — the web's `order_detail_screen.dart`. Reads `sellers/{sellerId}/orders/{orderId}` plus the shop's `businessName`. |
| `src/App.tsx` | Route `/my-orders/:sellerId/:orderId` behind `signedIn`, so a refresh or a bookmark opens the same order. |
| `_my_orders_check.cjs` | Assertions over the compiled `buyerTabs` — chips, counts, statuses, formatters. 9 checks, all passing. |

The two rules the port keeps, because they are what stop an order disappearing:

* **Total by construction.** Every status lands on exactly one shelf, and a word
  nobody has written yet lands on **Waiting** — never nowhere.
* **Delivered and Cancelled outrank Paid**, and cash on delivery is never counted
  as paid: the money is in the buyer's pocket until the door.


## 2. The buyer's My orders on the phone

`lib/screens/my_orders_screen.dart`. Title **Your orders**, on the accent bar.

### The five chips

```
All 12   Waiting 3   Paid 2   Delivered 6   Cancelled 1
```

* `All` is first and is the default — the tabs narrow the list, they never hide it.
  `All` is the list itself, not a filtered copy of it.
* A count is drawn only when it is above zero. *"Nothing at zero: a nought beside
  a word is noise the eye learns to skip."*
* The row of chips is left out entirely while there are no orders at all.
* Counted by the same walk that filters, so a number can never contradict the list
  underneath it.
* Selected chip: accent text, accent border, a 13% accent wash, count in a filled
  accent pill.

### One row

```
+--------------------------------------------------+
| +------+  Anker 20W charger       +-------------+|
| | img  |  USB-C, white            | On the way  ||
| +------+  KSh 3,500  x2  White    +-------------+|
|         Cash on delivery - pay when it arrives   |
|         Still want it? The shop is holding it    |
|         for you.                    4h 20m left  |
|         [ Yes, bring it ]      [ No, do not ]    |
|         +--------------------------------------+ |
|         | 4 1 7   Give these digits at the door| |
|         |         Only your phone has them.    | |
|         |                     [ Code was right ]| |
|         +--------------------------------------+ |
|         Placed 2 days ago    Rate   Details      |
+--------------------------------------------------+
```

Top to bottom, and each part has a reason:

1. **Thumbnail** (62 x 62) — the thing, so the list is scannable by eye.
2. **Headline** — the product, two lines at most.
3. **Status pill** — coloured by what the buyer is owed, not by the word:
   grey = waiting, blue = moving, green = done, red = dead.
4. **Subtitle** — the variant/shop line, one line.
5. **Facts** — price, `x2` when more than one, variant.
6. **Cash on delivery line**, orange with a payments glyph — "neither waiting nor
   settled: it is owed."
7. **The guest's question**, in place, not behind a sheet: "Still want it? The shop
   is holding it for you." with its clock ("4h 20m left", "Due now" when overdue),
   and two plain words — **Yes, bring it** / **No, do not**.
8. **The handover panel** once the shop has sent it: the three digits, spaced out
   ("4 1 7") because they are meant to be *said* at a door, and **Code was right**.
9. **The footer line** — when it was ordered, plus the quiet actions (see below).
10. **The reference** (`#AB12CD`) is printed on the web row already; on the phone it
    lives on the **Details** page. Both derive it from the same document id.


### The status words

Not database words. The sentence changes with who did what:

| Stored status | Read by the buyer as |
| --- | --- |
| *(empty)*, `pending`, `placed` | Waiting for the shop |
| `new` | New |
| `confirmed`, `accepted` | Confirmed |
| `processing`, `packed` | Being packed |
| `shipped`, `dispatched`, `on_the_way`, `out_for_delivery` | On the way |
| `delivered`, `fulfilled`, `completed` | Delivered |
| `paid`, `payment_received`, `payment_confirmed` | Paid |
| `out_of_stock` | Out of stock |
| `cancelled`, `*_by_buyer`, `*_by_seller` | Cancelled — "Cancelled by you" when it was the buyer |
| `declined`, `rejected` | Declined |
| anything else | the word itself, underscored at worst ("Partially refunded") |

And "Confirmed - waiting for the shop" when the guest answered their own question
before the shop replied.

### Actions on a row (on the phone)

All small and quiet, because the row already carries a pill and a list of orders is
not a page of buttons:

| Action | When it appears |
| --- | --- |
| **Pay now** | Only for a real, unsettled, non-COD order — i.e. one placed on the web on a rail the phone has no client for. Never on cash on delivery. |
| **Rate** / **You rated 4** | Once the shop has marked it **fulfilled** (the word the review rules look up). A buyer's own "it arrived" is not that. |
| **I got my order** | Sent, moving, not yet at the door, and not already said. |
| **Details** | Always. Opens the read-only order page. |

### Empty states

| Situation | Title | Note |
| --- | --- | --- |
| Signed out | Sign in to see your orders | "Orders you place are kept against your account, so a shop can be asked what happened to them." + a **Sign in** button. |
| Nothing at all | No orders yet | "When you send an order to a shop it appears here, with whatever the shop has done with it since." |
| A shelf with nothing on it | *(inline sentence, no illustration)* | "Nothing on **Paid** yet. Everything you have ordered is on All." |

Under the list, one quiet footnote explains the rating rule: a star and one
optional line, one per listing, nobody can edit anyone else's. A pull-to-refresh
reloads; an after-use card floats over the list rather than sitting in it.

### The order page behind Details

`lib/screens/order_detail_screen.dart` — read-only on purpose. An order already
with a shop is changed by talking to that shop; a button here that quietly rewrote
a document would be a page arguing with the shop's own record. It carries the
reference (with a **Copy** button and a "Copied" confirmation), the item, the
chosen variant, the quantity, the total, how it is paid for, and when it was
placed.


## 3. The shop's New tab on the phone

`lib/screens/seller_orders_screen.dart`, with `lib/utils/order_tab.dart` deciding
which shelf a word belongs on. Header: back arrow, **Orders**, the shop's name
under it (or "Every order, whichever way it came"), and a history clock.

### The chips

```
[ Mine ]  New 4   Paid 2   Delivered 11   Cancelled 1   Out of stock
```

* **Mine** first: the same person's *own* purchases, embedded on the same screen so
  a shop never has to hunt for the orders it placed as a buyer. It holds no count.
* Then the five shelves the shop works from. `accepted` and `awaiting_payment` share
  **New** with `pending`: they are all still outstanding work, and the card carries
  the distinction where the seller actually reads it (the badge says `ACCEPTED`).
* **Out of stock** is kept apart from Cancelled: "out of stock" is a fact about the
  shelf, not a decision about the buyer, and a shop needs the difference when it
  restocks.
* Same count rule as the buyer's chips — nothing at zero, one walk shared with the
  dashboard badge so the two numbers can never disagree.
* A draft (`checkoutState == 'paying'`) is not an order yet and is not counted or
  shown at all.

### One card

```
+--------------------------------------------------+
| o NEW   #AB12CD                         3h ago   |
| +----------+                                     |
| | Cash on   |  <-- only when COD                 |
| | delivery  |                                     |
| +----------+                                     |
| +----+ Anker 20W charger                         |
| | img| 2 pieces - KSh 7,000                      |
| +----+                                           |
| (i) Amina W.  @  Ntinda  - pay on delivery       |
| "Please call before you come."                   |
| [packet] Buyer says it arrived                   |
|                                                  |
| [  Accept  ]                            [Decline]|
+--------------------------------------------------+
```

Line by line:

1. **Badge** — a tone dot plus a word in caps: `NEW` (grey), `ACCEPTED` (blue),
   `PAID`, `ON THE WAY`, `DELIVERED` (green), `CANCELLED` / `OUT OF STOCK` (red).
   The colour says what the shop has to *do*, not what the order is called.
2. **Reference** (`#AB12CD`) and **how long ago** — the two things a shop quotes on
   the phone.
3. **Cash-on-delivery pill**, above the product, because "this order is real and
   unpaid" is the one thing a COD shop must never squint for.
4. **Guest pill** when the buyer has no inbox — "guest · number confirmed", so a
   shop does not read a name, find no thread, and assume the order is unreachable.
5. **Thumbnail** (46 x 46, or a placeholder glyph) and the **headline**.
6. **Pieces · total**, the total in accent.
7. **Buyer** with a verified tick, then where it goes and how it is paid for
   (`Ntinda · guest · pay on delivery`).
8. **The buyer's note**, in quotes and italic.
9. **"Buyer says it arrived"** in green — the answer to the question the card is
   asking, above the buttons.
10. **The reason**, for a called-off order: "Reason: ...", or "Cancelled by the
    guest - ..." when the buyer did it.


### The buttons, per state

The rule behind the row: a button that cannot do anything is not drawn at all —
no greyed-out ghosts — and the order of the buttons is the order of the work:
accept, then send, then hand over, with the "no" always on the right.

| Status | What the shop sees |
| --- | --- |
| `pending` / `new` / `placed` | **[ Accept ]** **[ Decline ]** |
| `accepted`, `confirmed`, `awaiting_payment`, unpaid | **[ On the way ]** **[ Cancel ]** |
| `dispatched` / `on_the_way` | **[ Mark delivered ]** — it has left, so there is no "On the way" left to give |
| `paid` | **[ On the way ]** **[ Mark delivered ]** *(deliver is live at once)* **[ Cancel ]** |
| `delivered` / `fulfilled` / `completed` | no buttons |
| `cancelled` / `declined` / `out_of_stock` | no buttons, plus the reason |
| History page | no buttons at all — it is a record, not a to-do list |

The four predicates, in the model:

* `canAccept` — sent, and still `new`.
* `canDispatch` — sent, accepted **or** paid, not yet dispatched, not delivered, not
  called off.
* `canDeliver` — sent, and accepted, paid, **or already dispatched** (the button
  must not vanish exactly when it is time to use it). Cash on delivery is
  deliverable without payment: waiting for money that is designed to arrive at the
  door would strand every COD order in New for ever.
* `canDecline` — sent, and new, accepted or paid. The word is **Decline** on an
  order the shop never took on, and **Cancel** on one it did: "we said no" and "we
  had to back out" are different stories, and the buyer is owed the difference.

**Nothing is written on the tap.** Every one of those buttons opens a five-second
undo window — "Accepted #AB12CD" with an **Undo** action — and only then writes.
Declining and cancelling ask why first, from six reasons a shop can tap without
typing:

```
Out of stock · I cannot deliver there · The price has changed
I cannot reach the buyer · I am too busy right now · Something else
```

`Out of stock` is the one that moves the order to the **Out of stock** shelf; the
rest are decisions and land on **Cancelled**. "Something else" needs a note of at
least three characters before the button goes live. **Mark delivered** opens the
delivery page first — who, where, and how much cash to collect — because "handed
over" is the one tap that closes the money.

### Empty shelves

Each shelf gets its own sentence, because "no orders" on the Cancelled tab would be
a small lie:

| Shelf | Says |
| --- | --- |
| Nothing ever | **Nothing sold yet** — "Every order this shop receives lands here -- from this app, from the website, and from a live broadcast." |
| New | **No orders waiting** — "A new order appears here the moment a buyer sends one. Accept it so they can pay, or decline it and say why." |
| Paid | **Nothing paid yet** — "An order moves here when the money arrives. Pay-on-delivery orders never do -- hand those over from New." |
| Delivered | **Nothing handed over yet** — "Delivered orders are the ones that count towards your completion rate." |
| Cancelled | **Nothing cancelled** — "Orders you decline end up here, with the reason the buyer was given." |
| Out of stock | **Nothing was out of stock** — "Declining an order because the shelf was empty files it here, apart from your own decisions." |

The **Mine** chip is the exception with no empty state of its own: it embeds the
buyer's My orders screen, chips and all, so it says whatever that screen says.


## 4. Where the web deliberately differs

The five chips, the status sentences, the colours and the order of information are
the same on both clients. Three things are not, and each is a decision:

| Phone | Web | Why |
| --- | --- | --- |
| **Details** pushes a screen onto the app's own back stack | `/my-orders/:sellerId/:orderId` | The browser's back button, a refresh and a bookmark all have to land on the same order. The ids are in the URL, so a shared link opens what the sender was looking at. |
| The five-hour clock counts from `guestConfirmDueAtMs` on the document, and the app keeps ticking in the background | derives it from the placed stamp + five hours, and ticks every half-minute **only while the tab is open** | A closed browser tab cannot remind anybody. The number is right on every paint (it is computed from the stamp, not from a mount-time countdown), and the timer stops once it is due. |
| Row actions are four quiet words with glyphs: **Pay now**, **Rate** / **You rated 4**, **I got my order**, **Details** | the row keeps the website's own wider footer — **Ask the seller**, **Buy again**, **Details**, a comment button once delivered, and a return entry | Web buyers already use those; the port took the vocabulary that My orders owns — the status pill, the shelf, the reference — and left the web's existing actions alone. Where the two overlap the words match: **Details** is Details on both, and the review button appears only on a delivered order, which is the phone's **Rate**. |

Everything else is shared behaviour, including the parts that look like they could
only be on a phone: the guest's **Yes, bring it** / **No, do not** with its
countdown, the cancel-with-a-reason chips, and the three digits at the door
(`GuestOrderActions.tsx` ↔ the guest panel in `my_orders_screen.dart`).

What *is* shared code is the part that decides **which shelf and which word**:
`lib/utils/buyer_tab.dart` ↔ `src/buyerTabs.ts`. A new status word has to be added
on both sides, or the chips start disagreeing about the same order.


## 5. How this was checked

```
npx tsc -b            # clean
npm run build         # vite build, 245 modules, built in ~1.6s
node _my_orders_check.cjs
  ok  the chips are the phone's five words, in the phone's order
  ok  an order paid on the rail is Paid even while its status says accepted
  ok  cash on delivery is not paid, and a draft is not the shop's promise
  ok  the status is a sentence, and who called it off changes the sentence
  ok  the counts add up — every order is on All, and on exactly one shelf besides
  ok  the reference, the headline and the subtitle read as the phone reads them
  ok  the money is the exact pair when it exists, the old string when it does not
  ok  the row says when it was ordered, in dates rather than arithmetic
  ok  the predicates behind the words agree with the words
  ok  the pill is coloured by what the buyer is owed, not by the status word
  ok  every status lands on exactly one shelf — and an unknown word never hides an order
```

The harness compiles `src/buyerTabs.ts` to `_dsbuild/buyerTabs.cjs` with `tsc` and
drives it with plain objects, so it tests the rules the screens read rather than
the screens' markup.


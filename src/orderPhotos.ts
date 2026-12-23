/**
 * The photos one order carries.
 *
 * An order only ever stored a single `productImage` — the thumbnail — and a bag order stored one per
 * line. The seller's Orders page showed none of them, so a shop that sells by sight had to open the
 * product to know what was bought. This gathers what the order itself carries, in reading order,
 * and can merge in the product's other photos once the page has fetched them.
 *
 * Pure on purpose (no React, no Firebase): `_order_inbox_check.cjs` checks the gather.
 */
import { orderLinesOf, type OrderLineSource } from './orderLines.ts'

/** An order, as far as its photos are concerned. */
export interface OrderPhotoSource extends OrderLineSource {
  productImage?: string
}

function cleanUrl(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : ''
}

/**
 * Every distinct photo the order itself carries: the order's own first (what the seller saw when the
 * order arrived), then each line's. Junk, blanks and repeats are dropped — one photo, one tile.
 */
export function orderPhotoUrls(order: OrderPhotoSource | null | undefined): string[] {
  if (!order) return []
  const urls: string[] = []
  const add = (raw: unknown) => {
    const url = cleanUrl(raw)
    if (url && !urls.includes(url)) urls.push(url)
  }
  add(order.productImage)
  for (const line of orderLinesOf(order)) add(line.productImage)
  return urls
}

/**
 * The order's own photos, then the product's others.
 *
 * `extra` is whatever the product document holds (`images[]`) — a list, a single URL, or nothing at
 * all, because a product may have been photographed once or never. Order is kept so the buyer's
 * chosen photo stays first; anything already there is never repeated.
 */
export function mergePhotos(first: readonly string[], extra: unknown): string[] {
  const out: string[] = []
  const add = (raw: unknown) => {
    const url = cleanUrl(raw)
    if (url && !out.includes(url)) out.push(url)
  }
  for (const url of first) add(url)
  if (Array.isArray(extra)) for (const url of extra) add(url)
  else add(extra)
  return out
}

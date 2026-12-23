/**
 * The little circle beside a colour word — one component for every screen that shows one.
 *
 * `colourSwatch.ts` decides what a word means ("Sky blue" is a colour, "tie-dye" is a mix, "zzz" is
 * unknown); this turns that answer into the circle the Products page and the orders screens draw,
 * and an unknown word stays visibly unknown rather than being guessed at.
 */
import type { CSSProperties } from 'react'
import { swatchFor } from './colourSwatch'

export default function ColourDot({ name, size = 12 }: { name: string; size?: number }) {
  const swatch = swatchFor(name)
  const base: CSSProperties = { width: size, height: size, borderRadius: '50%', flexShrink: 0, display: 'inline-block' }
  if (swatch?.kind === 'solid') {
    return <span aria-hidden="true" style={{ ...base, background: swatch.hex, border: swatch.ring ? '1px solid #777' : '1px solid rgba(0,0,0,0.25)' }} />
  }
  if (swatch?.kind === 'multi') {
    return <span aria-hidden="true" style={{ ...base, background: 'conic-gradient(#d32f2f,#fdd835,#2e7d32,#1976d2,#7b1fa2,#d32f2f)', border: '1px solid rgba(255,255,255,0.3)' }} />
  }
  return <span aria-hidden="true" title="We don't know this colour's shade — buyers will see it as a word" style={{ ...base, border: '1px dashed #666', background: '#2a2a2a' }} />
}

/**
 * "🔵 Blue · Size M" — the circle with the colour's own name beside it, and the size when the buyer
 * chose one. Nothing at all when neither exists: an empty label is noise on a card.
 */
export function ColourChips({ color, size, tone = '#ddd' }: { color?: string; size?: string; tone?: string }) {
  const colour = (color || '').trim()
  const sizeWord = (size || '').trim()
  if (!colour && !sizeWord) return null
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
      {colour && (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: tone, fontSize: 12, fontWeight: 700 }}>
          <ColourDot name={colour} size={14} />
          {colour}
        </span>
      )}
      {sizeWord && (
        <span style={{ padding: '1px 8px', borderRadius: 999, border: '1px solid #333', color: tone, fontSize: 11, fontWeight: 700 }}>
          Size {sizeWord}
        </span>
      )}
    </span>
  )
}

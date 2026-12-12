// Shared avatar renderer for every face the snapshot carries (`AvatarInfo`). One function turns a
// resolved face into markup at either the large 28px card size or the compact 18px board size, so
// the right panel and the board draw the same bot/worker the same way. Nothing here reaches the
// network: an uploaded face is a `data:` URL the worker already read, and every other shape is
// inline SVG or text.
import type { AvatarInfo } from '../protocol.ts'
import { escapeHtml } from './format.ts'
import { icon } from './icons.ts'

/** The two sizes the design uses: 28px card avatar and 18px compact inline avatar. */
export type AvatarSize = 'lg' | 'sm'

const TONE_COUNT = 8

/** A strict safe data URL the avatar renderer will accept: raster or base64 SVG. Anything else
 *  degrades to initials. The SVG path is only ever produced by the worker after `svgSafe`. */
const DATA_URL_RE = /^data:image\/(?:png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/

export function isSafeAvatarDataUrl(value: string): boolean {
  return DATA_URL_RE.test(value)
}

let mascotSeq = 0

/** A stable hue for a mascot code, so the same mascot always gets the same tinted badge. */
function hashOf(value: string): number {
  let hash = 0
  for (const char of value) hash = (hash * 31 + char.codePointAt(0)!) >>> 0
  return hash
}

/** A refined inline-SVG mascot badge: a soft tinted face with ears, eyes and a smile. */
function mascotSvg(value: string): string {
  const hash = hashOf(value)
  const hue = hash % 360
  // A fresh gradient id per rendered instance: two mascots on one page must never share a defs id
  // (duplicate ids make the second face reuse the first one's gradient or drop it entirely).
  mascotSeq += 1
  const id = `tf-mascot-${hash.toString(36)}-${mascotSeq}`
  const light = `hsl(${hue} 70% 62%)`
  const deep = `hsl(${hue} 68% 46%)`
  const face = `hsl(${hue} 72% 72%)`
  return (
    `<svg class="tf-avatar__mascot" viewBox="0 0 32 32" aria-hidden="true" focusable="false">` +
    `<defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0" stop-color="${light}"/><stop offset="1" stop-color="${deep}"/></linearGradient></defs>` +
    `<rect x="1" y="1" width="30" height="30" rx="9" fill="url(#${id})"/>` +
    `<circle cx="9.5" cy="8.5" r="3.4" fill="${deep}"/><circle cx="22.5" cy="8.5" r="3.4" fill="${deep}"/>` +
    `<circle cx="9.5" cy="8.5" r="1.6" fill="${face}"/><circle cx="22.5" cy="8.5" r="1.6" fill="${face}"/>` +
    `<circle cx="16" cy="17.5" r="9" fill="${face}"/>` +
    `<circle cx="12.6" cy="16" r="1.7" fill="#1a2230"/><circle cx="19.4" cy="16" r="1.7" fill="#1a2230"/>` +
    `<circle cx="13.1" cy="15.5" r="0.5" fill="#ffffff"/><circle cx="19.9" cy="15.5" r="0.5" fill="#ffffff"/>` +
    `<path d="M12.4 20.4c1 1.3 2.2 1.9 3.6 1.9s2.6-.6 3.6-1.9" fill="none" stroke="#1a2230" stroke-width="1.4" stroke-linecap="round"/>` +
    `</svg>`
  )
}

/** Render one `AvatarInfo` as an element with the given size. */
export function avatarHtml(avatar: AvatarInfo, size: AvatarSize = 'lg'): string {
  const cls = `tf-avatar tf-avatar--${size}`
  switch (avatar.kind) {
    case 'dataUrl':
      // Only the exact `data:image/(png|jpeg|webp|svg+xml);base64,` shape may reach an <img src>.
      // Any other scheme (`https:`, `file:`, a raw `data:image/svg+xml,` without base64, ...) is a
      // potential injection or a broken face, so it drops to the safe initials chip. The svg+xml
      // path is only ever produced by the worker after `svgSafe` has vetted the markup.
      if (!DATA_URL_RE.test(avatar.value)) {
        return `<span class="${cls} tf-avatar--initials tf-avatar--tone-0"><span class="tf-avatar__initials">?</span></span>`
      }
      return `<span class="${cls} tf-avatar--image"><img class="tf-avatar__img" src="${escapeHtml(avatar.value)}" alt="" loading="lazy" referrerpolicy="no-referrer" /></span>`
    case 'emoji':
      return `<span class="${cls} tf-avatar--emoji"><span class="tf-avatar__emoji" aria-hidden="true">${escapeHtml(avatar.value)}</span></span>`
    case 'mascot':
      return `<span class="${cls} tf-avatar--mascot-badge">${mascotSvg(avatar.value)}</span>`
    case 'botAvatar': {
      // Start with the fallback initials; `hydrateBotAvatars` swaps in the real <img> once the bytes
      // arrive from `taskflow.getAvatar` (keyed by botId + fingerprint).
      const toneIndex = (hashOf(avatar.fallbackTone || avatar.botId) % TONE_COUNT) as number
      return `<span class="${cls} tf-avatar--initials tf-avatar--tone-${toneIndex}" data-bot-avatar data-bot-id="${escapeHtml(avatar.botId)}" data-fingerprint="${escapeHtml(avatar.fingerprint)}"><span class="tf-avatar__initials">${escapeHtml((avatar.fallbackInitials || '?').slice(0, 2))}</span></span>`
    }
    case 'initials': {
      const toneIndex = (hashOf(avatar.tone || avatar.value) % TONE_COUNT) as number
      return `<span class="${cls} tf-avatar--initials tf-avatar--tone-${toneIndex}"><span class="tf-avatar__initials">${escapeHtml(avatar.value.slice(0, 2))}</span></span>`
    }
    case 'agent':
      return `<span class="${cls} tf-avatar--agent">${icon('terminal', size === 'sm' ? 12 : 15)}</span>`
    default:
      return `<span class="${cls} tf-avatar--initials tf-avatar--tone-0"><span class="tf-avatar__initials">?</span></span>`
  }
}

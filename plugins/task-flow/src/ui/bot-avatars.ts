// On-demand bot avatar loader shared by the right panel and the board. The snapshot only carries a
// lightweight `botAvatar` reference; the bytes (an uploaded image or a mascot SVG, both base64 data
// URLs) are pulled once per `botId + fingerprint` and cached in this module. Until they arrive the
// fallback initials stay rendered, so nothing flashes empty.
import { escapeHtml } from './format.ts'
import { isSafeAvatarDataUrl } from './avatar.ts'

export type AvatarFetch = (botId: string) => Promise<{ dataUrl: string | null; fingerprint: string | null }>

/** `botId::fingerprint` → the validated data URL, so a re-render never re-requests the same bytes. */
const cache = new Map<string, string>()
/** Keys with a request in flight, so a burst of identical cards fires only one `getAvatar`. */
const inflight = new Set<string>()

const keyOf = (botId: string, fingerprint: string): string => `${botId}::${fingerprint}`

function fillImage(element: HTMLElement, dataUrl: string): void {
  element.innerHTML = `<img class="tf-avatar__img" src="${escapeHtml(dataUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer" />`
  element.classList.remove('tf-avatar--initials')
  for (const className of [...element.classList]) {
    if (className.startsWith('tf-avatar--tone-')) element.classList.remove(className)
  }
  element.classList.add('tf-avatar--image')
  element.removeAttribute('data-bot-avatar')
}

/**
 * Walk `root` for unresolved `[data-bot-avatar]` placeholders and upgrade each to a real `<img>` once
 * its bytes are known. The same `botId + fingerprint` is resolved exactly once; concurrent cards and
 * later re-renders are served from the in-memory cache.
 */
export function hydrateBotAvatars(root: ParentNode, fetch: AvatarFetch): void {
  const placeholders = root.querySelectorAll<HTMLElement>('[data-bot-avatar]')
  for (const element of placeholders) {
    const botId = element.dataset.botId ?? ''
    const fingerprint = element.dataset.fingerprint ?? ''
    if (!botId) continue
    const key = keyOf(botId, fingerprint)
    const cached = cache.get(key)
    if (cached) {
      fillImage(element, cached)
      continue
    }
    if (inflight.has(key)) continue
    inflight.add(key)
    void fetch(botId)
      .then((answer) => {
        inflight.delete(key)
        const dataUrl = answer?.dataUrl
        if (!dataUrl || !isSafeAvatarDataUrl(dataUrl)) return
        const resolvedFingerprint = answer?.fingerprint ?? fingerprint
        cache.set(keyOf(botId, resolvedFingerprint), dataUrl)
        // Fill every placeholder for this same bot+fingerprint currently mounted (panel and board
        // can both have one if they are drawn in different frames, but a single document is the norm).
        for (const node of document.querySelectorAll<HTMLElement>('[data-bot-avatar]')) {
          if (node.dataset.botId === botId && node.dataset.fingerprint === fingerprint) {
            fillImage(node, dataUrl)
          }
        }
      })
      .catch(() => {
        inflight.delete(key)
      })
  }
}

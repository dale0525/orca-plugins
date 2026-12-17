// On-demand bot avatar loader shared by the right panel and the board. The snapshot only carries a
// lightweight `botAvatar` reference; the bytes (an uploaded image or a mascot SVG, both base64 data
// URLs) are pulled once per `botId + fingerprint` and cached in this module. Until they arrive the
// fallback initials stay rendered, so nothing flashes empty.
import { escapeHtml } from './format.ts'
import { isSafeAvatarDataUrl } from './avatar.ts'

export type AvatarFetch = (botId: string) => Promise<{ dataUrl: string | null; fingerprint: string | null }>

export type HydrateOptions = {
  /** Injectable clock so a unit test can prove the negative-cache TTL without waiting. */
  now?: () => number
  /** How long a failed `getAvatar` is remembered before the next render may retry. */
  negativeTtlMs?: number
}

/** The most bot faces a long-lived panel or board ever remembers, so the cache cannot grow forever. */
const MAX_CACHE = 256
/** A failed lookup is retried after a minute instead of on every board repaint. */
const DEFAULT_NEGATIVE_TTL_MS = 60_000

/** `botId` → the last resolved face and the fingerprint it answered, so a new fingerprint for the
 *  same bot replaces the stale bytes instead of piling up a second entry. */
const cache = new Map<string, { fingerprint: string; dataUrl: string }>()
/** Keys with a request in flight, so a burst of identical cards fires only one `getAvatar`. */
const inflight = new Set<string>()
/** `botId::fingerprint` → timestamp until which a failed lookup must not be retried. */
const negativeCache = new Map<string, number>()

const keyOf = (botId: string, fingerprint: string): string => `${botId}::${fingerprint}`

/** Evict the oldest inserted faces once the cache passes its cap. */
function evictBotAvatars(): void {
  while (cache.size > MAX_CACHE) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

/** Keep the negative cache bounded too, so a long-lived panel with changing bots cannot grow forever. */
function evictNegativeCache(): void {
  while (negativeCache.size > MAX_CACHE) {
    const oldest = negativeCache.keys().next().value
    if (oldest === undefined) break
    negativeCache.delete(oldest)
  }
}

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
export function hydrateBotAvatars(root: ParentNode, fetch: AvatarFetch, options: HydrateOptions = {}): void {
  const now = options.now ?? Date.now
  const negativeTtlMs = options.negativeTtlMs ?? DEFAULT_NEGATIVE_TTL_MS
  const placeholders = root.querySelectorAll<HTMLElement>('[data-bot-avatar]')
  for (const element of placeholders) {
    const botId = element.dataset.botId ?? ''
    const fingerprint = element.dataset.fingerprint ?? ''
    if (!botId) continue
    const key = keyOf(botId, fingerprint)
    const cached = cache.get(botId)
    if (cached && cached.fingerprint === fingerprint) {
      fillImage(element, cached.dataUrl)
      continue
    }
    if (inflight.has(key)) continue
    const retryAfter = negativeCache.get(key)
    if (retryAfter !== undefined) {
      if (retryAfter > now()) continue
      negativeCache.delete(key)
    }
    inflight.add(key)
    const rememberFailure = (): void => {
      if (negativeTtlMs > 0) {
        negativeCache.set(key, now() + negativeTtlMs)
        evictNegativeCache()
      }
    }
    void fetch(botId)
      .then((answer) => {
        inflight.delete(key)
        const dataUrl = answer?.dataUrl
        if (!dataUrl || !isSafeAvatarDataUrl(dataUrl)) {
          rememberFailure()
          return
        }
        negativeCache.delete(key)
        const resolvedFingerprint = answer?.fingerprint ?? fingerprint
        cache.set(botId, { fingerprint: resolvedFingerprint, dataUrl })
        evictBotAvatars()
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
        rememberFailure()
      })
  }
}

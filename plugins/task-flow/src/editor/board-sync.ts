// Pure decisions the board's data flow makes around a pull. Kept DOM-free so a unit test can prove
// the tricky cases (a quiet heartbeat, a stale error bar, a local selection) without a browser.
import type { Snapshot } from '../protocol.ts'

/**
 * Whether a heartbeat proves the board is behind: only a *different* content signature means the
 * worker has data the board has not rendered. A matching signature (or none) stays silent, so a board
 * whose pushes went quiet because nothing changed never falls back to polling a full snapshot.
 */
export function heartbeatNeedsReload(
  beat: { signature: string | null } | null | undefined,
  lastRenderedSignature: string | null,
): boolean {
  return Boolean(beat && beat.signature && beat.signature !== lastRenderedSignature)
}

/**
 * What `load()` must repaint after a pull: the whole board, only the error bar, or nothing.
 * A successful pull that changed nothing must still clear a stale error bar left by an earlier
 * failure, otherwise the board keeps showing「读取快照失败」over good data.
 */
export function loadRepaintPlan(state: {
  changed: boolean
  force: boolean
  wasLoading: boolean
  hadError: boolean
}): { full: boolean; errorBar: boolean } {
  if (state.changed || state.force || state.wasLoading) return { full: true, errorBar: true }
  if (state.hadError) return { full: false, errorBar: true }
  return { full: false, errorBar: false }
}

/** The chat the board should highlight after a local click: the card that owns it, else null. */
export function localSelectionFor(snapshot: Snapshot | null, chatId: string): string | null {
  return snapshot?.cards.find((card) => card.orchestratorChatId === chatId)?.orchestratorChatId ?? null
}

/**
 * Whether any overlay (a closeout/todo modal or either drawer) currently covers the board. Keeping
 * the drawer state here lets the board defer its column repaint behind an open drawer and flush it
 * when the last overlay closes.
 */
export function overlayOpenFor(state: {
  modalOpen: boolean
  drawerOpen: boolean
  watchdogDrawerOpen: boolean
  issuesDrawerOpen?: boolean
}): boolean {
  return state.modalOpen || state.drawerOpen || state.watchdogDrawerOpen || state.issuesDrawerOpen === true
}

/**
 * Whether a snapshot-driven column repaint must wait: mid-drag it would tear down the source card,
 * and while a modal or drawer covers the board the repaint is invisible work behind the overlay. The
 * deferred repaint is flushed as soon as neither holds.
 */
export function shouldDeferColumnsRender(state: { dragging: boolean; overlayOpen: boolean }): boolean {
  return state.dragging || state.overlayOpen
}

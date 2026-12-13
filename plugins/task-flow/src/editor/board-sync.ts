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

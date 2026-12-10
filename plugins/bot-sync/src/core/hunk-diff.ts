// Line diff, hunk grouping and per-hunk reconstruction for SOUL.md. The output must survive a round
// trip through `soulDescription()` untouched unless the person actually picked the paragraph hunk,
// so everything here keeps the exact bytes of the lines it is not asked to change.
import type { SoulDiffLine, SoulHunk, SyncDirection } from '../shared/types.ts'
import { sha256Hex } from './identity.ts'

export type Eol = '\n' | '\r\n'

export interface DiffDocument {
  lines: string[]
  eol: Eol
  trailingNewline: boolean
}

export type LineEditKind = 'equal' | 'remove' | 'add'

export interface LineEdit {
  kind: LineEditKind
  text: string
  /** Cursor into the local lines when this edit was produced. */
  oldIndex: number
  /** Cursor into the remote lines when this edit was produced. */
  newIndex: number
}

export interface DiffHunk extends SoulHunk {
  /** 0-based index of the first local line covered. */
  oldStartIndex: number
  /** 0-based index of the first remote line covered. */
  newStartIndex: number
  oldLines: string[]
  newLines: string[]
}

/** Past this many edit steps the Myers walk gives up and the whole differing region becomes one hunk. */
export const MAX_D = 4000
export const CONTEXT_LINES = 3

function pickEol(text: string): Eol {
  const crlf = (text.match(/\r\n/g) ?? []).length
  const lf = (text.match(/(?<!\r)\n/g) ?? []).length
  return crlf > lf ? '\r\n' : '\n'
}

export function hasBareCarriageReturn(text: string): boolean {
  return /\r(?!\n)/.test(text)
}

export function splitDocument(text: string): DiffDocument {
  const eol = pickEol(text)
  const trailingNewline = /(?:\r\n|\n)$/.test(text)
  const body = trailingNewline ? text.replace(/(?:\r\n|\n)$/, '') : text
  const lines = body === '' ? (text === '' ? [] : ['']) : body.split(/\r?\n/)
  return { lines, eol, trailingNewline }
}

function sameLines(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  for (let index = 0; index < a.length; index += 1) if (a[index] !== b[index]) return false
  return true
}

type RawEdit = { kind: LineEditKind; text: string }

function withIndices(raw: RawEdit[]): LineEdit[] {
  let oldIndex = 0
  let newIndex = 0
  return raw.map((edit) => {
    const annotated: LineEdit = { ...edit, oldIndex, newIndex }
    if (edit.kind !== 'add') oldIndex += 1
    if (edit.kind !== 'remove') newIndex += 1
    return annotated
  })
}

function backtrack(
  trace: Int32Array[],
  a: string[],
  b: string[],
  depth: number,
): RawEdit[] {
  const edits: RawEdit[] = []
  let x = a.length
  let y = b.length
  for (let d = depth; d > 0; d -= 1) {
    const previous = trace[d]
    const indexOf = (k: number) => k + (d - 1)
    const k = x - y
    let previousK: number
    if (k === -d || (k !== d && previous[indexOf(k - 1)] < previous[indexOf(k + 1)])) {
      previousK = k + 1
    } else {
      previousK = k - 1
    }
    const previousX = previous[indexOf(previousK)]
    const previousY = previousX - previousK
    while (x > previousX && y > previousY) {
      edits.push({ kind: 'equal', text: a[x - 1] })
      x -= 1
      y -= 1
    }
    if (x === previousX) {
      edits.push({ kind: 'add', text: b[y - 1] })
      y -= 1
    } else {
      edits.push({ kind: 'remove', text: a[x - 1] })
      x -= 1
    }
  }
  while (x > 0 && y > 0) {
    edits.push({ kind: 'equal', text: a[x - 1] })
    x -= 1
    y -= 1
  }
  while (x > 0) {
    edits.push({ kind: 'remove', text: a[x - 1] })
    x -= 1
  }
  while (y > 0) {
    edits.push({ kind: 'add', text: b[y - 1] })
    y -= 1
  }
  return edits.reverse()
}

/** Myers O(ND). Returns null past MAX_D so a total rewrite degrades to one replacement block. */
function myers(a: string[], b: string[]): RawEdit[] | null {
  const n = a.length
  const m = b.length
  const limit = Math.min(n + m, MAX_D)
  const offset = limit + 1
  const v = new Int32Array(2 * limit + 3)
  const trace: Int32Array[] = []
  for (let d = 0; d <= limit; d += 1) {
    if (d === 0) {
      trace.push(new Int32Array(0))
    } else {
      const snapshot = new Int32Array(2 * d - 1)
      for (let k = -(d - 1); k <= d - 1; k += 1) snapshot[k + d - 1] = v[offset + k]
      trace.push(snapshot)
    }
    for (let k = -d; k <= d; k += 2) {
      let x: number
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1]
      } else {
        x = v[offset + k - 1] + 1
      }
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) {
        x += 1
        y += 1
      }
      v[offset + k] = x
      if (x >= n && y >= m) return backtrack(trace, a, b, d)
    }
  }
  return null
}

function wholeRegionDiff(a: string[], b: string[]): RawEdit[] {
  let prefix = 0
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1
  let suffix = 0
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1
  }
  const edits: RawEdit[] = []
  for (let index = 0; index < prefix; index += 1) edits.push({ kind: 'equal', text: a[index] })
  for (let index = prefix; index < a.length - suffix; index += 1) {
    edits.push({ kind: 'remove', text: a[index] })
  }
  for (let index = prefix; index < b.length - suffix; index += 1) {
    edits.push({ kind: 'add', text: b[index] })
  }
  for (let index = a.length - suffix; index < a.length; index += 1) {
    edits.push({ kind: 'equal', text: a[index] })
  }
  return edits
}

export function computeLineDiff(local: DiffDocument, remote: DiffDocument): LineEdit[] {
  if (sameLines(local.lines, remote.lines)) {
    return withIndices(local.lines.map((text) => ({ kind: 'equal' as const, text })))
  }
  const raw = myers(local.lines, remote.lines) ?? wholeRegionDiff(local.lines, remote.lines)
  return withIndices(raw)
}

interface ChangeBlock {
  oldStart: number
  oldEnd: number
  newStart: number
  newEnd: number
}

function changeBlocks(edits: LineEdit[]): ChangeBlock[] {
  const blocks: ChangeBlock[] = []
  let oldIndex = 0
  let newIndex = 0
  let current: ChangeBlock | null = null
  for (const edit of edits) {
    if (edit.kind === 'equal') {
      if (current) {
        current.oldEnd = oldIndex
        current.newEnd = newIndex
        blocks.push(current)
        current = null
      }
      oldIndex += 1
      newIndex += 1
      continue
    }
    if (!current) {
      current = { oldStart: oldIndex, oldEnd: oldIndex, newStart: newIndex, newEnd: newIndex }
    }
    if (edit.kind === 'remove') oldIndex += 1
    else newIndex += 1
  }
  if (current) {
    current.oldEnd = oldIndex
    current.newEnd = newIndex
    blocks.push(current)
  }
  return blocks
}

/** 0-based line range of the first paragraph that does not start with `#`, as `paragraphsOf` sees it. */
export function firstNonHeadingParagraphRange(
  lines: string[],
): { start: number; end: number } | null {
  let index = 0
  while (index < lines.length) {
    while (index < lines.length && lines[index].trim() === '') index += 1
    if (index >= lines.length) return null
    let end = index
    while (end < lines.length && lines[end].trim() !== '') end += 1
    const paragraph = lines
      .slice(index, end)
      .map((line) => line.replace(/\s*\n\s*/g, ' ').trim())
      .join(' ')
    if (!paragraph.startsWith('#')) return { start: index, end }
    index = end
  }
  return null
}

function rangesOverlap(
  a: { start: number; end: number } | null,
  start: number,
  end: number,
): boolean {
  if (!a) return false
  return a.start < end && start < a.end
}

export function groupIntoHunks(
  edits: LineEdit[],
  local: DiffDocument,
  remote: DiffDocument,
): DiffHunk[] {
  const blocks = changeBlocks(edits)
  if (blocks.length === 0) return []
  const merged: ChangeBlock[] = []
  for (const block of blocks) {
    const last = merged[merged.length - 1]
    if (last && block.oldStart - last.oldEnd <= 2 * CONTEXT_LINES) {
      last.oldEnd = block.oldEnd
      last.newEnd = block.newEnd
    } else {
      merged.push({ ...block })
    }
  }
  const localParagraph = firstNonHeadingParagraphRange(local.lines)
  const remoteParagraph = firstNonHeadingParagraphRange(remote.lines)
  return merged.map((block, index) => {
    const oldStartIndex = Math.max(0, block.oldStart - CONTEXT_LINES)
    const newStartIndex = Math.max(0, block.newStart - CONTEXT_LINES)
    const oldEndIndex = Math.min(local.lines.length, block.oldEnd + CONTEXT_LINES)
    const newEndIndex = Math.min(remote.lines.length, block.newEnd + CONTEXT_LINES)
    const inWindow = edits.filter((edit) =>
      edit.kind === 'add'
        ? edit.newIndex >= newStartIndex && edit.newIndex < newEndIndex
        : edit.oldIndex >= oldStartIndex && edit.oldIndex < oldEndIndex,
    )
    const lines: SoulDiffLine[] = []
    const oldLines: string[] = []
    const newLines: string[] = []
    let oldLine = oldStartIndex + 1
    let newLine = newStartIndex + 1
    for (const edit of inWindow) {
      if (edit.kind === 'equal') {
        lines.push({ kind: 'context', oldLine, newLine, text: edit.text })
        oldLines.push(edit.text)
        newLines.push(edit.text)
        oldLine += 1
        newLine += 1
      } else if (edit.kind === 'remove') {
        lines.push({ kind: 'remove', oldLine, text: edit.text })
        oldLines.push(edit.text)
        oldLine += 1
      } else {
        lines.push({ kind: 'add', newLine, text: edit.text })
        newLines.push(edit.text)
        newLine += 1
      }
    }
    const oldCount = oldEndIndex - oldStartIndex
    const newCount = newEndIndex - newStartIndex
    const shortHash = sha256Hex(`${oldStartIndex}\u0000${newStartIndex}\u0000${lines.map((line) => line.text).join('\u0001')}`).slice(0, 8)
    return {
      id: `h${index}:${shortHash}`,
      oldStart: oldStartIndex + 1,
      oldCount,
      newStart: newStartIndex + 1,
      newCount,
      header: `@@ -${oldStartIndex + 1},${oldCount} +${newStartIndex + 1},${newCount} @@`,
      touchesIdentityParagraph:
        rangesOverlap(localParagraph, oldStartIndex, oldEndIndex) ||
        rangesOverlap(remoteParagraph, newStartIndex, newEndIndex),
      lines,
      oldStartIndex,
      newStartIndex,
      oldLines,
      newLines,
    }
  })
}

export function detectIdentityImpact(hunks: SoulHunk[]): boolean {
  return hunks.some((hunk) => hunk.touchesIdentityParagraph)
}

export function toPublicHunk(hunk: DiffHunk): SoulHunk {
  return {
    id: hunk.id,
    oldStart: hunk.oldStart,
    oldCount: hunk.oldCount,
    newStart: hunk.newStart,
    newCount: hunk.newCount,
    header: hunk.header,
    touchesIdentityParagraph: hunk.touchesIdentityParagraph,
    lines: hunk.lines,
  }
}

function joinDocument(lines: string[], eol: Eol, trailingNewline: boolean): string {
  if (lines.length === 0) return trailingNewline ? eol : ''
  return lines.join(eol) + (trailingNewline ? eol : '')
}

/**
 * Rewrites one side from the other, hunk by hunk. A hunk nobody picked keeps the target's own lines,
 * so `soulDescription()` cannot drift by accident. `remote` output is always LF: the repository is
 * the shared, platform-neutral copy.
 */
export function reconstructTarget(
  local: DiffDocument,
  remote: DiffDocument,
  hunks: DiffHunk[],
  choices: Record<string, SyncDirection>,
  target: 'local' | 'remote',
): string {
  if (target === 'local') {
    const lines = local.lines.slice()
    for (let index = hunks.length - 1; index >= 0; index -= 1) {
      const hunk = hunks[index]
      if (choices[hunk.id] !== 'remote-to-local') continue
      lines.splice(hunk.oldStartIndex, hunk.oldCount, ...hunk.newLines)
    }
    return joinDocument(lines, local.eol, local.trailingNewline)
  }
  const lines = remote.lines.slice()
  for (let index = hunks.length - 1; index >= 0; index -= 1) {
    const hunk = hunks[index]
    if (choices[hunk.id] !== 'local-to-remote') continue
    lines.splice(hunk.newStartIndex, hunk.newCount, ...hunk.oldLines)
  }
  return joinDocument(lines, '\n', remote.trailingNewline)
}

export interface SoulDiff {
  identical: boolean
  eolOnlyDifference: boolean
  hasBareCrWarning: boolean
  local: DiffDocument
  remote: DiffDocument
  edits: LineEdit[]
  hunks: DiffHunk[]
}

export function diffSoul(localText: string, remoteText: string): SoulDiff {
  const local = splitDocument(localText)
  const remote = splitDocument(remoteText)
  const linesEqual = sameLines(local.lines, remote.lines)
  const identical =
    linesEqual && local.eol === remote.eol && local.trailingNewline === remote.trailingNewline
  const edits = computeLineDiff(local, remote)
  const hunks = linesEqual ? [] : groupIntoHunks(edits, local, remote)
  return {
    identical,
    eolOnlyDifference: linesEqual && !identical,
    hasBareCrWarning: hasBareCarriageReturn(localText) || hasBareCarriageReturn(remoteText),
    local,
    remote,
    edits,
    hunks,
  }
}

/** A file-level diff reused for text previews and for the SOUL tab. */
export function diffText(localText: string, remoteText: string): {
  identical: boolean
  hunks: DiffHunk[]
} {
  const result = diffSoul(localText, remoteText)
  return { identical: result.identical, hunks: result.hunks }
}

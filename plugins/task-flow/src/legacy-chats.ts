// v0.10.0 统一底层遗留窗口存储（Issue #40，WP3）。
//
// 纯存储/投影模块：所有操作都返回新对象，绝不原地改入参；不做 I/O、不读时钟（时间由调用方注入）。
// WP2 runtime 负责把持久化记录投影到 `Snapshot.legacyWindows` / `Snapshot.legacyIgnoredChatIds`，
// 双端 UI 只消费投影后的最小展示字段。
import {
  sanitizeReasonText,
} from './cleanup-policy.ts'
import type {
  LegacyChatReasonKind,
  LegacyChatRecord,
  LegacyChatSource,
  LegacyWindowItem,
} from './protocol.ts'

export type LegacyChatStore = Record<string, LegacyChatRecord>

const REASON_KINDS: readonly LegacyChatReasonKind[] = [
  'platform_locked',
  'blocked',
  'manual',
  'unknown',
]
const SOURCES: readonly LegacyChatSource[] = ['cleanup', 'watchdog']
const DEFAULT_BOT_NAME = '未知 Bot'
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function stampOf(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  return Math.floor(value)
}

function countOf(value: unknown, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return fallback
  return Math.floor(value)
}

function reasonKindOf(value: unknown): LegacyChatReasonKind {
  return REASON_KINDS.includes(value as LegacyChatReasonKind)
    ? (value as LegacyChatReasonKind)
    : 'unknown'
}

function sourceOf(value: unknown): LegacyChatSource {
  return SOURCES.includes(value as LegacyChatSource) ? (value as LegacyChatSource) : 'cleanup'
}

function normalizeRecord(
  raw: Record<string, unknown>,
  fallbackChatId?: string,
): LegacyChatRecord | null {
  const rawChatId = typeof raw.chatId === 'string' ? raw.chatId.trim() : null
  const chatId = rawChatId !== null ? rawChatId : textOf(fallbackChatId)
  if (chatId === '') return null
  const reasonKind = reasonKindOf(raw.reasonKind)
  const quarantinedAt = stampOf(raw.quarantinedAt)
  const lastAttemptAt = stampOf(raw.lastAttemptAt) ?? quarantinedAt ?? 0
  const resolvedQuarantinedAt = quarantinedAt ?? lastAttemptAt
  const ignoredAt = stampOf(raw.ignoredAt)
  const botName = textOf(raw.botName) || DEFAULT_BOT_NAME
  const botId = textOf(raw.botId)
  const sessionTitle = textOf(raw.sessionTitle)
  const rootCardId = textOf(raw.rootCardId)
  const rawReason = typeof raw.reasonText === 'string' ? raw.reasonText : ''
  const record: LegacyChatRecord = {
    chatId,
    botName,
    reasonKind,
    reasonText: sanitizeReasonText(rawReason, chatId),
    source: sourceOf(raw.source),
    attempts: countOf(raw.attempts),
    lastAttemptAt,
    quarantinedAt: resolvedQuarantinedAt,
  }
  if (botId !== '') record.botId = botId
  if (sessionTitle !== '') record.sessionTitle = sessionTitle
  if (rootCardId !== '') record.rootCardId = rootCardId
  if (ignoredAt !== null) record.ignoredAt = ignoredAt
  return record
}

/**
 * 清洗未知/脏数据为合法 store：丢弃没有 chatId 或非对象项，补默认值并把 reasonText 脱敏为纯中文。
 * 同时兼容 `Record<chatId, LegacyChatRecord>` 与遗留数组形态；坏数据绝不抛错。
 */
export function sanitizeLegacyChatStore(raw: unknown): LegacyChatStore {
  const next: LegacyChatStore = {}
  let entries: [string | undefined, unknown][]
  if (Array.isArray(raw)) {
    entries = raw.map((value) => [undefined, value])
  } else if (isRecord(raw)) {
    entries = Object.entries(raw)
  } else {
    return next
  }
  for (const [key, value] of entries) {
    if (!isRecord(value)) continue
    const record = normalizeRecord(value, key)
    if (!record) continue
    if (FORBIDDEN_KEYS.has(record.chatId)) continue
    next[record.chatId] = record
  }
  return next
}

/** 新增或整体替换一条遗留窗口记录（返回新 store，不修改入参）。 */
export function upsertLegacyChat(store: LegacyChatStore, record: LegacyChatRecord): LegacyChatStore {
  const normalized = normalizeRecord(record as unknown as Record<string, unknown>)
  if (!normalized || FORBIDDEN_KEYS.has(normalized.chatId)) return { ...store }
  return { ...store, [normalized.chatId]: normalized }
}

/** 移除一条遗留窗口记录（例如手动重测关闭成功后）。 */
export function removeLegacyChat(store: LegacyChatStore, chatId: string): LegacyChatStore {
  const next: LegacyChatStore = { ...store }
  delete next[chatId]
  return next
}

/** 忽略一条遗留窗口（持久隐藏），保留记录本身以便「恢复查看」。 */
export function ignoreLegacyChat(store: LegacyChatStore, chatId: string, now: number): LegacyChatStore {
  const existing = store[chatId]
  if (!existing) return { ...store }
  const stamp = stampOf(now) ?? stampOf(existing.ignoredAt) ?? 0
  return { ...store, [chatId]: { ...existing, ignoredAt: stamp } }
}

/** 恢复查看一条被忽略的遗留窗口：移除 `ignoredAt`。 */
export function restoreLegacyChat(store: LegacyChatStore, chatId: string): LegacyChatStore {
  const existing = store[chatId]
  if (!existing) return { ...store }
  const { ignoredAt: _ignoredAt, ...restored } = existing
  return { ...store, [chatId]: restored }
}

/** 投影为 `Snapshot.legacyWindows` 的最小展示字段（保留 store 插入顺序）。 */
export function toLegacyWindows(store: LegacyChatStore): LegacyWindowItem[] {
  const safe = sanitizeLegacyChatStore(store)
  return Object.values(safe).map((record) => {
    const item: LegacyWindowItem = {
      chatId: record.chatId,
      botName: record.botName,
      reasonKind: record.reasonKind,
      reasonText: record.reasonText,
      source: record.source,
      detectedAt: record.quarantinedAt,
      ignored: record.ignoredAt !== undefined,
    }
    if (record.botId) item.botId = record.botId
    if (record.sessionTitle) item.sessionTitle = record.sessionTitle
    if (record.rootCardId) item.rootCardId = record.rootCardId
    return item
  })
}

/** 当前被忽略的 chatId 列表（供 `Snapshot.legacyIgnoredChatIds` 持久回显）。 */
export function ignoredLegacyChatIds(store: LegacyChatStore): string[] {
  const safe = sanitizeLegacyChatStore(store)
  return Object.values(safe)
    .filter((record) => record.ignoredAt !== undefined)
    .map((record) => record.chatId)
}

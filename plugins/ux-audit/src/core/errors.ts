/**
 * The frozen error contract: one code set, one error class, one classifier.
 *
 * Everything above the drivers used to speak in bare `throw new Error('...')` strings, which the
 * MCP layer could only forward as free-form text — a client could not branch on "timed out" versus
 * "not found" without matching prose. This module freezes the shape those layers agree on:
 *
 *  - **One code per failure kind.** `UxAuditErrorCode` is the closed set a caller may switch on;
 *    {@link classifyToolError} maps the legacy 175 `throw new Error(...)` sites onto it by an
 *    ordered keyword rule, so no driver has to be rewritten for a machine-readable code.
 *  - **The readable message survives.** `error` keeps the original message verbatim, so existing
 *    domain-level `assert.throws(/.../)` assertions keep matching; the code is added beside it,
 *    never in place of it.
 *
 * The classifier's rules are ordered: the first match wins, so a message that mentions both a
 * generic word ("invalid") and a specific one ("unsupported") lands on the specific code.
 *
 * @module ux-audit/errors
 */

/** The stable machine codes a ux-audit failure carries. */
export type UxAuditErrorCode =
  | 'INVALID_ARGUMENT'
  | 'UNSUPPORTED_CAPABILITY'
  | 'NOT_FOUND'
  | 'TIMEOUT'
  | 'ABORTED'
  | 'NAVIGATION_FAILED'
  | 'ELEMENT_TREE_ERROR'
  | 'SESSION_BUSY'
  | 'INTERNAL_ERROR'

/**
 * The one error the plugin throws when it wants a specific code, stage or remedy hint.
 *
 * `instanceof UxAuditError` is reliable because `this.name` is set and the class extends `Error`
 * directly; the code travels as a field, not as a subclass per kind (which would fragment the
 * `catch` sites into a hierarchy nobody needs).
 */
export class UxAuditError extends Error {
  readonly code: UxAuditErrorCode
  readonly hint?: string
  readonly stage?: string
  readonly timeBudgetMs?: number

  constructor(
    code: UxAuditErrorCode,
    message: string,
    options?: { hint?: string; stage?: string; timeBudgetMs?: number; cause?: unknown },
  ) {
    super(message)
    this.name = 'UxAuditError'
    this.code = code
    this.hint = options?.hint
    this.stage = options?.stage
    this.timeBudgetMs = options?.timeBudgetMs
    if (options?.cause !== undefined) {
      // `cause` is not typed on every lib this plugin is compiled against; define it directly so a
      // wrapped error keeps its provenance without depending on `ErrorOptions`.
      Object.defineProperty(this, 'cause', { value: options.cause, writable: true, configurable: true })
    }
  }
}

/** The wire shape a tool result carries when a call failed. */
export type StructuredToolError = {
  ok: false
  code: UxAuditErrorCode
  error: string
  hint?: string
  stage?: string
  timeBudgetMs?: number
}

/** One ordered classification rule: the first rule whose any-pattern matches wins. */
type ClassifyRule = { readonly code: UxAuditErrorCode; readonly patterns: readonly RegExp[] }

/**
 * Ordered keyword rules mapping a legacy message onto a code.
 *
 * Order is load-bearing: ABORTED and TIMEOUT precede everything because a cancelled or timed-out
 * operation often also reads like a not-found; and UNSUPPORTED precedes INVALID because
 * `DESKTOP_UNSUPPORTED` carries both "unsupported" intent and words like "invalid" nearby.
 */
const CLASSIFY_RULES: readonly ClassifyRule[] = [
  {
    code: 'ABORTED',
    patterns: [/aborted/i, /cancelled/i, /canceled/i],
  },
  {
    code: 'TIMEOUT',
    // English only: a Chinese "超时" also appears inside the not-found hint ("空闲超时
    // idleTimeoutSec") the session prints when a run is gone, which is a NOT_FOUND, not a timeout.
    patterns: [/timed out/i, /\btimeout\b/i, /time budget/i],
  },
  {
    // Replay/navigation failures come early: a replay miss reads like "missing" and a connection
    // refusal often reads like "invalid", but both are navigation failures. Matching them before
    // the generic NOT_FOUND/INVALID rules is what keeps those messages on the right code.
    code: 'NAVIGATION_FAILED',
    patterns: [
      /replay could not serve/i,
      /replay\b.*\bmissing/i,
      /ERR_FAILED/i,
      /ECONNREFUSED/i,
      /ERR_CONNECTION_REFUSED/i,
      /ERR_NAME_NOT_RESOLVED/i,
      /net::ERR_/i,
      /navigation failed/i,
      /failed to navigate/i,
    ],
  },
  {
    code: 'NOT_FOUND',
    patterns: [/is not open/i, /no audit session/i, /not found/i, /nothing matched/i, /ENOENT/],
  },
  {
    code: 'UNSUPPORTED_CAPABILITY',
    patterns: [
      /only supported for targetType/i,
      /不支持/,
      /DESKTOP_UNSUPPORTED/,
      /Xcode/,
      /orca-computer-use/,
      /no booted iOS simulator/i,
    ],
  },
  {
    code: 'INVALID_ARGUMENT',
    patterns: [
      /must be/i,
      /missing/i,
      /exactly one of/i,
      /all of/i,
      /both "/,
      /out of range/i,
      /unknown probe/i,
      /needs an action/i,
      /"action"\s+is\s+required/i,
      /action\b.*\brequired/i,
      /pass "runId"/i,
      /needs a harPath/i,
      /invalid shape/i,
      /invalid/i,
      /必填/,
      /互斥/,
      /non-empty/i,
      /not valid JSON/i,
      /not a HAR/i,
      /not \.zip/i,
      /JSON object/i,
      /non-empty steps/i,
    ],
  },
  {
    code: 'ELEMENT_TREE_ERROR',
    patterns: [/element table unreadable/i, /元素树/, /idle state/i, /并非页面真实 0 元素/],
  },
  {
    code: 'SESSION_BUSY',
    patterns: [
      /shutting down/i,
      /is closing/i,
      /multiple runs/i,
      /runs are (?:already )?active/i,
      /max(?:imum)? runs/i,
      /too many runs/i,
      /slot\b.*\bfull/i,
      /no free slot/i,
      /满槽/,
    ],
  },
]

/**
 * Turn any thrown value into the structured error a tool result carries.
 *
 * A {@link UxAuditError} keeps its own code, message and fields untouched; anything else is
 * classified by {@link CLASSIFY_RULES} and falls back to `INTERNAL_ERROR`. The `error` text is
 * always the original readable message so existing assertions keep matching.
 *
 * @param error - whatever was thrown.
 * @returns the frozen structured error.
 */
export function classifyToolError(error: unknown): StructuredToolError {
  if (error instanceof UxAuditError) {
    const result: StructuredToolError = {
      ok: false,
      code: error.code,
      error: error.message || String(error),
    }
    if (error.hint !== undefined) result.hint = error.hint
    if (error.stage !== undefined) result.stage = error.stage
    if (error.timeBudgetMs !== undefined) result.timeBudgetMs = error.timeBudgetMs
    return result
  }

  const message = error instanceof Error ? error.message || String(error) : String(error)
  const isAbortError = error instanceof Error && error.name === 'AbortError'

  if (isAbortError) return { ok: false, code: 'ABORTED', error: message }

  for (const rule of CLASSIFY_RULES) {
    if (rule.patterns.some((pattern) => pattern.test(message))) {
      return { ok: false, code: rule.code, error: message }
    }
  }

  return { ok: false, code: 'INTERNAL_ERROR', error: message }
}

/**
 * Build the MCP error result for a failed call: the classified error serialised as its single
 * text block, flagged `isError`.
 *
 * @param error - whatever was thrown.
 * @returns the tool result envelope.
 */
export function formatToolErrorResult(error: unknown): {
  content: [{ type: 'text'; text: string }]
  isError: true
} {
  return {
    content: [{ type: 'text', text: JSON.stringify(classifyToolError(error)) }],
    isError: true,
  }
}

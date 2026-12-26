/**
 * The cancellation and time-budget primitives every layer shares.
 *
 * A tool call arrives with a caller-owned {@link AbortSignal} and, often, a `timeBudgetMs`. Three
 * rules make those two facts usable without leaking everywhere:
 *
 *  - **Deadlines live beside the signal, not on it.** `AbortSignal` is a host object; decorating
 *    it with extra fields would collide with anything else that touches it. The deadline a
 *    {@link withCallBudget} child carries is recorded in a module-local `WeakMap`, keyed by that
 *    child signal, so it disappears with the signal and no native object is mutated.
 *  - **Cancellation is a reason, not a boolean.** When a signal aborts, whichever
 *    {@link UxAuditError} it carries (ABORTED or TIMEOUT) is what the caller sees, so the code
 *    survives the trip through `Promise.race`.
 *  - **A losing racer never becomes an unhandled rejection.** {@link raceWithAbortAndTimeout}
 *    attaches a swallow-only handler to the original promise, so a timer that wins the race cannot
 *    leave the slower promise's later rejection unobserved — while the rejection handed to the
 *    caller is still the real one.
 *
 * @module ux-audit/abort
 */
import { UxAuditError } from './errors.ts'

/** Default budget for one in-page evaluation round-trip. */
export const DEFAULT_EVAL_TIMEOUT_MS = 10_000

/** Default budget for one screenshot capture (a full-page shot can outlast an eval). */
export const DEFAULT_CAPTURE_TIMEOUT_MS = 15_000

/** Hint shared by the ABORTED paths, so the model gets one consistent remedy. */
const ABORT_HINT = '请求已取消，可重试或确认 run 状态。'

/**
 * Deadlines attached to child signals by {@link withCallBudget}.
 *
 * Kept out of the `AbortSignal` object on purpose (see the module note); a `WeakMap` means an
 * entry is collected with its signal even if a caller never clears it.
 */
const signalDeadlines = new WeakMap<AbortSignal, number>()

/**
 * Read the deadline {@link withCallBudget} recorded for a signal, when there is one.
 *
 * @param signal - the child signal, or `undefined`.
 * @returns the absolute `Date.now()` deadline, or `undefined` when none was set.
 */
export function getSignalDeadline(signal: AbortSignal | undefined): number | undefined {
  return signal === undefined ? undefined : signalDeadlines.get(signal)
}

/**
 * Throw the signal's own reason if it has already aborted.
 *
 * @param signal - the call's signal, or `undefined` for an uncancellable call.
 * @param stage - which operation is being guarded, named in the synthesised error.
 * @throws the signal's `UxAuditError` reason, or a fresh ABORTED error.
 */
export function throwIfAborted(signal: AbortSignal | undefined, stage: string): void {
  if (!signal?.aborted) return
  if (signal.reason instanceof UxAuditError) throw signal.reason
  throw new UxAuditError('ABORTED', `ux_audit: aborted during ${stage}`, { stage, hint: ABORT_HINT })
}

/**
 * Resolve how long a nested operation may still run.
 *
 * When the signal carries a deadline (set by {@link withCallBudget}), the result is the smaller of
 * the caller's cap and the deadline remaining. No deadline means the cap stands as-is.
 *
 * @param signal - the call's signal, or `undefined`.
 * @param capMs - the caller's own budget for this operation.
 * @param stage - the operation name, named in any thrown TIMEOUT.
 * @returns the effective milliseconds still allowed.
 * @throws ABORTED when the signal already fired, TIMEOUT when the deadline has passed.
 */
export function resolveRemainingTimeoutMs(
  signal: AbortSignal | undefined,
  capMs: number,
  stage: string,
): number {
  throwIfAborted(signal, stage)
  const deadlineMs = getSignalDeadline(signal)
  if (deadlineMs === undefined) return capMs
  const remaining = deadlineMs - Date.now()
  if (remaining <= 0) {
    throw new UxAuditError('TIMEOUT', `ux_audit: ${stage} exceeded its time budget`, {
      stage,
      hint: '可稍后重试，或对慢页面显式提高 timeBudgetMs。',
    })
  }
  return Math.min(capMs, remaining)
}

/**
 * Run one operation under a composed cancellation + timeout budget.
 *
 * The callback receives a fresh child signal that aborts when either the parent aborts or the
 * budget expires; the callback must forward it to native/child work. The child's deadline is
 * recorded so a nested {@link resolveRemainingTimeoutMs} can shrink its own budget to what is left.
 *
 * @param parentSignal - the caller's signal, or `undefined`.
 * @param timeBudgetMs - the budget for this operation; `<= 0` means no timer.
 * @param stage - the operation name, named in thrown TIMEOUT/ABORTED errors.
 * @param run - receives the child signal and performs the work.
 * @returns whatever `run` resolves to.
 */
export async function withCallBudget<T>(
  parentSignal: AbortSignal | undefined,
  timeBudgetMs: number,
  stage: string,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  // An already-cancelled call must not start work at all: propagate the parent's reason (or a
  // fresh ABORTED) before creating a controller, timer, or running the callback.
  if (parentSignal?.aborted) {
    throw parentSignal.reason instanceof UxAuditError
      ? parentSignal.reason
      : new UxAuditError('ABORTED', `ux_audit: aborted during ${stage}`, { stage, hint: ABORT_HINT })
  }

  const controller = new AbortController()

  const onParentAbort = (): void => {
    controller.abort(
      parentSignal?.reason instanceof UxAuditError
        ? parentSignal.reason
        : new UxAuditError('ABORTED', `ux_audit: aborted during ${stage}`, { stage, hint: ABORT_HINT }),
    )
  }

  if (parentSignal !== undefined) parentSignal.addEventListener('abort', onParentAbort, { once: true })

  let timer: ReturnType<typeof setTimeout> | undefined
  if (timeBudgetMs > 0) {
    signalDeadlines.set(controller.signal, Date.now() + timeBudgetMs)
    timer = setTimeout(() => {
      controller.abort(
        new UxAuditError('TIMEOUT', `ux_audit: ${stage} timed out after ${timeBudgetMs}ms`, {
          stage,
          timeBudgetMs,
          hint: '页面响应过慢或已卡死；可缩小操作范围、传 screenshot: "none" 或调大 timeBudgetMs 后重试。',
        }),
      )
    }, timeBudgetMs)
  }

  try {
    const runPromise = run(controller.signal)
    // A work function that ignores its own signal must not defeat the budget: the timer and the
    // parent abort both fire on `controller.signal`, so race the work against that abort too.
    // Attach the swallow handler first — when the abort wins, `runPromise` is orphaned and may
    // reject later, which must never surface as an unhandled rejection.
    runPromise.catch(() => {})
    return await new Promise<T>((resolve, reject) => {
      let settled = false
      const onAbort = (): void => {
        if (settled) return
        settled = true
        reject(
          controller.signal.reason instanceof UxAuditError
            ? controller.signal.reason
            : new UxAuditError('ABORTED', `ux_audit: aborted during ${stage}`, { stage, hint: ABORT_HINT }),
        )
      }
      if (controller.signal.aborted) {
        onAbort()
        return
      }
      controller.signal.addEventListener('abort', onAbort, { once: true })
      runPromise.then(
        (value) => {
          if (settled) return
          settled = true
          controller.signal.removeEventListener('abort', onAbort)
          resolve(value)
        },
        (error) => {
          if (settled) return
          settled = true
          controller.signal.removeEventListener('abort', onAbort)
          reject(error)
        },
      )
    })
  } catch (error) {
    // If our budget/abort produced a UxAuditError reason, it is more specific than a generic
    // failure bubbling out of the work; prefer it unless the work already threw TIMEOUT/ABORTED.
    if (controller.signal.aborted && controller.signal.reason instanceof UxAuditError) {
      const reason = controller.signal.reason
      const alreadySpecific = error instanceof UxAuditError && (error.code === 'TIMEOUT' || error.code === 'ABORTED')
      if (!alreadySpecific) throw reason
    }
    throw error
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    if (parentSignal !== undefined) parentSignal.removeEventListener('abort', onParentAbort)
    signalDeadlines.delete(controller.signal)
  }
}

/**
 * Race one promise against the signal aborting and a timeout.
 *
 * Throws synchronously when the signal has already aborted (or the effective budget is already
 * spent) so a caller that forgot to check still fails fast; otherwise settles on whichever of the
 * promise, the abort event, or the timer wins.
 *
 * @param promise - the operation to race.
 * @param signal - the caller's signal, or `undefined`.
 * @param timeoutMs - the caller's budget; the effective value shrinks to any nested deadline.
 * @param stage - the operation name, named in thrown TIMEOUT/ABORTED errors.
 * @returns the value the raced promise resolves to.
 */
export function raceWithAbortAndTimeout<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
  timeoutMs: number,
  stage: string,
): Promise<T> {
  // Attach the swallow handler before anything that can throw synchronously below: a
  // pre-cancelled signal or an already-spent deadline rejects this call before a handler exists,
  // and the caller's original promise may still settle later — which must never become an
  // unhandled rejection. The raced result below still rejects with whichever racer settled first.
  promise.catch(() => {})

  throwIfAborted(signal, stage)
  const effectiveMs = resolveRemainingTimeoutMs(signal, timeoutMs, stage)
  if (effectiveMs <= 0) {
    throw new UxAuditError('TIMEOUT', `ux_audit: ${stage} timed out after ${effectiveMs}ms`, {
      stage,
      timeBudgetMs: effectiveMs,
      hint: '可稍后重试，或对慢页面显式提高 timeBudgetMs。',
    })
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined

  const abortPromise = new Promise<never>((_resolve, reject) => {
    if (signal === undefined) return
    onAbort = () => {
      try {
        throwIfAborted(signal, stage)
        reject(new UxAuditError('ABORTED', `ux_audit: aborted during ${stage}`, { stage, hint: ABORT_HINT }))
      } catch (error) {
        reject(error)
      }
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(
        new UxAuditError('TIMEOUT', `ux_audit: ${stage} timed out after ${effectiveMs}ms`, {
          stage,
          timeBudgetMs: effectiveMs,
          hint: '可稍后重试，或对慢页面显式提高 timeBudgetMs。',
        }),
      )
    }, effectiveMs)
  })

  return Promise.race([promise, abortPromise, timeoutPromise]).finally(() => {
    if (timer !== undefined) clearTimeout(timer)
    if (signal !== undefined && onAbort !== undefined) signal.removeEventListener('abort', onAbort)
  })
}

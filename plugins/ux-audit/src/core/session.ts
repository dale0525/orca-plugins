/**
 * The audit session: many live runs, each with its own driver, queue and idle timer.
 *
 * A run is a unit of isolation. Two bots auditing two pages at once must not fight over one
 * browser profile (`SingletonLock`), must not share one element table, and must not close each
 * other — so `ux_open` always creates a new driver and a new `runId`, and every other tool names
 * the run it acts on (implicitly only while exactly one is open).
 *
 * Everything a tool does goes through `exclusive(runId, …)`, not just `ux_open`/`ux_close`. A
 * session that let the other tools bypass the queue would allow an idle close to tear the driver
 * down mid-operation — deleting an `adb forward`, killing a `logcat` stream — while a probe was
 * still reading from it. One queue per run turns that race into a wait, and keeps two different
 * runs genuinely parallel.
 *
 * The idle timer is paused for the duration of every operation on its own run, not merely reset
 * before it: a 30-step mobile flow can run for over two minutes (each `uiautomator dump` is
 * ~2.7s), and a timer armed at the start would fire mid-flow and destroy the run the moment the
 * flow ended.
 *
 * The session holds no platform knowledge. It opens a driver through a factory the tool layer
 * supplies, closes it through the one idempotent `close()`, and disposes it on plugin shutdown.
 *
 * @module ux-audit/session
 */
import { randomUUID } from 'node:crypto'

import type {
  AuditDriver,
  CloseReason,
  DriverCallContext,
  ElementRef,
  ElementSnapshot,
  OpenOptions,
  OpenTarget,
  TargetDescriptor,
} from './driver.ts'
import type { HarSaveResult } from './har.ts'
import { throwIfAborted } from './abort.ts'

/**
 * Hard ceiling on concurrent runs.
 *
 * A bot that loops on `ux_open` without ever calling `ux_close` would otherwise start a browser
 * per iteration and exhaust the machine's memory; the limit is a constant rather than a setting
 * so it cannot be raised into the same failure by accident.
 */
export const MAX_CONCURRENT_RUNS = 16

/** What a run needs from its driver while it is live. */
export interface AuditRun {
  readonly runId: string
  readonly driver: AuditDriver
  /** The most recent element table, addressable by index. */
  elements: ElementRef[]
  /** Metadata about the last element-table read (truncation, staleness, sparsity). */
  tree: ElementSnapshot
  /** The last target descriptor, refreshed on open and after each action. */
  target: TargetDescriptor
  /** Monotonic capture counter so repeated screenshot file stems never collide. */
  shotSeq: number
  /** SHA-256 hashes of screenshots already inlined in this run, for ux_screenshot dedup. */
  inlineHashes: Set<string>
}

/** One live run plus the bookkeeping that keeps it isolated. */
interface RunSlot {
  readonly run: AuditRun
  queue: Promise<unknown>
  idleTimer: ReturnType<typeof setTimeout> | undefined
  closing: boolean
}

/** A factory that builds a fresh driver for one target kind. */
export type DriverFactory = (target: OpenTarget) => AuditDriver

/** The logger the session writes lifecycle lines to. */
export interface SessionLogger {
  info(message: string): void
  warn(message: string): void
}

/** What one close did, so the caller can report the run id and the HAR save. */
export type CloseOutcome = {
  readonly closed: boolean
  readonly runId: string
  /** The sanitised HAR, when one was requested and written. */
  readonly harSaved?: HarSaveResult
  /** Why the requested HAR could not be written; a run can close and still lose its capture. */
  readonly harError?: string
}

/** What one slot's teardown produced. */
type SlotClose = Pick<CloseOutcome, 'harSaved' | 'harError'>

/** Build one run id: sortable, filesystem-safe, unguessable enough to be unguessable. */
export function newRunId(): string {
  const stamp = new Date().toISOString().replace(/[-:.TZ]/gu, '').slice(0, 14)
  return `${stamp}-${randomUUID().slice(0, 8)}`
}

/** Hooks the owner of the session can register. */
export type AuditSessionOptions = {
  /**
   * Called after a run really closed, whatever asked for it.
   *
   * The tool layer uses this to refresh the status bar: an idle close happens with no tool call
   * behind it, so without this callback the status bar would keep saying "审计中" after the
   * browser is already gone.
   */
  onClose?(reason: CloseReason, runId: string): void
}

/** The one error a caller gets when it races plugin shutdown. */
function disposedError(): Error {
  return new Error('ux_audit: audit session is shutting down; cannot open a new target.')
}

/**
 * Owns every active run and serialises each run's operations.
 */
export class AuditSession {
  private readonly slots = new Map<string, RunSlot>()
  private disposed = false
  private disposePromise: Promise<void> | undefined
  private readonly pendingOpens = new Set<Promise<unknown>>()
  /** Opens still launching a driver; counted against `MAX_CONCURRENT_RUNS` with the live runs. */
  private inflightOpens = 0
  private readonly config: () => { idleTimeoutSec: number }
  private readonly logger: SessionLogger
  private readonly makeDriver: DriverFactory
  private readonly options: AuditSessionOptions

  /**
   * @param config - live config accessors.
   * @param logger - host logger for lifecycle lines.
   * @param makeDriver - builds a driver for a target kind.
   * @param options - lifecycle hooks (see {@link AuditSessionOptions}).
   */
  constructor(
    config: () => { idleTimeoutSec: number },
    logger: SessionLogger,
    makeDriver: DriverFactory,
    options: AuditSessionOptions = {},
  ) {
    this.config = config
    this.logger = logger
    this.makeDriver = makeDriver
    this.options = options
  }

  /**
   * The only active run, or undefined when nothing is open or several are.
   *
   * Several active runs have no single "current" one, and guessing would act on the wrong page.
   */
  current(): AuditRun | undefined {
    const open = this.openSlots()
    return open.length === 1 ? open[0]?.run : undefined
  }

  /** Every slot that is still usable; a slot whose idle close is queued is not. */
  private openSlots(): RunSlot[] {
    return [...this.slots.values()].filter((slot) => !slot.closing)
  }

  /** Every active run, in the order they were opened. */
  list(): AuditRun[] {
    return [...this.slots.values()].map((slot) => slot.run)
  }

  /** One run by id, if it is still open. */
  get(runId: string): AuditRun | undefined {
    return this.slots.get(runId)?.run
  }

  /** How many runs are live. */
  size(): number {
    return this.slots.size
  }

  /**
   * The run a call refers to.
   *
   * @param runId - the explicit run, when the caller named one.
   * @returns the run.
   * @throws when the id is unknown, nothing is open, or several runs are open and none was named.
   */
  resolve(runId?: string): AuditRun {
    const open = this.openSlots()
    if (runId !== undefined && runId !== '') {
      const slot = open.find((item) => item.run.runId === runId)
      if (slot === undefined) {
        const active = open.map((item) => item.run.runId)
        throw new Error(
          `ux_audit: run "${runId}" is not open (active runs: ${active.length === 0 ? 'none' : active.join(', ')}). `
          + 'Call ux_open to start a new run. （会话也可能因空闲超时 `idleTimeoutSec` 被自动关闭；可调大该设置，或重新 `ux_open`。）',
        )
      }
      return slot.run
    }
    if (open.length === 0) {
      throw new Error(
        'ux_audit: no audit session is open. Call ux_open first. '
        + '（会话也可能因空闲超时 `idleTimeoutSec` 被自动关闭；可调大该设置，或重新 `ux_open`。）',
      )
    }
    const only = open[0]
    if (open.length === 1 && only !== undefined) return only.run
    throw new Error(
      `ux_audit: multiple runs are active (${open.map((item) => item.run.runId).join(', ')}); pass "runId" explicitly to target one.`,
    )
  }

  /**
   * Run one operation on one run with exclusive access, its idle timer paused.
   *
   * @param runId - the run to act on; omitted only while exactly one is open.
   * @param body - the operation.
   * @returns whatever the operation returns.
   */
  async exclusive<T>(runId: string | undefined, body: (run: AuditRun) => Promise<T>): Promise<T> {
    const run = this.resolve(runId)
    const slot = this.slots.get(run.runId)
    if (slot === undefined) throw new Error(`ux_audit: run "${run.runId}" closed before the operation started.`)
    const queued = slot.queue.then(async () => {
      // The close that was queued ahead of this operation may already have torn the driver down
      // (`ux_close` sets `closing` before it waits), so a queued operation must re-check.
      if (slot.closing || !this.slots.has(slot.run.runId)) {
        throw new Error(`ux_audit: run "${slot.run.runId}" is closing; call ux_open to start a new one.`)
      }
      // Pause the countdown for the whole operation; restart it only if the run still exists.
      this.clearIdleTimer(slot)
      try {
        return await body(slot.run)
      } finally {
        if (!this.disposed && !slot.closing && this.slots.has(slot.run.runId)) this.armIdleTimer(slot)
      }
    })
    slot.queue = queued.catch(() => undefined)
    return queued
  }

  /**
   * Open a target as a brand-new run.
   *
   * A driver instance exists before `open()` resolves, so a dispose that lands during browser
   * launch or navigation must close that instance itself; the run was never registered, so
   * nothing else would.
   *
   * @param target - what to open.
   * @param options - viewport, headed, budget, colour scheme, profile and network mode.
   * @param call - the calling tool's context.
   * @returns the new run.
   */
  async open(target: OpenTarget, options: OpenOptions, call: DriverCallContext): Promise<AuditRun> {
    if (this.disposed) throw disposedError()
    // Opens that are still launching count too: twenty `ux_open` calls arriving together would
    // otherwise all pass a `slots.size` check and start twenty browsers before any registered.
    if (this.slots.size + this.inflightOpens >= MAX_CONCURRENT_RUNS) {
      throw new Error(
        `ux_audit: ${MAX_CONCURRENT_RUNS} runs are already active (${[...this.slots.keys()].join(', ')}); `
        + 'call ux_close on the ones you are done with before opening another.',
      )
    }
    this.inflightOpens += 1
    const operation = this.openInternal(target, options, call)
    this.pendingOpens.add(operation)
    void operation.then(
      () => this.pendingOpens.delete(operation),
      () => this.pendingOpens.delete(operation),
    )
    return operation
  }

  /** The open body, with disposal checks on both sides of the slow driver work. */
  private async openInternal(
    target: OpenTarget,
    options: OpenOptions,
    call: DriverCallContext,
  ): Promise<AuditRun> {
    // Released exactly once: as soon as the run is registered (so the cap never counts the same
    // open twice), or when the open failed.
    let released = false
    const release = (): void => {
      if (released) return
      released = true
      this.inflightOpens -= 1
    }
    try {
      if (this.disposed) throw disposedError()
      const driver = this.makeDriver(target)
      // One idempotent close regardless of which abort check fires, so a cancelled open never
      // double-closes (the abort throw below lands in the catch that also cleans up).
      let driverClosed = false
      const closeOnce = async (context: string): Promise<void> => {
        if (driverClosed) return
        driverClosed = true
        await this.cleanupDriver(driver, context)
      }
      let descriptor: TargetDescriptor
      let snapshot: ElementSnapshot
      try {
        descriptor = await driver.open(target, options, call)
        // A cancel that arrives while the browser is launching must not register the run: the
        // caller already gave up, so leaving it in `slots` would be an orphan holding a browser.
        if (call.signal?.aborted) {
          await closeOnce('closing a cancelled open')
          throwIfAborted(call.signal, 'open')
        }
        // A browser that opened but cannot be read is not a usable run: leaving it behind would
        // hold the process, the named profile lock, the temp profile/HAR directory and any
        // `adb forward`/`logcat` stream for the rest of the plugin's life.
        snapshot = await driver.readElements(call)
        // Same guard after the element read: a cancel that landed during `readElements` must also
        // close the driver and stay out of `slots`.
        if (call.signal?.aborted) {
          await closeOnce('closing a cancelled open')
          throwIfAborted(call.signal, 'open')
        }
      } catch (error) {
        await closeOnce('cleaning up a failed open')
        throw error
      }
      if (this.disposed) {
        await this.cleanupDriver(driver, 'closing during dispose')
        throw disposedError()
      }
      const run: AuditRun = {
        runId: newRunId(),
        driver,
        elements: snapshot.elements,
        tree: snapshot,
        target: descriptor,
        shotSeq: 0,
        inlineHashes: new Set<string>(),
      }
      const slot: RunSlot = { run, queue: Promise.resolve(), idleTimer: undefined, closing: false }
      this.slots.set(run.runId, slot)
      release()
      this.armIdleTimer(slot)
      this.logger.info(`ux-audit: opened ${target.targetType} as ${run.runId}`)
      return run
    } catch (error) {
      release()
      throw error
    }
  }

  /** Run a driver's one idempotent cleanup, reporting rather than swallowing a second failure. */
  private async cleanupDriver(driver: AuditDriver, context: string): Promise<void> {
    await driver.close('dispose').catch((error: unknown) => {
      this.logger.warn(`ux-audit: ${context}: ${String(error)}`)
    })
  }

  /**
   * Close one run and its driver.
   *
   * @param reason - why it closed; defaults to a user close.
   * @param runId - the run to close; omitted only while exactly one is open.
   * @returns whether a run was closed, which one, and what the HAR save did.
   * @throws when several runs are open and none was named, or the id is unknown.
   */
  async close(reason: CloseReason = 'user', runId?: string): Promise<CloseOutcome> {
    if (this.slots.size === 0) return { closed: false, runId: runId ?? '' }
    if (runId === undefined || runId === '') {
      if (this.slots.size > 1) {
        throw new Error(
          `ux_audit: ${this.slots.size} runs are active (${[...this.slots.keys()].join(', ')}); `
          + 'pass "runId", or "all": true to close every one of them.',
        )
      }
      const only = [...this.slots.values()][0]
      if (only === undefined) return { closed: false, runId: '' }
      return { closed: true, runId: only.run.runId, ...await this.requestClose(only, reason) }
    }
    const slot = this.slots.get(runId)
    if (slot === undefined) {
      throw new Error(`ux_audit: run "${runId}" is not open (active runs: ${[...this.slots.keys()].join(', ') || 'none'}).`)
    }
    return { closed: true, runId, ...await this.requestClose(slot, reason) }
  }

  /**
   * Close every open run.
   *
   * @param reason - why they closed.
   * @returns the ids that were closed and the last HAR save a run reported.
   */
  async closeAll(
    reason: CloseReason = 'user',
  ): Promise<{ closedRunIds: string[]; harSaved?: HarSaveResult; harError?: string }> {
    const slots = [...this.slots.values()]
    const results = await Promise.all(slots.map(async (slot) => ({
      runId: slot.run.runId,
      close: await this.requestClose(slot, reason),
    })))
    const harSaved = results.map((result) => result.close.harSaved).filter((item) => item !== undefined).at(-1)
    const harErrors = results.map((result) => result.close.harError).filter((item) => item !== undefined)
    return {
      closedRunIds: results.map((result) => result.runId),
      ...(harSaved === undefined ? {} : { harSaved }),
      ...(harErrors.length === 0 ? {} : { harError: harErrors.join('; ') }),
    }
  }

  /**
   * Close one slot, waiting for the operation in flight.
   *
   * A user/idle close is queued behind whatever the run is doing, so a `ux_close` that arrives
   * during `ux_run_flow` can no longer tear the driver down mid-step. `dispose` closes at once:
   * Orca gives `deactivate()` 1.5s and waiting for a long flow would blow that budget.
   */
  private async requestClose(slot: RunSlot, reason: CloseReason): Promise<SlotClose> {
    if (!this.slots.has(slot.run.runId)) return {}
    this.clearIdleTimer(slot)
    // Marked unusable before anything is queued: `exclusive` filters closing slots out at
    // `resolve`, so nothing new can queue behind a close that has already been requested.
    slot.closing = true
    if (reason === 'dispose') return await this.closeSlotBody(slot, reason)
    const closing = slot.queue.then(
      () => this.closeSlotBody(slot, reason),
      () => this.closeSlotBody(slot, reason),
    )
    slot.queue = closing.then(() => undefined, () => undefined)
    return await closing
  }

  /** Deregister one slot, close its driver and report what the teardown produced. */
  private async closeSlotBody(slot: RunSlot, reason: CloseReason): Promise<SlotClose> {
    // Deleting first makes this idempotent: a queued idle close and an explicit `ux_close` can
    // both reach here, and the second one finds nothing left to do.
    if (!this.slots.has(slot.run.runId)) return {}
    this.slots.delete(slot.run.runId)
    await slot.run.driver.close(reason).catch((error: unknown) => {
      this.logger.warn(`ux-audit: closing ${slot.run.runId} failed: ${String(error)}`)
    })
    const harSaved = slot.run.driver.getLastHarSave?.()
    const harError = slot.run.driver.getLastHarSaveError?.()
    try {
      this.options.onClose?.(reason, slot.run.runId)
    } catch (error) {
      this.logger.warn(`ux-audit: onClose hook failed: ${String(error)}`)
    }
    return {
      ...(harSaved === undefined ? {} : { harSaved }),
      ...(harError === undefined ? {} : { harError }),
    }
  }

  /**
   * Restart one run's idle countdown; no-op when the timer is disabled or the run is gone.
   *
   * @param runId - the run to touch; omitted only while exactly one is open.
   */
  touch(runId?: string): void {
    let run: AuditRun
    try {
      run = this.resolve(runId)
    } catch {
      return
    }
    const slot = this.slots.get(run.runId)
    if (slot === undefined) return
    this.clearIdleTimer(slot)
    this.armIdleTimer(slot)
  }

  /** Arm one run's idle timer. */
  private armIdleTimer(slot: RunSlot): void {
    if (this.disposed || slot.closing) return
    const seconds = this.config().idleTimeoutSec
    if (seconds <= 0) return
    slot.idleTimer = setTimeout(() => {
      // Mark the slot unusable before the close runs, so a call that lands in the same tick is
      // told the run is closing instead of reaching a driver that is about to be torn down.
      slot.closing = true
      slot.queue = slot.queue.then(() => this.closeSlotBody(slot, 'idle')).catch(() => undefined)
    }, seconds * 1000)
    slot.idleTimer.unref?.()
  }

  /** Close everything and stop accepting work; called from the plugin's deactivate. */
  async dispose(): Promise<void> {
    if (this.disposePromise !== undefined) return this.disposePromise
    this.disposed = true
    for (const slot of this.slots.values()) this.clearIdleTimer(slot)
    const pending = [...this.pendingOpens]
    this.disposePromise = (async () => {
      if (pending.length > 0) await Promise.allSettled(pending)
      await this.closeAll('dispose')
    })()
    return this.disposePromise
  }

  /** Whether dispose already ran, so a late call fails loudly instead of hanging. */
  isDisposed(): boolean {
    return this.disposed
  }

  /** Cancel one run's pending idle close. */
  private clearIdleTimer(slot: RunSlot): void {
    if (slot.idleTimer === undefined) return
    clearTimeout(slot.idleTimer)
    slot.idleTimer = undefined
  }
}

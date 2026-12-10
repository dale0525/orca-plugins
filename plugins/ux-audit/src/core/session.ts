/**
 * The audit session: one live run, one driver, one serialised queue.
 *
 * Everything a tool does goes through `exclusive`, not just `ux_open`/`ux_close`. A session that
 * let the other tools bypass the queue would allow an idle close or a cross-target switch to tear
 * the driver down mid-operation — deleting an `adb forward`, killing a `logcat` stream — while a
 * probe was still reading from it. One queue turns that race into a wait.
 *
 * The idle timer is paused for the duration of every operation, not merely reset before it: a
 * 30-step mobile flow can run for over two minutes (each `uiautomator dump` is ~2.7s), and a
 * timer armed at the start would fire mid-flow and queue a close that destroys the run the moment
 * the flow ends.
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
}

/** A factory that builds a fresh driver for one target kind. */
export type DriverFactory = (target: OpenTarget) => AuditDriver

/** The logger the session writes lifecycle lines to. */
export interface SessionLogger {
  info(message: string): void
  warn(message: string): void
}

/** Build one run id: sortable, filesystem-safe, unguessable enough to be unguessable. */
export function newRunId(): string {
  const stamp = new Date().toISOString().replace(/[-:.TZ]/gu, '').slice(0, 14)
  return `${stamp}-${randomUUID().slice(0, 8)}`
}

/** Hooks the owner of the session can register. */
export type AuditSessionOptions = {
  /**
   * Called after `close()` really closed a run, whatever asked for it.
   *
   * The tool layer uses this to refresh the status bar: an idle close happens with no tool call
   * behind it, so without this callback the status bar would keep saying "审计中" after the
   * browser is already gone.
   */
  onClose?(reason: CloseReason): void
}

/** The one error a caller gets when it races plugin shutdown. */
function disposedError(): Error {
  return new Error('ux_audit: audit session is shutting down; cannot open a new target.')
}

/**
 * Owns the single active run and serialises every operation that touches it.
 */
export class AuditSession {
  private run: AuditRun | undefined
  private idleTimer: ReturnType<typeof setTimeout> | undefined
  private queue: Promise<unknown> = Promise.resolve()
  private disposed = false
  private disposePromise: Promise<void> | undefined
  private readonly pendingOpens = new Set<Promise<unknown>>()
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

  /** The active run, or undefined when nothing is open. */
  current(): AuditRun | undefined {
    return this.run
  }

  /**
   * Run one operation with exclusive access, idle timer paused for its duration.
   *
   * @param body - the operation.
   * @returns whatever the operation returns.
   */
  exclusive<T>(body: () => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      // Pause the countdown for the whole operation; restart it only if a run still exists and
      // the session is not disposed.
      this.clearIdleTimer()
      try {
        return await body()
      } finally {
        if (!this.disposed && this.run !== undefined) this.touch()
      }
    })
    this.queue = run.catch(() => undefined)
    return run
  }

  /**
   * Open a target, switching drivers when the target kind changes.
   *
   * @param target - what to open.
   * @param options - viewport, headed, budget.
   * @param call - the calling tool's context.
   * @returns the new run.
   */
  async open(target: OpenTarget, options: OpenOptions, call: DriverCallContext): Promise<AuditRun> {
    if (this.disposed) throw disposedError()
    const operation = this.openInternal(target, options, call)
    this.pendingOpens.add(operation)
    void operation.then(
      () => this.pendingOpens.delete(operation),
      () => this.pendingOpens.delete(operation),
    )
    return operation
  }

  /**
   * The open body, with disposal checks on both sides of the slow driver work.
   *
   * A driver instance exists before `open()` resolves, so a dispose that lands during browser
   * launch or navigation must close that instance itself; the serial queue alone would only see
   * it after the run was assigned.
   */
  private async openInternal(
    target: OpenTarget,
    options: OpenOptions,
    call: DriverCallContext,
  ): Promise<AuditRun> {
    if (this.disposed) throw disposedError()
    // A same-kind reopen keeps the driver (its own `open` reuses the page/window); a different
    // kind closes the old driver first so it releases its resources.
    if (this.run !== undefined && this.run.driver.kind !== target.targetType) {
      const previous = this.run.driver
      this.run = undefined
      await previous.close('switch').catch(() => undefined)
    }

    if (this.run !== undefined) {
      const descriptor = await this.run.driver.open(target, options, call)
      const snapshot = await this.run.driver.readElements(call)
      if (this.disposed) {
        const driver = this.run.driver
        this.run = undefined
        await driver.close('dispose').catch((error: unknown) => {
          this.logger.warn(`ux-audit: closing during dispose failed: ${String(error)}`)
        })
        throw disposedError()
      }
      this.run.target = descriptor
      this.run.elements = snapshot.elements
      this.run.tree = snapshot
      return this.run
    }

    const driver = this.makeDriver(target)
    if (this.disposed) {
      await driver.close('dispose').catch((error: unknown) => {
        this.logger.warn(`ux-audit: closing during dispose failed: ${String(error)}`)
      })
      throw disposedError()
    }
    const descriptor = await driver.open(target, options, call)
    const snapshot = await driver.readElements(call)
    if (this.disposed) {
      await driver.close('dispose').catch((error: unknown) => {
        this.logger.warn(`ux-audit: closing during dispose failed: ${String(error)}`)
      })
      throw disposedError()
    }
    const run: AuditRun = {
      runId: newRunId(),
      driver,
      elements: snapshot.elements,
      tree: snapshot,
      target: descriptor,
      shotSeq: 0,
    }
    this.run = run
    this.logger.info(`ux-audit: opened ${target.targetType} as ${run.runId}`)
    return run
  }

  /**
   * Close the active run and its driver.
   *
   * @param reason - why it closed; defaults to a user close.
   * @param runId - close only this run; omit to close whatever is open.
   * @returns whether a run was closed.
   */
  async close(reason: CloseReason = 'user', runId?: string): Promise<boolean> {
    this.clearIdleTimer()
    const run = this.run
    if (run === undefined) return false
    if (runId !== undefined && runId !== '' && runId !== run.runId) return false
    this.run = undefined
    await run.driver.close(reason).catch((error: unknown) => {
      this.logger.warn(`ux-audit: closing ${run.runId} failed: ${String(error)}`)
    })
    try {
      this.options.onClose?.(reason)
    } catch (error) {
      this.logger.warn(`ux-audit: onClose hook failed: ${String(error)}`)
    }
    return true
  }

  /** Restart the idle countdown; no-op when the timer is disabled or nothing is open. */
  touch(): void {
    this.clearIdleTimer()
    if (this.disposed || this.run === undefined) return
    const seconds = this.config().idleTimeoutSec
    if (seconds <= 0) return
    this.idleTimer = setTimeout(() => {
      void this.exclusive(() => this.close('idle'))
    }, seconds * 1000)
    this.idleTimer.unref?.()
  }

  /** Close everything and stop accepting work; called from the plugin's deactivate. */
  async dispose(): Promise<void> {
    if (this.disposePromise !== undefined) return this.disposePromise
    this.disposed = true
    this.clearIdleTimer()
    const pending = [...this.pendingOpens]
    this.disposePromise = (async () => {
      if (pending.length > 0) await Promise.allSettled(pending)
      await this.exclusive(() => this.close('dispose'))
    })()
    return this.disposePromise
  }

  /** Whether dispose already ran, so a late call fails loudly instead of hanging. */
  isDisposed(): boolean {
    return this.disposed
  }

  /** Cancel a pending idle close. */
  private clearIdleTimer(): void {
    if (this.idleTimer === undefined) return
    clearTimeout(this.idleTimer)
    this.idleTimer = undefined
  }
}

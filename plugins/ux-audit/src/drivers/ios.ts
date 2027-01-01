/**
 * L3b: the iOS driver, gated on a working `xcrun simctl`.
 *
 * The base layer needs only `simctl` (discovery, launch, screenshot, log). The control tree and
 * interaction need `idb`; without it the driver runs read-only and declares no actions, honestly,
 * rather than failing at the first tap.
 *
 * The gate reports why it failed, because the two reasons are different problems: a non-macOS host
 * can never run it, and a Mac without full Xcode needs an install. A bare "unsupported" would send
 * the person looking in the wrong place.
 *
 * @module ux-audit/drivers/ios
 */
import type { UxAuditConfig } from '../core/config.ts'
import type {
  ActionRequest,
  ActionResult,
  AuditDriver,
  CaptureResult,
  DriverCallContext,
  DriverCapabilities,
  DriverShotOptions,
  ElementRef,
  ElementSnapshot,
  Expectation,
  Finding,
  InconclusiveItem,
  OpenOptions,
  OpenTarget,
  ProbeName,
  ProbeReport,
  StressOutcome,
  StressRequest,
  TargetDescriptor,
} from '../core/driver.ts'
import { MAX_ELEMENTS_PER_TABLE } from '../core/driver.ts'
import { throwIfAborted } from '../core/abort.ts'
import { processes } from '../core/process.ts'

/** The base iOS probe set (needs idb for most; touch-target via the tree). */
const IOS_PROBES: readonly ProbeName[] = ['touch-target']

/**
 * Read PNG dimensions from the IHDR chunk.
 *
 * @param data - encoded PNG bytes.
 * @returns the width and height, or zeros when the header is unknown.
 */
function readPngSize(data: Buffer): { width: number; height: number } {
  if (data.length > 24 && data.readUInt32BE(0) === 0x89504e47) {
    return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) }
  }
  return { width: 0, height: 0 }
}

/** Whether `idb` is installed. */
async function hasIdb(signal?: AbortSignal): Promise<boolean> {
  throwIfAborted(signal, 'iOS idb check')
  try {
    await processes.run('idb', ['--version'], { timeoutMs: 5_000, ...(signal === undefined ? {} : { signal }) })
    return true
  } catch {
    throwIfAborted(signal, 'iOS idb check')
    return false
  }
}

/** Resolve a point from explicit coords or an element. */
function resolvePoint(request: ActionRequest, elements: readonly ElementRef[]): { x: number; y: number } {
  if (request.x !== undefined && request.y !== undefined) return { x: request.x, y: request.y }
  if (request.target !== undefined) {
    const numeric = Number(request.target)
    const element = Number.isInteger(numeric) && String(numeric) === request.target
      ? elements[numeric]
      : elements.find((entry) => entry.name.includes(request.target as string))
    if (element === undefined) throw new Error(`ux_audit: target "${request.target}" is not in the element table.`)
    return { x: element.rect.x + element.rect.width / 2, y: element.rect.y + element.rect.height / 2 }
  }
  throw new Error('ux_audit: action needs a target or x/y coordinates.')
}

/** The iOS driver (simulator, `simctl` base + optional `idb`). */
export class IosDriver implements AuditDriver {
  readonly kind = 'ios' as const
  readonly capabilities: DriverCapabilities = {
    fullPageScreenshot: false,
    clipScreenshot: false,
    viewportResize: false,
    probes: IOS_PROBES,
    actions: [],
    stressModes: [],
    networkCounting: false,
  }

  private readonly options: { config: () => UxAuditConfig; logger: { info(m: string): void; warn(m: string): void } }
  private udid: string | undefined
  private bundleId = ''
  /** Displayed coordinate frame, set by `syncShotFrame` (may be a downscaled inline preview). */
  private shotWidth = 0
  private shotHeight = 0
  /** Raw simulator screenshot pixel size, used to map frame points back for `idb`. */
  private captureWidth = 0
  private captureHeight = 0
  private hasIdb = false

  constructor(options: { config: () => UxAuditConfig; logger: { info(m: string): void; warn(m: string): void } }) {
    this.options = options
  }

  /**
   * Whether `simctl` is usable here; the whole driver's gate.
   *
   * @returns whether an iOS simulator can be driven.
   */
  static async isAvailable(signal?: AbortSignal): Promise<boolean> {
    if (process.platform !== 'darwin') return false
    throwIfAborted(signal, 'iOS availability check')
    try {
      await processes.run('xcrun', ['--find', 'simctl'], { timeoutMs: 5_000, ...(signal === undefined ? {} : { signal }) })
      return true
    } catch {
      throwIfAborted(signal, 'iOS availability check')
      return false
    }
  }

  async open(target: OpenTarget, _options: OpenOptions, call: DriverCallContext): Promise<TargetDescriptor> {
    throwIfAborted(call.signal, 'open')
    if (process.platform !== 'darwin') {
      throw new Error(`ux_audit: iOS 模拟器审计仅支持 macOS（当前平台：${process.platform}）。`)
    }
    if (!(await IosDriver.isAvailable(call.signal))) {
      throw new Error('ux_audit: iOS 审计需要完整 Xcode（xcrun simctl 不可用）。请安装 Xcode 并执行 xcode-select 指向它。')
    }
    this.udid = await this.resolveDevice(call.signal)
    this.bundleId = target.bundleId ?? ''
    this.hasIdb = await hasIdb(call.signal)
    if (this.bundleId !== '') await this.simctl(['launch', this.udid, this.bundleId], call.signal).catch(() => undefined)
    throwIfAborted(call.signal, 'open')
    return this.describeTarget()
  }

  async screenshot(options: DriverShotOptions, call: DriverCallContext): Promise<CaptureResult> {
    throwIfAborted(call.signal, 'screenshot')
    const udid = this.requireUdid()
    const { stdout } = await processes.run('xcrun', ['simctl', 'io', udid, 'screenshot', '--type=png', '-'], { signal: call.signal })
    const png = stdout
    const size = readPngSize(png)
    // Keep the raw capture space for element rects; the displayed frame is updated only when a
    // new image is actually returned to the caller (see syncShotFrame).
    this.captureWidth = size.width
    this.captureHeight = size.height
    void options
    return {
      shots: [{ data: png, mediaType: 'image/png', width: size.width, height: size.height }],
      pageWidth: size.width,
      pageHeight: size.height,
      scale: 1,
      split: false,
    }
  }

  syncShotFrame(width: number, height: number): void {
    this.shotWidth = width
    this.shotHeight = height
  }

  async readElements(call: DriverCallContext): Promise<ElementSnapshot> {
    throwIfAborted(call.signal, 'readElements')
    if (!this.hasIdb) return { elements: [], truncated: false, treeSparse: true }
    const udid = this.requireUdid()
    try {
      const { stdout } = await processes.run('idb', ['ui', 'describe-all', '--json', '--udid', udid], { signal: call.signal })
      const parsed = JSON.parse(stdout.toString('utf8')) as {
        type?: string
        label?: string
        frame?: { x: number; y: number; width: number; height: number }
      }[]
      const mapped = parsed.map((entry, index): ElementRef => ({
        index,
        role: entry.type ?? 'element',
        name: (entry.label ?? '').slice(0, 60),
        selector: `ios:${index}`,
        // Stored in the single raw capture/logical source space; tool output projects it once.
        rect: entry.frame ?? { x: 0, y: 0, width: 0, height: 0 },
      }))
      const total = mapped.length
      return {
        elements: mapped.slice(0, MAX_ELEMENTS_PER_TABLE),
        truncated: total > MAX_ELEMENTS_PER_TABLE,
        treeSparse: total <= 2,
      }
    } catch {
      throwIfAborted(call.signal, 'readElements')
      return { elements: [], truncated: false, treeSparse: true }
    }
  }

  async probe(checkNames: readonly ProbeName[], call: DriverCallContext): Promise<ProbeReport> {
    const findings: Finding[] = []
    const inconclusive: InconclusiveItem[] = []
    if (checkNames.includes('touch-target')) {
      const tree = await this.readElements(call)
      for (const element of tree.elements) {
        // iOS HIG: 44x44 pt.
        if (element.rect.width < 44 || element.rect.height < 44) {
          findings.push({
            probe: 'touch-target',
            severity: 'P1',
            title: '触控热区过小',
            selector: element.selector,
            detail: {
              width: Math.round(element.rect.width),
              height: Math.round(element.rect.height),
              minPt: 44,
              text: element.name,
            },
          })
        }
      }
    }
    const others = checkNames.filter((name) => name !== 'touch-target')
    if (others.length > 0) {
      inconclusive.push(...others.map((probe) => ({
        probe,
        reason: 'iOS 模拟器驱动能力有限（需 idb 控件树），该项请结合截图复核',
        count: 1,
      })))
    }
    return { findings, inconclusive, truncated: 0 }
  }

  async act(request: ActionRequest, elements: readonly ElementRef[], call: DriverCallContext): Promise<ActionResult> {
    throwIfAborted(call.signal, 'act')
    if (request.action === 'read') {
      throw new Error('ux_audit: iOS 驱动不支持结构化只读状态（read）；read 仅 Web/CDP 目标可用。')
    }
    if (request.action === 'scroll') {
      throw new Error('ux_audit: iOS 驱动不支持滚轮滚动（含坐标 x/y）；请使用 swipe 或改用 Web/CDP 目标。')
    }
    if (!this.hasIdb) throw new Error('ux_audit: iOS 交互需要安装 idb；当前仅有只读截屏与日志能力。')
    const udid = this.requireUdid()
    if (request.action === 'click' || request.action === 'fill') {
      const point = request.x !== undefined && request.y !== undefined
        ? this.toCapturePoint({ x: request.x, y: request.y })
        : resolvePoint(request, elements)
      await processes.run('idb', ['ui', 'tap', '--udid', udid, String(point.x), String(point.y)], { signal: call.signal })
      if (request.action === 'fill' && request.value !== undefined) {
        throwIfAborted(call.signal, 'act')
        await processes.run('idb', ['ui', 'text', '--udid', udid, request.value], { signal: call.signal })
      }
      return { target: request.target ?? 'tap', changed: true }
    }
    throw new Error(`ux_audit: action "${request.action}" is not supported by the iOS driver.`)
  }

  async stress(
    _request: StressRequest,
    _elements: readonly ElementRef[],
    _call: DriverCallContext,
  ): Promise<StressOutcome> {
    return {
      observation: {},
      findings: [],
      inconclusive: [{ probe: 'stress', reason: 'iOS 模拟器驱动不支持该压测', count: 1 }],
    }
  }

  async checkExpectation(_expect: Expectation, call: DriverCallContext): Promise<string | undefined> {
    throwIfAborted(call.signal, 'checkExpectation')
    return undefined
  }

  projectElements(elements: readonly ElementRef[]): ElementRef[] {
    if (
      this.captureWidth <= 0 || this.captureHeight <= 0
      || this.shotWidth <= 0 || this.shotHeight <= 0
      || (this.shotWidth === this.captureWidth && this.shotHeight === this.captureHeight)
    ) {
      return elements as ElementRef[]
    }
    const sx = this.shotWidth / this.captureWidth
    const sy = this.shotHeight / this.captureHeight
    return elements.map((element) => ({
      ...element,
      rect: {
        x: Math.round(element.rect.x * sx),
        y: Math.round(element.rect.y * sy),
        width: Math.round(element.rect.width * sx),
        height: Math.round(element.rect.height * sy),
      },
    }))
  }

  /** Map a point in the displayed frame back to raw capture pixels for `idb ui tap`. */
  private toCapturePoint(point: { x: number; y: number }): { x: number; y: number } {
    if (this.shotWidth <= 0 || this.shotHeight <= 0 || this.captureWidth <= 0 || this.captureHeight <= 0) {
      return point
    }
    return {
      x: Math.round((point.x * this.captureWidth) / this.shotWidth),
      y: Math.round((point.y * this.captureHeight) / this.shotHeight),
    }
  }

  describeTarget(): TargetDescriptor {
    const width = this.shotWidth > 0 ? this.shotWidth : this.captureWidth
    const height = this.shotHeight > 0 ? this.shotHeight : this.captureHeight
    return {
      targetLabel: this.bundleId !== '' ? `${this.udid ?? ''}/${this.bundleId}` : this.udid ?? '',
      title: this.bundleId !== '' ? this.bundleId : null,
      url: null,
      viewport: `${width}x${height}`,
      docWidth: width,
      docHeight: height,
      overflowX: null,
    }
  }

  async close(_reason?: string): Promise<void> {
    this.udid = undefined
  }

  /** Select the single booted simulator, refusing ambiguity. */
  private async resolveDevice(signal?: AbortSignal): Promise<string> {
    throwIfAborted(signal, 'resolveDevice')
    const { stdout } = await processes.run('xcrun', ['simctl', 'list', 'devices', 'booted', '--json'], signal === undefined ? {} : { signal })
    const parsed = JSON.parse(stdout.toString('utf8')) as {
      devices: Record<string, { udid: string; name: string; state: string }[]>
    }
    const booted = Object.values(parsed.devices).flat().filter((device) => device.state === 'Booted')
    if (booted.length === 0) throw new Error('ux_audit: no booted iOS simulator. Boot one with `xcrun simctl boot`.')
    if (booted.length > 1) {
      throw new Error(`ux_audit: multiple booted simulators (${booted.map((d) => d.udid).join(', ')}); boot exactly one.`)
    }
    const udid = booted[0]?.udid
    if (udid === undefined) throw new Error('ux_audit: simulator selection failed.')
    return udid
  }

  private requireUdid(): string {
    if (this.udid === undefined) {
      throw new Error('ux_audit: no iOS simulator is open. Call ux_open with targetType "ios" first.')
    }
    return this.udid
  }

  private async simctl(args: readonly string[], signal?: AbortSignal): Promise<{ stdout: string }> {
    throwIfAborted(signal, 'simctl')
    const { stdout } = await processes.run('xcrun', ['simctl', ...args], signal === undefined ? {} : { signal })
    return { stdout: stdout.toString('utf8') }
  }
}

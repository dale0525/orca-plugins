/**
 * L3a: the Android driver, over `adb`.
 *
 * Three things make this file's shape non-obvious, each learned from measurement:
 *
 *  - **`adb shell` re-parses its argument on the device.** `execFile` only stops the *host* shell;
 *    `adb shell` concatenates its args into one string the device's `/bin/sh` runs. So every value
 *    that enters the device shell is constrained by a per-field whitelist (no leading `-`, no
 *    `..`, no `/` where a name is expected) and free text is single-quoted with `'` escaped and
 *    spaces encoded as `%s`. This is what stops `'; rm -rf /` from becoming a second command.
 *  - **The screenshot's pixel space is the only coordinate space.** A capture is
 *    `adb exec-out screencap -p`; the store may downscale it, so the tool layer feeds the final
 *    size back through `syncShotFrame`, and every tap/swipe is reverse-mapped from that size to
 *    the current rotation's effective display size. Skipping this drifts the bottom-right corner
 *    on 1440p phones.
 *  - **A tree dump costs ~2.7s.** So the dump has a 12s timeout, a stale-tree fallback, and a
 *    `refreshTree: false` opt-out for flow steps that do not need the tree.
 *
 * Every subprocess goes through `core/process.ts`, so `windowsHide` is always set (no console
 * window flashing on Windows), an `adb.cmd`/`adb.bat` shim is wrapped in `cmd.exe`, and the
 * `logcat` stream is killed as a process tree rather than as one process.
 *
 * @module ux-audit/drivers/android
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
  ElementReadOptions,
  ElementSnapshot,
  Expectation,
  Finding,
  InconclusiveItem,
  OpenOptions,
  OpenTarget,
  ProbeName,
  ProbeOptions,
  ProbeReport,
  StressOutcome,
  StressRequest,
  TargetDescriptor,
} from '../core/driver.ts'
import { MAX_ELEMENTS_PER_TABLE } from '../core/driver.ts'
import { resolveAdbBin } from '../core/home.ts'
import { processes, validateDeviceId } from '../core/process.ts'
import type { ChildLike } from '../core/process.ts'
import {
  DEFAULT_OVERLAP_RATIO,
  DEFAULT_TOLERANCE,
  inconclusiveFor,
  probeOverflow,
  probeOverlap,
} from '../core/probes/geometry.ts'
import type { ControlNode, GeometryPolicy } from '../core/probes/geometry.ts'
import { logFindings, MAX_LOG_EVENTS, parseLogLine } from '../core/probes/logcat.ts'
import type { LogEvent } from '../core/probes/logcat.ts'
import { readEncodedSize } from '../core/shots.ts'

/** Read the screenshot as PNG bytes straight from stdout. */
const SCREENCAP = ['exec-out', 'screencap', '-p']
/** Tree dump; `/dev/tty` works on most devices, with a file fallback. */
const DUMP_TTY = ['exec-out', 'uiautomator', 'dump', '/dev/tty']
/** Fallback dump path; a constant, never derived from input. */
const DUMP_FILE = '/data/local/tmp/ux-audit-ui.xml'
/** Tree dump timeout; measured single-dump baseline is ~2.7s, and the device idle cap is ~10s. */
const DEFAULT_DUMP_TIMEOUT_MS = 12_000
/** Hard ceiling for a caller-supplied dump timeout, so one slow device cannot stall a run. */
const MAX_DUMP_TIMEOUT_MS = 60_000

/**
 * Resolve the effective Android dump timeout, clamped to the 60s ceiling.
 *
 * @param requested - the caller-supplied `dumpTimeoutMs`, if any.
 * @returns the timeout in milliseconds.
 */
export function resolveDumpTimeoutMs(requested?: number): number {
  return Math.min(requested ?? DEFAULT_DUMP_TIMEOUT_MS, MAX_DUMP_TIMEOUT_MS)
}

/** Fields entering the device shell, each constrained by its own shape. */
const PACKAGE_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/u

/** The closed keyevent mapping; no arbitrary string reaches `input keyevent`. */
const KEYEVENTS: Record<string, string> = {
  Back: 'KEYCODE_BACK',
  Home: 'KEYCODE_HOME',
  Enter: 'KEYCODE_ENTER',
  Tab: 'KEYCODE_TAB',
  Escape: 'KEYCODE_ESCAPE',
  Delete: 'KEYCODE_DEL',
  MoveEnd: 'KEYCODE_MOVE_END',
  DpadUp: 'KEYCODE_DPAD_UP',
  DpadDown: 'KEYCODE_DPAD_DOWN',
  DpadLeft: 'KEYCODE_DPAD_LEFT',
  DpadRight: 'KEYCODE_DPAD_RIGHT',
}

/** Native probes the Android driver can decide. */
const ANDROID_PROBES: readonly ProbeName[] = [
  'overflow', 'truncation', 'overlap', 'contrast', 'focus', 'console', 'touch-target', 'safe-area',
]

/** Probes whose verdict depends on reading the control tree; a failed dump makes them inconclusive. */
const TREE_DEPENDENT_PROBES: readonly ProbeName[] = ['overflow', 'overlap', 'touch-target', 'safe-area', 'focus']

/** Geometry policy for the Android control tree. */
const POLICY: GeometryPolicy = {
  menuRoles: [],
  containerRoles: [],
  tolerance: DEFAULT_TOLERANCE,
  overlapRatio: DEFAULT_OVERLAP_RATIO,
}

/** One parsed uiautomator node. */
export type UiNode = {
  readonly index: number
  readonly text: string
  readonly contentDesc: string
  readonly resourceId: string
  readonly className: string
  readonly bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  readonly clickable: boolean
  readonly focusable: boolean
  readonly enabled: boolean
  readonly focused: boolean
  readonly password: boolean
  readonly parentIndex?: number
}

/** A device screen geometry snapshot. */
type Screen = {
  readonly rotation: number
  readonly effWidth: number
  readonly effHeight: number
  readonly density: number
}

/** One control-tree read: nodes plus timing, and why it failed when it did. */
type TreeDump = {
  readonly nodes: UiNode[]
  readonly dumpMs: number
  readonly stale?: boolean
  readonly treeError?: string
}

/** What the driver factory carries in. */
export interface AndroidDriverOptions {
  readonly config: () => UxAuditConfig
  readonly logger: { info(message: string): void; warn(message: string): void }
}

/**
 * Encode free text for `adb shell input text` without letting it escape the device shell.
 *
 * Rejects control characters (which can terminate or split a command) and a leading `-` (option
 * injection), then single-quotes the value with the inner quote escaped `'\''` and spaces encoded
 * as `%s` (which `input text` decodes). Literal `%s` is rejected because it would be silently
 * turned into a space.
 *
 * @param value - the text to type.
 * @returns the shell-safe argument.
 * @throws when the text cannot be typed safely.
 */
export function encodeInputText(value: string): string {
  if (/[\x00-\x1f\x7f]/u.test(value)) throw new Error('ux_audit: input text contains control characters.')
  if (value.includes('%s')) throw new Error('ux_audit: input text with literal "%s" cannot be typed safely.')
  if (value.startsWith('-')) throw new Error('ux_audit: input text with a leading "-" cannot be typed safely.')
  const escaped = value.replace(/'/gu, `'\\''`).replace(/ /gu, '%s')
  return `'${escaped}'`
}

/** Validate a package/bundle identifier. */
export function assertPackage(pkg: string): string {
  if (!PACKAGE_RE.test(pkg)) throw new Error(`ux_audit: package "${pkg}" has an invalid shape.`)
  return pkg
}

/**
 * Parse a `bounds="[x1,y1][x2,y2]"` into a rectangle.
 *
 * @param value - the bounds string (with or without the surrounding attribute).
 * @returns the rectangle, or a zero rectangle when it cannot be parsed.
 */
export function parseBounds(value: string): { x: number; y: number; width: number; height: number } {
  const match = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/u.exec(value)
  if (match === null) return { x: 0, y: 0, width: 0, height: 0 }
  const x1 = Number(match[1])
  const y1 = Number(match[2])
  const x2 = Number(match[3])
  const y2 = Number(match[4])
  return { x: x1, y: y1, width: Math.max(0, x2 - x1), height: Math.max(0, y2 - y1) }
}

/** Read one XML attribute value. */
function attr(attrs: string, name: string): string {
  const match = new RegExp(`\\b${name}="([^"]*)"`, 'u').exec(attrs)
  return match === null ? '' : (match[1] ?? '')
}

/**
 * Parse a uiautomator hierarchy XML into nodes with real parent indices.
 *
 * Truncates at `</hierarchy>` first: `/dev/tty` output appends a trailing "UI hierchary dumped to:"
 * line (note the original misspelling), which would make an XML parser fail.
 *
 * @param xml - the raw dump.
 * @returns the nodes in document order.
 */
export function parseUiXml(xml: string): UiNode[] {
  const end = xml.indexOf('</hierarchy>')
  const body = end >= 0 ? xml.slice(0, end + '</hierarchy>'.length) : xml
  const nodes: UiNode[] = []
  const stack: number[] = []
  const tokenRe = /<node\b([^>]*?)(\/?)>|<\/node>/gu
  let match: RegExpExecArray | null
  while ((match = tokenRe.exec(body)) !== null) {
    if (match[0] === '</node>') {
      stack.pop()
      continue
    }
    const attrs = match[1] ?? ''
    const selfClosing = match[2] === '/'
    const node: UiNode = {
      index: nodes.length,
      text: attr(attrs, 'text'),
      contentDesc: attr(attrs, 'content-desc'),
      resourceId: attr(attrs, 'resource-id'),
      className: attr(attrs, 'class'),
      bounds: parseBounds(attr(attrs, 'bounds')),
      clickable: attr(attrs, 'clickable') === 'true',
      focusable: attr(attrs, 'focusable') === 'true',
      enabled: attr(attrs, 'enabled') !== 'false',
      focused: attr(attrs, 'focused') === 'true',
      password: attr(attrs, 'password') === 'true',
      ...(stack.length > 0 ? { parentIndex: stack[stack.length - 1] } : {}),
    }
    const index = nodes.length
    nodes.push(node)
    if (!selfClosing) stack.push(index)
  }
  return nodes
}

/**
 * The visible label for one node: `text` → `content-desc` → `resource-id`.
 *
 * Content descriptions carry the human-readable name for icon-only controls that have no visible
 * `text`, so they must outrank the opaque `resource-id`.
 *
 * @param node - the parsed node (or any object carrying the three fields).
 * @returns the first non-empty field, or `''` when all are empty.
 */
export function elementName(node: Pick<UiNode, 'text' | 'contentDesc' | 'resourceId'>): string {
  if (node.text !== '') return node.text
  if (node.contentDesc !== '') return node.contentDesc
  return node.resourceId
}

/**
 * Parse `nonDecorInsets` for the target rotation from `dumpsys window displays`.
 *
 * The four rotations each print their own `nonDecorInsets=Rect(l, t - r, b)`; picking the wrong one
 * is a guaranteed misreport, so the current rotation's block must be selected.
 *
 * @param text - the dumpsys output.
 * @param rotation - the current rotation code (0/1/2/3).
 * @returns the insets, or undefined when not found.
 */
export function parseInsets(
  text: string,
  rotation: number,
): { left: number; top: number; right: number; bottom: number } | undefined {
  const pairs: { rotation: number; insets: { left: number; top: number; right: number; bottom: number } }[] = []
  const rotationRe = /ROTATION_(\d+)\b/gu
  const insetsRe = /nonDecorInsets=Rect\((-?\d+),\s*(-?\d+)\s*-\s*(-?\d+),\s*(-?\d+)\)/gu
  const rotationMarks: { pos: number; rotation: number }[] = []
  let rm: RegExpExecArray | null
  while ((rm = rotationRe.exec(text)) !== null) {
    const deg = Number(rm[1])
    rotationMarks.push({ pos: rm.index, rotation: deg === 90 ? 1 : deg === 180 ? 2 : deg === 270 ? 3 : 0 })
  }
  for (let m = insetsRe.exec(text); m !== null; m = insetsRe.exec(text)) {
    const at = m.index
    const before = rotationMarks.filter((mark) => mark.pos < at).sort((a, b) => b.pos - a.pos)[0]
    pairs.push({
      rotation: before?.rotation ?? 0,
      insets: { left: Number(m[1]), top: Number(m[2]), right: Number(m[3]), bottom: Number(m[4]) },
    })
  }
  const chosen = pairs.find((pair) => pair.rotation === rotation) ?? pairs[0]
  return chosen?.insets
}

/** Parse the IME inset frame `type=ITYPE_IME frame=[l,t][r,b] visible=true`. */
export function parseImeFrame(text: string): { x: number; y: number; width: number; height: number } | undefined {
  const re = /type=ITYPE_IME[^\n]*?frame=\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\][^\n]*?visible=true/u
  const match = re.exec(text)
  if (match === null) return undefined
  const x1 = Number(match[1])
  const y1 = Number(match[2])
  const x2 = Number(match[3])
  const y2 = Number(match[4])
  return { x: x1, y: y1, width: Math.max(0, x2 - x1), height: Math.max(0, y2 - y1) }
}

/** Why a `uiautomator dump` produced no usable hierarchy. */
export type DumpFailureKind = 'idle' | 'contention' | 'connection' | 'empty' | 'unknown'

/** One clear sentence per failure kind, so a dump failure is never mistaken for a real empty page. */
const DUMP_FAILURE_LABELS: Record<DumpFailureKind, string> = {
  idle: 'uiautomator 等待设备空闲超时（could not get idle state），界面动画或频繁刷新时常见；请待界面稳定后重试或增大 dumpTimeoutMs',
  contention: 'uiautomator 被其它进程占用或与本插件争抢（外部 adb/uiautomator 冲突），请关闭其它 uiautomator dump 后重试',
  connection: 'adb 连接异常（设备离线/未授权/adb 服务断开），请检查 adb devices 与设备连接',
  empty: 'uiautomator 返回空 hierarchy（无控件或窗口尚未就绪），并非页面真实 0 元素',
  unknown: 'uiautomator dump 失败（原因未知）',
}

/**
 * Classify why a dump produced no usable hierarchy, from its combined stdout/stderr.
 *
 * The three failure families are separately actionable: an idle timeout means wait for the UI to
 * settle (or raise the timeout), a contention means another `uiautomator`/`adb` call holds the
 * device, and a connection error means the transport is down. Collapsing them into "dump failed"
 * would send the caller looking in the wrong place. A whitespace-only output is an empty hierarchy,
 * which is a failure (not a genuinely empty page).
 *
 * @param text - the combined dump output/error text.
 * @returns the failure kind.
 */
export function classifyDumpFailure(text: string): DumpFailureKind {
  const lower = text.toLowerCase()
  if (lower.includes('could not get idle state')) return 'idle'
  if (/(?:another|already|busy|in use|in-use)[^\n]*(?:uiautomator|adb|dump)|uiautomator[^\n]*(?:already|another|busy|not connected|could not connect)/u.test(lower)) {
    return 'contention'
  }
  if (/device (?:offline|unauthorized|not found)|no devices?\/?emulators|error: device|cannot connect to daemon|adb server failed|failed to connect|device not found/u.test(lower)) {
    return 'connection'
  }
  if (text.trim() === '') return 'empty'
  return 'unknown'
}

/**
 * The clear status sentence for one dump-failure kind.
 *
 * @param kind - the classified kind.
 * @returns the human-readable reason, which becomes `ElementSnapshot.treeError`.
 */
export function describeDumpFailure(kind: DumpFailureKind): string {
  return DUMP_FAILURE_LABELS[kind]
}

/** Best-effort message of a thrown value. */
function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Whether a cached tree may be reused instead of dumping again.
 *
 * The dump costs ~2.7s, so a cached, clean tree is reused; an explicit `refresh` always wins, and a
 * dirty tree (something changed the screen) must be re-read.
 *
 * @param treeDirty - whether an action changed the screen since the last dump.
 * @param hasCache - whether a previous tree is cached.
 * @param refresh - whether the caller asked to force a re-dump.
 * @returns true when the cache can be returned as-is.
 */
export function shouldReuseTree(treeDirty: boolean, hasCache: boolean, refresh: boolean): boolean {
  return !refresh && !treeDirty && hasCache
}

/**
 * The touch-target threshold in dp, defaulting to the 48dp platform convention.
 *
 * Android measures in device dp, so the web-only `minTouchTargetCssPx` option is ignored here;
 * only `minTouchTargetDp` applies.
 *
 * @param options - the probe options, if any.
 * @returns the effective minimum size in dp.
 */
export function touchTargetThresholdDp(options?: ProbeOptions | undefined): number {
  return options?.minTouchTargetDp ?? 48
}

/** Whether two rects intersect with at least 2px on both axes. */
function intersects(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return w > 2 && h > 2
}

/** Whether `outer` fully contains `inner`. */
function covers(
  outer: { x: number; y: number; width: number; height: number },
  inner: { x: number; y: number; width: number; height: number },
): boolean {
  return outer.x <= inner.x && outer.y <= inner.y
    && outer.x + outer.width >= inner.x + inner.width
    && outer.y + outer.height >= inner.y + inner.height
}

/** Whether `candidate` is a descendant of `ancestor`. */
function isDescendant(candidate: UiNode, ancestor: UiNode, nodes: readonly UiNode[]): boolean {
  const byIndex = new Map(nodes.map((node) => [node.index, node]))
  let parent = candidate.parentIndex
  let guard = 0
  while (parent !== undefined && guard < 64) {
    if (parent === ancestor.index) return true
    const next = byIndex.get(parent)
    if (next === undefined) return false
    parent = next.parentIndex
    guard += 1
  }
  return false
}

/** Compute a swipe end point. */
function swipeTarget(
  x: number,
  y: number,
  direction: 'up' | 'down' | 'left' | 'right',
  distance: number,
): [number, number] {
  if (direction === 'up') return [x, y - distance]
  if (direction === 'down') return [x, y + distance]
  if (direction === 'left') return [x - distance, y]
  return [x + distance, y]
}

/**
 * Pick the element a text/button target names, preferring a real control over description text.
 *
 * A plain `includes` match lets an explanatory label that merely mentions the word (e.g. a static
 * "点击登录按钮继续" caption) win over the actual, interactable "登录" button. The order is
 * therefore: exact + interactive → exact → interactive substring → plain substring.
 *
 * @param elements - the element table.
 * @param target - the text to match.
 * @returns the chosen element, or undefined when nothing matches.
 */
export function pickTextMatch(elements: readonly ElementRef[], target: string): ElementRef | undefined {
  const exact = (entry: ElementRef): boolean => entry.name === target
  const contains = (entry: ElementRef): boolean => entry.name.includes(target)
  const interactive = (entry: ElementRef): boolean => entry.interactive === true
  return (
    elements.find((entry) => exact(entry) && interactive(entry))
    ?? elements.find(exact)
    ?? elements.find((entry) => interactive(entry) && contains(entry))
    ?? elements.find(contains)
  )
}

/**
 * Default swipe origin: the screen centre, for a `swipe`/`scroll` that passes only a direction.
 *
 * @param screen - the effective display size in device pixels.
 * @returns the centre point, in device pixels.
 */
export function defaultSwipePoint(screen: { readonly effWidth: number; readonly effHeight: number }): { x: number; y: number } {
  return { x: Math.round(screen.effWidth / 2), y: Math.round(screen.effHeight / 2) }
}

/** Resolve a point from explicit coords or an element. */
function resolvePoint(request: ActionRequest, elements: readonly ElementRef[]): { x: number; y: number } {
  if (request.x !== undefined && request.y !== undefined) return { x: request.x, y: request.y }
  if (request.target !== undefined) {
    const numeric = Number(request.target)
    const element = Number.isInteger(numeric) && String(numeric) === request.target
      ? elements[numeric]
      : pickTextMatch(elements, request.target)
    if (element === undefined) throw new Error(`ux_audit: target "${request.target}" is not in the element table.`)
    return { x: element.rect.x + element.rect.width / 2, y: element.rect.y + element.rect.height / 2 }
  }
  throw new Error('ux_audit: action needs a target or x/y coordinates.')
}

/** The Android driver. */
export class AndroidDriver implements AuditDriver {
  readonly kind = 'android' as const
  readonly capabilities: DriverCapabilities = {
    fullPageScreenshot: false,
    clipScreenshot: false,
    viewportResize: false,
    probes: ANDROID_PROBES,
    actions: ['click', 'fill', 'press', 'scroll', 'swipe'],
    stressModes: ['rapid-click', 'long-input', 'empty-submit', 'rotate'],
    networkCounting: false,
  }

  private readonly options: AndroidDriverOptions
  private serial: string | undefined
  private screen: Screen | undefined
  /** Displayed coordinate frame, set by `syncShotFrame` (may be a downscaled inline preview). */
  private shotWidth = 0
  private shotHeight = 0
  /** Raw screencap/logical source size; element rects stay in this single source space. */
  private captureWidth = 0
  private captureHeight = 0
  private lastTree: { nodes: UiNode[]; dumpMs: number; treeError?: string } | undefined
  private treeDirty = true
  private dumpTimeoutMs = DEFAULT_DUMP_TIMEOUT_MS
  private logcat: ChildLike | undefined
  private logEvents: LogEvent[] = []
  private logBuffer = ''
  private savedRotation: { accelerometer: string | null; userRotation: string | null } | undefined
  private pkg = ''
  private label = ''

  constructor(options: AndroidDriverOptions) {
    this.options = options
  }

  async open(target: OpenTarget, options: OpenOptions, call: DriverCallContext): Promise<TargetDescriptor> {
    // A same-kind reopen reuses this instance, so whatever the previous run left behind — an
    // `adb logcat` stream above all — has to go before a second one is started.
    await this.close('switch')
    this.dumpTimeoutMs = resolveDumpTimeoutMs(options.dumpTimeoutMs)
    this.serial = await this.resolveDevice(target.deviceId)
    this.pkg = target.appPackage !== undefined && target.appPackage !== '' ? assertPackage(target.appPackage) : ''
    this.screen = await this.readScreen()
    this.captureWidth = this.screen.effWidth
    this.captureHeight = this.screen.effHeight

    if (this.pkg !== '') {
      await this.launchApp(this.pkg, call)
      this.screen = await this.readScreen()
      this.captureWidth = this.screen.effWidth
      this.captureHeight = this.screen.effHeight
    }
    await this.startLogcat()
    await this.capture(call)
    this.label = this.pkg !== '' ? `${this.serial}/${this.pkg}` : this.serial
    return this.describeTarget()
  }

  async screenshot(_options: DriverShotOptions, call: DriverCallContext): Promise<CaptureResult> {
    const png = await this.capture(call)
    // The raw screencap stays at the device resolution; `shotWidth`/`shotHeight` track the
    // displayed frame (which may be a downscaled inline preview synced by the tool layer), so read
    // the encoded PNG's own dimensions here instead of reporting the frame as the file size.
    const encoded = readEncodedSize(png)
    const width = encoded.width > 0 ? encoded.width : (this.screen?.effWidth ?? this.screenWidth())
    const height = encoded.height > 0 ? encoded.height : (this.screen?.effHeight ?? this.screenHeight())
    this.captureWidth = width
    this.captureHeight = height
    return {
      shots: [{ data: png, mediaType: 'image/png', width, height }],
      pageWidth: width,
      pageHeight: height,
      scale: 1,
      split: false,
    }
  }

  syncShotFrame(width: number, height: number): void {
    this.shotWidth = width
    this.shotHeight = height
  }

  async readElements(call: DriverCallContext, options?: ElementReadOptions): Promise<ElementSnapshot> {
    const tree = await this.dumpTree(call, options?.refresh === true)
    const mapped = tree.nodes.map((node, index): ElementRef => ({
      index,
      role: node.className,
      name: elementName(node).slice(0, 60),
      selector: node.resourceId !== '' ? node.resourceId : node.className,
      rect: this.toSourceRect(node.bounds),
      ...(node.resourceId === '' ? {} : { resourceId: node.resourceId }),
      ...(node.parentIndex === undefined ? {} : { parentIndex: node.parentIndex }),
      interactive: node.clickable && node.enabled,
    }))
    const total = mapped.length
    const elements = mapped.slice(0, MAX_ELEMENTS_PER_TABLE)
    const sparse = tree.nodes.length <= 2
    return {
      elements,
      truncated: total > MAX_ELEMENTS_PER_TABLE,
      stale: tree.stale === true,
      dumpMs: tree.dumpMs,
      ...(sparse && tree.treeError === undefined ? { treeSparse: true } : {}),
      ...(tree.treeError === undefined ? {} : { treeError: tree.treeError }),
    }
  }

  async probe(checks: readonly ProbeName[], call: DriverCallContext, options?: ProbeOptions): Promise<ProbeReport> {
    const findings: Finding[] = []
    const inconclusive: InconclusiveItem[] = []
    const tree = await this.dumpTree(call, options?.refresh === true)
    const nodes = this.toNodes(tree.nodes)
    const treeUsable = tree.treeError === undefined
    if (!treeUsable) {
      const treeChecks = checks.filter((check) => TREE_DEPENDENT_PROBES.includes(check))
      if (treeChecks.length > 0) {
        inconclusive.push(...inconclusiveFor(treeChecks, `元素树读取失败：${tree.treeError}`))
      }
    }

    // A failed dump may have reused a stale tree; never turn stale nodes into definite findings.
    if (treeUsable) {
      if (checks.includes('overflow')) {
        findings.push(...probeOverflow(nodes, this.screenWidth(), this.screenHeight(), POLICY).findings)
      }
      if (checks.includes('overlap')) {
        findings.push(...probeOverlap(nodes, POLICY).findings)
      }
      if (checks.includes('touch-target')) {
        const density = this.screen?.density ?? 160
        const minDp = touchTargetThresholdDp(options)
        for (const node of tree.nodes) {
          if (!(node.clickable && node.enabled)) continue
          const wDp = (node.bounds.width * 160) / density
          const hDp = (node.bounds.height * 160) / density
          if (wDp < minDp || hDp < minDp) {
            findings.push({
              probe: 'touch-target',
              severity: 'P1',
              title: '触控热区过小',
              selector: node.resourceId !== '' ? node.resourceId : node.className,
              detail: { widthDp: Math.round(wDp), heightDp: Math.round(hDp), minDp, text: node.text.slice(0, 60) },
            })
          }
        }
      }
      if (checks.includes('safe-area')) {
        const report = await this.probeSafeArea(tree.nodes, call)
        findings.push(...report.findings)
        inconclusive.push(...report.inconclusive)
      }
      if (checks.includes('focus')) {
        const report = await this.probeFocus(tree.nodes, call)
        findings.push(...report.findings)
        inconclusive.push(...report.inconclusive)
      }
    }
    if (checks.includes('console')) {
      findings.push(...logFindings(this.logEvents))
    }
    const unsupported = checks.filter((check) => check === 'truncation' || check === 'contrast')
    if (unsupported.length > 0) {
      inconclusive.push(...inconclusiveFor(unsupported, 'Android 原生驱动无法静态判定；请结合截图复核'))
    }
    return { findings, inconclusive, truncated: 0 }
  }

  async act(request: ActionRequest, elements: readonly ElementRef[], call: DriverCallContext): Promise<ActionResult> {
    if (request.action === 'read') {
      throw new Error('ux_audit: Android 原生驱动不支持结构化只读状态（read）；请在 Web/CDP 目标使用 read，或改用元素表与截屏。')
    }
    if (request.action === 'scroll' && (request.x !== undefined || request.y !== undefined)) {
      throw new Error('ux_audit: Android 不支持按坐标派发滚轮（scroll + x/y）；请改用 scroll + direction/amount，或用 swipe 指定起点坐标。')
    }
    if (request.action === 'press') {
      // A flow step names the key as `key`; `value` stays accepted so a 0.1.0 flow keeps working.
      const keyName = request.key ?? request.value ?? ''
      const code = KEYEVENTS[keyName]
      if (code === undefined) throw new Error(`ux_audit: key "${String(keyName)}" is not an allowed Android key.`)
      await this.adb(['shell', 'input', 'keyevent', code], call)
      this.treeDirty = true
      return { target: `key:${keyName}`, changed: true }
    }
    if (request.action === 'scroll' || request.action === 'swipe') {
      const { x, y } = this.resolveSwipePoint(request, elements)
      const distance = request.amount ?? 300
      const [x2, y2] = swipeTarget(x, y, request.direction ?? 'up', distance)
      await this.adb(
        ['shell', 'input', 'swipe', String(x), String(y), String(x2), String(y2), String(request.durationMs ?? 200)],
        call,
      )
      this.treeDirty = true
      return { target: `swipe:${request.direction ?? 'up'}`, changed: true }
    }
    // click / fill address a control.
    const { x, y } = this.resolveDevicePoint(request, elements)
    await this.adb(['shell', 'input', 'tap', String(x), String(y)], call)
    this.treeDirty = true
    if (request.action === 'fill') {
      if (request.value === undefined) throw new Error('ux_audit: fill needs a value.')
      await this.typeText(request.value, call)
      const observation = await this.keyboardOcclusion(elements)
      return { target: 'tap+type', changed: true, observation }
    }
    return { target: 'tap', changed: true }
  }

  async stress(
    request: StressRequest,
    elements: readonly ElementRef[],
    call: DriverCallContext,
  ): Promise<StressOutcome> {
    if (request.mode === 'rotate') return this.rotate(call)
    const inconclusive = inconclusiveFor(['networkCounting'], 'Android 原生驱动无 HTTP 拦截能力')
    const observation: Record<string, never> = { mode: request.mode } as unknown as Record<string, never>
    if (request.mode === 'rapid-click') {
      const times = request.times ?? 10
      for (let i = 0; i < times; i += 1) {
        await this.act(
          { action: 'click', ...(request.selector === undefined ? {} : { target: request.selector }) },
          elements,
          call,
        )
      }
      const crashes = logFindings(this.logEvents).filter(
        (finding) => finding.title.includes('崩溃') || finding.title.includes('ANR'),
      )
      return { observation, findings: crashes, inconclusive }
    }
    if (request.mode === 'long-input') {
      const length = request.length ?? 2000
      await this.act(
        {
          action: 'fill',
          ...(request.selector === undefined ? {} : { target: request.selector }),
          value: 'A'.repeat(length),
        },
        elements,
        call,
      )
      return { observation, findings: [], inconclusive }
    }
    await this.act(
      {
        action: 'fill',
        ...(request.selector === undefined ? {} : { target: request.selector }),
        value: '',
      },
      elements,
      call,
    )
    if (request.selector !== undefined) await this.act({ action: 'click', target: request.selector }, elements, call)
    return { observation, findings: [], inconclusive }
  }

  async checkExpectation(expect: Expectation, call: DriverCallContext): Promise<string | undefined> {
    const tree = await this.dumpTree(call)
    const needsTree = expect.visible !== undefined || expect.text !== undefined
    // A failed dump means "we could not look", never "the page is empty". This guard also covers a
    // stale tree: reusing old nodes cannot prove the current screen matches, so a tree-dependent
    // assertion must fail rather than pass on stale data.
    if (tree.treeError !== undefined && needsTree) {
      const staleNote = tree.stale === true || tree.nodes.length > 0 ? '（复用的旧元素树无法校验）' : ''
      return `无法校验：元素树读取失败${staleNote}（${tree.treeError}），当前仅能读取前台活跃窗口`
    }
    const joined = tree.nodes.map((node) => `${node.text} ${node.contentDesc} ${node.resourceId}`).join('\n')
    const windowNote = '（注：Android uiautomator 当前仅能读取前台活跃窗口）'
    if (expect.text !== undefined && !joined.includes(expect.text)) {
      return `expected on-screen text to contain "${expect.text}"${windowNote}`
    }
    if (expect.visible !== undefined && !joined.includes(expect.visible)) {
      return `expected "${expect.visible}" to be visible${windowNote}`
    }
    if (expect.url !== undefined) return 'Android native screens have no URL to assert'
    return undefined
  }

  describeTarget(): TargetDescriptor {
    return {
      targetLabel: this.label,
      title: this.pkg !== '' ? this.pkg : this.serial ?? null,
      url: null,
      viewport: `${this.screenWidth()}x${this.screenHeight()}`,
      docWidth: this.screenWidth(),
      docHeight: this.screenHeight(),
      overflowX: null,
    }
  }

  async close(_reason?: string): Promise<void> {
    const logcat = this.logcat
    this.logcat = undefined
    if (logcat !== undefined) {
      // `child.kill()` cannot reap `adb logcat`'s tree on Windows; process.ts escalates on POSIX
      // and uses `taskkill /T /F` there.
      await processes.killTree(logcat).catch(() => undefined)
    }
    if (this.savedRotation !== undefined && this.serial !== undefined) {
      await this.restoreRotation().catch(() => undefined)
    }
  }

  /** Raw source width (capture/logical space); the displayed preview frame never changes it. */
  private sourceWidth(): number {
    return this.captureWidth > 0 ? this.captureWidth : this.screen?.effWidth ?? this.shotWidth
  }

  private sourceHeight(): number {
    return this.captureHeight > 0 ? this.captureHeight : this.screen?.effHeight ?? this.shotHeight
  }

  private screenWidth(): number {
    return this.sourceWidth()
  }

  private screenHeight(): number {
    return this.sourceHeight()
  }

  /** Map device bounds into the raw source/logical coordinate space (stored rects). */
  private toSourceRect(
    bounds: { x: number; y: number; width: number; height: number },
  ): { x: number; y: number; width: number; height: number } {
    const eff = this.screen
    if (eff === undefined || this.captureWidth <= 0 || this.captureHeight <= 0) return bounds
    const sx = this.captureWidth / eff.effWidth
    const sy = this.captureHeight / eff.effHeight
    if (sx === 1 && sy === 1) return bounds
    return {
      x: Math.round(bounds.x * sx),
      y: Math.round(bounds.y * sy),
      width: Math.round(bounds.width * sx),
      height: Math.round(bounds.height * sy),
    }
  }

  /** Convert a displayed-frame point (preview/raw inline image) back to device pixels for input. */
  private toDevice(x: number, y: number): { x: number; y: number } {
    const eff = this.screen
    if (eff === undefined) return { x, y }
    const sx = this.shotWidth > 0 ? eff.effWidth / this.shotWidth : 1
    const sy = this.shotHeight > 0 ? eff.effHeight / this.shotHeight : 1
    return { x: Math.round(x * sx), y: Math.round(y * sy) }
  }

  /** Convert a point in raw source/logical rect space back to device pixels for input. */
  private toDeviceFromSource(x: number, y: number): { x: number; y: number } {
    const eff = this.screen
    if (eff === undefined || this.captureWidth <= 0 || this.captureHeight <= 0) return { x, y }
    return {
      x: Math.round((x * eff.effWidth) / this.captureWidth),
      y: Math.round((y * eff.effHeight) / this.captureHeight),
    }
  }

  /** Resolve an action point from explicit x/y (displayed frame) or an element index/text (source). */
  private resolveDevicePoint(request: ActionRequest, elements: readonly ElementRef[]): { x: number; y: number } {
    if (request.x !== undefined && request.y !== undefined) return this.toDevice(request.x, request.y)
    const point = resolvePoint(request, elements)
    return this.toDeviceFromSource(point.x, point.y)
  }

  /** Resolve a swipe/scroll origin: explicit point, element, or the screen centre by default. */
  private resolveSwipePoint(request: ActionRequest, elements: readonly ElementRef[]): { x: number; y: number } {
    if (request.x !== undefined && request.y !== undefined) return this.toDevice(request.x, request.y)
    if (request.target === undefined) {
      return defaultSwipePoint({
        effWidth: this.screen?.effWidth ?? this.screenWidth(),
        effHeight: this.screen?.effHeight ?? this.screenHeight(),
      })
    }
    const point = resolvePoint(request, elements)
    return this.toDeviceFromSource(point.x, point.y)
  }

  projectElements(elements: readonly ElementRef[]): ElementRef[] {
    const sourceW = this.sourceWidth()
    const sourceH = this.sourceHeight()
    const frameW = this.shotWidth
    const frameH = this.shotHeight
    if (sourceW <= 0 || sourceH <= 0 || frameW <= 0 || frameH <= 0 || (frameW === sourceW && frameH === sourceH)) {
      return elements as ElementRef[]
    }
    const sx = frameW / sourceW
    const sy = frameH / sourceH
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

  /** Capture the screen to PNG bytes. */
  private async capture(call: DriverCallContext): Promise<Buffer> {
    const { stdout } = await this.adbRaw([...SCREENCAP], 15_000, call)
    return stdout
  }

  /** Read the effective screen geometry and density. */
  private async readScreen(): Promise<Screen> {
    const sizeOut = await this.adbText(['shell', 'wm', 'size'])
    const densityOut = await this.adbText(['shell', 'wm', 'density'])
    const sizeMatch = /(\d+)x(\d+)/u.exec(sizeOut)
    const densityMatch = /density:\s*(\d+)/u.exec(densityOut)
    const wmWidth = sizeMatch === null ? 1080 : Number(sizeMatch[1])
    const wmHeight = sizeMatch === null ? 2340 : Number(sizeMatch[2])
    const density = densityMatch === null ? 160 : Number(densityMatch[1])
    const rotation = await this.readRotation()
    const landscape = rotation === 1 || rotation === 3
    return {
      rotation,
      effWidth: landscape ? wmHeight : wmWidth,
      effHeight: landscape ? wmWidth : wmHeight,
      density,
    }
  }

  /** Read the current rotation as 0/1/2/3 from `dumpsys window displays`. */
  private async readRotation(): Promise<number> {
    const out = await this.adbText(['shell', 'dumpsys', 'window', 'displays'])
    const match = /mCurrentRotation=ROTATION_(\d+)/u.exec(out)
    if (match === null) return 0
    const code = Number(match[1])
    return code === 90 ? 1 : code === 180 ? 2 : code === 270 ? 3 : 0
  }

  /** Dump and parse the control tree, with timeout, failure classification, and stale fallback. */
  private async dumpTree(call: DriverCallContext, refresh = false): Promise<TreeDump> {
    if (this.lastTree !== undefined && shouldReuseTree(this.treeDirty, true, refresh)) return this.lastTree
    const started = Date.now()
    let xml: string | undefined
    let errors = ''
    try {
      xml = await this.adbText([...DUMP_TTY], this.dumpTimeoutMs, call)
    } catch (error) {
      errors += `\n${errorText(error)}`
      try {
        await this.adbRaw(['shell', 'uiautomator', 'dump', DUMP_FILE], this.dumpTimeoutMs, call)
        xml = await this.adbText(['shell', 'cat', DUMP_FILE], this.dumpTimeoutMs, call)
        await this.adbRaw(['shell', 'rm', '-f', DUMP_FILE], 5_000, call).catch(() => undefined)
      } catch (fallbackError) {
        errors += `\n${errorText(fallbackError)}`
        xml = undefined
      }
    }
    const dumpMs = Date.now() - started
    if (xml === undefined || !xml.includes('<hierarchy')) {
      // No hierarchy is a failure, not an empty page: classify why and keep the run usable.
      const kind = classifyDumpFailure(`${errors}\n${xml ?? ''}`)
      const treeError = describeDumpFailure(kind)
      const previousGood = this.lastTree !== undefined && this.lastTree.treeError === undefined
      const nodes = previousGood ? this.lastTree?.nodes ?? [] : []
      this.lastTree = { nodes, dumpMs, treeError }
      // Keep the tree dirty so the next read/probe retries the dump instead of serving a cached
      // failure as if it were a clean snapshot.
      this.treeDirty = true
      return previousGood ? { nodes, dumpMs, stale: true, treeError } : { nodes, dumpMs, treeError }
    }
    const nodes = parseUiXml(xml)
    this.lastTree = { nodes, dumpMs }
    this.treeDirty = false
    return { nodes, dumpMs }
  }

  /** Turn the tree into normalised control nodes in screenshot space. */
  private toNodes(nodes: readonly UiNode[]): ControlNode[] {
    return nodes.map((node) => ({
      index: node.index,
      role: node.className,
      label: elementName(node),
      rect: this.toSourceRect(node.bounds),
      ...(node.parentIndex === undefined ? {} : { parentIndex: node.parentIndex }),
      interactive: node.clickable && node.enabled,
    }))
  }

  /** safe-area probe: controls in the nonDecorInsets band for the current rotation. */
  private async probeSafeArea(nodes: readonly UiNode[], call: DriverCallContext): Promise<ProbeReport> {
    const out = await this.adbText(['shell', 'dumpsys', 'window', 'displays'], 30_000, call)
    const insets = parseInsets(out, this.screen?.rotation ?? 0)
    if (insets === undefined) {
      return { findings: [], inconclusive: inconclusiveFor(['safe-area'], '当前设备未暴露 nonDecorInsets'), truncated: 0 }
    }
    const { left, top, right, bottom } = insets
    if (Math.max(left, top, right, bottom) === 0) {
      return {
        findings: [],
        inconclusive: inconclusiveFor(['safe-area'], 'nonDecorInsets 全为 0，设备无安全区或已避让'),
        truncated: 0,
      }
    }
    const effW = this.screen?.effWidth ?? 0
    const effH = this.screen?.effHeight ?? 0
    const bands: { edge: string; insetPx: number; rect: { x: number; y: number; width: number; height: number } }[] = []
    if (top > 0) bands.push({ edge: 'top', insetPx: top, rect: { x: 0, y: 0, width: effW, height: top } })
    if (bottom > 0) {
      bands.push({ edge: 'bottom', insetPx: bottom, rect: { x: 0, y: effH - bottom, width: effW, height: bottom } })
    }
    if (left > 0) bands.push({ edge: 'left', insetPx: left, rect: { x: 0, y: 0, width: left, height: effH } })
    if (right > 0) bands.push({ edge: 'right', insetPx: right, rect: { x: effW - right, y: 0, width: right, height: effH } })

    const findings: Finding[] = []
    for (const node of nodes) {
      if (!(node.clickable && node.enabled)) continue
      if (node.bounds.height >= effH * 0.9 && node.bounds.width >= effW * 0.9) continue
      for (const band of bands) {
        if (!intersects(node.bounds, band.rect)) continue
        if (covers(node.bounds, band.rect)) continue
        findings.push({
          probe: 'safe-area',
          severity: 'P1',
          title: '可点击控件落入系统安全区外',
          selector: node.resourceId !== '' ? node.resourceId : node.className,
          detail: { edge: band.edge, insetPx: band.insetPx, text: node.text.slice(0, 60) },
        })
        break
      }
    }
    return { findings, inconclusive: [], truncated: 0 }
  }

  /** focus probe: static focusable gaps + a bounded TAB/DPAD walk. */
  private async probeFocus(nodes: readonly UiNode[], call: DriverCallContext): Promise<ProbeReport> {
    const findings: Finding[] = []
    // Static: a clickable control that cannot be focused and has no focusable descendant.
    for (const node of nodes) {
      if (!(node.clickable && node.enabled)) continue
      if (node.focusable) continue
      const descendantFocusable = nodes.some((other) => other.focusable && isDescendant(other, node, nodes))
      if (!descendantFocusable) {
        findings.push({
          probe: 'focus',
          severity: 'P1',
          title: '可点击控件不可聚焦（focusable=false）',
          selector: node.resourceId !== '' ? node.resourceId : node.className,
          detail: { text: node.text.slice(0, 60) },
        })
      }
    }
    // Bounded walk: try TAB twice, then one DPAD_DOWN.
    const focusableCount = nodes.filter((node) => node.focusable && node.enabled).length
    const budget = Math.min(focusableCount + 1, 6)
    let sawFocused = false
    let lastSignature = ''
    let stuck = 0
    for (let step = 0; step < budget; step += 1) {
      if (call.signal.aborted) break
      await this.adb(
        ['shell', 'input', 'keyevent', step < 2 ? 'KEYCODE_TAB' : 'KEYCODE_DPAD_DOWN'],
        call,
      ).catch(() => undefined)
      this.treeDirty = true
      const tree = await this.dumpTree(call)
      const focused = tree.nodes.find((node) => node.focused)
      if (focused === undefined) continue
      sawFocused = true
      const signature = `${focused.resourceId}|${focused.className}|${focused.text}|${focused.bounds.x},${focused.bounds.y}`
      if (signature === lastSignature) stuck += 1
      else stuck = 0
      lastSignature = signature
      if (stuck >= 2 && focusableCount > 1) {
        findings.push({
          probe: 'focus',
          severity: 'P0',
          title: '键盘焦点陷入循环，无法离开该区域',
          selector: focused.resourceId !== '' ? focused.resourceId : focused.className,
          detail: { focusableOnPage: focusableCount },
        })
        break
      }
      // Off-screen focus.
      const effH = this.screen?.effHeight ?? 0
      if (focused.bounds.y >= effH || focused.bounds.y + focused.bounds.height <= 0) {
        findings.push({
          probe: 'focus',
          severity: 'P1',
          title: '焦点落到屏外不可见控件',
          selector: focused.resourceId !== '' ? focused.resourceId : focused.className,
          detail: {},
        })
      }
    }
    const inconclusive: InconclusiveItem[] = []
    if (focusableCount >= 2 && !sawFocused) {
      inconclusive.push(...inconclusiveFor(['focus'], '设备在 uiautomator 下未暴露 focused 状态，无法判定焦点走查'))
    }
    inconclusive.push(...inconclusiveFor(['focus'], 'Android uiautomator 不暴露焦点视觉样式，需主模型结合截图复核'))
    return { findings, inconclusive, truncated: 0 }
  }

  /** rotate stress: save current settings, rotate, re-check, restore in finally. */
  private async rotate(call: DriverCallContext): Promise<StressOutcome> {
    const accelerometer = await this.getSetting('system', 'accelerometer_rotation')
    const userRotation = await this.getSetting('system', 'user_rotation')
    this.savedRotation = {
      accelerometer: accelerometer === '' ? null : accelerometer,
      userRotation: userRotation === '' ? null : userRotation,
    }
    const findings: Finding[] = []
    const inconclusive: InconclusiveItem[] = []
    try {
      await this.adb(['shell', 'settings', 'put', 'system', 'accelerometer_rotation', '0'], call)
      const before = this.screen?.rotation ?? 0
      const target = before === 0 ? '1' : '0'
      await this.adb(['shell', 'settings', 'put', 'system', 'user_rotation', target], call)
      await new Promise((resolve) => setTimeout(resolve, 800))
      this.screen = await this.readScreen()
      this.treeDirty = true
      const tree = await this.dumpTree(call)
      const nodes = this.toNodes(tree.nodes)
      findings.push(...probeOverflow(nodes, this.screenWidth(), this.screenHeight(), POLICY).findings)
      findings.push(...probeOverlap(nodes, POLICY).findings)
      findings.push(...(await this.probeSafeArea(tree.nodes, call)).findings)
    } finally {
      await this.restoreRotation().catch(() => undefined)
      this.screen = await this.readScreen().catch(() => this.screen)
    }
    if (findings.length === 0) inconclusive.push(...inconclusiveFor(['rotate'], '旋转后未发现布局越界或重叠'))
    return { observation: { mode: 'rotate' }, findings, inconclusive }
  }

  private async restoreRotation(): Promise<void> {
    const saved = this.savedRotation
    if (saved === undefined) return
    if (saved.accelerometer === null) await this.adb(['shell', 'settings', 'delete', 'system', 'accelerometer_rotation'])
    else await this.adb(['shell', 'settings', 'put', 'system', 'accelerometer_rotation', saved.accelerometer])
    if (saved.userRotation === null) await this.adb(['shell', 'settings', 'delete', 'system', 'user_rotation'])
    else await this.adb(['shell', 'settings', 'put', 'system', 'user_rotation', saved.userRotation])
    this.savedRotation = undefined
  }

  private async getSetting(namespace: string, key: string): Promise<string> {
    try {
      const value = (await this.adbText(['shell', 'settings', 'get', namespace, key])).trim()
      return value === 'null' ? '' : value
    } catch {
      return ''
    }
  }

  /** Type text safely through the device shell. */
  private async typeText(value: string, call: DriverCallContext): Promise<void> {
    await this.adb(['shell', 'input', 'text', encodeInputText(value)], call)
  }

  /** Observe whether the soft keyboard covers the focused field. */
  private async keyboardOcclusion(elements: readonly ElementRef[]): Promise<Record<string, never>> {
    const ime = await this.adbText(['shell', 'dumpsys', 'input_method'])
    const shown = /mInputShown=true/u.test(ime)
    if (!shown) return { shown: false, occluded: false } as unknown as Record<string, never>
    const displays = await this.adbText(['shell', 'dumpsys', 'window', 'displays'])
    const frame = parseImeFrame(displays)
    if (frame === undefined) {
      return {
        shown: true,
        occluded: null,
        inconclusiveReason: '设备未暴露 ITYPE_IME 矩形，需主模型看图复核',
      } as unknown as Record<string, never>
    }
    // Compare against the focused field (approx: last element in the table).
    const field = elements[elements.length - 1]
    if (field === undefined) return { shown: true, occluded: null } as unknown as Record<string, never>
    const overlap = Math.min(field.rect.y + field.rect.height, frame.y + frame.height) - Math.max(field.rect.y, frame.y)
    const occluded = overlap > field.rect.height * 0.2
    return { shown: true, occluded, imeFrame: frame } as unknown as Record<string, never>
  }

  /** Launch a package with a two-level fallback. */
  private async launchApp(pkg: string, call: DriverCallContext): Promise<void> {
    try {
      const stdout = await this.adbText(['shell', 'cmd', 'package', 'resolve-activity', '--brief', pkg])
      const lastLine = stdout.trim().split('\n').pop() ?? ''
      const component = lastLine.includes('/') ? lastLine.trim() : ''
      if (component !== '' && PACKAGE_RE.test(component.split('/')[0] ?? '')) {
        await this.adb(['shell', 'am', 'start', '-n', component], call)
        return
      }
    } catch {
      // fall through to monkey
    }
    try {
      await this.adb(['shell', 'monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '1'], call)
    } catch {
      throw new Error(`ux_audit: package "${pkg}" has no launchable entry.`)
    }
  }

  /** Start streaming logcat in the background. */
  private async startLogcat(): Promise<void> {
    if (this.serial === undefined) return
    const child = processes.spawn(this.adbBin(), ['-s', this.serial, 'logcat', '-T', '1'])
    // A missing adb or a killed stream must not crash the host.
    child.on('error', () => undefined)
    const onData = (chunk: Buffer): void => {
      this.logBuffer += chunk.toString('utf8')
      const lines = this.logBuffer.split('\n')
      this.logBuffer = lines.pop() ?? ''
      for (const line of lines) {
        const event = parseLogLine(line, this.pkg)
        if (event !== undefined && this.logEvents.length < MAX_LOG_EVENTS) this.logEvents.push(event)
      }
    }
    child.stdout?.on('data', onData)
    child.stderr?.on('data', () => undefined)
    this.logcat = child
  }

  /** Select the target device, refusing multi-device ambiguity. */
  private async resolveDevice(deviceId: string | undefined): Promise<string> {
    if (deviceId !== undefined && deviceId !== '') {
      return validateDeviceId(deviceId)
    }
    const stdout = await this.adbText(['devices'], 30_000)
    const serials = stdout.split('\n').slice(1)
      .map((line) => line.split('\t'))
      .filter((parts) => parts[1] === 'device')
      .map((parts) => (parts[0] ?? '').trim())
      .filter((serial) => serial !== '')
    if (serials.length === 0) throw new Error('ux_audit: no Android device is connected.')
    if (serials.length > 1) {
      throw new Error(`ux_audit: multiple Android devices online (${serials.join(', ')}); pass deviceId.`)
    }
    const serial = serials[0]
    if (serial === undefined) throw new Error('ux_audit: Android device selection failed.')
    return serial
  }

  private adbBin(): string {
    return resolveAdbBin(this.options.config().adbPath)
  }

  /** Run an adb command for the selected device (returns text). */
  private async adb(
    args: readonly string[],
    call?: DriverCallContext,
  ): Promise<{ stdout: string; stderr: string }> {
    const result = await this.adbRaw(args, 30_000, call)
    return { stdout: result.stdout.toString('utf8'), stderr: result.stderr }
  }

  /** Run adb for the device and return stdout as UTF-8 text. */
  private async adbText(args: readonly string[], timeout = 30_000, call?: DriverCallContext): Promise<string> {
    const result = await this.adbRaw(args, timeout, call)
    return result.stdout.toString('utf8')
  }

  /** Run adb, serial-prefixing when a device is selected; stdout as a Buffer. */
  private async adbRaw(
    args: readonly string[],
    timeout = 30_000,
    call?: DriverCallContext,
  ): Promise<{ stdout: Buffer; stderr: string }> {
    if (call !== undefined && call.signal.aborted) throw new Error('ux_audit: aborted')
    const prefixed = this.serial === undefined ? [...args] : ['-s', this.serial, ...args]
    return processes.run(this.adbBin(), prefixed, {
      timeoutMs: timeout,
      ...(call === undefined ? {} : { signal: call.signal }),
    })
  }
}

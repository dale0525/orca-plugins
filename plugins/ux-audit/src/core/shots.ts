/**
 * Screenshot capture with the host's image budgets as hard limits.
 *
 * Two limits decide every number in this module:
 *
 *  - `maxImageDimension` (8192 px per side) rejects an attachment outright.
 *  - `normalizedImageMaxPixels` (2048² = 4,194,304 px) is the *stored* budget: an image above it
 *    is re-encoded by the attachment pipeline, which silently blurs a long page into an
 *    unreadable strip. A page 5406 px tall at scale 0.75 is 4,379,400 px — measured, so this is
 *    a real page, not a pathological one.
 *
 * Splitting on height alone (the obvious `scrollHeight > 8192` rule) passes the first limit and
 * fails the second, so both are computed here and the tighter one wins.
 *
 * Downscaling happens in CDP (`Page.captureScreenshot` with `clip.scale`), so no image library
 * is needed to keep a screenshot inside the budget.
 *
 * @module ux-audit/shots
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { PwCdpSession, PwPage } from './playwright-loader.ts'
import {
  DEFAULT_CAPTURE_TIMEOUT_MS,
  DEFAULT_EVAL_TIMEOUT_MS,
  raceWithAbortAndTimeout,
  throwIfAborted,
} from './abort.ts'
import { processes } from './process.ts'

/** Host `maxImageDimension`: a longer side is refused at admission. */
export const HOST_MAX_EDGE = 8192

/** Host `normalizedImageMaxPixels`: above this the store re-encodes and blurs. */
export const HOST_MAX_PIXELS = 2048 * 2048

/** Images one tool result may inline. */
export const MAX_INLINE_IMAGES = 4

/** Mobile (Android/iOS) inline previews are capped at one image per result. */
export const MAX_MOBILE_INLINE_IMAGES = 1

/** Long edge a mobile inline preview is downscaled to; the saved original stays full-resolution. */
export const MOBILE_PREVIEW_LONG_EDGE = 1024

/** JPEG quality for the mobile inline preview. */
export const MOBILE_PREVIEW_JPEG_QUALITY = 70

/** JPEG quality for Web/CDP screenshots (the on-disk original is already this encoded shot). */
export const WEB_JPEG_QUALITY = 70

/** A screenshot as the store receives it. */
export interface Shot {
  readonly data: Buffer
  readonly mediaType: 'image/jpeg' | 'image/png'
  readonly width: number
  readonly height: number
  /** 1-based band position within a full-page capture; present for every full-page band (single included). */
  readonly segment?: { readonly index: number; readonly total: number; readonly top: number }
}

/** Where one segment of a split full-page capture starts and ends. */
export interface SegmentPlan {
  readonly top: number
  readonly height: number
}

/**
 * Keep a scale inside the range CDP accepts.
 *
 * @param scale - the requested multiplier.
 * @returns the multiplier clamped to (0, 1].
 */
function clampScale(scale: number): number {
  if (!Number.isFinite(scale) || scale <= 0) return 1
  return Math.min(1, scale)
}

/**
 * Compute the capture scale for one viewport.
 *
 * Never upscales: a 390×844 phone screenshot already fits the budget, and blowing it up to a
 * fixed 1280 long edge would cost tokens for no detail.
 *
 * @param width - viewport width in CSS pixels.
 * @param height - viewport height in CSS pixels.
 * @param targetLongEdge - desired long edge; a smaller source keeps scale 1.
 * @param explicit - a caller-supplied scale, which always wins.
 * @returns the multiplier to hand to CDP.
 */
export function computeScale(
  width: number,
  height: number,
  targetLongEdge: number,
  explicit?: number,
): number {
  if (explicit !== undefined) return clampScale(explicit)
  const longEdge = Math.max(width, height)
  if (longEdge <= targetLongEdge) return 1
  return clampScale(targetLongEdge / longEdge)
}

/**
 * Split a full page into bands that satisfy both host budgets at one scale.
 *
 * @param pageWidth - full document width in CSS pixels.
 * @param pageHeight - full document height in CSS pixels.
 * @param scale - capture multiplier.
 * @returns the bands, top to bottom; a page that fits returns one.
 */
export function planFullPageSegments(
  pageWidth: number,
  pageHeight: number,
  scale: number,
): SegmentPlan[] {
  const scaledWidth = Math.max(1, Math.round(pageWidth * scale))
  const byPixels = Math.max(1, Math.floor(HOST_MAX_PIXELS / scaledWidth))
  const byEdge = Math.max(1, Math.floor(HOST_MAX_EDGE / scale))
  const bandHeight = Math.max(1, Math.min(byPixels, byEdge))
  if (pageHeight <= bandHeight) return [{ top: 0, height: Math.max(1, pageHeight) }]

  const bands: SegmentPlan[] = []
  for (let top = 0; top < pageHeight; top += bandHeight) {
    bands.push({ top, height: Math.min(bandHeight, pageHeight - top) })
  }
  return bands
}

/** What one capture call may ask for. */
export interface CaptureOptions {
  readonly fullPage?: boolean
  readonly clip?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  readonly scale?: number
  readonly format?: 'jpeg' | 'png'
  readonly targetLongEdge: number
  /** Cancellation forwarded from the calling tool, so a stuck capture can be interrupted. */
  readonly signal?: AbortSignal
  /** Per-capture budget; defaults to {@link DEFAULT_CAPTURE_TIMEOUT_MS}. */
  readonly timeoutMs?: number
}

/** One capture call's result: the shots plus the geometry they were taken at. */
export interface CaptureResult {
  readonly shots: readonly Shot[]
  readonly pageWidth: number
  readonly pageHeight: number
  readonly scale: number
  readonly split: boolean
}

/**
 * The screenshot→viewport coordinate frame established by the most recent viewport capture.
 *
 * A clip or full-page capture is a different geometry (a crop, or a multi-band stack), so it must
 * not move this frame; only a plain viewport screenshot aligns screenshot pixels with CSS pixels.
 */
export interface ShotFrame {
  readonly width: number
  readonly height: number
}

/**
 * Whether a capture is a plain viewport screenshot (no clip, not full page).
 *
 * Only these establish the coordinate frame; a clip or full-page capture would otherwise leave
 * `pointToViewport` dividing by the wrong dimensions and misplace every subsequent click.
 *
 * @param options - the capture request.
 * @returns true only for a viewport screenshot.
 */
export function isViewportCapture(options: { readonly fullPage?: boolean; readonly clip?: unknown }): boolean {
  return options.fullPage !== true && options.clip === undefined
}

/**
 * The coordinate frame to keep after a capture.
 *
 * A viewport screenshot replaces the frame with the encoded first-shot size (which already folds
 * in the capture scale); every other capture leaves the previous frame untouched. With no frame
 * yet the point is passed through unchanged, so keeping the current frame is always safe.
 *
 * @param current - the frame in force before this capture.
 * @param capture - whether the capture was a viewport screenshot, and its encoded first-shot size.
 * @returns the frame after the capture.
 */
export function nextShotFrame(
  current: ShotFrame,
  capture: { readonly viewportOnly: boolean; readonly shot?: ShotFrame },
): ShotFrame {
  if (!capture.viewportOnly) return current
  const shot = capture.shot
  if (shot === undefined) return current
  return { width: shot.width, height: shot.height }
}

/**
 * Map a screenshot-pixel point to viewport (CSS) pixels.
 *
 * Captures are scaled toward `targetLongEdge` (desktop 1440 is captured at 1280), so a point read
 * off the returned image must be divided by that factor before it addresses the live page. With
 * no frame or viewport synced yet the point is passed through unchanged.
 *
 * @param x - x in the most recent screenshot's pixels.
 * @param y - y in the most recent screenshot's pixels.
 * @param frame - the screenshot frame in force.
 * @param viewport - the live viewport size in CSS pixels.
 * @returns the point in viewport pixels.
 */
export function mapShotPoint(
  x: number,
  y: number,
  frame: ShotFrame,
  viewport: ShotFrame,
): { x: number; y: number } {
  if (viewport.width > 0 && viewport.height > 0 && frame.width > 0 && frame.height > 0) {
    return {
      x: Math.round((x * viewport.width) / frame.width),
      y: Math.round((y * viewport.height) / frame.height),
    }
  }
  return { x, y }
}

/**
 * Read a JPEG or PNG's pixel dimensions from its header.
 *
 * The CDP reply carries base64 but no geometry, and the scale factor does not round-trip exactly
 * (`1440 × 0.889` is 1280.16), so the encoded bytes are the only truthful source for the returned
 * metadata.
 *
 * @param data - encoded image bytes.
 * @returns the encoded width and height, or zeros when the header is unknown.
 */
export function readEncodedSize(data: Buffer): { width: number; height: number } {
  if (data.length > 24 && data.readUInt32BE(0) === 0x89504e47) {
    return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) }
  }
  for (let offset = 2; offset + 9 < data.length;) {
    if (data[offset] !== 0xff) {
      offset += 1
      continue
    }
    const marker = data[offset + 1]
    if (marker === undefined) break
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { width: data.readUInt16BE(offset + 7), height: data.readUInt16BE(offset + 5) }
    }
    const length = data.readUInt16BE(offset + 2)
    offset += 2 + length
  }
  return { width: 0, height: 0 }
}

/** One downscaled inline preview, used only for the MCP image block. */
export interface InlinePreview {
  readonly data: Buffer
  readonly mediaType: 'image/jpeg'
  readonly width: number
  readonly height: number
}

/**
 * Probe the system for an image converter (`sips` on macOS, or `ffmpeg` anywhere).
 *
 * @param signal - optional cancellation for the probe child process.
 * @returns the first available converter, or undefined when neither is installed.
 */
export async function detectImageConverter(signal?: AbortSignal): Promise<'sips' | 'ffmpeg' | undefined> {
  const options = { timeoutMs: 3000, ...(signal === undefined ? {} : { signal }) }
  try {
    await processes.run('sips', ['--version'], options)
    return 'sips'
  } catch {
    throwIfAborted(signal, 'inline preview probe')
  }
  try {
    await processes.run('ffmpeg', ['-version'], options)
    return 'ffmpeg'
  } catch {
    throwIfAborted(signal, 'inline preview probe')
    return undefined
  }
}

/**
 * Build a JPEG preview for an Android/iOS inline image: long edge <= 1024, q70.
 *
 * The original capture stays untouched on disk; this is only for the MCP image block. When no
 * converter is available or conversion fails, returns undefined so the caller falls back to the
 * original image without failing the tool call.
 *
 * @param shot - the saved original shot.
 * @param options - optional cancellation.
 * @returns the JPEG preview, or undefined for a safe fallback.
 */
export async function buildMobilePreview(
  shot: {
    readonly data: Buffer
    readonly mediaType: 'image/jpeg' | 'image/png'
    readonly width: number
    readonly height: number
  },
  options: { readonly signal?: AbortSignal } = {},
): Promise<InlinePreview | undefined> {
  const signal = options.signal
  throwIfAborted(signal, 'inline preview')
  const converter = await detectImageConverter(signal)
  if (converter === undefined) return undefined
  const header = readEncodedSize(shot.data)
  const sourceWidth = shot.width > 0 ? shot.width : header.width
  const sourceHeight = shot.height > 0 ? shot.height : header.height
  if (sourceWidth <= 0 || sourceHeight <= 0) return undefined
  const longEdge = Math.max(sourceWidth, sourceHeight)
  const scale = longEdge > MOBILE_PREVIEW_LONG_EDGE ? MOBILE_PREVIEW_LONG_EDGE / longEdge : 1
  const targetWidth = Math.max(1, Math.round(sourceWidth * scale))
  const targetHeight = Math.max(1, Math.round(sourceHeight * scale))
  let dir: string | undefined
  try {
    dir = await mkdtemp(join(tmpdir(), 'ux-audit-preview-'))
    const inputPath = join(dir, shot.mediaType === 'image/png' ? 'input.png' : 'input.jpg')
    const outputPath = join(dir, 'preview.jpg')
    await writeFile(inputPath, shot.data)
    const runOptions = { timeoutMs: 15_000, ...(signal === undefined ? {} : { signal }) }
    if (converter === 'sips') {
      const args = [
        ...(longEdge > MOBILE_PREVIEW_LONG_EDGE ? ['-Z', String(MOBILE_PREVIEW_LONG_EDGE)] : []),
        '-s', 'format', 'jpeg',
        '-s', 'formatOptions', String(MOBILE_PREVIEW_JPEG_QUALITY),
        inputPath,
        '--out', outputPath,
      ]
      await processes.run('sips', args, runOptions)
    } else {
      await processes.run('ffmpeg', [
        '-y',
        '-loglevel', 'error',
        '-i', inputPath,
        '-vf', `scale=${targetWidth}:${targetHeight}`,
        '-q:v', '4',
        outputPath,
      ], runOptions)
    }
    const data = await readFile(outputPath)
    throwIfAborted(signal, 'inline preview')
    if (data.length < 3 || data[0] !== 0xff || data[1] !== 0xd8) return undefined
    const size = readEncodedSize(data)
    if (size.width <= 0 || size.height <= 0) return undefined
    return { data, mediaType: 'image/jpeg', width: size.width, height: size.height }
  } catch {
    throwIfAborted(signal, 'inline preview')
    return undefined
  } finally {
    if (dir !== undefined) await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

/**
 * Capture one band through CDP, which is the only path that scales on capture.
 *
 * @param page - the live page.
 * @param clip - band rectangle in CSS pixels.
 * @param scale - capture multiplier.
 * @param format - encoder to use.
 * @param mediaType - the media type matching `format`.
 * @returns the encoded shot.
 */
async function captureBand(
  page: PwPage,
  clip: { x: number; y: number; width: number; height: number },
  scale: number,
  format: 'jpeg' | 'png',
  mediaType: 'image/jpeg' | 'image/png',
  signal?: AbortSignal,
  timeoutMs = DEFAULT_CAPTURE_TIMEOUT_MS,
): Promise<Shot> {
  const cdpPromise = page.context().newCDPSession(page)
  let session: PwCdpSession
  try {
    session = await raceWithAbortAndTimeout(cdpPromise, signal, timeoutMs, 'screenshot cdp session')
  } catch (error) {
    // The race lost (timeout/abort) while `newCDPSession` may still resolve later. That late
    // session was never handed to the `finally` below, so detach it exactly once here — a leaked
    // CDP session keeps the DevTools protocol attached to the page for the run's whole life.
    void cdpPromise.then(
      (lateSession) => raceWithAbortAndTimeout(
        lateSession.detach(),
        undefined,
        DEFAULT_CAPTURE_TIMEOUT_MS,
        'screenshot cdp detach',
      ).catch(() => undefined),
      () => undefined,
    )
    throw error
  }
  try {
    const reply = await raceWithAbortAndTimeout(
      session.send('Page.captureScreenshot', {
        format,
        ...(format === 'jpeg' ? { quality: WEB_JPEG_QUALITY } : {}),
        clip: { ...clip, scale },
        captureBeyondViewport: true,
      }),
      signal,
      timeoutMs,
      'screenshot',
    )
    const data = Buffer.from(String(reply.data ?? ''), 'base64')
    const size = readEncodedSize(data)
    return { data, mediaType, width: size.width, height: size.height }
  } finally {
    // Release under its own bounded race: a detach that hangs must not outlive the capture, and its
    // failure (a session already gone) is swallowed rather than masking the capture's real result.
    await raceWithAbortAndTimeout(
      session.detach(),
      undefined,
      DEFAULT_CAPTURE_TIMEOUT_MS,
      'screenshot cdp detach',
    ).catch(() => undefined)
  }
}

/**
 * Capture a page, splitting a full-page shot when a host budget demands it.
 *
 * @param page - the live page.
 * @param options - what to capture and at which budget.
 * @returns the shots in reading order plus the geometry used.
 */
export async function capture(page: PwPage, options: CaptureOptions): Promise<CaptureResult> {
  throwIfAborted(options.signal, 'screenshot')
  const size = await raceWithAbortAndTimeout(
    page.evaluate(() => ({
      width: Math.max(document.documentElement.scrollWidth, document.documentElement.clientWidth),
      height: Math.max(document.documentElement.scrollHeight, document.documentElement.clientHeight),
    })),
    options.signal,
    DEFAULT_EVAL_TIMEOUT_MS,
    'screenshot size',
  )
  const format = options.format ?? 'jpeg'
  const mediaType = format === 'png' ? 'image/png' : 'image/jpeg'

  if (options.clip !== undefined) {
    throwIfAborted(options.signal, 'screenshot')
    const scale = computeScale(
      options.clip.width,
      options.clip.height,
      options.targetLongEdge,
      options.scale,
    )
    const shot = await captureBand(page, options.clip, scale, format, mediaType, options.signal, options.timeoutMs)
    return { shots: [shot], pageWidth: size.width, pageHeight: size.height, scale, split: false }
  }

  const width = options.fullPage === true ? size.width : page.viewportSize()?.width ?? size.width
  const height = options.fullPage === true ? size.height : page.viewportSize()?.height ?? size.height
  const scale = computeScale(width, height, options.targetLongEdge, options.scale)

  if (options.fullPage !== true) {
    throwIfAborted(options.signal, 'screenshot')
    const shot = await captureBand(page, { x: 0, y: 0, width, height }, scale, format, mediaType, options.signal, options.timeoutMs)
    return { shots: [shot], pageWidth: size.width, pageHeight: size.height, scale, split: false }
  }

  const bands = planFullPageSegments(size.width, size.height, scale)
  const shots: Shot[] = []
  for (const [index, band] of bands.entries()) {
    throwIfAborted(options.signal, 'screenshot')
    const clip = { x: 0, y: band.top, width: size.width, height: band.height }
    const shot = await captureBand(page, clip, scale, format, mediaType, options.signal, options.timeoutMs)
    shots.push({ ...shot, segment: { index: index + 1, total: bands.length, top: band.top } })
  }
  return { shots, pageWidth: size.width, pageHeight: size.height, scale, split: bands.length > 1 }
}

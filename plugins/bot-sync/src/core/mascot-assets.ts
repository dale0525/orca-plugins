// Mascot avatars are Orca's own artwork, so this plugin never copies it: the running Orca install is
// read at request time, one SVG per Bot, and the colour is applied with the same two string
// substitutions Orca itself uses. When the assets cannot be found (a plain Node test, or a future
// install layout) the answer is `null` and the panel keeps its text badge.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** `mascot:R3` carries `R3`; anything else is not a Mascot this resolver will serve. */
const MASCOT_ID_RE = /^[A-Z]\d+$/
const MASCOT_COLOR_RE = /^#[0-9a-f]{6}$/i
/** The file names carry a Vite hash, which is never hard-coded here. */
const MASCOT_FILE_RE = /^([A-Z]\d+)-[A-Za-z0-9_-]+\.svg$/
const DEFAULT_AVATAR_BG = '#b3dbf4'
const BG_PLACEHOLDER = 'var(--avatar-bg,#b3dbf4)'
const RIM_PLACEHOLDER = 'var(--avatar-rim,0)'
/** One Mascot is 10–19 KiB; anything past this is not a Mascot and would blow the request budget. */
const MAX_SVG_BYTES = 256 * 1024

/** `null` unless the caller is an Electron host that exposes `process.resourcesPath`. */
export function defaultResourcesPath(): string | null {
  const value = (process as NodeJS.Process & { resourcesPath?: unknown }).resourcesPath
  return typeof value === 'string' && value.length > 0 ? value : null
}

function assetDirs(resourcesPath: string): string[] {
  return [
    join(resourcesPath, 'app.asar.unpacked', 'out', 'renderer', 'assets'),
    join(resourcesPath, 'app.asar', 'out', 'renderer', 'assets'),
  ]
}

/** Scanned once per resources folder: 20 entries, milliseconds, and no hashed name is ever assumed. */
const indexCache = new Map<string, Map<string, string> | null>()

function mascotIndex(resourcesPath: string): Map<string, string> | null {
  const cached = indexCache.get(resourcesPath)
  if (cached !== undefined) return cached
  let index: Map<string, string> | null = null
  for (const dir of assetDirs(resourcesPath)) {
    let entries: string[]
    try {
      entries = readdirSync(dir)
    } catch {
      continue
    }
    const found = new Map<string, string>()
    for (const name of entries) {
      const match = MASCOT_FILE_RE.exec(name)
      if (!match || found.has(match[1])) continue
      found.set(match[1], join(dir, name))
    }
    if (found.size > 0) {
      index = found
      break
    }
  }
  indexCache.set(resourcesPath, index)
  return index
}

function channel(value: number): number {
  const srgb = value / 255
  return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
}

/** WCAG relative luminance, exactly as Orca decides whether a Mascot needs its light rim. */
export function relativeLuminance(hex: string): number {
  const red = Number.parseInt(hex.slice(1, 3), 16)
  const green = Number.parseInt(hex.slice(3, 5), 16)
  const blue = Number.parseInt(hex.slice(5, 7), 16)
  return 0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue)
}

/** `var(--avatar-bg,…)` becomes the Bot's colour; a deep colour also turns the light rim on. */
export function tintMascotSvg(svg: string, color: string | null): string {
  const background = color && MASCOT_COLOR_RE.test(color) ? color : DEFAULT_AVATAR_BG
  const tinted = svg.replaceAll(BG_PLACEHOLDER, background)
  return relativeLuminance(background) < 0.18 ? tinted.replaceAll(RIM_PLACEHOLDER, '1') : tinted
}

/**
 * The tinted SVG for one Mascot, or `null` when the id/colour is not whitelisted, the running Orca
 * install has no such asset, or the asset is not a plausible Mascot file.
 */
export function resolveMascotSvg(
  mascotId: unknown,
  color?: unknown,
  resourcesPath: string | null = defaultResourcesPath(),
): string | null {
  if (typeof mascotId !== 'string' || !MASCOT_ID_RE.test(mascotId)) return null
  let tint: string | null = null
  if (color !== undefined && color !== null && color !== '') {
    if (typeof color !== 'string' || !MASCOT_COLOR_RE.test(color)) return null
    tint = color
  }
  if (!resourcesPath) return null
  const file = mascotIndex(resourcesPath)?.get(mascotId)
  if (!file) return null
  let svg: string
  try {
    // Check the size before reading: a wrong file must never be pulled into memory whole.
    if (statSync(file).size > MAX_SVG_BYTES) return null
    svg = readFileSync(file, 'utf8')
  } catch {
    return null
  }
  if (svg.length === 0 || Buffer.byteLength(svg, 'utf8') > MAX_SVG_BYTES) return null
  return tintMascotSvg(svg, tint)
}

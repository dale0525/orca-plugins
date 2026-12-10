/**
 * Viewport presets and their touch semantics.
 *
 * Kept free of any host package so the drivers can import it without pulling a runtime in.
 *
 * @module ux-audit/viewport
 */
import type { ViewportRequest } from './driver.ts'

/** The viewport presets the plugin knows by name. */
export const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  tablet: { width: 768, height: 1024 },
  mobile: { width: 390, height: 844 },
} as const

/**
 * Turn a viewport request into concrete pixels.
 *
 * @param request - preset name or explicit size.
 * @returns the viewport size.
 */
export function resolveViewport(request: ViewportRequest): { width: number; height: number } {
  if (request === 'desktop') return VIEWPORTS.desktop
  if (request === 'tablet') return VIEWPORTS.tablet
  if (request === 'mobile') return VIEWPORTS.mobile
  return { width: Math.max(1, request.width), height: Math.max(1, request.height) }
}

/**
 * Whether one viewport preset enables touch semantics.
 *
 * Only `mobile` and `tablet` do. This drives `hasTouch` at context creation and
 * `setTouchEmulationEnabled` for an in-flow viewport switch.
 *
 * @param request - the requested viewport.
 * @returns whether touch should be emulated.
 */
export function isTouchViewport(request: ViewportRequest): boolean {
  return request === 'mobile' || request === 'tablet'
}

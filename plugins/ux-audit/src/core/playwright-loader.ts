/**
 * The one place the vendored `playwright-core` is loaded — and the structural types the rest of
 * the plugin is written against.
 *
 * The plugin ships eleven files of `playwright-core` under `vendor/` instead of depending on an
 * npm package, so the runtime has no type declarations to import: the `types/` directory is
 * deliberately not vendored (1.9 MiB of `.d.ts` for a browser engine). The interfaces below are
 * exactly the surface this plugin calls, which also keeps a future upgrade honest — a changed
 * upstream signature shows up here rather than silently becoming `any`.
 *
 * Loading is lazy and relative to this module, so `activate()` never pays for the engine and an
 * import of the tool table never launches anything.
 *
 * @module ux-audit/playwright-loader
 */

/** A value the page-side scripts may return. */
export type PwJson = unknown

/** One CDP session over a page. */
export interface PwCdpSession {
  send(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>
  detach(): Promise<void>
}

/** One element locator. */
export interface PwLocator {
  count(): Promise<number>
  first(): PwLocator
  click(options?: { timeout?: number; force?: boolean }): Promise<void>
  fill(value: string, options?: { timeout?: number }): Promise<void>
  hover(options?: { timeout?: number }): Promise<void>
  scrollIntoViewIfNeeded(options?: { timeout?: number }): Promise<void>
  evaluate<T>(body: (element: never) => T): Promise<T>
}

/** One browser page. */
export interface PwPage {
  evaluate<T>(body: () => T): Promise<T>
  evaluate<T, A>(body: (arg: A) => T, arg: A): Promise<T>
  content(): Promise<string>
  title(): Promise<string>
  url(): string
  goto(url: string, options?: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' }): Promise<unknown>
  setViewportSize(size: { width: number; height: number }): Promise<void>
  viewportSize(): { width: number; height: number } | null
  locator(selector: string): PwLocator
  getByRole(role: string, options?: { name?: string | RegExp; exact?: boolean }): PwLocator
  getByText(text: string | RegExp, options?: { exact?: boolean }): PwLocator
  readonly keyboard: { press(key: string): Promise<void> }
  readonly mouse: {
    move(x: number, y: number, options?: { steps?: number }): Promise<void>
    down(): Promise<void>
    up(): Promise<void>
    click(x: number, y: number): Promise<void>
  }
  on(event: string, listener: (...args: any[]) => void): unknown
  off(event: string, listener: (...args: any[]) => void): unknown
  waitForTimeout(milliseconds: number): Promise<void>
  context(): PwBrowserContext
}

/** One browser context (a persistent profile, for the audit browser). */
export interface PwBrowserContext {
  pages(): PwPage[]
  newPage(): Promise<PwPage>
  newCDPSession(page: PwPage): Promise<PwCdpSession>
  close(): Promise<void>
}

/** A connected browser (CDP only). */
export interface PwBrowser {
  contexts(): PwBrowserContext[]
  close(): Promise<void>
}

/** The Playwright entry points the plugin uses. */
export interface PlaywrightChromium {
  launchPersistentContext(
    userDataDir: string,
    options: {
      headless?: boolean
      viewport?: { width: number; height: number }
      hasTouch?: boolean
      executablePath?: string
      channel?: string
      args?: string[]
    },
  ): Promise<PwBrowserContext>
  connectOverCDP(url: string, options?: { timeout?: number }): Promise<PwBrowser>
}

/** The vendored module's shape. */
export interface PlaywrightModule {
  readonly chromium: PlaywrightChromium
}

let injected: PlaywrightModule | undefined
let pending: Promise<PlaywrightModule> | undefined

/**
 * Replace the loader for a test.
 *
 * @param module - the stand-in module, or `undefined` to restore the vendored one.
 */
export function setPlaywrightForTests(module: PlaywrightModule | undefined): void {
  injected = module
  pending = undefined
}

/**
 * Load the vendored `playwright-core`.
 *
 * @returns the module, loaded once per process.
 */
export function loadPlaywright(): Promise<PlaywrightModule> {
  if (injected !== undefined) return Promise.resolve(injected)
  pending ??= import(new URL('../../vendor/playwright-core/index.mjs', import.meta.url).href)
    .then((module: PlaywrightModule) => module)
  return pending
}

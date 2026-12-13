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
  nth(index: number): PwLocator
  click(options?: { timeout?: number; force?: boolean }): Promise<void>
  fill(value: string, options?: { timeout?: number }): Promise<void>
  hover(options?: { timeout?: number }): Promise<void>
  scrollIntoViewIfNeeded(options?: { timeout?: number }): Promise<void>
  selectOption(
    values: string | { value?: string; label?: string; index?: number },
    options?: { timeout?: number },
  ): Promise<string[]>
  isVisible(options?: { timeout?: number }): Promise<boolean>
  evaluate<T, A = void>(body: (element: Element, arg: A) => T, arg?: A): Promise<T>
}

/** One request Playwright hands a route handler. */
export interface PwRequest {
  url(): string
  method(): string
  resourceType(): string
  postData(): string | null
  postDataBuffer(): Buffer | null
  headersArray(): Promise<{ name: string; value: string }[]>
  isNavigationRequest(): boolean
  failure(): { errorText: string } | null
}

/** One intercepted request, as a route handler sees it. */
export interface PwRoute {
  request(): PwRequest
  /** Hand the request to the next handler, optionally rewriting it first. */
  fallback(options?: {
    url?: string
    method?: string
    headers?: Record<string, string>
    postData?: string | Buffer
  }): Promise<void>
  abort(errorCode?: string): Promise<void>
  fulfill(options?: { status?: number; headers?: Record<string, string>; body?: string | Buffer }): Promise<void>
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
  emulateMedia(params: { colorScheme?: 'light' | 'dark' | 'no-preference' | null }): Promise<void>
  readonly keyboard: { press(key: string): Promise<void> }
  readonly mouse: {
    move(x: number, y: number, options?: { steps?: number }): Promise<void>
    down(): Promise<void>
    up(): Promise<void>
    click(x: number, y: number): Promise<void>
    wheel(deltaX: number, deltaY: number): Promise<void>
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
  /**
   * Serve every request from a recorded HAR. `notFound: 'abort'` makes an unrecorded request fail
   * loudly instead of reaching the network, which is what makes an offline replay meaningful.
   */
  routeFromHAR(
    har: string,
    options?: { notFound?: 'abort' | 'fallback'; update?: boolean; url?: string | RegExp },
  ): Promise<void>
  /** Register a route; handlers run newest-first, so a later route sees a request before an older one. */
  route(url: string | RegExp, handler: (route: PwRoute) => Promise<void>): Promise<unknown>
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
      colorScheme?: 'light' | 'dark'
      /** Playwright records into this path and flushes it when the context closes. */
      recordHar?: { path: string; content?: 'embed' | 'attach' | 'omit'; mode?: 'full' | 'minimal' }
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

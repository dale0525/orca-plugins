# UX 审计工具 / UX Audit

An Orca `trusted-worker` plugin that audits a UI/UX surface for defects and returns evidence a
model can act on: screenshots, an element table, deterministic probes, form stress results, and a
graded (P0/P1) HTML report. It serves nine MCP tools over a loopback Streamable HTTP endpoint, so
any Orca Agent or Bot can use them without a terminal.

Runs are isolated: every `ux_open` gets its own temporary browser profile (deleted when the run
closes) and its own `runId`, so several Bots can audit at the same time without fighting over one
Chrome `SingletonLock`. Pass `profileName` when a login has to survive across runs. A flow can be
recorded into a sanitized HAR and replayed with no network at all, which is what makes a regression
suite deterministic.

Targets: **web** (its own browser), **CDP** (Electron / Tauri / WebView2, or an Android debug
WebView bridged by `adb forward`), **Android** (adb + uiautomator) and **iOS simulators**
(`xcrun simctl`, plus `idb` for interaction). Native desktop windows are **not** driven here: use
Orca's `orca-computer-use` for those.

## Install

This plugin lives in a **catalog** (multi-plugin) repository, so install it as a catalog source —
**not** through **Add plugin → From Git URL…**, which only accepts single-plugin repositories whose
root contains `orca-plugin.json`.

1. Open **Orca → Settings → Plugins**.
2. Click the **gear icon** (plugin settings) in the top-right corner and choose **Catalog sources…**
   (「目录来源…」).
3. Enter the Git URL `https://github.com/dale0525/orca-plugins.git` and the Git ref `main`, then
   click **Add source**（「添加源」).
4. Back in the plugin list, open **All / Not installed** (「全部 / 未安装」), find
   **UX 审计工具 (UX Audit)** and install it.
5. Approve the `trusted-worker` permissions it requests.

中文步骤：**Orca → 设置 → 插件 → 右上角齿轮（插件设置）→ 目录来源… → 填入 Git URL
`https://github.com/dale0525/orca-plugins.git` 与 Git 引用 `main` → 添加源**，然后回到插件列表
「全部 / 未安装」安装「UX 审计工具」并批准权限。

### Install from the CLI

```sh
orca plugin catalog add https://github.com/dale0525/orca-plugins.git --ref main
orca plugin install dale0525.ux-audit
```

Both commands answer `approval_required` with an `--approve <fingerprint>` command on their first
run; rerun the same command with that flag to approve it.

Orca copies only this directory. The plugin has **no build step**, **no npm runtime dependencies**
and no `node_modules/`; it ships a trimmed `playwright-core` under `vendor/`.

## Requirements

| | |
| :--- | :--- |
| Orca | ≥ 1.4.276 |
| macOS | Google Chrome or Microsoft Edge installed |
| Windows | Google Chrome, or Microsoft Edge (auto-detected) |
| Android (optional) | `adb` on `PATH`, or the `adbPath` setting |
| iOS (optional) | macOS with full Xcode (`xcrun simctl`); `idb` for taps and text input |

The browser is the system Chrome/Edge, not a Playwright download: nothing is fetched at install
time or at first use, so the plugin works offline.

## MCP

Streamable HTTP endpoint, fixed and declared in the manifest:

```
http://127.0.0.1:41741/mcp
```

Orca injects it into the tool list automatically. The endpoint is bound when the plugin is enabled
and kept warm by its status bar item, so the tools answer without a first-call delay. Tools appear
as `mcp__ux_audit__*` (or the Bot's own prefix) and are named `ux_open`, `ux_screenshot`,
`ux_probe`, `ux_act`, `ux_stress`, `ux_run_flow`, `ux_run_suite`, `ux_report`, `ux_close`.

| Tool | What it does |
| :--- | :--- |
| `ux_open` | Open a target (`web` / `cdp` / `android` / `ios`) as a **new isolated run**, and return its `runId`, an element table and a screenshot. `desktop` is refused with a pointer to `orca-computer-use`. Accepts `colorScheme`, `profileName`, and `networkMode` + `harPath` (web only). For Android, `dumpTimeoutMs` bounds the `uiautomator dump` (default 12000 ms, max 60000); `settleMs` (0..10000, default 0) waits after opening so the page can stabilise. `screenshot` (`viewport` default / `full` / `none`) controls the first capture; `inlineImages` (default false) controls base64 inlining; every capture is still saved and its `shots[].path` is returned; `timeBudgetMs` (default 30000, `0` disables) bounds the whole call. |
| `ux_screenshot` | Capture the viewport, the full scrollable surface (split into bands that respect image budgets) or a clip. `inlineImages` (default true; `false` saves only) and `maxInlineImages` (1..4) control inlining: a multi-band `fullPage` capture inlines only the **first** band by default, and all bands are still saved and listed in `shots[]`. Within one `runId`, a shot whose SHA-256 matches an image already inlined in that run is returned as metadata with `deduped: true` and no image block (there is no force-inline override; capture different pixels or a new run). `settleMs` (0..10000) waits before capture. `timeBudgetMs` (default 20000, `0` disables) bounds the call. A `fullPage` capture returns the `bands` it was split into (a single-band page returns one full-height band), and each band shot carries `shots[].segment` (`index` / `total` / `top`). |
| `ux_probe` | Deterministic checks: overflow, truncation, overlap, contrast, focus, console, touch-target, safe-area. Contrast composites ancestor `opacity` and reports colours it cannot read (`oklch()`, `color-mix()`) as `inconclusive`, never as a silent pass. Tune touch-target with `minTouchTargetCssPx` (web, CSS px; default 44) or `minTouchTargetDp` (Android, dp; default 48), and use `settleMs` (wait before probing) and `refresh` (force a fresh element-tree read first). `maxFindings` (default = the `maxFindings` setting, 50; max 10000) is the page size for `findings`; pass `offset` (use `nextOffset` from the previous page) to page through the rest — each page re-runs the probes, so dynamic pages can drift between pages. The response always keeps full-report `counts` and `totalFindings`, a boolean `truncated` (more findings remain or the driver dropped some), and `nextOffset` when another page exists. Each finding's `detail.message` is capped at 500 characters with a `…[truncated]` suffix. `inconclusive` is capped at 20 items by default (`maxInconclusive` overrides), with `inconclusiveTotal` and `inconclusiveTruncated` reported. `timeBudgetMs` (default 25000, `0` disables) bounds the call. |
| `ux_act` | click / fill / select / press / scroll / hover / hotkey / swipe / read, plus the run-level `viewport` / `colorScheme` / `goto` (web/CDP only), addressed by element index, visible text or screenshot pixel coordinates. `press` takes `key`; `scroll` without a target wheels the page at its centre, with `x`/`y` it wheels at that converted screenshot point, and with a `target` it scrolls the element into view and wheels at its visible hit centre (real `mouse.move` + `mouse.wheel`; CDP uses `Input.dispatchMouseEvent` `mouseWheel`). `read` returns structured read-only state (see below). `select` takes a `value` (an empty string is a valid option value), a visible `label`, or an `optionIndex`; `hotkey` takes `keys` such as `["Meta","w"]`; `refresh` re-reads the element table after the action; `settleMs` (0..10000, default 0) waits after the action before the table is re-read. `viewport` accepts a preset (`desktop`/`tablet`/`mobile`) or explicit `width`+`height` (1..8192, mutually exclusive with the preset); `colorScheme` takes `light`/`dark`; `goto` takes a `url` (http/https/file/about:blank). `includeElements` defaults to `false` (skips the element-table read and returns `elements: []`, `elementsOmitted: true`, `truncated: false`); `screenshot` defaults to `none` (`viewport` / `full` capture when requested); `inlineImages` defaults to `false`; pass explicit values to restore the older full response. `read` caps each text field at 2000 characters by default; `maxTextLength` overrides it. `timeBudgetMs` (default 20000, `0` disables) bounds the call. |
| `ux_stress` | rapid-click, long-input, empty-submit (and `rotate` on Android): measured, not judged. `screenshot` (`viewport` default / `full` / `none`) and `inlineImages` (default false) shape the follow-up capture; `true` still inlines. |
| `ux_run_flow` | Replay inline `steps` against a run, or a `flowPath` file (which gets its own run and closes it). `vars` fills `{{placeholders}}` in either form. `screenshotMode` is `none` / `fail` (only failing steps) / `last` (default, only the last executed step; when the flow continues past a failure, intermediate failure frames are not kept — use `fail` or `all` for that) / `all`; `inlineImages` defaults to `false`, so captured shots are saved and listed with paths without sending base64. `timeBudgetMs` (default 45000, `0` disables) bounds the whole call and returns `status: "partial"` with `nextStepIndex` when it runs out; resume with `fromStep` (plus the still-open `runId`). |
| `ux_run_suite` | Run a regression suite: `flowsDir` scans that directory's `*.json` files in file-name order, or `flowPaths` runs an explicit ordered list. Each file gets its own isolated run, one failure never stops the next, `skip: true` files are reported as skipped. `include` / `exclude` filter discovered files by case-insensitive substring or simple `*`/`?` glob on the relative path or file name (`exclude` wins); `maxFlows` (default 10) refuses a large `flowsDir` unless the caller opens the gate (an explicit `flowPaths` list is only limited when `maxFlows` is passed). `timeBudgetMs` bounds the suite at file boundaries; on running out the result is `status: "partial"` with `nextFlowIndex` / `remainingFlows` and a `partial` count, and `fromFlow` resumes from a file (by index or name). The result also carries `discoveredCount` / `filteredOutCount`; a filter that matches nothing returns an empty passing suite, not a blind run. |
| `ux_report` | Write `findings.json` and a fully escaped `report.html` for the run and return their absolute paths. |
| `ux_close` | Release one run's browser, profile lock, CDP attach, `adb forward` and `logcat` stream; `all: true` closes every run. |

Screenshots are **saved-only by default** for `ux_open`, `ux_act`, `ux_stress` and `ux_run_flow`
(`inlineImages` defaults to `false`); every capture is written under the run directory and listed in
`shots[]` with its `path`. Use `ux_screenshot` when you need to look at an image: its
`inlineImages` defaults to `true`, one result inlines at most **4** screenshots, a multi-band
`fullPage` capture inlines only the first band unless `maxInlineImages` says otherwise, and a
SHA-256 duplicate already inlined in the same run comes back with `deduped: true` instead of a
second base64 block. On Android/iOS the on-disk original stays full-resolution PNG; only the inline
image block is converted (best effort, via system `sips` or `ffmpeg`) to a long-edge ≤1024 JPEG q70,
falling back to the original PNG without error and still capping mobile inlining at one image when
no converter exists.

**Errors are structured JSON.** A failed tool call returns `isError: true` whose single text block
is `{"ok":false,"code":...,"error":...,"hint"?:...}` (the JSON-RPC `-326xx` error slot is reserved
for protocol-level faults). `code` is one of `INVALID_ARGUMENT`, `UNSUPPORTED_CAPABILITY`,
`NOT_FOUND`, `TIMEOUT`, `ABORTED`, `NAVIGATION_FAILED`, `ELEMENT_TREE_ERROR`, `SESSION_BUSY` or
`INTERNAL_ERROR`; `error` keeps the original readable message and `hint` (when present) names the
next step. Branch on `code`, not on the message text.

Safe `codemode` unpack (check `isError` first, and keep image base64 out of the text path):

```js
const result = await tools.mcp__ux_audit__ux_screenshot({ runId, fullPage: true })
const textBlock = result.content.find((block) => block.type === 'text')
const text = textBlock?.text ?? ''
if (result.isError) {
  // Normal tool errors carry structured JSON, but keep a plain-text fallback.
  let message = text || 'unknown tool error'
  try {
    const err = JSON.parse(text)
    message = `${err.code}: ${err.error}`
  } catch {
    // Non-JSON error text is still safe to surface as-is.
  }
  throw new Error(message)
}
let data
try {
  data = JSON.parse(text)
} catch {
  throw new Error(`expected a JSON text block, got: ${text.slice(0, 200)}`)
}
// Only parse text blocks; image blocks are binary/base64 and would bloat the context if stringified.
const images = result.content.filter((block) => block.type === 'image')
return { data, imageCount: images.length }
```

**Naming a run.** While exactly one run is open, `runId` may be omitted. As soon as a second run
is live, every tool that acts on a run requires it — acting on the wrong page is worse than asking.
At most 16 runs can be open at once.

## Options, budgets and noise

- **Timing.** `settleMs` (0..10000, default 0) waits before `ux_open` returns a shot, before a `ux_screenshot`, before `ux_probe` measures, and after a `ux_act` action before the element table is re-read — use it for pages that animate in or debounce. Each single-step tool also takes a `timeBudgetMs` ceiling (default: `ux_open` 30000, `ux_act` 20000, `ux_probe` 25000, `ux_screenshot` 20000; `0` disables) so one slow page cannot outlive the client timeout. On top of that, web/CDP interactions wait one double-rAF render frame; the page-side wait is best-effort and hard-capped in **Node** at 120 ms (a hidden/background tab throttles page timers and may never paint a frame, so the page cannot drag the action out), and a page that is navigated away or closed during that wait does not fail the action. Common sync or single-frame scroll/text updates are therefore already in the returned snapshot with `settleMs: 0`. `dumpTimeoutMs` bounds the Android `uiautomator dump` (default 12000 ms, clamped to 60000; a timeout degrades to the previous tree + `treeError`, it does not abort the run).
- **Touch-target thresholds.** Web/CDP measure CSS pixels (`minTouchTargetCssPx`, default 44); Android measures dp (`minTouchTargetDp`, default 48) and ignores the CSS value. `refresh` forces a fresh element-tree read before probing (Android) or after an action (`ux_act`).
- **Screenshots.** A `fullPage` capture that is too tall is split into bands; the result's `bands` lists each band's `{top,height}`, and every split shot carries `segment` (`index`/`total`/`top`) so a caller can stitch or line them up. All bands are saved to disk and returned in `shots[]`; by default only the first band is inlined (override with `maxInlineImages`, max 4). Web previews default to a 1024px long edge at JPEG q70 (explicit `scale`/`format` still override); Android/iOS inline previews are also converted best-effort to ≤1024 JPEG q70 while the on-disk PNG stays full resolution.
- **`select`.** Address an option by exact `value` (the empty string matches an “unset” option), by visible `label`, or by 0-based `optionIndex`; flow steps accept the same `optionIndex` field. An ambiguous label or a total miss is a hard error, never a silent pass.
- **`scroll` (real wheel).** Without a target the wheel is dispatched at the viewport centre; with `x`/`y` (screenshot pixels, mapped through the current screenshot frame) at that point; with a `target` the element is first scrolled into view and the wheel is dispatched at its visible hit centre. That covers a scrollable container and a non-scrolling overlay/button whose `onWheel` handler forwards the gesture — a target whose own `scrollTop` does not move is **not** an error (`changed` reports whether any scroll offset in the hit/ancestor chain or window moved). If the `onWheel` handler forwards the scroll to a container that is not an ancestor of the target, that container's movement is outside the snapshot, so `changed` can be `false`; the wheel was still dispatched and this is never an error. A non-scrolling target also means the bounded settle poll runs to its ~500 ms worst case before `changed: false` is returned, so a burst of no-op wheel steps is slower than real scrolls. A `target` without `direction`/`amount` keeps its 0.1.0 bring-into-view behaviour. On **Android 0.2.1**, `scroll` + `x`/`y` was executed as a swipe start point; **0.2.2 onwards** it is refused with a readable hint that points at `swipe` (which still accepts a start point) or `scroll` + `direction`/`amount`. iOS never supported wheel scrolling (with or without coordinates) and also refuses it with a readable hint.
- **`read` (structured, read-only).** `ux_act` action `read` takes a `target` (index, selector or visible text; omitted reads the document scroll root) and returns a `read` object: `target` (`document` for the root), `text` (`textContent` / `innerText`, each capped at 2000 characters by default with `truncated: true` when cut; pass `maxTextLength` to override — beyond the 60-character element-table cap), `attributes` (`title`, `role`, `class`, `href`, `placeholder`, `disabled`, `checked`, `value`, plus `aria-*` and `data-*` maps; only a `password` input's `value` is redacted to `[REDACTED]`), `metrics` (`scrollTop`, `scrollLeft`, `scrollHeight`, `scrollWidth`, `clientHeight`, `clientWidth`, `distanceToBottom = max(0, scrollHeight - clientHeight - scrollTop)`), `rect`, `visible` and `inViewport`. The state is sampled **when the action runs**; `settleMs` passed alongside `read` only delays the element-table re-read that follows the action, it does not make `read` observe a later state — use a `wait` flow step (or a separate settling action) before the `read` if a transition has to land first. There is no JS expression/script parameter and no `eval`/`new Function`/QuickJS: the page-side script is fixed, so the action is deterministic, zero-side-effect and adds no permission. Known scope: only `password` inputs are redacted; other `value`s and `data-*` attributes are returned as-is, and the payload has no aggregate size cap beyond the per-field text cap. Flow steps accept the same action (`{ "name": "panel", "action": "read", "target": "#panel" }`) and carry the state on that step's `read` field; Android/iOS refuse it with a readable hint.
- **Time budget and resuming.** `ux_run_flow` and `ux_run_suite` take `timeBudgetMs` (default 45000, `0` disables) so a large run still returns its completed work before the client times out. When the budget runs out the result is `status: "partial"` (`truncatedByTimeBudget: true`): a flow returns `nextStepIndex` and keeps its run open — resume with `fromStep` and the same `runId`. An external client abort sets `aborted: true` (also `status: "partial"`) instead of `truncatedByTimeBudget`, and the persisted partial file records which reason fired. A suite stops at a file boundary and returns `nextFlowIndex` + `remainingFlows` (and a `partial` count); `fromFlow` resumes the suite at a file, but **reruns that file from step 0** — to continue a file that was left partial by its own budget, use its `runId` with `ux_run_flow` + `fromStep` instead.
- **`hotkey`.** Pass a modifier-first chord of canonical key names, e.g. `["Meta","w"]` (⌘W) or `["Control","Shift","t"]`. Human aliases are normalised: `cmd`/`command` → `Meta`, `ctrl` → `Control`, `alt`/`option` → `Alt`, `shift` → `Shift`, and single keys are title-cased (`tab` → `Tab`).
- **`focus` probe side effect.** The focus walk presses **real Tab keys** to sample focus order, which can trigger `focusout`/validation on some forms and change page state; the probe records this as an `inconclusive` note so it is never silent. Run it last, or on a page whose state changes are acceptable.
- **Noise reduction and exemptions.** `overlap` only reports a real click-steal: it excludes `pointer-events:none` / `aria-hidden` / `inert` elements, a modal-locked background layer, a third element covering the pair, the smaller element sitting on top, and a `fixed`/`sticky` header occluding scrolled content. `contrast` composites ancestor `opacity` and marks colours in unreadable spaces (`oklch()`, `lab()`, `color-mix()`, …) `inconclusive` rather than guessing. `truncation` distinguishes a real ellipsis from a fallback-font intermediate layout.

Examples:

```json
{ "action": "scroll", "direction": "down", "amount": 400 }
{ "action": "scroll", "x": 640, "y": 400, "direction": "down", "amount": 120 }
{ "action": "scroll", "target": "#list", "direction": "down", "amount": 120 }
{ "action": "read", "target": "#panel" }
```

## Concurrent runs, profiles and HAR replay

- **Profiles.** Without `profileName` every run gets a throwaway profile under the system temp
  directory, deleted when the run closes; nothing is shared, so concurrent runs cannot collide.
  With `profileName: "work"` the run reuses `<dataDir>/profiles/work` (strictly validated: one path
  segment, no traversal, no Windows device names), which keeps a login across runs. A second run
  that names the same profile while the first is open is refused with an actionable message.
- **Recording.** `networkMode: "record"` writes Playwright's capture into a temporary directory,
  then rewrites it — `Cookie`/`Set-Cookie` and cookie jars removed, credential headers and query
  parameters masked, JSON/form bodies and bearer/JWT/`sk-…` patterns redacted — and moves the
  result atomically onto `harPath`. The raw capture is deleted; a `.zip` HAR is refused, because an
  archive could not be sanitised.
- **Replaying.** `networkMode: "replay"` serves every request from the HAR with
  `notFound: 'abort'`. Because sanitisation masks credential query values and POST bodies, a
  normalising route rewrites the live request back into the recorded form before the HAR router
  sees it — so a redacted HAR still replays a real session, while anything the HAR does not hold is
  aborted (no network) and reported. **A replay that missed a request is a failure**, not a
  footnote: `ux_run_flow` errors and `ux_run_suite` marks that file failed, listing the missing URLs
  and pointing at `networkMode: "record"`.
- `networkMode` is `web` only: a `cdp` session belongs to a running app this plugin does not own.

## Flow files

`ux_run_flow` with `flowPath` (and `ux_run_suite`) read a JSON script:

```json
{
  "name": "login",
  "targetType": "web",
  "url": "{{baseUrl}}/login",
  "viewport": "mobile",
  "colorScheme": "light",
  "networkPolicy": "har-replay",
  "harFile": "../mocks/login.har",
  "liveVerifiedAt": "2026-01-01T00:00:00Z",
  "skip": false,
  "steps": [
    { "name": "open", "action": "goto", "url": "{{baseUrl}}/login" },
    { "name": "fill", "action": "fill", "target": "#email", "value": "{{user}}" },
    { "name": "submit", "action": "press", "key": "Enter" },
    { "name": "city", "action": "select", "target": "#city", "value": "北京" },
    { "name": "city2", "action": "select", "target": "#city", "optionIndex": 0 },
    { "name": "dark", "action": "colorScheme", "colorScheme": "dark" },
    { "name": "scroll list", "action": "scroll", "target": "#list", "direction": "down", "amount": 120 },
    { "name": "read panel", "action": "read", "target": "#panel", "screenshot": "none" },
    { "name": "welcome", "action": "assert", "expect": { "visible": "欢迎" } }
  ]
}
```

`harFile` resolves relative to the flow file. `networkPolicy: "har-replay"` replays by default;
passing `networkMode` to `ux_run_flow` overrides it for that call. `{{vars}}` are strict: an
undefined variable fails the run before the first navigation, and substituted values are never
re-scanned.

A suite is selected one of two ways, never both: `flowsDir` scans that directory's `*.json` files in
file-name order, while `flowPaths` runs an explicit ordered list of files (use it to pin a subset or
a deliberate order).

## Settings

Everything is configured in **Orca → Settings → Plugins → UX 审计工具**; no environment variable is
needed (Orca's worker environment strips custom `UX_AUDIT_*` variables, so settings are the only
supported path).

| Setting | Default | Meaning |
| :--- | :--- | :--- |
| `browserChannel` | `auto` | `auto` prefers Chrome and falls back to Microsoft Edge; or pin `chrome` / `msedge`. |
| `browserPath` | `""` | Explicit browser executable (supports `~`). An explicit path that does not exist is an error, never a silent fallback. |
| `headed` | `false` | Show the audit browser window (needed for a manual login or QR scan). |
| `defaultViewport` | `desktop` | `desktop` 1440×900, `tablet` 768×1024, `mobile` 390×844. |
| `targetLongEdge` | `1024` | Long-edge pixel cap for Web/CDP screenshots (JPEG q70); never upscales. Pass `scale: 1` to `ux_screenshot` for original pixels. |
| `idleTimeoutSec` | `300` | Idle seconds before the browser closes itself; `0` disables. |
| `maxFindings` | `50` | Default page size for `ux_probe` findings (full counts and pagination are still returned); the report states any cut. |
| `runRetentionDays` | `7` | Days a run directory is kept; `0` disables pruning. |
| `dataDir` | `""` | Root of `runs/` and `profiles/`; empty means `~/.ux-audit` (`%USERPROFILE%\.ux-audit` on Windows). |
| `profileDir` | `""` | Kept for compatibility only. 0.2.0 uses an isolated temporary profile by default; persist a login with the `profileName` tool argument instead. |
| `adbPath` | `""` | `adb` executable for Android; empty uses `PATH`. |

## Commands and status bar

| Command | What it does |
| :--- | :--- |
| `uxAudit.showStatus` | Show the endpoint, the resolved browser, every active run and the data directory. |
| `uxAudit.closeSession` | Close every active audit session and release their browsers and profile locks. |
| `uxAudit.restartMcp` | Re-bind the local endpoint without restarting Orca. |

The status bar item follows the state: `UX 审计` (idle), `UX 审计中 (<platform>)` (one run open),
`UX 审计中 (<n> 个会话)` (several) and `UX 端口冲突` (something else owns port 41741 — release it, then
run `uxAudit.restartMcp`).

## Platform notes

### macOS

Chrome and Edge are probed in `/Applications` and `~/Applications`. If neither is installed, the
plugin says which paths it tried and asks for `browserPath`.

### Windows

Orca's worker environment keeps only a whitelist of variables, and `PROGRAMFILES`,
`PROGRAMFILES(X86)` and `HOMEDRIVE` are **not** on it. Playwright's own `channel: 'chrome'`
resolution depends on those variables, so this plugin probes the install locations itself — from
`SYSTEMDRIVE` (`C:\Program Files`, `C:\Program Files (x86)`) and `LOCALAPPDATA` — and launches the
browser by `executablePath`. Edge is used automatically when Chrome is absent.

Every child process (`adb`, `taskkill`) runs with `windowsHide`, so no console window flashes, and
an `adb.cmd`/`adb.bat` shim is executed through `%COMSPEC% /d /s /c` because Node cannot execute a
batch file directly. `adb logcat` is stopped with `taskkill /PID <pid> /T /F`, since `child.kill()`
does not reap a process tree on Windows.

### Chrome profile lock

Only one browser can hold a user-data directory. Runs use their own temporary profile by default,
so this only comes up when two runs name the same `profileName`: `ux_open` then says which profile
is held and names the fix (`ux_close`, a different name, or no name at all) instead of failing
obscurely.

## Using it from a Bot or Agent

Attach the `ux-audit` MCP server to the Bot (Orca does this from `contributes.mcpServers`), then ask
for an audit in plain language; the model calls `ux_open` → `ux_probe` → `ux_act` / `ux_stress` →
`ux_report` → `ux_close`. A typical instruction:

> 用 ux-audit 打开 http://127.0.0.1:5173 ，跑一遍全部探针，点一遍「提交」按钮，把发现整理成 P0/P1 报告。

For the `UX 审计师` Bot: install the plugin, enable it, then add the `ux-audit` MCP server to that
Bot's tool list. The nine tools appear as `mcp__ux_audit__*`; the report path returned by
`ux_report` opens in any browser.

## Layout

```text
orca-plugin.json          manifest (MCP endpoint, status bar, 3 commands, 11 settings)
src/worker.ts             activate/deactivate, status bar, commands, endpoint lifecycle
src/core/                 config, paths, processes, browser resolution, session, probes, report,
                          har (record/sanitise/replay), flow-file (parse/vars/discovery)
src/drivers/              playwright (web/cdp), android, ios
src/mcp/                  tool schemas + handlers, JSON-RPC dispatcher, HTTP endpoint
vendor/playwright-core/   11 runtime files of playwright-core 1.65.2 (Apache-2.0), no build step
tests/                    node:test suites run by `orca plugin test plugins/ux-audit`
```

`vendor/playwright-core/` is regenerated by `node scripts/vendor-playwright.mjs` at the repository
root when upgrading Playwright; the script copies the eleven whitelisted files and verifies the
count, the size, the absence of symlinks and that `index.mjs` still loads.

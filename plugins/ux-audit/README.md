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
| `ux_open` | Open a target (`web` / `cdp` / `android` / `ios`) as a **new isolated run**, and return its `runId`, an element table and a screenshot. `desktop` is refused with a pointer to `orca-computer-use`. Accepts `colorScheme`, `profileName`, and `networkMode` + `harPath` (web only). |
| `ux_screenshot` | Capture the viewport, the full scrollable surface (split into bands that respect image budgets) or a clip. |
| `ux_probe` | Deterministic checks: overflow, truncation, overlap, contrast, focus, console, touch-target, safe-area. Contrast composites ancestor `opacity` and reports colours it cannot read (`oklch()`, `color-mix()`) as `inconclusive`, never as a silent pass. |
| `ux_act` | click / fill / select / press / scroll / hover / hotkey / swipe, addressed by element index, visible text or screenshot pixel coordinates. `press` takes `key`; `scroll` without a target scrolls the page, with a target and a direction it scrolls that container. |
| `ux_stress` | rapid-click, long-input, empty-submit (and `rotate` on Android): measured, not judged. |
| `ux_run_flow` | Replay inline `steps` against a run, or a `flowPath` file (which gets its own run and closes it). `vars` fills `{{placeholders}}` in either form. |
| `ux_run_suite` | Run a regression suite: `flowsDir` scans that directory's `*.json` files in file-name order, or `flowPaths` runs an explicit ordered list. Each file gets its own isolated run, one failure never stops the next, `skip: true` files are reported as skipped. |
| `ux_report` | Write `findings.json` and a fully escaped `report.html` for the run and return their absolute paths. |
| `ux_close` | Release one run's browser, profile lock, CDP attach, `adb forward` and `logcat` stream; `all: true` closes every run. |

A result inlines at most **4** screenshots; every capture is also written under the run directory
and its path is returned.

**Naming a run.** While exactly one run is open, `runId` may be omitted. As soon as a second run
is live, every tool that acts on a run requires it — acting on the wrong page is worse than asking.
At most 16 runs can be open at once.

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
    { "name": "dark", "action": "colorScheme", "colorScheme": "dark" },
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
| `targetLongEdge` | `1280` | Long-edge pixel cap for returned screenshots; never upscales. Pass `scale: 1` to `ux_screenshot` for original pixels. |
| `idleTimeoutSec` | `300` | Idle seconds before the browser closes itself; `0` disables. |
| `maxFindings` | `200` | Findings kept in one report; the cut is stated in the report. |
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

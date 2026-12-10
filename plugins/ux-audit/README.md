# UX 审计工具 / UX Audit

An Orca `trusted-worker` plugin that audits a UI/UX surface for defects and returns evidence a
model can act on: screenshots, an element table, deterministic probes, form stress results, and a
graded (P0/P1) HTML report. It serves eight MCP tools over a loopback Streamable HTTP endpoint, so
any Orca Agent or Bot can use them without a terminal.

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
`ux_probe`, `ux_act`, `ux_stress`, `ux_run_flow`, `ux_report`, `ux_close`.

| Tool | What it does |
| :--- | :--- |
| `ux_open` | Open a target (`web` / `cdp` / `android` / `ios`), return a `runId`, an element table and a screenshot. `desktop` is refused with a pointer to `orca-computer-use`. |
| `ux_screenshot` | Capture the viewport, the full scrollable surface (split into bands that respect image budgets) or a clip. |
| `ux_probe` | Deterministic checks: overflow, truncation, overlap, contrast, focus, console, touch-target, safe-area. Probes a driver cannot decide come back as `inconclusive`, never as a silent pass. |
| `ux_act` | click / fill / press / scroll / hover / hotkey / swipe, addressed by element index, visible text or screenshot pixel coordinates. |
| `ux_stress` | rapid-click, long-input, empty-submit (and `rotate` on Android): measured, not judged. |
| `ux_run_flow` | Replay a fixed step list and collect per-step evidence, so a flow can be run before and after a fix. |
| `ux_report` | Write `findings.json` and a fully escaped `report.html` for the run and return their absolute paths. |
| `ux_close` | Release the browser, the profile lock, the CDP attach, the `adb forward` and the `logcat` stream. |

A result inlines at most **4** screenshots; every capture is also written under the run directory
and its path is returned.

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
| `dataDir` | `""` | Root of `runs/` and the default `profile/`; empty means `~/.ux-audit` (`%USERPROFILE%\.ux-audit` on Windows). |
| `profileDir` | `""` | Browser user-data directory that keeps logins; empty means `<dataDir>/profile`. |
| `adbPath` | `""` | `adb` executable for Android; empty uses `PATH`. |

## Commands and status bar

| Command | What it does |
| :--- | :--- |
| `uxAudit.showStatus` | Show the endpoint, the resolved browser, the active run and the data directory. |
| `uxAudit.closeSession` | Close the current audit session and release the browser and the profile lock. |
| `uxAudit.restartMcp` | Re-bind the local endpoint without restarting Orca. |

The status bar item follows the state: `UX 审计` (idle), `UX 审计中 (<platform>)` (a run is open) and
`UX 端口冲突` (something else owns port 41741 — release it, then run `uxAudit.restartMcp`).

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

Only one browser can hold a user-data directory. If a previous run is still open, `ux_open` says
so and names the fix (`ux_close`, or a separate `profileDir`) instead of failing obscurely.

## Using it from a Bot or Agent

Attach the `ux-audit` MCP server to the Bot (Orca does this from `contributes.mcpServers`), then ask
for an audit in plain language; the model calls `ux_open` → `ux_probe` → `ux_act` / `ux_stress` →
`ux_report` → `ux_close`. A typical instruction:

> 用 ux-audit 打开 http://127.0.0.1:5173 ，跑一遍全部探针，点一遍「提交」按钮，把发现整理成 P0/P1 报告。

For the `UX 审计师` Bot: install the plugin, enable it, then add the `ux-audit` MCP server to that
Bot's tool list. The eight tools appear as `mcp__ux_audit__*`; the report path returned by
`ux_report` opens in any browser.

## Layout

```text
orca-plugin.json          manifest (MCP endpoint, status bar, 3 commands, 11 settings)
src/worker.ts             activate/deactivate, status bar, commands, endpoint lifecycle
src/core/                 config, paths, processes, browser resolution, session, probes, report
src/drivers/              playwright (web/cdp), android, ios
src/mcp/                  tool schemas + handlers, JSON-RPC dispatcher, HTTP endpoint
vendor/playwright-core/   11 runtime files of playwright-core 1.65.2 (Apache-2.0), no build step
tests/                    node:test suites run by `orca plugin test plugins/ux-audit`
```

`vendor/playwright-core/` is regenerated by `node scripts/vendor-playwright.mjs` at the repository
root when upgrading Playwright; the script copies the eleven whitelisted files and verifies the
count, the size, the absence of symlinks and that `index.mjs` still loads.

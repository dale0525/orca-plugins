# Bot 同步管理 / Bot Sync

An Orca `trusted-worker` plugin that keeps Orca Bots in sync across machines through a private
GitHub repository and native Git: per-hunk `SOUL.md` merges, per-file choices, MCP port adaptation
and a safe-restart queue for the changes Orca only reads at startup.

## Install

Add the catalog Git URL `https://github.com/dale0525/orca-plugins.git` in
Orca → Settings → Plugins, then install **Bot 同步管理**. Orca copies only this directory; the
plugin has no build step, no npm runtime dependencies and no `node_modules/`.

Requirements: `git` on `PATH`, Orca ≥ 1.4.291.

## Configuration

Open the panel and fill the form, or set the same keys in Orca → Settings → Plugins:

| Setting | Default | Meaning |
| :--- | :--- | :--- |
| `owner` | `""` | GitHub user or organisation that owns the sync repository. Required. |
| `repo` | `""` | Repository name. Use a **private** repository. Required. |
| `branch` | `main` | Branch to sync. |
| `folder` | `""` | Sub-directory inside the repository; empty means the repository root. |

The GitHub token (PAT, `contents: read and write`) is **not** a setting: the panel writes it
through `secrets:own` and only ever shows “已安全存入系统钥匙串”. The panel refuses to pretend it
saved a token when `secrets.protection` is not `os-keyring`.

## Security model

- The PAT never reaches `.git/config`, argv, logs or any settings file. Network subprocesses get it
  as a `GIT_CONFIG_VALUE` extra header, and every captured stdout/stderr is redacted first.
- Symlinks are never followed or copied; `MEMORY.md`, `memory/`, `AGENTS.md`, `CLAUDE.md`,
  `bot.json`, `.agents/`, `.claude/`, `.orca/`, nested `.git/` and every SQLite file are excluded
  from sync. `SOUL.md`, `avatar.png` and `.orca/bot-tools.json` use their own channels.
- MCP credentials (headers/env whose key matches authorization/cookie/token/secret/api-key/
  password/bearer/credential) are stripped before a server config is written to the repository,
  and the local device keeps its own values when a server is restored.
- The panel renders only escaped values; the worker answers every request under 512 KiB (avatar
  PNGs are chunked at ≤ 300 KiB, file lists are paged).

## Panel

Five views, all in one isolated HTML frame (`ui: "html"`, `whenHidden: "keep"`):

1. **未配置引导 / 设置** — repository form, PAT password field, Git and keychain health badges,
   “测试连接” and “保存并同步”, plus the private-repository warning.
2. **总列表** — repository chip, refresh and settings, progress bar, last-apply banner, conflict
   banner, the amber “N 项变更待安全重启生效” bar, search, status filter chips and one card per Bot
   with its enable checkbox, avatar, `specialty`, diff summary and contextual actions.
3. **差异审查** — sticky header with bulk presets, four tabs (`SOUL.md`, `文件`, `元数据与头像`,
   `MCP 工具`) with per-item `远端→本机` / `本机→远端` / `跳过` choices, an amber identity-paragraph
   confirmation, file pagination and on-demand inline diffs, and a sticky commit bar with the live
   hot / push / restart summary.
4. **待应用队列与安全重启** — every queued op with its own undo button, the restart risk statement
   and a checkbox-gated “我已知晓，立即安全重启并应用”.
5. **同步中 / 错误 / 冲突** — throttled progress, structured error callouts with a retry action and
   a conflict banner that re-pulls the remote instead of overwriting.

Themes come from the host `--orca-*` tokens; the only extra colours are `--bs-success` and
`--bs-warning`, defined per theme, and every status tint is a `color-mix` of them at 12 %.

## Safe restart

Orca's Bot registry and metadata live in `profile-state.db`, which the Orca main process owns. File
changes (`SOUL.md`, `skills/`, `corpus/`, `avatar.png`, MCP config) apply immediately; registry
changes are queued and applied by `src/helper/apply-helper.mjs`, which runs detached from Orca:

1. asks Orca to quit and waits for the main PID to disappear (never force-kills),
2. backs up `profile-state.db` with `node:sqlite`'s `backup()` and verifies `integrity_check`,
3. opens `BEGIN IMMEDIATE`, compares the `revision` / `content_hash` baseline (a mismatch rolls
   back, keeps the queue and reports `cas_conflict`),
4. applies the ops, bumps each domain revision and `content_hash`, then removes staged folders,
5. writes `last-apply-result.json` and reopens Orca.

Running agents and terminals are interrupted by the restart, and the panel says so before the
second confirmation. Nothing is modified when Orca does not exit in time.

## Repository layout

```text
<syncRoot>/
├── .bot-sync-repo.json
└── bots/<ascii-base>-<identityKey[0:8]>/
    ├── manifest.json        # schemaVersion 1, no local ids, paths or secrets
    ├── SOUL.md              # original UTF-8 bytes
    ├── avatar.png           # only when the avatar is an upload
    ├── bot-tools.sync.json  # logical, credential-free MCP config
    └── files/               # skills/, corpus/ and other ordinary files
```

`identityKey = sha256(JSON.stringify([name.trim(), soulDescription(soul) ?? '']))`, so two Bots with
the same name but a different one-line description get different folders and never collide.

## Development

```sh
npx tsc -p plugins/bot-sync            # strict type check, no emit
orca plugin test plugins/bot-sync --json
orca plugin check plugins/bot-sync --json
orca plugin validate plugins/bot-sync --json
```

`tsconfig.json` extends the typings `orca plugin types` writes into `.orca/types/` and only uses
paths inside this directory. Orca ships no Node typings, so `src/shared/node-types.d.ts` pulls the
`@types/node` that a checkout of this repository installs; nothing there ships at runtime.

### UX preview

`tests/ux-preview.mjs` serves the real panel to a browser with zero npm dependencies (Node 24+
`node:http` and `node:module.stripTypeScriptTypes`), together with Orca's `--orca-*` theme tokens
and an in-memory `window.orca` mock:

```sh
node plugins/bot-sync/tests/ux-preview.mjs --port 0
# URL=http://127.0.0.1:<port>/
```

Scenarios: `?scenario=onboarding|list|diff-soul|diff-files|diff-meta-avatar|diff-mcp|pending-restart|conflict|error`,
theme: `?theme=light|dark`. `diff-meta-avatar` generates a real PNG so the chunked
`diff.getAvatarChunk` assembly is exercised against an actual image. Every control in the preview
(checkboxes, tabs, per-hunk choices, file pagination, inline diffs, both confirmation dialogs,
“测试连接” and “保存并同步”) drives the same state machine the panel runs in Orca.

All demo data is generic: `octo-org/bots-repo`, `/opt/custom-tools/mcp.js`, `C:\Tools\workspace`.

## License

MIT

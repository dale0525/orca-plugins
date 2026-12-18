# Bot 同步管理 / Bot Sync

An Orca `trusted-worker` plugin that keeps Orca Bots in sync across machines through a private
GitHub repository and native Git: per-hunk `SOUL.md` merges, per-file choices, MCP port adaptation,
a safe-restart queue for the changes Orca only reads at startup, a whitelist-based sync scope
(`skills/` + `corpus/` by default, with per-Bot include/exclude rules), cloud-residue and local
old-copy cleanup prompts, and a duplicate-name resolver that cleans redundant cloud copies in one
atomic, rollback-safe commit.

## Install

This plugin lives in a **catalog** (multi-plugin) repository, so install it as a catalog source —
**not** through **Add plugin → From Git URL…**, which only accepts single-plugin repositories whose
root contains `orca-plugin.json` and therefore fails for this repository and for this sub-directory.

1. Open **Orca → Settings → Plugins**.
2. Click the **gear icon** (plugin settings) in the top-right corner and choose **Catalog sources…**
   (「目录来源…」).
3. Enter the Git URL `https://github.com/dale0525/orca-plugins.git` and the Git ref `main`, then
   click **Add source** (「添加源」).
4. Back in the plugin list, open **All / Not installed** (「全部 / 未安装」), find
   **Bot 同步管理** and install it.
5. Approve the `trusted-worker` permissions it requests.

中文步骤：**Orca → 设置 → 插件 → 右上角齿轮（插件设置）→ 目录来源… → 填入 Git URL
`https://github.com/dale0525/orca-plugins.git` 与 Git 引用 `main` → 添加源**，然后回到插件列表
「全部 / 未安装」安装「Bot 同步管理」并批准权限。

### Install from the CLI

```sh
orca plugin catalog add https://github.com/dale0525/orca-plugins.git --ref main
orca plugin install dale0525.bot-sync
```

Both `orca plugin catalog add` and `orca plugin install` answer `approval_required` with an
`--approve <fingerprint>` command on their first run; rerun the same command with that flag to
approve it.

Orca copies only this directory; the plugin has no build step, no npm runtime dependencies and no
`node_modules/`.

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
  from sync. `SOUL.md`, `avatar.png` and `.orca/bot-tools.json` use their own channels. On top of
  those red lines, ordinary files only sync when they fall inside the Bot's sync scope — the default
  whitelist is `skills/` and `corpus/` (see **Sync scope** below). A Bot's own `.gitignore` (and the
  sync repository's root `.gitignore`) still applies inside the scope: it can exclude files or
  re-include a negated file inside a scoped folder, but it can never pull an out-of-scope path in.
- MCP `env` and an HTTP server's `headers` are synced **in plain text**: whatever the Bot's
  `.orca/bot-tools.json` carries (including `Authorization`, `Cookie`, `X-API-Key`, `Token` and
  `GITHUB_TOKEN`-style `env` keys) is written to `bot-tools.sync.json` in the repository and restored
  on the other machine. This is only safe because the sync repository is private — treat that
  repository's access list as access to those credentials. MCP servers contributed by an installed
  plugin (`novel-workbench`, `ux-audit`, …) carry a `plugin` marker and are skipped in both
  directions: they never enter the repository and are never overwritten by it.
- A `credential` never crosses machines. Orca stores it as a handle into *this* machine's
  `~/.orca/bot-tool-credentials` store, so another machine's handle is useless there — and an old one
  is worse than useless: writing a new `headers` block next to it makes Orca's sign-in path reject the
  server outright. Orca also treats the plaintext `headers` block as a one-time hand-over: on the next
  read it imports the values into that credential store and **erases them from the file**. bot-sync
  therefore keeps its own copy in `<pluginDataDir>/sync-headers.json` (owner-only `0600`), keyed by Bot
  folder and server name, and uses it for every diff and push. Saving headers in the panel writes them
  back into `.orca/bot-tools.json` and deletes the stale `credential`, so Orca imports them cleanly.
  Pulling a server whose remote headers were cleared deletes the local `credential` only when this
  plugin managed that server; a Bot's own OAuth or native sign-in is left untouched.
- `bot-sync`'s own GitHub PAT is a different matter: it stays in the OS keychain, reaches Git only
  through a `GIT_CONFIG_VALUE` extra header, and every captured stdout/stderr is redacted first.
  GitHub may still reject a push with **Push Protection** because the repository contents now carry
  plain-text credentials; that failure comes back as the `push_protection` code with the unblock link
  GitHub printed (`…/security/secret-scanning/unblock-secret/…`) and a hint to open it, or to turn
  Push Protection off in the private repository's settings and retry.
- The panel renders only escaped values; the worker answers every request under 512 KiB (avatar
  PNGs are chunked at ≤ 300 KiB, file lists are paged).

## Panel

Six views, all in one isolated HTML frame (`ui: "html"`, `whenHidden: "keep"`):

1. **未配置引导 / 设置** — repository form, PAT password field, Git and keychain health badges,
   “测试连接” and “保存并同步”, plus the private-repository warning.
2. **总列表** — repository chip, refresh and settings, progress bar, last-apply banner, conflict
   banner, the amber “N 项变更待安全重启生效” bar, search, status filter chips and one card per Bot
   with its enable checkbox, avatar, `specialty`, diff summary and contextual actions. A Bot with a
   duplicate name keeps its disabled checkbox and `重名冲突` badge and offers one primary action,
   `处理重名`. A Bot whose scope has leftovers carries non-blocking muted badges: `云端含 N 项未同步历史文件`
   (remote residue), `本机含 N 项未同步文件` (unsynced local candidates) and
   `本机含 N 项云端已清理旧副本` (2A local old copies); zero counts render no badge placeholder.
3. **重名冲突处理** — a view isomorphic to the diff view for one duplicated name: a sticky header
   (`← 返回列表`, Bot name, `重名冲突` badge, `本机 X 个 · 云端 Y 个`), a single-select list of every
   copy (local folder or remote directory) with per-copy reference time, file count/size, MCP
   summary and `bot.json` health, a read-only comparison of any two copies (`SOUL.md` hunks or file
   list plus avatar), and a sticky footer with the exact retained/removed summary, the safety note,
   a checkbox-gated `确认清理 N 个云端副本` button and the push-failure bar. Picking a cloud copy to
   keep while one local copy exists can clean the rest and go straight to the sync diff; keeping a
   local copy cleans every cloud copy and returns to the list. Local folders are never touched.
4. **差异审查** — sticky header with bulk presets, four tabs (`SOUL.md`, `文件`, `元数据与头像`,
   `MCP 工具`) with per-item `远端→本机` / `本机→远端` / `跳过` choices, file pagination and
   on-demand inline diffs, and a sticky commit bar with the live hot / push / restart summary. The
   `MCP 工具` tab also lists every local HTTP MCP server with a `管理请求头` button that opens the
   request-header editor (add, reveal, edit and delete rows, with inline validation); a `仅本机` Bot
   with HTTP servers offers the same editor from its card. The `文件` tab adds four scope-aware
   sections around the file list: a top sync-scope summary bar (`默认同步 skills/、corpus/`,
   `额外纳入 N 项`, `已排除 M 项`, the scope-diff direction control and the expandable
   `管理同步范围` editor); the cloud-residue banner with per-group `保留并纳入同步` /
   `清理云端旧副本` and the batch `清理全部未同步云端旧文件` action behind a checkbox-gated
   second confirmation; 2A local old-copy cards (green when every local file matches the cleanup
   record, warning when new or modified files exist) with `清理本机旧副本` / `保留本机文件（不再提示）`;
   and a default-collapsed `本机未同步的目录与文件（N 项）` section at the bottom whose groups can
   be expanded into a paginated detail list and included with one click.
5. **待应用队列与安全重启** — every queued op with its own undo button, the restart risk statement
   and a checkbox-gated “我已知晓，立即安全重启并应用”.
6. **同步中 / 错误 / 冲突** — throttled progress, structured error callouts with a retry action and
   a conflict banner that re-pulls the remote instead of overwriting.

Themes come from the host `--orca-*` tokens; the only extra colours are `--bs-success` and
`--bs-warning`, defined per theme, and every status tint is a `color-mix` of them at 12 %.

## Safe restart

Orca's Bot registry and metadata live in `profile-state.db`, which the Orca main process owns. File
changes (`SOUL.md`, `skills/`, `corpus/`, `avatar.png`, MCP config) apply immediately; registry
changes are queued and applied by `src/helper/apply-helper.mjs`, which runs detached from Orca:

1. asks Orca to quit and waits for the main PID to disappear (never force-kills; a refused macOS
   Automation request falls back to one `SIGTERM` after a 1 s confirmation instead of waiting out the
   full 25 s timeout),
2. backs up `profile-state.db` with `node:sqlite`'s `backup()` and verifies `integrity_check`,
3. opens `BEGIN IMMEDIATE` and compares the baseline. The `revision` / `content_hash` pair of `bots`
   and `folderWorkspaces` must match, unless Orca only flushed unrelated rows while shutting down
   (`lastActivityAt`, `isUnread`, `itemsSeen`, `chatSessionId`, ...). Then the per-op target baselines
   decide: a queued Bot deleted, moved or edited outside bot-sync, or a target folder taken by another
   Bot, still rolls back, keeps the queue and reports `cas_conflict`; jobs written by older versions
   without baselines keep the strict whole-domain comparison,
4. applies the ops in place on the rows it just read, bumps each domain revision and `content_hash`,
   and never overwrites the flushed rows it does not own, then removes staged folders,
5. writes `last-apply-result.json` and reopens Orca.

Running agents and terminals are interrupted by the restart, and the panel says so before the
second confirmation. Nothing is modified when Orca does not exit in time.

## Repository layout

```text
<syncRoot>/
├── .bot-sync-repo.json
└── bots/<ascii-base>-<identityKey[0:8]>/
    ├── manifest.json        # schemaVersion 1, no local ids, paths or secrets; optional syncScope
    ├── cleanup.json         # cloud-cleanup tombstone metadata: latest event per path, file digests only, no file content
    ├── SOUL.md              # original UTF-8 bytes
    ├── avatar.png           # only when the avatar is an upload
    ├── bot-tools.sync.json  # logical MCP config: env and HTTP headers in plain text, never a credential
    └── files/               # only paths inside the Bot's sync scope (default skills/ and corpus/)
```

`identityKey = sha256(JSON.stringify([normalizeIdentityName(name)]))` where `normalizeIdentityName` is
`name.trim().normalize('NFC')` (case-sensitive), so a Bot's identity is its **name alone**. The one-line
description (`soulDescription`, the first non-`#` paragraph of `SOUL.md`) is display-only: it no longer
affects pairing, the folder slug, or whether two Bots collide, and editing the first paragraph is an
ordinary `SOUL.md` change instead of an identity event.

Two Bots (or two repository directories) with the same name therefore resolve to one identity: bot-sync
reports them as a **duplicate conflict**, lists every colliding local folder / remote directory, and
blocks push / pull / delete / enable for that entry until the extra copies are cleaned up — it never
silently overwrites one with the other. The `处理重名` view keeps every copy (not just the first) with
a scoped `copyId` (`local:<folder>` / `remote:<dir>`), compares any two of them read-only, and offers
one atomic cleanup: every chosen remote directory is deleted, committed and pushed inside a single
`git` mutex. If deleting, committing or pushing fails — offline, auth, non-fast-forward, Push
Protection — the cache is reset to the commit the cleanup started from before the structured error
(including `rolledBack: true`) is returned, so a failed cleanup never leaves an unpushed “deleted”
tree and the button can simply be retried. Local Bot folders, `bot.json` and `profile-state.db` are
never modified: a local folder whose `bot.json` cannot prove ownership is flagged `元数据缺失` and
must be removed by hand (then restart Orca safely). A repository written by 0.3.x keeps its old
`<ascii-base>-<description-hash>` directories; they still pair by `manifest.identity.name` and are
renamed to the new name-only slug on the next push.

## Sync scope (whitelist)

Ordinary files only cross machines when they fall inside the Bot's sync scope. The **default
whitelist** is `skills/` and `corpus/`; everything else in the Bot folder is local-only unless a
scope rule says otherwise:

- `include` adds extra paths (prefix match from the Bot root), e.g. `references`, `templates`,
  `reports`. A path may be a top-level directory or a nested path.
- `exclude` removes paths and always wins over the default whitelist and `include`. Excluding
  `skills/` is allowed, but the panel shows an inline warning that the Bot's skill pack will no
  longer sync across devices.
- Red-line paths and dedicated channels can never be included: `SOUL.md`, `avatar.png`,
  `bot.json`, `.orca/bot-tools.json`, `MEMORY.md`, `memory/`, `AGENTS.md`, `CLAUDE.md`, `.git/`,
  `.agents/`, `.claude/` and run-time noise. Absolute paths, backslashes and `..` segments are
  refused inline in the panel; the worker also rejects them with `invalid_params`.

The rules are stored per Bot on each machine (`<pluginDataDir>/sync-scope.json`, with the value
last chosen and the baseline both machines agreed on) and travel with the Bot in `manifest.json`'s
optional `syncScope` field. In the `文件` tab the summary bar shows `默认同步 skills/、corpus/`,
`额外纳入 N 项` and `已排除 M 项`, and `管理同步范围` expands the rule list (each rule can be revoked
or restored to default) plus the add row. When the local and remote rules differ, the scope diff
preselects the backend default: a local-only change preselects `本机→远端`, a both-side change is a
conflict and preselects `跳过`, and a remote-only change is adopted automatically. Submitting the
scope direction sends the rule change with the Bot.

Local files outside the scope are never deleted or ignored silently: the bottom of the `文件` tab
lists them in a default-collapsed `本机未同步的目录与文件（N 项）` section aggregated by top-level
directory or file (file count and size). Each group can be expanded into a paginated detail list
and included with `加入同步`. When there are no unsynced candidates, no residue, no cleanup prompt
or no custom rule, the corresponding section is omitted instead of rendering an empty card.

## Cloud residue and local old copies

Two cleanup flows follow a scope change across devices:

- **Cloud residue** — files still physically present under `files/` in the private repository that
  the Bot's scope no longer includes. The `文件` tab shows a banner aggregated by top-level path;
  each group offers `保留并纳入同步` (adds the path to `include` and pushes) or `清理云端旧副本`
  (deletes the remote copy in one commit), and the batch `清理全部未同步云端旧文件` action covers
  every group. Both cleaning paths require a checkbox-gated second confirmation that states
  explicitly that **only cloud copies in the private repository are deleted and local files are
  never modified or deleted**, and lists the directory/file count and total size to be removed.
  A failed commit or push is rolled back before the error is returned; the panel shows a retryable
  rollback error bar. A successful cleanup reports only `云端旧副本已清理，本机文件已保留` — the
  local files are never touched by a cloud-residue cleanup.
- **Local old copies (2A)** — after another device cleans a cloud path, this machine may still have
  its own copy of that path (now outside the scope). The `文件` tab lists one card per path. A card
  is green and mild when every local file matches the cleanup record (`safe`); otherwise it warns
  with `包含 X 个本机新增或修改过的文件（共 Y 个文件）`. Each card offers `清理本机旧副本` or
  `保留本机文件（不再提示）`. Cleaning needs a checkbox-gated second confirmation; when new or
  modified files exist the confirmation repeats the warning `含 X 个本机新增/修改文件，删除后无法通过
  bot-sync 恢复`. Coarse cleanup records (the file list was too large to store in full) cannot be
  verified file-by-file and are treated as unsafe: the card says
  `本机共 Y 个文件（该清理记录为粗略记录，无法逐文件比对，请谨慎处理）` instead of claiming files
  were modified, and the confirmation warns
  `含 Y 个本机文件（该清理记录为粗略记录，无法逐文件比对），删除后无法通过 bot-sync 恢复` even when
  `newOrModifiedCount` is 0. Keeping records a local acknowledgement in
  `<pluginDataDir>/cleanup-acks.json` so the prompt does not appear again; the files stay on disk
  and remain outside the scope.

List cards surface the same state as non-blocking muted badges: `云端含 N 项未同步历史文件`,
`本机含 N 项未同步文件` and `本机含 N 项云端已清理旧副本`; a zero count renders no badge.

## `.gitignore` and mixed-version repositories

- A Bot's own `.gitignore` files (and the sync repository's root `.gitignore`) still apply inside
  the scope: they can exclude files or re-include a negated file inside a scoped folder, but they
  can never pull an out-of-scope path into sync. Scope decides *which top-level paths may cross
  machines*; `.gitignore` decides *which files inside those paths are ignored*.
- `manifest.json` written by older versions has no `syncScope` field, which is read as the default
  `skills/` + `corpus/` whitelist; a repository with no `cleanup.json` simply produces no 2A prompts.
  Repositories written by older versions keep working without a migration step.
- Scope rules only take effect between machines that understand `syncScope`. During a mixed-version
  transition, keep the default `skills/` + `corpus/` scope until every device runs a version that
  reads and writes `syncScope`, then add `include`/`exclude` rules. Out-of-scope local folders from
  before the scope existed are never deleted automatically; they simply show up as unsynced
  candidates in the `文件` tab.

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

Scenarios: `?scenario=onboarding|list|diff-soul|diff-files|diff-meta-avatar|diff-mcp|mcp-headers|pending-restart|conflict|error|push-protection|duplicate|duplicate-many|duplicate-multi-local|duplicate-error|diff-files-scope|diff-files-unsynced|diff-files-residue|diff-files-cleanup-local|residue-error|list-scope-badges`,
theme: `?theme=light|dark`.

`duplicate` opens a 1-local/2-cloud conflict and walks keep-switch, description expand, both
comparison tabs, confirmation and the jump into the sync diff; `duplicate-many` has five copies so
the candidate list scrolls inside its `max-height: 280px` box; `duplicate-multi-local` has two local
copies (one `元数据缺失`) and two cloud copies and ends back on the list with the reminder toast;
`duplicate-error` fails the first push so the rollback error bar is visible, and a second click on
the same button succeeds. `diff-meta-avatar` generates a real PNG so the chunked
`diff.getAvatarChunk` assembly is exercised against an actual image. The six scope scenarios drive
the new RPCs (`scope.set`, `scope.getUnsyncedPage`, `residue.clean`, `residue.include`,
`cleanup.cleanLocal`, `cleanup.keepLocal`) against the same state machine:

- `diff-files-scope` expands `管理同步范围`, excludes `skills/` (showing the clause-3 inline hint),
  restores it, adds `templates` from the draft input, revokes it, then types `../outside` to show the
  inline validation error.
- `diff-files-unsynced` expands the collapsed unsynced section, opens the paginated detail for one
  group, includes another group with `加入同步`, and pages the `reports` detail to page 2.
- `diff-files-residue` opens and cancels a single-group confirmation, keeps-and-includes one residue
  group, then opens the batch `清理全部未同步云端旧文件` confirmation with its checkbox ticked.
- `diff-files-cleanup-local` shows all three 2A card states (green safe, warning with new/modified
  files, and a coarse record that cannot be compared file-by-file) and opens the warning card's
  checkbox-gated confirmation with the second warning.
- `residue-error` lets the first cleanup push fail (rollback error bar), pauses so the error bar is
  observable, then clicks `重试清理` and succeeds.
- `list-scope-badges` shows list cards with muted scope badges and a Bot with zero counts that
  renders no badge placeholder.

Every control in the preview (checkboxes, tabs, per-hunk choices, file pagination, inline diffs,
both confirmation dialogs, “测试连接” and “保存并同步”) drives the same state machine the panel runs
in Orca. Drive steps are normally CSS selectors to click; an object step can fill an input
(`{ selector, value }`) or pause (`{ wait: ms }`).

All demo data is generic: `octo-org/bots-repo`, `/opt/custom-tools/mcp.js`, `C:\Tools\workspace`.

## License

MIT

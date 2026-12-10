# Dale's Orca Plugins

A public [Orca](https://github.com/stablyai/orca) plugin catalog. Every plugin lives in
its own directory under `plugins/`, is self-contained, and can be installed from this
repository's Git URL without copying the repository root or `sources/`.

## Install from the catalog

This repository is a **catalog** (multi-plugin) repository: its root holds `orca-catalog.json`, not
`orca-plugin.json`. Install it as a catalog source, never through **Add plugin → From Git URL…**
(that entry only accepts single-plugin repositories whose root contains `orca-plugin.json`, so it
fails for this repository and for any of its sub-directories).

1. Open **Orca → Settings → Plugins**.
2. Click the **gear icon** (plugin settings) in the top-right corner and choose **Catalog sources…**
   (「目录来源…」).
3. In the **Catalog sources** dialog, enter the Git URL
   `https://github.com/dale0525/orca-plugins.git` and the Git ref `main`, then click **Add source**
   (「添加源」).
4. Go back to the plugin list, open **All / Not installed** (「全部 / 未安装」) and install the plugin
   you want.
5. Approve the permissions it requests (`trusted-worker`).

| Plugin | Catalog id | What it does |
| :--- | :--- | :--- |
| 网文创作工作台 / Novel Workbench | `dale0525.novel-workbench` | Long-form writing workbench: chapter corpus, canon memory, MCP tooling and an embedded browser UI. |
| Bot 同步管理 / Bot Sync | `dale0525.bot-sync` | Keeps Orca Bots in sync across machines through a private GitHub repository, with per-hunk `SOUL.md` merges, MCP port adaptation and a safe-restart queue. |
| UX 审计工具 / UX Audit | `dale0525.ux-audit` | Cross-platform UX audit MCP plugin: screenshots, DOM/control-tree probes, interaction scripts and reports for web, CDP, Android and iOS targets. |

The catalog entry pins an exact commit and content hash. Orca copies only
`plugins/<name>/` into its plugin directory, so each plugin carries its own runtime, CLI, MCP
server and prebuilt browser bundle.

### Install from the CLI

```sh
orca plugin catalog add https://github.com/dale0525/orca-plugins.git --ref main
orca plugin install dale0525.bot-sync
orca plugin install dale0525.novel-workbench
orca plugin install dale0525.ux-audit
```

Both `orca plugin catalog add` and `orca plugin install` answer `approval_required` with an
`--approve <fingerprint>` command on their first run; rerun the same command with that flag to
approve it.

### 中文安装步骤

本仓库是**目录（Catalog）仓库**：根目录是 `orca-catalog.json` 而不是 `orca-plugin.json`。因此必须
作为「目录来源」添加，**不要**用「添加插件 → 从 Git URL…」——那个入口只支持根目录含
`orca-plugin.json` 的单插件仓库，对本仓库及其任意子目录 URL 都会报错。

1. 打开 **Orca → 设置 → 插件**。
2. 点击右上角**齿轮图标（插件设置）** → 选择 **目录来源…**。
3. 在「目录来源」对话框中填入 Git URL `https://github.com/dale0525/orca-plugins.git` 与 Git 引用
   `main`，点击 **添加源**。
4. 回到插件列表的「**全部 / 未安装**」标签，安装所需插件（`dale0525.bot-sync`、
   `dale0525.novel-workbench` 或 `dale0525.ux-audit`）。
5. 按提示批准插件权限（`trusted-worker`）。

命令行等价操作：

```sh
orca plugin catalog add https://github.com/dale0525/orca-plugins.git --ref main
orca plugin install dale0525.bot-sync
orca plugin install dale0525.novel-workbench
orca plugin install dale0525.ux-audit
```

## Repository layout

```text
orca-plugins/
├── orca-catalog.json          # catalogVersion 2; one release per plugin
├── plugins/
│   ├── bot-sync/              # installable plugin; Bot sync via a private Git repository
│   ├── novel-workbench/       # installable plugin; source.path points here
│   └── ux-audit/              # installable plugin; cross-platform UX audit MCP server
├── sources/
│   └── novel-workbench/       # development client fragments and full test suite
├── scripts/
│   ├── sync-catalog.mjs       # refresh / verify every release entry
│   └── vendor-playwright.mjs  # vendor playwright-core into plugins/ux-audit
└── .agents/skills/            # project skills for contributors
```

`plugins/novel-workbench/runtime/server/dist/` is intentionally tracked. It is the
browser bundle the installed plugin serves, and installation never runs a build.

## Development

```sh
pnpm install
pnpm build:novel-workbench     # rebuild plugins/novel-workbench/runtime/server/dist
pnpm test                      # full source test suite
pnpm validate                  # validate the plugin and the catalog
pnpm test:plugin               # run the plugin's own tests
```

The client fragments live in `sources/novel-workbench/client/`. The plugin runtime
(`runtime/core`, `runtime/server`, `runtime/cli`) is plain Node ESM with relative
imports only; it has no npm runtime dependencies.

## Add a plugin

1. Create `plugins/<name>/` with `orca-plugin.json`, `LICENSE` and `README.md`.
2. Keep every runtime file inside that directory. Do not import from `sources/` or
   the repository root.
3. Add its catalog entry to `orca-catalog.json` with `id`, `source`, `description`
   and `categories` (leave `releases` empty).
4. Commit the plugin.
5. Run `node scripts/sync-catalog.mjs --write`, then commit the catalog change.

## Release flow (two commits)

The catalog names the commit that last changed the plugin directory, so a catalog-only
commit cannot change the recorded bytes.

```sh
# Commit 1: plugin sources, runtime, built dist, tests and docs
git add .
git commit -m "feat: add plugin"

# Generate the release entry from the committed plugin HEAD
node scripts/sync-catalog.mjs --write
orca plugin validate orca-catalog.json --json
node scripts/sync-catalog.mjs --check

# Commit 2: catalog only
git add orca-catalog.json
git commit -m "chore: sync catalog"

node scripts/sync-catalog.mjs --check
orca plugin validate orca-catalog.json --json
```

## License

MIT. See `LICENSE`.

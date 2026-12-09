# Dale's Orca Plugins

A public [Orca](https://github.com/stablyai/orca) plugin catalog. Every plugin lives in
its own directory under `plugins/`, is self-contained, and can be installed from this
repository's Git URL without copying the repository root or `sources/`.

## Install from the catalog

1. Open Orca → Settings → Plugins.
2. Choose **Add catalog** / **Add Git URL** and enter:

   ```text
   https://github.com/dale0525/orca-plugins.git
   ```

3. Find **网文创作工作台 / Novel Workbench** in the catalog and install it.
4. Approve the permissions it requests (`trusted-worker`).

The catalog entry pins an exact commit and content hash. Orca copies only
`plugins/novel-workbench/` into its plugin directory, so the plugin carries its own
runtime, CLI, MCP server and prebuilt browser bundle.

### 中文安装步骤

1. 打开 Orca → 设置 → 插件。
2. 选择「添加 Catalog / 添加 Git URL」，填入：

   ```text
   https://github.com/dale0525/orca-plugins.git
   ```

3. 在列表中找到「网文创作工作台」并安装。
4. 按提示批准插件权限（`trusted-worker`）。

## Repository layout

```text
orca-plugins/
├── orca-catalog.json          # catalogVersion 2; one release per plugin
├── plugins/
│   └── novel-workbench/       # installable plugin; source.path points here
├── sources/
│   └── novel-workbench/       # development client fragments and full test suite
├── scripts/
│   └── sync-catalog.mjs       # refresh / verify every release entry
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

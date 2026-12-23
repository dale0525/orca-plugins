# Novel Workbench / 网文创作工作台

An Orca `trusted-worker` plugin that runs a local writing workbench, serves a browser
UI, bridges agent dispatch, and exposes novel-project MCP tools.

## Install

Add the catalog Git URL `https://github.com/dale0525/orca-plugins.git` in
Orca → Settings → Plugins, then install **网文创作工作台**. Orca copies only this
directory, so the plugin ships its own runtime and prebuilt browser bundle.

## Zero-configuration discovery

| Setting | Default | Behaviour |
| :--- | :--- | :--- |
| `novelRepoPath` | `""` | When empty, discovers a local workspace containing `.novel-repo.json` or `works/`; an absolute path always wins. |
| `corpusDir` | `""` | When empty, uses `corpus/` under the linked Bot workspace when present; an absolute path always wins. |
| `linkedBotName` | `白金网络作家` | Identifies the Bot workspace used for split view, dispatch and corpus discovery. |
| `dispatchTarget` | `bot` | `bot` or `workspace-agent`. |

Explicit settings are checked first, then `NOVEL_WORKS_ROOT` / `NOVEL_CORPUS_DIR`,
then the Orca workspace scan.

The hosted server needs a Node.js runtime; if the Orca host cannot find `node`, set
`NOVEL_WORKBENCH_NODE` to a Node binary path to point it there explicitly.

## Commands

- `novelWorkbench.open` (`Mod+Alt+N`) — open the workbench in a split pane.
- `novelWorkbench.restartServer` — restart the local workbench server.
- `novelWorkbench.showStatus` — show workspace, server, MCP and active-work status.

## MCP

Streamable HTTP endpoint: `http://127.0.0.1:41740/mcp`. Tools use the
`mcp__novel_workbench__*` prefix: active work, work overview, story ledger, file read,
save preview/apply, mentor samples and event prose audit.

## CLI

The bundled CLI is plain Node ESM:

```sh
node runtime/cli/novel-workbench.mjs audit <file> --json
node runtime/cli/novel-workbench.mjs scaffold-inception --payload <file> --root <works>
node runtime/cli/novel-workbench.mjs migrate-schema --root <works> --dry-run
```

`--root` defaults to `NOVEL_WORKS_ROOT`, then the current directory.

## Development

```sh
# from the repository root
pnpm install
pnpm build:novel-workbench
pnpm test
orca plugin validate plugins/novel-workbench --json
orca plugin test plugins/novel-workbench --json
```

The plugin runtime has no npm dependencies; `sources/novel-workbench/` holds the
client fragments and the full test suite.

## License

MIT

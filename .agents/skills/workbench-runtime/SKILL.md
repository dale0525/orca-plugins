---
name: workbench-runtime
description: 工作台客户端、独立 Server、Orca 插件与 Host 的运行期门禁：独立构建与片段复用、worktree 回退与隔离、MCP 受信任模块加载、会话作用域、局域网地址、测试登记、正文表面验证。改客户端共享片段、插件 runtime/server、MCP 端点、正文可编辑面、会话级 state 或绝对链接时加载。
---

# 工作台运行期门禁

客户端与运行期桥接的失效大多是**静默**的：不报错、测试全绿，只有真打开页面或在 worktree 切换时才看得到。这一份收的是独立工作台/Orca 桥接与既有运行态的关键门禁。

## 独立构建与客户端共享片段

- **40 个共享片段复用**：`sources/novel-workbench/client/` 的片段按 `plugins/novel-workbench/runtime/cli/lib/client-build.mjs` 的 `CLIENT_FRAGMENT_NAMES` 有序拼接；`pnpm build:novel-workbench`（`sources/novel-workbench/scripts/build-standalone.mjs`）复用这些共享片段，套用 `sources/novel-workbench/client/web/standalone-prelude.js` 与 `standalone-entry.js`，产物输出到 `plugins/novel-workbench/runtime/server/dist/`。**该 dist 必须入库**：Orca 安装时只拷贝插件目录，不会执行构建。
- **禁止在 `sources/novel-workbench/client/` 新增未登记文件**：新增 `.js` 必须同步登记进 `CLIENT_FRAGMENT_NAMES` 与 `sources/novel-workbench/tests/workbench-v2-harness.mjs` 的 `FRAGMENT_ORDER`，且所有片段共享同一顶层作用域、不得跨文件重名声明（由 `sources/novel-workbench/tests/client-fragment-registration.test.mjs` 守门）。
- **独立产物需显式重建**：改动共享客户端片段或 `sources/novel-workbench/client/web/**` 后，必须执行 `pnpm build:novel-workbench` 并刷新标签页；改 `runtime/cli/inception-template-data/**` 或 `runtime/cli/preset-data/**` 后须先执行对应的 assemble/export 脚本再重建。

## Orca 插件、Worktree 回退与隔离

- **原位加载与重载**：`plugins/novel-workbench/` 是 `trusted-worker`（直跑 `.ts`），经 `orca plugin dev load ./plugins/novel-workbench` 加载。文件编辑通常自动重载；改动命令、快捷键或 `capabilities` 后必须执行 `orca plugin dev reload ./plugins/novel-workbench` 并按提示重新 `--approve`。
- **重载不杀健康服务**：worker `deactivate()` 刻意保留运行中的 `workbench-server`，以免断开正在编辑的标签页，重新激活后凭 `<root>/.novel-workbench/workbench-server.json` 与 `storage` 领养并重注册 bridge。改动 `runtime/server/src/**` 或 `runtime/core/src/novel-http-core.mjs` 后，须在 Orca 执行 `novelWorkbench.restartServer` 才会重启进程。
- **`resolveServerEntry` 回退与 `--root` 隔离**：启动某工作区服务时，若该 worktree 自带完整 `packages/server`（含 dist 与可解析的 `@novel-workbench/core/core`）则优先使用；否则回退到插件自带的 `runtime/server/bin/novel-workbench-server.mjs`，它只使用插件内的相对引用。无论是否回退，启动参数一律传 `--root <worktreeRoot>`，确保各分支只读写各自的 `works/` 与 `.novel-workbench/` 状态文件。
- **主检出专属开关**：插件设置 `defaultPort`（固定端口）与 `enableLanReader`（独立只读局域网监听）仅对主检出（`.git` 为目录）生效；worktree 始终分配随机端口且不开启局域网监听。

## 零配置自动发现

- `novelRepoPath` 优先级：显式设置 > `NOVEL_WORKS_ROOT` > `workspace.list` 中本地且 `isNovelWorksRoot` 的工作区。扫描时优先 `.novel-repo.json`，其次主检出，再次非嵌套 worktree。
- `corpusDir` 优先级：显式设置 > `NOVEL_CORPUS_DIR` > 匹配 `linkedBotName` 的本地 folder 工作区下的 `corpus/`。
- 修改发现逻辑时，必须同时覆盖「显式配置优先」与「留空自动发现」两类测试。

## Streamable HTTP `/mcp` 与受信任模块红线

- **回环端点与工作区绑定**：`plugins/novel-workbench/src/mcp-http-server.ts` 固定监听 `127.0.0.1:41740`，仅接受回环 `Host`/`Origin` 的 `POST /mcp` 请求，默认绑定当前活跃 Orca 工作区根（可由工具参数 `workspace_root` 显式覆盖）；独立 stdio 入口为 `runtime/server/bin/novel-workbench-mcp.mjs`。
- **禁止从目标工作区动态加载代码**：`plugins/novel-workbench/mcp/lib.mjs` 始终从插件自身受信任检出的 `TRUSTED_SRC`（`runtime/core/src`）导入领域模块；目标工作区只作为纯数据根 `workspaceRoot` 传入，防止打开第三方仓库时执行不可信代码。路径读写严格锁在 `works/` 内并拦截符号链接逃逸。

## 会话作用域

一个 Novel Workbench 进程同时服务所有检出，Host 按**请求上的** `session_id` 解析工作区根。客户端因此有一条贯穿全部视图的硬门禁：

- **会话 id 必须是每个请求的实参，不得存成模块级全局。** 全局变量会让「上一次问过的会话」决定这次返回哪个检出的数据。
- **凡是记住的 Host 答复，都要带上「它是对哪个会话、哪个工作目录答的」。** 工作台面板跨会话存活，面板里的会话级 state 必须按会话切换更新。
- **工作区根缓存必须按「会话 id + cwd」双键**；只按会话 id 缓存会在「选择工作目录」把会话移到另一个检出时继续使用旧根，工作台会当场消失且此后再不询问 Host。
- **`cwd` 与 `workingDirectory` 投影不是一回事**：前者是会话创建的位置、永不改变，后者是工具运行的位置。判断会话现在在哪个检出用投影。
- **`isWithinWorkspace` 是包含判定，不是相等判定**；验证闸门时要用真正移出根目录的场景。

## 局域网地址

**请求里的 `Host` 头不能用来得知客户端访问的是哪个地址。** 局域网反向代理会把 `host` 改写成回环上游，手机访问时 handler 读到的仍是 `127.0.0.1`。要拿局域网地址就查本机网卡（`runtime/core/src/novel-reader.mjs` 的 `createSourceOriginResolver`），或用 `NOVEL_WORKBENCH_READER_ORIGIN` 显式指定。

## 测试登记

**新增 `sources/novel-workbench/tests/**/*.test.mjs` 后，必须确保根 `package.json` 的 `test` 脚本会执行它**；当前脚本直接跑整个 `sources/novel-workbench/tests/` 目录。插件测试 `plugins/novel-workbench/tests/*.test.ts` 独立通过 `orca plugin test plugins/novel-workbench` 运行，且必须能在插件目录被单独复制后跑通。

**客户端读 `localStorage` 一律写成裸全局 `localStorage`，不写 `window.localStorage`。** 测试 harness 只把裸全局 `localStorage` 装进 `globalThis`；写 `window.localStorage` 的代码在浏览器里正常、在单测里永远读到空。

## 正文表面的验证

测试 harness 的假 DOM 只有元素与属性：没有选区，没有浏览器原生编辑行为。**回车、退格、输入法合成产生的 DOM 形状，单测一律造不出来**——正文可编辑面（`.dn-prose-edit`）的改动，除了跑测试，**必须**再在真实浏览器里过一遍（headless Chrome CDP 打一次回车，看块数、看新块的标签与属性、看它落在哪个父节点下）。单测通过不构成验收。

**`readProse` 返回块数组，不是字符串。** 要拼回正文一律用 `joinProseBody`；把它当字符串用会得到一份在文档里不存在的文本。

**高亮、跳转、朗读这类「按片段行事」的功能，只能对带判定的片段生效。** 遍历 spans 前先问 `shouldDrawProseSpan`，否则会把作者自己写的段落涂成「AI 生成」。

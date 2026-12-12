# Task Flow

编排会话关联面板 + 5 列全宽 Todo 泳道看板。只读汇总编排 Bot、下游 Bot 会话、Item、Worker 与 Worktree 状态，检测 4 类漂移，并在把卡片拖到「已完成」时拦截脏态：要么级联清理下游会话，要么委派收尾 Bot 精准提交后再清理。

## 贡献点

| 类型 | 内容 |
| :--- | :--- |
| `panels` | `task-flow`：右侧会话关联面板（只聚焦一条会话树，不做全览） |
| `customEditors` | `board`：`.taskflow` 全宽 5 列泳道看板 |
| `newFiles` | 「Task Flow 看板」：未命名 `.taskflow` 文档（不落盘，零副作用） |
| `commands` | `taskFlow.showPanel` / `taskFlow.openBoard` / `taskFlow.refresh` |
| `statusBarItems` | `task-flow-status`：待确认 / 阻塞摘要，点击打开看板 |
| `hooks` | `agent.prompt.before`：给编排链路的下游派发注入确定性状态流转协议 |
| `events` | `workspace.changed` / `workspace.created` / `workspace.removed` / `agent.status.changed` |

## 设置

| key | 说明 |
| :--- | :--- |
| `orchestratorBot` | 编排 Bot 名称或 id（来自 `orca bot list`）；留空时不锁定任何编排会话 |
| `closeoutBot` | 收尾 Bot；未配置时收尾请求降级发给该任务的一级执行 Bot 会话 |
| `bindingFilePath` | 可选，只读绑定表（Markdown 表格）。为空时尝试 `<编排 Bot 家目录>/memory/session-bindings.md`，不存在则只用 Orca 原生数据 |
| `refreshSeconds` | 面板打开时的轮询间隔，默认 15；面板关闭后降频到 60 秒 |
| `autoCollapseArchivedHours` | 已回收卡片的折叠窗口，默认 24 |
| `enablePromptProtocolHook` | 是否注入下游状态流转协议，默认开启 |
| `orcaCli` | `orca` 命令路径，留空使用 PATH |

## 只读优先，写动作最小

- 所有 `orca` 调用都是 `execFile` 参数数组，从不拼接 shell 字符串；多行正文写入临时文件后走 `--body-file`，用完即删。
- 只读采集：`bot list` / `bot chats` / `bot item list` / `bot work list` / `worktree ps` / `orchestration inbox` / `orchestration worker-list` / `orchestration worker-show` / `agent list`，外加本地 `git status` / `rev-parse` / `rev-list`。
- 写动作只有四个：`orchestration worker-stop`、`orchestration worker-release`、`orchestration send`（清理与收尾 handoff）、`bot chats open`。
- 清理从不删除 worktree、从不丢弃本地代码：只停 Worker、释放已结束 Worker、逐级关闭下游会话。

## 看板文件为什么不在工作区里

`orca.host.call('editor.open', { workspaceId, path })` 实测有两条硬约束：

1. 需要 `workspace:write` 能力；
2. `path` 必须是**相对路径且位于该 workspace 内**（错误原文：`path: path must be relative and inside the workspace`）。

因此无法用 `editor.open` 打开插件数据目录里的文件。`openBoard` 的做法是：

1. 把锚点文档写到插件自己的数据目录 `<userData>/plugins-data/<pluginKey>/Task Flow/board.taskflow`；
2. 调用 `orca plugin open <pluginKey> --editor <绝对路径>` 打开它。

实测副作用：Orca 会把这个插件数据目录注册成一个工作区条目（一次性，位于 Orca 自己的数据目录，不是用户的 Git 仓库），除此之外不会在任何用户仓库里生成未跟踪文件。若该命令失败，`openBoard` 降级为切换右侧栏并提示用 + 菜单新建「Task Flow 看板」（未命名文档，永不落盘）。

## 5 列状态机

优先级从高到低：`done` → `needs_confirm` → `blocked` → `in_progress` → `unassigned`。

4 类漂移预警：`target_chat_closed_but_bound`、`reply_arrived_unrelayed`、`item_in_progress_without_worker`、`downstream_needs_you_noise`。

## 开发

```sh
orca plugin types plugins/task-flow
orca plugin validate plugins/task-flow
orca plugin test plugins/task-flow
orca plugin check plugins/task-flow
```

## 设计稿与本地预览

- 三张 Stitch 定稿 HTML 在仓库根 `docs/design/`（`ca163f…` 右侧面板 / `012c4c…` 5 列看板 / `26c32d…` 收尾保护弹窗），`orca-plugins/.stitch.json` 记录 Stitch `projectId`。
- 两个界面都是**无构建的原生 CSS**（无 `node_modules/`、安装期不构建）：颜色只来自 Orca 注入的 `--orca-*` 变量，语义状态色在 `src/ui/base.css` 里按明暗双主题各定义一次；几何、字号、圆角与间距逐像素对齐定稿稿。
- 真实浏览器预览（数据来自 `sources/task-flow/preview/mock.js`，只在本地跑，不进入插件运行时与安装包）：

```sh
node sources/task-flow/preview/server.mjs   # http://127.0.0.1:7788/
```

预览参数：`?theme=dark|light`、`?scenario=default|empty|loading|error`、`?open=modal|drawer`。

## 已知边界

- 没有上游分支的 worktree 会被判为「无法确认是否已推送」，因此预检不干净；这是保守判断，避免把未推送的提交当成已交付。
- 会话回收依赖 Orca 原生机制：清理只负责关闭 Item 并结束下游会话，若下游会话仍停留在前台标签页，会提示切离该标签页。
- 收尾 Bot 的「已回报」判定基于该会话是否已回复或已关闭；轮询窗口内未回报则停止自动清理并置为 `blocked`。

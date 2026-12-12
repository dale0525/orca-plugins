# Task Flow

编排会话关联面板 + 5 列全宽 Todo 泳道看板。只读汇总编排 Bot、下游 Bot 会话、Item、Worker 与 Worktree 状态，检测 4 类漂移，并在把卡片拖到「已完成」时拦截脏态：要么级联清理下游会话，要么委派收尾 Bot 精准提交后再清理。0.2.0 起附带**分级自治的健康巡检（Watchdog）**：定期只读核查额度恢复未续跑、僵死 Worker、残留会话与孤儿 Worktree，安全项静默自愈，红线项只上报。

## 贡献点

| 类型 | 内容 |
| :--- | :--- |
| `panels` | `task-flow`：右侧会话关联面板（只聚焦一条会话树，不做全览） |
| `customEditors` | `board`：`.taskflow` 全宽 5 列泳道看板 |
| `newFiles` | 「Task Flow 看板」：未命名 `.taskflow` 文档（不落盘，零副作用） |
| `commands` | `taskFlow.showPanel` / `taskFlow.openBoard` / `taskFlow.refresh` |
| `statusBarItems` | `task-flow-status`：待确认 / 阻塞摘要；有红线巡检项时追加「巡检 N」，点击打开看板 |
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
| `watchdogEnabled` | 是否启用后台定期健康巡检，默认开启 |
| `watchdogIntervalMinutes` | 后台巡检与自治判定的间隔，默认 5，范围 1–60 |
| `watchdogAutoDispatch` | 发现安全可逆异常时是否静默自动处置，默认开启 |
| `watchdogStaleHours` | 「上游已完结 / 只剩 planned 保活 Item」的下游会话静默多久判为残留，默认 4，范围 1–168 |

## 健康巡检（Watchdog）与分级自治

四类确定性只读探针，每条告警都带稳定去重指纹、严重度与处置模式：

| 探针 | 判据 | 处置 |
| :--- | :--- | :--- |
| `quota_resume_overdue` | `orchestration inbox` 里的额度限流中断（`failureKind: usageLimitReached`，或正文含 `usage limit` / `resetsAt` / `continuesAt` / ISO 时间戳）；已过恢复时间 + 3 分钟缓冲，对应 Worker 仍停在 `failed`/`stopped`/`exited`（或已缺失），且同一 `taskId` / 协调会话之后没有新的派发、回信或活动 | 提示编排 Bot 核实 `worker-show` 后用 `--retry-of` 续跑；`liveness === 'unverifiable'` 时降级为红线 `escalate_only`，绝不自动重派 |
| `worker_stalled_or_orphan` | `terminalState === 'reclaimable'` 且 Worker 已终结；或状态仍 `active`/`ready`/`working` 但 15 分钟无输出；或 `liveness === 'unverifiable'` / `terminalState === 'release_unknown'` | 可释放残留：直接 `worker-release`（只释放终态 Worker，不碰代码与分支）；僵死与存活未知：红线只上报 |
| `orphan_chat_or_item` | 上游任务已关闭/回收、或只剩 planned 保活 Item 且静默超阈值的下游会话；绑定表仍指向已关闭会话；下游存在 `needs_you` Item；Item `in_progress` 但关联树无活跃 Worker 且 15 分钟无活动 | 前三类提示编排 Bot 清理 / 解绑 / 降级；假忙 Item 为红线 |
| `orphan_worktree` | 非主工作区、非 Bot 家目录、无活跃 Worker、无未关闭会话关联（或最后活动超过 `max(24, watchdogStaleHours)` 小时）的 Git worktree，`detail` 里标明「干净」或「未提交改动 / 未推送提交 / 无上游分支」 | **红线**：只报告，绝不自动删除任何 worktree 或分支 |

自治状态机：

- 处置历史按 `alertKey` 持久化到 `orca.storage`（`attempts`、`lastDispatchedAt`、`escalatedAt`、`ignoredUntil`）；告警在后续扫描中消失即清除记录，告警形态变化（子类 / 严重度 / 目标）则重置历史。
- 安全项（`auto_release_worker`）直接 `worker-release`，冷却 15 分钟；其余非红线项向编排 Bot 发一条带 `[task-flow:watchdog]` 标记的精简结构化指令，明确「自治处置成功请静默闭环、无需打扰 owner；仅遇风险/无法处置时升级」。
- **2 次熔断**：同一告警 15 分钟冷却下最多自动处置 2 次，仍未恢复即熔断，改发**一次**带 `[task-flow:escalate]` 标记的升级摘要（`escalatedAt` 去重），并 fail-open 调用一次 `notifications.show` 提醒 owner。红线项同样只发一次升级摘要，永不自愈。
- 巡检串行锁防并发重入；扫描复用面板刷新已采集的数据，不额外增加 CLI 调用频率。
- 面板与看板顶栏在 0 异常时**完全不显示**巡检胶囊；有异常时才出现紧凑「巡检 N」（红线用 danger、仅 warning 用 warning 色调，热区 ≥ 24px），点击打开健康巡检抽屉，支持「立即重扫 / 立即处置 / 跳转定位 / 忽略 24h」。

## 只读优先，写动作最小

- 所有 `orca` 调用都是 `execFile` 参数数组，从不拼接 shell 字符串；多行正文写入临时文件后走 `--body-file`，用完即删。
- 只读采集：`bot list` / `bot chats` / `bot item list` / `bot work list` / `worktree ps` / `orchestration inbox` / `orchestration worker-list` / `orchestration worker-show` / `agent list`，外加本地 `git status` / `rev-parse` / `rev-list`。
- 写动作只有四个：`orchestration worker-stop`、`orchestration worker-release`、`orchestration send`（清理、收尾与巡检处置 handoff）、`bot chats open`。
- 清理从不删除 worktree、从不丢弃本地代码：只停 Worker、释放已结束 Worker、逐级关闭下游会话。巡检同样不删除任何 worktree 或分支。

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

预览参数：`?theme=dark|light`、`?scenario=default|empty|loading|error`、`?open=modal|drawer|watchdog`。`?open=watchdog` 直接打开健康巡检抽屉（mock 提供额度未续跑、可释放 Worker、残留会话、脏孤儿 Worktree 四类合成数据）。

## 已知边界

- 没有上游分支的 worktree 会被判为「无法确认是否已推送」，因此预检不干净；这是保守判断，避免把未推送的提交当成已交付。
- 会话回收依赖 Orca 原生机制：清理只负责关闭 Item 并结束下游会话，若下游会话仍停留在前台标签页，会提示切离该标签页。
- 收尾 Bot 的「已回报」判定基于该会话是否已回复或已关闭；轮询窗口内未回报则停止自动清理并置为 `blocked`。

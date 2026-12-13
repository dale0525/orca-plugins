# Task Flow

编排会话关联面板 + 5 列全宽 Todo 泳道看板。只读汇总编排 Bot、下游 Bot 会话、Item、Worker 与 Worktree 状态，检测 4 类漂移，并在把卡片拖到「已完成」时拦截脏态：要么级联清理下游会话，要么委派收尾 Bot 精准提交后再清理。0.2.0 起附带**分级自治的健康巡检（Watchdog）**：定期只读核查额度恢复未续跑、僵死 Worker、残留会话与孤儿 Worktree，安全项静默自愈，红线项只上报。0.3.0 起把体验升级为三视图落地：**右侧会话流面板**、**全宽 5 列看板（本地待办 CRUD/一键建编排会话 + 单编排会话卡 + 紧凑内嵌下游）**、**创建 / 编辑待办弹窗**。0.4.0 把右侧面板重构为 **regia 风格的自顶向下三层头像节点 DAG**（编排根卡 → 下游 Bot 网格 → 活跃 Worker 堆栈），并把顶栏会话下拉收口为「只列编排 Bot 当前可见的打开标签」。0.5.0 把「1 个编排会话 → N 个下游 Bot」升级为主视图：**视图 A 的 1:N DAG、视图 B 的纯净 5 泳道看板、视图 D 的「指定首轮处理 Bot」、5B 悬浮 Toast 与「✓ 完成收尾」**。

## 0.5.0 · 1:N 编排体验

- **5 泳道收口为 2A 顺序**：`待办`（灰点）| `推进中`（琥珀呼吸点）| `待你确认`（绿点）| `异常阻塞`（红点）| `已完成`（绿勾）。普通 `waiting` 不再进「异常阻塞」，只有真实故障（绑定异常 / Worker 失败 / 清理受阻 / `hasBlockingFault`）才抬升；其余等待折叠进「推进中」。计数仍按可见卡片实时计算。
- **视图 A · 1:N DAG**：Layer 1 编排根卡显示 32×32 真实方头像 + 去掉 `[小秘书转]` 前缀的干净标题 + 纯中文聚合状态（推进中 / 待你确认 / 异常阻塞 / 已完成）+ 时长；Layer 2 下游 Bot 网格（1 个居中 / 2 个两列 / 3+ 自动两列）每卡为「头像 + Bot 名 + 4 态中文徽章（推进中 / 等你拍板 / 异常阻塞 / 本轮已交付）+ 1–2 行 `activityText`（2 行截断 + `title`）+ 时长」，`isActiveFocus` 轻量「当前对话」角标，选中用不改布局的 `box-shadow` 环，同行卡片 `align-items: stretch` 齐底。**4A 交付降噪**：绝不整卡降 `opacity`，改为更暗底色 + `#2d3542` 1px 软边框 + 灰头像框，文字 100% 不透明且双主题 ≥ 4.5:1；连到已交付节点的静止走线仍为 `--tf-line-static` 灰虚线 + 5×5px 方端。Layer 3 只列未结束 Worker 的人话任务名 + `推进中` + 时长；3+ 下游换行时走线经外侧走廊，不压下方 Bot 卡。
- **视图 B · 1:N 主卡**：头部标题（2 行截断 + `title`）+ 中文状态徽章；副行为项目微标（带 `title`）+ 阶段时长（`运行 14m` / `已等你 2h` / `阻塞 28m`，阻塞态 100% 不透明 `#fca5a5` / 亮色 `--tf-danger`）+ 参与者头像组（**正间距 4–6px**，≤1280px 收到 `4px`，绝不因负边距裁掉 6px 状态点）；中部 `activityText` 软底（推进中软琥珀底 / 待你确认绿软框 / 异常阻塞红软框）；活动下游为紧凑行（头像 + Bot 名 + 中文状态 + 单行活动 + `N 个 Worker 运行中`），点击原地展开详情并「查看现场」；**4A** 已交付参与者折叠成一行「已交付：调研专家、UI 设计师 ▸」，展开态跨 15s 轮询保持。
- **3A 整卡点击与完成收尾**：单击主卡（内嵌按钮除外）即聚焦/打开该编排会话并同步右侧面板选中；非「待办」/「已完成」卡片右下角有轻量「✓ 完成收尾」（≥ 26px，`stopPropagation()`，走与拖拽同一套 `moveToDone` 脏态预检）。
- **5B 留在看板的 Toast**：从待办「开始」或拖入「推进中」建会话后**不跳走**，底部居中悬浮 `已创建编排会话「<标题>」` + 高对比「立即前往对话」（用返回的 `newChatId` 跳转）+ ≥24×24px 关闭；每个泳道滚动区留 `padding-bottom: 64px`，Toast 不会盖住卡片。
- **视图 D · 指定首轮处理 Bot**：创建/编辑待办弹窗新增「指定首轮处理 Bot（可选）」`<select>`，默认「由小秘书自动判断」，选项来自 `snapshot.bots` 的真实中文 Bot 名（排除编排 Bot、不出现模型名），`targetBot` 随创建/编辑透传；提示改为「创建后加入「待办」列，点击「开始」即可在后台创建编排会话并留在当前看板。」
- **视图 C · 收尾影响面**：受影响会话逐条列出整棵 1:N 树下所有未关闭的下游会话（`planned` 文案改为「将解除后台保活」/「将关闭」），并说明收尾后会自动解除该编排会话的全部下游绑定。
- **快照瘦身与解绑**：resident 快照剥离深层 `tree.nodes` 历史与全部 `changedFiles`（收尾预检时重探），`cards[].workers` 只留活跃/未结；`Buffer.byteLength > 200KiB` 时硬裁剪并记 `orca.log`（宿主上限 256KiB）。清理到 `reclaimed` 或不再有 `pendingChatIds` 时发一次解绑，由 `cleanup.unboundSent` 去重；`closing_out` 仍有待办时不解绑。


## 0.4.2 巡检零噪：自动处理完的项目不再展示

- **只展示需要人看的项**：已被 Watchdog 自动处置成功、或正在静默自治冷却中（`status === 'auto_dispatched'`、未熔断）的项目，不再出现在巡检抽屉的列表里，也不计入顶栏「巡检 N」胶囊的 `counts.total / critical / warning`。当没有其他需要人看的告警时，顶栏胶囊自动隐藏——巡检真正零噪。抽屉与胶囊只保留 `open`（待处理 / 无法自动分派 / 发信失败待重试）、`circuit_broken`（两次处置 + 冷却期满仍异常，升级 owner 确认）、`escalated`（红线待人工核实）与手动「忽略 24h」的项。
- **状态机照常推进，绝不漏报**：隐藏发生在视图层，`stored.watchdog[alertId]` 仍完整持久化 `attempts` / `lastDispatchedAt` / `escalatedAt`。15 分钟冷却期满后异常仍在，就静默执行第 2 次处置（继续隐藏）；第 2 次冷却期满仍未恢复、升级邮件成功送达进入 `circuit_broken` 后，该项**立刻重新浮现在巡检胶囊与抽屉里**提醒 owner 确认。同步 `worker-release` 成功的项也即时从内存可见告警中排除，不残留到下次刷新。
- **抽屉交互同步**：点「立即处置」成功后该卡片立即从列表消失，顶部 notice 给出「已自动处置并隐藏：…」；全部处理完时显示简洁零异常空态「当前没有需要处理的巡检异常」；「立即重扫」的提示与过滤后的可见数量保持一致（如「已自动处置 N 项，当前无待人工处理项」/「发现 K 项待处理」）。

## 0.4.0 视图 A 升级（自顶向下头像节点 DAG）

- **三层拓扑，彻底告别左侧缩进列表**：
  - **Layer 1 编排根卡**（居中横向行卡）：左侧 32×32 方形真实头像 + 1px 状态色细边框；右侧「编排 Bot 名 + 三色状态标 + 相对时间」一行，会话标题最多 2 行截断（`title` 兜底）。卡片里**没有任何 `Bots` 标签**。
  - **Layer 2 下游 Bot 网格**：1 个居中、2 个两列、3 个以上按两列自动换行，列间留出走线走廊；卡片顶部居中 32×32 头像（1px 状态色边框，`working` 额外一层琥珀微光），下方依次 Bot 名、状态圆点+文案、`agent · 模型`、`project · branch`（无项目时整行不渲染、不占位）、开始时间。若存在更深一层的活跃下游 Bot，会再起一行并按父子关系连线。
  - **Layer 3 活跃未结束 Worker**：单列全宽堆栈，左侧固定留 12px 绕行走廊；只渲染活跃未结束的 Worker（`done` 已在后端过滤），一张 `Done` 卡都不会出现；无活跃 Worker 时整层隐藏。
- **SVG 独立连线层**：`z-index: 0` 的绝对定位 `<svg>` 位于所有卡片下方，**不画任何箭头**。正交走线：Layer 1 底部中心 → 水平总线 → 各 Layer 2 卡片顶部中心；Layer 2 父 Bot 底部 → 栈顶 Worker 走中心竖线，其余经左侧 12px 走廊绕行，绝不斜穿卡片背面。绘制顺序**先静止灰线、后活跃流动虚线**，共用主干由发光虚线覆盖呈现；静止线末端画 5×5 小方块，静止线取 `#64748b`（暗色 `#111319` 上对比度 ≥ 3:1）；活跃线为 `stroke-dasharray: 6 4` 的琥珀色流动虚线 + 柔和发光，并尊重 `prefers-reduced-motion`。`ResizeObserver` 跟随内容重算坐标，`<svg>` 高度按 DAG 内容高度定，绝不反撑 `scrollHeight`。
- **双向联动「当前激活」**：命中 `snapshot.focus.highlightedNodeId` 的卡片叠加 2px `#3b82f6` 亮蓝外框 + 柔和发光投影 + 右上角紧凑「当前」角标；整张卡片 `role="button"`、`tabindex="0"`、`:focus-visible` 2px ring，点击或 Enter/Space 触发 `taskflow.focusNode` 立即跳转中间栏并即时改高亮。
- **头像按需拉取**：快照里只携带轻量 `botAvatar` 引用（`botId` + `fingerprint` + 降级首字母/色调），面板按需调 `taskflow.getAvatar` 拉真实字节，按 `botId + fingerprint` 缓存，同一 Bot 的多张卡只请求一次；未到达或加载失败时保持 2 字母方形块 + 1px 状态色边框，绝不出现空头像。
- **顶栏会话下拉收口**：已配置编排 Bot 时只列**它当前可见的已打开标签会话**（打开集 ∩ 未关闭），下游 Bot 会话与其他历史标签不再混入；首项仍是「自动跟随当前工作区」，聚焦到下游 Bot / 项目 worktree 时自动反查所属编排 Flow 并精确选中该条。
- **顶栏 / 底栏几何**：顶栏 44px（下拉 ≤ 152px + 条件「巡检 N」胶囊 + 28×28 齿轮 + 「打开看板」主按钮，热区均 ≥ 24×24px，340px 下零横向溢出）；底栏 34px（同步时间 + 24×24 手动刷新）。

### 三色状态圆点语义

对齐 Orca 原生三色圆点，明暗双主题各取一次对比度达标值：

| 语义 | 暗色 | 亮色 | 触发状态 |
| :--- | :--- | :--- | :--- |
| 进行中 | `#fbbf24`（呼吸微动） | `#b45309` | `working` / `in_progress` |
| 阻塞 | `#fb923c`（失败 `#f87171`） | `#c2410c`（失败 `#b91c1c`） | `blocked` / `waiting` / `failed` |
| 待确认 | `#4ade80` | `#166534` | `needs_you` / `needs_confirm` |
| 保活待命 | `#60a5fa` | `#1d4ed8` | `planned` |
| 空闲 | `#94a3b8` | 宿主次要前景色 | `idle` / `closed` |

## 点击跳转的四级回退（含 `workspace:write`）

点任意 DAG 卡片走同一条级联（实测对齐 Orca 1.4.305）：

1. `terminal.focus` 直接聚焦该会话的 `orca_session_id:<id>` 句柄（最快，不起子进程）；同一 Bot 的会话都宿主在它家目录工作区的标签页里，所以优先聚焦这个已有宿主，而不是新开标签；
2. Bot 会话降级为 `bot chats open <bareChatId> --bot <bot> --focus`（缺 `--bot` 时裸 chatId 在多个 Bot 间有歧义，旧版本因此必然失败）；
3. Worker 且句柄不是会话时降级为 `terminal switch <handle>`；
4. 最后一档是 `workspace.open` —— 需要 `workspace:write` 能力，失败会写进 `orca plugin logs`（不静默吞掉）。


## 0.3.0 体验升级

- **视图 A · 右侧会话流面板**（0.3.0 版式；0.4.0 已重构为上方自顶向下的三层头像节点 DAG）：0.3.0 曾是一列对话卡片 + 正交折线；「双向联动高亮、点击整卡跳转、彻底移除 `Bots / ...` 路径标签」这三条沿用至今。
- **视图 B · 全宽 5 列看板**：「待分配」列即本地待办列表——常驻吸顶「+ 创建待办」主按钮、卡片标题 2 行截断、编辑/删除图标（热区 ≥24px）、可选描述、创建时间与高对比「开始」按钮；支持把待办拖到「进行中」列（拖动时才在列顶显现「释放以创建编排会话并开始」落点槽）即建编排会话。其余 4 列每张顶层卡片**严格只对应 1 个编排 Bot 会话**；未配置编排 Bot 时改为一条简洁引导横幅而非平铺杂乱 Bot 会话。编排卡头部为编排 Bot 头像 + 2 行标题 + 编排状态徽章；「等待/阻塞」「待确认」列只反映编排 Bot 自身状态并附 2 行摘要条；卡内紧凑内嵌下游 Bot/Worker 会话（默认折叠单行、点击原地展开显示 `agent · 模型`、开始时间、项目/分支与「打开对话」按钮，展开状态不因 15s 轮询重置）。「已完成」列保留异步清理进度条、拖入先 `inspectCleanup`（脏态弹视图 C）与折叠 24h 开关。
- **视图 D · 创建 / 编辑待办弹窗**：480px 居中模态，创建（「创建待办事项」/「创建待办」）与编辑（「编辑待办事项」/「保存修改」）复用同一套模态壳；「要做什么」必填（为空禁用主按钮 + 失焦单行校验），「补充说明与验收目标」可选多行；`Esc` 关闭、Focus Trap、背景锁定、仅点遮罩层本身关闭、`Cmd/Ctrl + Enter` 快捷提交，提交中 loading + 禁用防重，失败保留弹窗并在动作栏上方展示红字错误条。
- **共享头像工具** `src/ui/avatar.ts`：统一渲染 `AvatarInfo`（上传图 `<img>` 带安全属性 / emoji / 精致 SVG 徽章 / 稳定色调首字母圆形 / Worker 专属终端图标），大号 28px（卡片）与紧凑 18px（看板内嵌行）双尺寸（0.4.0 的 DAG 头像节点把大号放进 32×32 容器并叠加状态色边框）；`src/ui/icons.ts` 补齐 `edit`/`trash`/`terminal`/`play`/`plus`/`chevron-right`/`chevron-down`/`external-link` 等离线内联 SVG。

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
| `showHomeChat` | 是否把编排 Bot 的主聊天（Home）也显示为一条泳道会话并列入面板会话下拉，默认关闭。关闭时主聊天不进卡片、不进下拉；关闭/开启都只影响主聊天本身 |
| `orcaCli` | `orca` 命令路径，留空使用 PATH |
| `watchdogEnabled` | 是否启用后台定期健康巡检，默认开启 |
| `watchdogIntervalMinutes` | 后台巡检与自治判定的间隔，默认 5，范围 1–60 |
| `watchdogAutoDispatch` | 发现安全可逆异常时是否静默自动处置，默认开启 |
| `watchdogStaleHours` | 「上游已完结」或「没有任何活跃绑定指向」的下游 planned 保活会话静默多久判为残留，默认 24，范围 1–168。上游仍打开且绑定表仍在 `waiting_user` / `waiting_bot` 等活跃状态的下游会话永不因此判残留 |

## 健康巡检（Watchdog）与分级自治

四类确定性只读探针，每条告警都带稳定去重指纹、严重度与处置模式：

| 探针 | 判据 | 处置 |
| :--- | :--- | :--- |
| `quota_resume_overdue` | `orchestration inbox` 里的额度限流中断（`failureKind: usageLimitReached`，或正文含 `usage limit` / `resetsAt` / `continuesAt` / ISO 时间戳）；已过恢复时间 + 3 分钟缓冲，对应 Worker 仍停在 `failed`/`stopped`/`exited`（或已缺失），且同一 `taskId` / 协调会话之后没有新的派发、回信或活动 | 提示编排 Bot 核实 `worker-show` 后用 `--retry-of` 续跑；`liveness === 'unverifiable'` 时降级为红线 `escalate_only`，绝不自动重派 |
| `worker_stalled_or_orphan` | `terminalState === 'reclaimable'` 且 Worker 已终结；或状态仍 `active`/`ready`/`working` 但 15 分钟无输出；或 `liveness === 'unverifiable'` / `terminalState === 'release_unknown'` | 可释放残留：直接 `worker-release`（只释放终态 Worker，不碰代码与分支）；僵死与存活未知：红线只上报 |
| `orphan_chat_or_item` | 上游任务已关闭/回收、或只剩 planned 保活 Item 且静默超阈值（且没有活跃绑定指向）的下游会话；绑定表仍指向已关闭会话；下游存在 `needs_you` Item；Item `in_progress` 但关联树无活跃 Worker 且 15 分钟无活动 | 前三类提示编排 Bot 清理 / 解绑 / 降级；假忙 Item 为红线 |
| `orphan_worktree` | 非主工作区、非 Bot 家目录、无活跃 Worker、无未关闭会话关联（或最后活动超过 `max(24, watchdogStaleHours)` 小时）的 Git worktree，`detail` 里标明「干净」或「未提交改动 / 未推送提交 / 无上游分支」 | **红线**：只报告，绝不自动删除任何 worktree 或分支 |

自治状态机：

- 处置历史按 `alertKey` 持久化到 `orca.storage`（`attempts`、`lastDispatchedAt`、`escalatedAt`、`ignoredUntil`）；告警在后续扫描中消失即清除记录，告警形态变化（子类 / 严重度 / 目标）则重置历史。
- 安全项（`auto_release_worker`）直接 `worker-release`，冷却 15 分钟；其余非红线项向编排 Bot 发一条带 `[task-flow:watchdog]` 标记的精简结构化指令，明确「自治处置成功请静默闭环、无需打扰 owner；仅遇风险/无法处置时升级」。
- **2 次熔断**：同一告警 15 分钟冷却下最多自动处置 2 次，仍未恢复即熔断，改发**一次**带 `[task-flow:escalate]` 标记的升级摘要（`escalatedAt` 去重），并 fail-open 调用一次 `notifications.show` 提醒 owner。红线项同样只发一次升级摘要，永不自愈。
- **送达才记账**：自动处置的邮件/释放只有真正成功送达才递增 `attempts` 与 `lastDispatchedAt`；本地 CLI 失败（例如发信身份校验拒绝）只把真实原因写进告警的 `lastActionMessage` 与 `orca plugin logs`，绝不推进为「已熔断需确认」，下一轮巡检正常重试。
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

优先级从高到低：`done` → `blocked` → `needs_confirm` → `in_progress` → `unassigned`。

4 类漂移预警：`target_chat_closed_but_bound`、`reply_arrived_unrelayed`、`item_in_progress_without_worker`、`downstream_needs_you_noise`。

## 开发

```sh
orca plugin types plugins/task-flow
orca plugin validate plugins/task-flow
orca plugin test plugins/task-flow
orca plugin check plugins/task-flow
```

## 设计稿与本地预览

- 四张 Stitch 定稿 HTML 在仓库根 `docs/design/`（`ac06f1a6…` 视图 A 0.5.0 右侧 1:N DAG / `98386765…` 视图 B 纯净 5 泳道看板 / `c1a9fcfa…` 视图 D 创建待办弹窗 / `26c32d16…` 视图 C 收尾保护弹窗），`orca-plugins/.stitch.json` 记录 Stitch `projectId`。
- 两个界面都是**无构建的原生 CSS**（无 `node_modules/`、安装期不构建）：颜色只来自 Orca 注入的 `--orca-*` 变量，语义状态色在 `src/ui/base.css` 里按明暗双主题各定义一次；几何、字号、圆角与间距逐像素对齐定稿稿。
- 真实浏览器预览（数据来自 `sources/task-flow/preview/mock.js`，只在本地跑，不进入插件运行时与安装包）：

```sh
node sources/task-flow/preview/server.mjs   # http://127.0.0.1:7788/
```

预览参数：`?theme=dark|light`、`?scenario=default|empty|loading|error|no-orchestrator`、`?open=modal|todo|toast|drawer|watchdog`。`?open=todo` 直接打开创建待办弹窗（视图 D），`?open=toast` 点击待办「开始」以稳定复现 5B 悬浮 Toast（亮暗两色均可审），`?open=modal` 模拟拖到「已完成」弹出收尾保护弹窗（视图 C），`?open=watchdog` 直接打开健康巡检抽屉（mock 提供三类需要人看的合成数据：1 条待处理、1 条已熔断、1 条脏孤儿 Worktree 红线；点「立即处置」后该项即时隐藏、计数减少）。

## 已知边界

- 没有上游分支的 worktree 会被判为「无法确认是否已推送」，因此预检不干净；这是保守判断，避免把未推送的提交当成已交付。
- 会话回收依赖 Orca 原生机制：清理只负责关闭 Item 并结束下游会话，若下游会话仍停留在前台标签页，会提示切离该标签页。
- 收尾 Bot 的「已回报」判定基于该会话是否已回复或已关闭；轮询窗口内未回报则停止自动清理并置为 `blocked`。

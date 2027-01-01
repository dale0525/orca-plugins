# Task Flow

全宽 5 列 Todo 泳道看板。只读汇总编排 Bot、下游 Bot 会话、Item、Worker 与 Worktree 状态，检测 4 类漂移，并在把卡片拖到「已完成」时拦截脏态：要么级联清理下游会话，要么委派收尾 Bot 精准提交后再清理。0.2.0 起附带**分级自治的健康巡检（Watchdog）**：定期只读核查额度恢复未续跑、僵死 Worker、残留会话与孤儿 Worktree，安全项静默自愈，红线项只上报。0.3.0 起落地**全宽 5 列看板（本地待办 CRUD/一键建编排会话 + 单编排会话卡 + 紧凑内嵌下游）**与**创建 / 编辑待办弹窗**。0.5.0 把「1 个编排会话 → N 个下游 Bot」升级为主视图：**视图 B 的纯净 5 泳道 1:N 主卡、视图 D 的「指定首轮处理 Bot」、5B 悬浮 Toast 与「✓ 完成收尾」**。0.5.1 只保留这一块全宽看板：**右侧会话关联面板已彻底移除**（连同其命令、预览入口与视图 A 设计稿），后台不再为右栏做 2 秒焦点轮询，并把多 Bot 头像、下游状态与亮色对比度收敛干净。0.5.2 把首次安装体验收口：**全局唯一看板、零配置跨平台自动探测 `orca` CLI、首次安装自动打开一次、看板内「首次配置」引导卡**。0.5.3 给红线 / 熔断告警加上**「交给编排 Bot 处理」一键转交**：卡片用人话说清成因与将做的处置，点一下就变成一条标准编排新任务，并立刻从巡检里隐藏 24 小时。0.5.4 修复 Git 预检把**已注册的嵌套 worktree**（如 Orca 建在 `<repo>/.worktrees/<name>` 且仓库未忽略 `.worktrees/` 时的 `?? .worktrees/<name>/`）误判为主工作树脏、导致收尾必然卡 `blocked` 的缺陷。0.5.5 修复「收尾中」把「下游会话已回收」硬编码为 `chat.closed === true`、导致非 Home 已完工会话永久卡「收尾中」的问题：新增「已结清静默」判定与 3 分钟硬超时兜底。0.6.0 落地**收尾会话关闭与 MCP 协作协议**：收尾清理在 Condition B 满足时先调用 `orca bot chats close`，区分「标签页正被查看（可一键重试关闭）」「仍有未结清工作（阻塞）」「需人工处理」三类拒绝原因；`closeOrchestratorOnReclaim` 默认开启，收尾完成后自动关闭非 Home 的编排根会话（拒绝只记温和提示，不阻塞卡片完成）；结构化 `bindings[]` / `decisions[]` 落盘到插件自有存储并只读合并旧 Markdown 绑定表；内置本地 loopback MCP 服务（`127.0.0.1:41743`）提供 `taskflow_dispatch` / `taskflow_request_decision` / `taskflow_answer_decision` / `taskflow_close_downstream` 四个确定性工具；Watchdog 新增 `orphan_downstream_chat` 静默 `auto_close_chat` 与下游 needs-you 结构化 relay + `[task-flow:downgrade]` 纠偏（连续 2 个巡检周期未收敛才升级）；旧版 Orca 无 `bot chats close` 时自动缓存降级并给温和提示。

0.5.10 落地**收尾安全护栏与 UX 优化**：主 worktree 禁删硬护栏、幽灵 / 非 Git / 超 24 个 worktree 全量探测放行、0-worktree 与干净子 worktree 收尾选择、「完成收尾」loading 防重与「已完成」动态分页；并完成首轮评审加固——严格区分 `EACCES` 探测失败与已确认非 Git、主 worktree + 非 Git 混合场景仍强制降级档位 A、`> 24` worktree 的收尾复检不截断尾部、每按钮独立 spinner、滚动近底 O(1) 守卫与筛选变更重置分页。

0.7.0 落地 **设置抽屉双 Tab 的 Agent CLI 管理器（视图 F）**。0.8.0 新增 **手机网页版看板（PWA）**：默认关闭的局域网/Tailscale 免密直连服务、固定端口自动顺延、桌面设置抽屉手机分区（地址/复制/纯地址二维码）、移动端单列 5 泳道全功能操控（待办、看对话与追问、拍板、完成收尾、巡检转交）与离线壳/PWA 资产。0.8.1 把手机网页版聊天升级为**安全 Markdown 渲染**：纯 JS 渲染器只放行 http/https/mailto 链接（`target=_blank rel=noopener noreferrer`）、XSS fail-closed，代码块/表格内部横向滚动、气泡 `min-width:0`，明暗主题 token，PWA/SW 登记 `markdown.js`。0.8.3 修复看板交付态被 0-Item 协助子会话拖累与清理指令卡死发送方关闭的问题。

## 0.20.0 · 手机页任务总结与两层导航（#96）

- **全泳道统一先看总结**：手机网页版点击 `in_progress` / `needs_confirm` / `blocked` / `done` 任务卡片一律先进入第一层「任务总结与拍板页」，彻底移除详情页内嵌的 `#chat-section` 完整最近对话流与直接追问框；打开非 `needs-you` 卡片不再预拉 50 条完整对话，只并行按需拉取决策与编排总结（`unassigned` 待办卡交互不变）。
- **态 A / 态 B 双态渲染**：存在开放 `needs-you` 时保持吸顶栏（返回 `‹` + 待确认 + 开放数 + 已填进度 + `去原对话 ↗`）、上方 `<编排 Bot 名>最新说明`（仅真实溢出时 210px 渐隐折叠与展开/收起，可查看更早对话）与下方拍板卡片及吸底批量提交栏；无开放 `needs-you` 时切为返回 `‹` + 任务标题 + 状态徽标（`已交付·待收尾` / `推进中` / `异常阻塞` / `已完成`）、轻量元信息条（阶段耗时、阻塞提示、清理进度）与全量展开的总结卡片（`needs_confirm` 显示 `交付总结` 附编排 Bot 名角标，其余显示 `<编排 Bot 名>最新说明`），并覆盖等待回复态（含 owner 原话与上一轮有效说明）、空态、已关闭只读标注。
- **关联下游与吸底操作**：关联下游（Bot / 活跃 Worker）默认折叠（`downstreamOpen: false`），摘要行展示参与数与活跃摘要，展开后照常进入下游对话或 Worker 只读进展；态 B 未归档任务吸底提供 `进入原对话 ↗` 与 `✓ 完成收尾`（≥44px，独立 loading 防重并走既有脏态保护），已完成任务仅提供 `进入原对话 ↗`（已关闭会话仍可只读查阅）。
- **严格三层返回栈与草稿保态**：History `state` 显式写入 `{ tfView, cardId, chatId, pushedFrom }`；从总结页进入原对话页记录 `pushedFrom: 'detail'`，页内返回 `‹` 与浏览器物理返回统一经 `history.back()` / `popstate` 恢复，消除重复 `detail` 历史项；冷启动深链 `?card=X&chat=Y` 的返回用 `replaceState` 回到 `?card=X` 总结页；原对话页内部切换 Bot 会话保持 `replaceState` 不污染返回栈。追问草稿与「立即插队」勾选按 `chatId` 保存在内存 `state.chatDrafts`（上限 24，不落 `localStorage`），仅发送成功后清除；待确认选项、自由文本、等待锁与冲突提示继续由 `decisionSessions` 按 `chatId` 保态。
- **心跳刷新保护与失败兜底**：5s 心跳重绘前记录并恢复 `#detail-scroll` / 态 A `#orchestrator-brief-body` / 原对话 `#chat-scroll` 滚动位置及活动输入框焦点与光标选区（输入法组合 `isComposing` 保护；原对话 footer 签名未变不重建表单）。非 `needs-you` 卡片的总结拉取失败（HTTP 非 2xx 含 `502`、`404`、网络异常，或 200 响应内 `orchestratorBrief.loadError`）统一收口到原地中文错误 + 「重试」按钮（`loadOrchestratorBrief({ force: true })`），绝不阻塞 `进入原对话 ↗`、关联下游与 `✓ 完成收尾`；断连保留已读总结并禁用写按钮，重连后自动刷新。
- **视觉、版本与缓存**：延续原生 CSS 变量明暗双主题（无 Tailwind），390px 零横向溢出，交互触控目标 ≥44×44px，明暗对比度 ≥4.5:1；`orca-plugin.json` 与 `src/protocol.ts` 同步至 `0.20.0`（修复既有版本漂移），零新增权限（维持 6 项 `capabilities`），bump 版本自动轮换 PWA SW 缓存。

## 0.19.0 · 移除本地脱敏与遮蔽逻辑

- **本地脱敏全部移除**：`taskflow_report`、决策通知/拍板/作废原因、派发正文、`closeChats` 拒绝原因、结构化 CLI 失败信封、Worker transcript、手机快照与清理原因/标签文本均原样保留真实内容；不再做凭据、命令、环境变量、路径、chatId 或英文错误的模式替换与中文兜底。
- **保留的结构保护**：原因文本仅折叠空白并限制 160 字（标签 120 字）；CLI 失败文本截断 300 字，`error.data` 保留深度 6 / 数组或对象各 50 项 / 总计 500 节点与循环保护；transcript 保留协议标记剥离、单条 4000 字与总长 24000 字上限；空原因仍回落到既有中文兜底文案。
- **保留的校验与契约**：Worker 路由文件的 0600 原子替换、CAS、symlink/路径穿越防护与字段校验；Worker 路由健康摘要三字段白名单；选项标签重复校验。手机网页版默认关闭；开启后监听所有网络接口（`0.0.0.0`）且无身份验证（仅做 Host/Origin/跨站卫生校验），不会主动外发，但任何可达客户端均可读取含路径与诊断信息的完整快照。`taskflow_report` 不再返回 `redacted` 字段或追加原位提示；导出面板文案更新为「导出的 JSON 含完整路由信息，不做本地脱敏；跨机同步可能传播到其他设备」。
- **兼容性与权限**：零新增权限（维持原 6 项 `capabilities`）、零新增配置、零存储结构变更。

## 0.18.3 · 清理专用 bindings → edges 桥接遍历闭环

- **清理专用桥接遍历**：新增 `scanCleanupDescendants`，只服务清理/回收链路；已 `released` / `closed` 的下游根仍可沿持久化 `bindings → edges` 扫出孙节点与更深后代，共享图 `buildGraph` 保持零污染。
- **逐跳安全门禁**：逐跳校验绑定归属隔离，保护所有已知根（含未持久化卡状态的真实任务树与未配置 `orchestratorBot` 的场景），并保留防环去重、本根硬拦截与严格 owner 限定释绑。
- **不可核验路径 fail-closed**：缺失 `mid` 时保留路径边与不可核验阻塞证据，连续 full scan 也不放行；首次及重叠目标补标 `requiresSettledTurn`，保留已有 `nextRetryAt` 退避与 `changed=true` 持久化。
- **已知极低频边缘风险**：当历史桥接路径恰好濒临 30 天 TTL 过期、同轮因其他脏边回收触发 `trimDiscoveredEdges`、`mid` 仍缺失且旧 `pending` 无目标记录时，仍可能提前裁剪路径边。
- **兼容性与权限**：零新增权限（维持原 6 项 `capabilities`）、零新增配置。

## 0.18.2 · 收尾自激误锁与解绑死锁修复

- **收尾自激误锁**：保留 replay reservation 与清理退避，避免收尾清理反复重放触发自我加锁。
- **解绑重复派发**：解绑 handoff 去重，收紧解绑证据并支持重试恢复，避免同一卡片重复派发收尾。
- **`blocked` / `targets={}` 死锁与残留回收**：修复 `blocked` 与空 `targets` 下的清理死锁，并回收残留下游孙节点。
- **兼容性与权限**：零新增权限（维持原 6 项 `capabilities`）、零新增配置。

## 0.18.1 · 决策通知建卡示例瘦身

- **决策通知建卡示例瘦身**：`buildDecisionHandoffBody` 保留顶部单一紧凑 JSON 全部字段，下方建卡示例改为 `<ask>` / `<context摘要>` / 逐项 `<option.label>` 与 `[--recommended <1-based>]` / `[--multi]` 占位，不再重复抄写具体 ask / context / option 文本。
- **推荐项与多选说明**：明确若 JSON 含 `recommended` 字段传对应 1-based `--recommended <n>`（不把 `(recommended)` 写进 option label）、`multi: true` 时传 `--multi`；零新增权限与配置。

## 0.18.0 · 第二期降噪与协议收口

- **进展默认静默**：`taskflow_report` 的 `progress` 默认只更新看板摘要与绑定证据，不唤醒编排会话；`notify: true` 可显式唤醒，`final` / `blocked` 始终唤醒（显式 `notify: false` 也不会静音最终交付），返回 `notified` 且不伪造 `messageId`。
- **清理持久化去重与退避**：最小定向清理与孤儿收尾清理落盘目标指纹、最近发送时间与次数，仅当 itemId 集合变化或 5 分钟 / 15 分钟退避窗口到期才重发并受 3 次上限约束；重启后延续退避，孤儿标记按卡片保留最新 16 条，cards 分片落盘前优先裁剪最旧孤儿标记守住 256 KiB 预算并严格保留待恢复记录。
- **决策通知收口**：决策通知改为单一紧凑 JSON（`decisionId` / `sessionId` / `sourceBot` / `ask` / `options` / `recommended` / `multi` / `context`），派单与拍板正文前置回传指引（`ORCA_AGENT_SESSION_ID` / `orca bot chats`），最终正文超过 8000 UTF-16 单元时返回显式中文上限错误而非截断。
- **兼容性与权限**：零新增权限（维持原 6 项 `capabilities`）、零新增配置（维持既有 `settings`），旧存储与 0.17.2 待恢复记录透明兼容。

## 0.17.2 · 通信与绑定 7 项确定性修复

- **报告原位脱敏**：`taskflow_report` 的展示与持久化字段全部原位脱敏，保留正文与恢复结论；派发凭据脱敏不再误抹合法仓库路径。
- **决策归属与绑定**：`taskflow_request_decision` 校验会话活跃绑定归属（拒绝伪造/串会话），`taskflow_answer_decision` 新开会话时自动补写活跃绑定。
- **回信与发信出口**：巡检补传回信 `relay_reply` 改用正式 `handoff`；插件统一发信出口 `sendHandoff` 幂等补 `NO_REPLY_HINT`。
- **指纹与解绑**：`dispatchKey` 改为定长 SHA-256 指纹、不存正文并随投影剥离；解绑通知按需双探测，确认不存在才跳过，否则保守照发。
- **兼容性与权限**：零新增权限（维持原 `capabilities`）、零存储结构变更。

## 0.17.1 · Worker 路由终端互斥提醒、模型字段修复与工作区/版本回显

- **终端互斥提醒（B1）**：`taskflow_resolve_worker_route` 工具描述与成功结果 `usageNote` 明确 `cliArgs` 仅用于新建 Worker，`--agent`/`--model`/`--effort` 不可与 `--terminal` 复用参数同传；不污染 `warnings` 零告警契约。
- **看板模型字段修复（B2）**：按 Orca 1.4.326 `worker-show --full` 真实路径 `worker.startOptions.launch.effective.model` 读取 Worker 模型，并兼容 `runtime` / `projection.provider` 及旧顶层 `launch.effective` 兜底。
- **工作区作用域与 revision 回显（B3/R1）**：`taskflow_list_worker_routes` 支持可选 `worktree`（同款校验、按 Unicode 码点计数、仅 `undefined` 视为空参）；resolve 结果新增可选 `revision`（仅成功读取当前文件返回 SHA-256、确认缺失返回 `absent`，未读或读取异常时省略）。
- **兼容性与权限**：零新增权限（维持原 6 项 `capabilities`）、零存储结构与快照协议变更。

## 0.17.0 · 编排说明摘要、已交付收尾摘要与双端追问（#85）

- **结构化编排简报（`OrchestratorBrief`）**：`GET /api/chat/:chatId/needs-you-context` 新增可选 `includeOrchestratorBrief` / `includeEarlier` / `earlierBeforeIndex` / `earlierLimit`（钳制 1–50），与既有 `explanation` 复用同一次 `agent read` 窗口（首读 60，必要时扩读一次至 100），不再额外并行读取。简报按「真实用户边界」切分最新回复突发 `latestBurst` 与等待态（`waitingForReply` / `latestUserMarkdown`），内部 Bot / 插件 / Worker / Run 来信不截断连续回复、不误触等待态；窗口内无真实用户时回退末尾连续 assistant，全不可读时 `emptyReason: no_readable_messages`；`windowLimited` 如实透传 `limited`，`earlierEntries` 按需分页不重不漏。
- **双端「最新说明」与已交付收尾摘要**：桌面抽屉与手机 `needs-you` 页在待确认卡片上方展示编排 Bot 最新说明（动态 `<botName>`；长文溢出渐隐 + 展开/收起且不丢草稿；等待态展示 owner 原话与上一轮有效回复；空态 / 失败态给出引导与重试；更早对话按需分页并提示已达读取上限）。当待确认项清空（已交付·待收尾）时切换为交付摘要视图：完整 Markdown 正文 + 追问输入框，发送成功进入等待态；`closed` 只读禁写，仍可一键完成收尾。
- **桌面 `taskflow.sendChatMessage` RPC**：复用手机端发送管线（30s `clientRequestId` 幂等、在途 `409 send_in_flight`、`closed 409 chat_closed`、`--now` 校验与保留标记拦截），桌面额外按 Unicode 码点强制 2000 字追问上限（超限 `400 invalid_text`，emoji 计 1），且不收窄手机端既有 8000 UTF-16 上限；手机 `POST /api/chat/:chatId/send` 零回归。
- **兼容性与权限**：零新增权限（维持原 6 项 `capabilities`）、零存储结构与快照协议变更，旧客户端不请求简报字段即维持 0.16.1 行为。

## 0.16.1 · 单卡片多问题 `needs-you` 子题级去重、分题背景与联动关闭（#83）

- **子题级 1:N 绑定与唯一归属**：`assignDecisionsToItems` 升级为确定性三阶段匹配（剥离选项末尾 `（推荐）` / `(recommended)`，按 `(createdAt asc, decisionId asc)` 顺序无关，优先子题 prompt + 选项语义集合，次之 prompt-only，最后仅对零命中 Item 做标题/正文兜底），同一 `decisionId` 全会话至多归属 1 张 Item，彻底消除多 `--ask` 合并 Item 重复弹出 `storedDecisions` 卡。
- **协议 fail-closed 与分题背景**：单命中保留 `decisionId` 与 `decisionIds: [id]`；多命中填充 `decisionIds` 并将单数 `decisionId` 置空（fail-closed），每道子题携带自身 `decisionId` 与 `context` 且严禁将单子题背景错挂整卡 `coreSummary`；同下游会话保留 `sourceChain` / `downstreamChatId`，跨下游会话省略单一来源字段。
- **单次提交全量闭环与提前关闭容错**：桌面抽屉与手机审阅页（含 `mergeDecisionDataModel` / `applyDecisionData` 物理剔除已吸收旧卡防轮询复活）均支持多 `decisionIds` 展示与提交；服务端共享 `validateItemDecisionBinding` 强制全量覆盖与逐槽必填、重建原始确定性槽位防同名同选项互换串答、将已提前关闭的决策记入 `skippedClosedDecisionIds` 不整单卡死；`mobile-chat` 与 `prompt-hook` 严格对齐 `decisionIds:` 协议头（畸形直返 `null`），单决策输出与 `0.16.0` 逐字一致。
- **派发模板防合并**：`buildDecisionHandoffBody` 显式写明「`1 decisionId = 1 Item`，严禁多条决策合并为多个 `--ask` 写入已有主 Item」。
- **兼容性与权限**：零新增权限（维持原 6 项 `capabilities`）、零存储结构变更，升级后无需清数据即可对存量多 `--ask` 会话自动去重收敛。

## 0.16.0 · 前置契约、可靠性与双端交互增强

- **前置契约与统一上限（#73 / PR #78）**：补齐 `lastTurn` / `choices` / `followedBy` 等宿主数据契约；桌面、手机与 MCP 共享 `DECISION_TEXT_MAX_LENGTH = 2000` 码点统一上限（按 Unicode 码点计数与截断，不拆代理对）；`bindings` 存储分片采用 240 KiB 软预算 + 256 KiB 硬上限双层封装预算（先剥离可选字段，仍超限再淘汰最旧核心行）；`orca-cli` 结构化失败信封对 `error.code` / `error.message` / `error.data` 做脱敏（凭据与本地路径替换为固定标记、文本截断至 300 字符；`error.data` 递归处理并限制深度 6 / 每个数组或对象最多 50 项 / 总计 500 节点与循环保护）；结构化信封缺 `message` 时也优先使用脱敏后的 `stderr`，其次才回退脱敏后的错误码或兜底文案，`stdout` 回退仅限非结构化输出（脱敏基于模式匹配，不等同于对任意自由文本命令的绝对隔离）。
- **Agent CLI 工具与集中 Worker 路由升级（#75 / PR #79）**：Agent CLI 目录补齐 5 款新工具（`zcode`、`muse`、`minimax-code`、`opencode2`、`hermes`）并保留 `mimo-code`，共 **21 项**；Orca 托管工具（`source: 'orca'`）自动更新时直接以 `orca_managed` 拦截，**零 spawn 写操作**；集中 Worker 路由支持合法自定义模型（`model_unverified` 中性提醒、可保存但标记未验证），并拦截 OpenCode `#variant` + `effort` 冲突（`variant_effort_conflict`）与陈旧安装缓存（`probe_stale` 阻断保存）。
- **状态机与可靠性升级（#74 / PR #80）**：`lastTurn` 精确回合态（`open`/`settled` 及 `success`/`failure`/`cancellation` 结果，实时读取不落盘）；基于 Orca `v1.4.326` 实证的 17 条收尾拒绝分类（零 `pinned` 猜测正则，临时性拒绝不误计为硬拒绝）；`followedBy` 正向续跑链（`--follow-up-of` 前驱归属与额度续跑识别）；`worktree ps` 截断检测与悬浮活跃 Chat 补探（`agent list --state working` 合并去重，探针不完整时 fail-safe）；防重发预落盘与业务确认清除（先持久化 pending 再发送；仅发出前预落盘失败或明确失败时精确回滚/清除占位，`request_mismatch` 或发送结果不明时保留原 `pending` 与参数、不重签新 UUID，待业务确认后才清除）；后台异步 `agent wait`（短超时、并发上限与队列上限、晚到乱序结果丢弃）；`senderPayload` 结构化发送方回退解析（显式 `senderPayload` 优先于顶层 `botRequest` 信封）。
- **双端交互增强（#76 / PR #81）**：桌面 `viewState` 能力探测、恢复、即时保存与 ≤16,384 字符裁剪（不支持时安全降级、恢复期间保留用户输入）；双端按需内存态 `approvalId` 权限拒绝与二次确认（零自动放行、缺证 fail-closed、绝不提供 allow/approve 入口）；双端回复/拍板/催办新增可选「立即插队」`--now`（默认关闭，仅显式勾选才透传）；双端 Bot `choices` 温和提醒（只读白名单枚举，提示工作流配置差异）。
- **明确宿主已知边界与兼容性**：沿用既有 6 项 `capabilities`（`storage:own`、`settings:own`、`workspace:read`、`workspace:write`、`agent:read`、`notifications:show`），零新增权限，本机更新以 `kept its approval` 为验收标准；Orca Tasks `Send to bot…` 不会触发 `prompt-hook`；Orca `v1.4.326` 尚无 bot-chat `pinned` 拒绝分支、`pinned` 待宿主支持（因此未做猜测正则）；决策/自由文本统一 2000 字上限；桌面 `viewState` 依赖宿主能力探测（不支持时安全降级）。

## 0.14.0 · 手机待确认审阅页多卡片重设计与批量拍板 (#64)

- **单一纵向审阅流**：手机端 `needs-you` 待确认页移除 `‹ 1 / 2 ›` 分页切换器，吸顶栏改为返回 `‹` + `待确认` + 开放卡片数量徽标 + `已填 X/N` + 右侧描边按钮 `去原对话 ↗`（跳转 `detail.chatId`）；同一页纵向平铺合并消费 `GET /api/chat/:chatId/decision` 的 `items[]`（匹配 `item.decisionId`、`coreSummary`/`sourceChain`/`downstreamChatId`/`downstreamBotName`、`question` 可空）与未匹配的开放 `storedDecisions`。仅在待确认态隐藏 `#chat-section`（最近对话），普通详情页与聊天页路径零回退。
- **五层卡片与作答语义**：来源行（有 `downstreamChatId` 时才提供 `查看来源原话`，按需请求并同时携带 `itemNumber` + `item.decisionId`，404/409 给中文提示与刷新引导）→ 状态胶囊（`已选推荐` / `已选选项` / 蓝色 `自定义回复已就绪` / `待作答`）→ 1–2 行摘要（超长折叠可展开/收起）→ 核心问题与 44px 预设选项 → 每题独立自由输入框（支持仅自由文本作答）。单选可再次点击取消（提示「再次点击已选项可取消选择」）；状态胶囊随选项/草稿实时更新；移除旧「前序对话脉络（N 条）」与「展开更早对话 ▾」时间线。
- **批量提交与幂等**：吸底栏居中提示「可仅提交已填项，其余保留待确认」，主按钮按已填数切换「请至少填写 1 项」/「确认提交」/「提交已填写的 N 项（共 M 项）」/「提交全部 M 项」；提交走 `POST /api/chat/:chatId/decision` 的 `{ entries[], clientRequestId }` 批量契约（每项带 `item.decisionId` 或 stored id、`itemNumber`/`itemVersion` 与逐题 answers）；相同草稿弱网重试复用原 `clientRequestId`，草稿变化或新批次轮换。`409 batch_conflict` 保留全部草稿并在冲突卡片输入框下方显示内联红条与 `刷新此项`（仅清该项冲突、不丢其他卡草稿）；部分提交进入等待态并在 2s 轮询确认离开 `needs-you` 后移出，未填项留在页内；全部闭环后退出待确认态。32s 超时横幅与「查看对话」跳转 `detail.chatId`（移除旧 `scroll-chat` / `#chat-section` 锚点）。
- **双主题与可访问性**：明暗主题原生 CSS 变量（无 Tailwind），补充 `--tf-danger-strong`（暗色 `#fca5a5`）等 token；返回、去原对话、选项、查看来源原话、刷新此项、展开/收起等触控目标均 ≥44×44px，明暗对比度 ≥4.5:1；`detail-scroll.has-decision` 底部留白叠加 `env(safe-area-inset-bottom)`，390px 零横向溢出。
- **契约与验证**：严格消费 #62 已合并契约（`AnswerNeedsYouBatchRequest` / `batch_conflict` / `needs-you-context` 查询参数），不改后端协议与白名单外文件；`sources/task-flow/preview/mobile-mock.js` 同步多卡片混合场景（推荐已选、纯自由文本、未匹配 storedDecision、有/无下游来源原话、独立 closed、可触发 `409 batch_conflict`、无效 conflict index、相邻卡片题意/选项顺序变化、部分提交等待态、来源过期刷新保锁与超时），并更新明暗三组 `.ux-audit` 移动剧本 `task-flow-mobile-detail-chat*` / `task-flow-mobile-decision*` / `task-flow-mobile-v090-needs-you*`；定稿设计稿归档至 `docs/design/`。
- **R1 评审加固**：状态归一化与 #62 `isNeedsYouStatus` 对齐（兼容 `needs_you` / `needs-you`）；刷新单项与轮询按项合并，版本/问题/选项指纹变化时清空失效选项并保留文本草稿标记需重新确认，阻止旧下标误提交；提交响应与轮询定时器按 `chatId` + 请求代际归属，迟到响应不覆盖当前视图、不建孤儿定时器、不停其他活跃批次；去原对话/查看对话返回按 `chatId` 恢复草稿、等待锁、冲突条与 `clientRequestId`；来源原话 404/409 刷新仅刷新目标项，不清其他卡片等待锁/冲突条/幂等 ID；`closed=true` 只读禁写并给出关闭提示；输入框 `maxlength=2000` + 计数与校验；无效 `409 batch_conflict` index 回退批次级红条保留草稿；轮询达到 32s 超时阈值即时重绘超时横幅。
- **R2 状态机竞态收口**：等待项升版进入 `stale` 时立即释放该项旧等待锁（不波及其他等待卡片，保留 stale 提示/自由文本草稿，允许改选或「重新填写」后按新版本提交），最后一项释放时清理轮询与超时定时器；返回详情页 `GET /decision` 失败也恢复未结算等待的轮询/超时计时，且在旧缓存卡片上方显示可重试错误条不丢草稿；轮询结算改为先提交状态与重绘、记录 settled 并清理定时器，再异步刷新 `snapshot`，慢/失败快照不再回滚或丢弃结算；全量/单项/轮询 `decision` GET 与 `needs-you-context` 均带请求顺序号、视图/会话守卫与 `itemVersion` 不倒退校验，迟到旧响应不覆盖新版本与新选择；来源原话 `closed` 接入只读回退并清理跨视图 loading；`decisionSessions` 上限 24 按「无草稿/等待/冲突/在途提交」淘汰最旧空闲会话；预览 mock 同会话多批提交按项合并等待队列而非互相覆盖。
- **R3 时序变体收口**：迟到 `v1` POST 成功响应按当前表单的 `itemVersion`/指纹逐项复核，已升版或已 `stale` 的卡绝不再加 `waitingByKey` 锁、不清草稿/新选择，全部不匹配时不启动等待轮询；`loadDecision`/`refreshDecisionItem`/轮询/`viewSourceQuote` 的 finally 路径统一确保活跃 detail 会话存在未结算等待时 `pollTimer` 与 `timeoutTimer` 都被幂等恢复；`settledKeys` 绑定结算时的 `{ version, fingerprint }`，仅过滤同版本同指纹滞后回包，更高版本或新指纹同号重开立即清记录并渲染开放卡；全量 GET、单项刷新与轮询 GET 共用递增的 `decisionFetchSeq`/`lastAppliedFetchSeq` 应用序号，早发全量晚回不覆盖后发轮询引入的新卡与选择；来源原话绑定键 `sourceBindingKey(form)`（`decisionId`/`downstreamChatId`/`downstreamBotName`）变化时立即清缓存并递增该卡 `sourceSeq`，迟到响应双校验丢弃。

## 0.10.0 · 收尾机制重构：归档与关窗解耦、确定性智能保洁与死锁隔离

- **确定性优先秒关 + 精准关项核对**：触发收尾后对每个下游会话先做只读就绪度核查（分页查全开放 Item、活跃 Worker、running/waiting Agent、未决 needs-you、按需入站未读）；已清净会话直接 `bot chats close --bot` 秒关，跳过 LLM 文字指令；仅「无活跃 Worker/无 needs-you 但仍有开放 Item」的会话发最小定向 `[task-flow:cleanup]`（指名残留 Item ID），发完后用分页 `bot item list --bot --chat` 确定性核对归零再关窗。修复 `botItems` 未分页、未读误把 `from_handle` 方向计入等缺陷。
- **逐会话状态机 + 有界重试，废除 all-or-nothing 与 blocked 终态**：每个下游会话独立跟踪状态、保留同批已成功关闭成果，临时拦截（looking/短暂忙碌/刚到未读）按 30/90/180s 有界退避重试最多 3 次。
- **归档与关窗解耦 + 安全红线 + 死锁隔离**：存在活跃 Worker / 运行或等待中 Agent / 未决 needs-you / 重试后仍开放 Item / 探针 unknown 时严格阻断归档，卡片展示逐项进度「已关 N/M」、纯中文阻塞原因（含 Bot 名/会话标题，绝不泄漏本机路径或英文裸错）与一键重试；安全红线全清、仅剩少数因宿主硬拦截（死请求/open_bot_requests、automation、系统保护）无法关闭的窗口时，将其标记 `quarantined` 停止自动空转（计入逐项进度、不计入看板红点告警），主卡自动 `archivedAt` 归档，不再假性报「收尾失败」。升级前已卡 `blocked` 的旧卡片首次推进自动按逐目标重算收敛归档并隔离。
- **Watchdog 孤儿止损**：同一已结清孤儿会话连续 3 次同原因硬拒关（确认 0 开放 Item/0 活跃 Worker；looking/临时 busy 不计）自动暂停自动重试、停止每轮空转、不计入巡检红点。
- **双端最小增量 UI**：v0.11.0 起桌面与手机明暗双主题只呈现极简三态进度（「正在清理文件与分支…」/「正在关闭对话（已关 x/y）…」/「已收尾」）、中文阻塞原因与一键重试，归档文案保持干净（不再展示归档温和提示或「底层遗留窗口」分组），并移除多档位收尾弹窗。全部新增字段 optional、100% 向后兼容旧 `storage.json` 与快照，15 秒快照仍守 200KiB。

## 0.9.1 · 0-Item 静默下游不再误显推进中、宽屏列宽自适应与待确认审阅四层重构

- **0-Item 静默下游协助子会话不再误显「推进中」**：名下无开放待办（0 Item）、已确认拉取待办列表、无活跃 Worker 与运行中 Agent 且已有客观结束证据（已关闭 / 已回传 / 静默 ≥ 15min）的下游协助子会话自动判为 `idle` 并从卡片隐藏，不再被兜底逻辑误显「推进中」；刚派发（< 15min 且无结束证据）、`itemsKnown !== true` 或仍有活跃 Worker / Agent 时保持 fail-safe 不误隐藏。
- **桌面宽屏 5 列弹性撑满、窄屏不塌缩**：看板 5 列由固定宽度改为「弹性最小宽」均分布局，宽屏（`1440px–2560px`）自动撑满画布消灭最右侧空白，超宽屏给出合理最大宽度上限并居中舒展；窄窗（`< 1520px`）各列守住最小宽度（待办 `260px`、推进中 `340px`、其余 `280px`）并支持横向滚动不塌缩，首次配置引导页与固定定位抽屉 / Toast 零漂移。
- **桌面 600px 与手机 390px 待确认（`needs-you`）审阅四层信息重构**：由「来源脉络条 → 最新待拍板重点主卡（左侧 `3px` 主题色强调条、真实头像 / 名称 / 角色与「最新 · 对应下方选项」徽章，过滤 `NO_REPLY` 与系统协议噪音）→ 「前序对话脉络（N 条）」默认收起的弱化竖向时间线（按 `#1`、`#2` 标出真实发言人与来龙去脉，缺失时间戳时不造假时间）→ 底部「基于以上说明，请拍板：」承接的决策区」组成；新增共享字段全部 optional，100% 向后兼容 v0.9.0，旧响应自动降级平铺渲染不白屏。

## 0.9.0 · 活跃 Worker 直达、宽幅 needs-you 审阅与双端真实头像

- **桌面看板（视图 B）**：主卡隐藏「已交付」折叠行，活跃分支按「子树去重活跃 Worker 数」（`dispatchId` 全仓统一口径）展示，展开即见逐条 Worker 清单与「直达 ↗」（`focusTarget.kind` 为 `chat`/`worker`，直开 Worker 终端或所属 Bot 会话），多层递归推进中的分支也能一屏直达。
- **宽幅 needs-you 审阅抽屉（桌面）**：约 600px 右侧抽屉按需拉取 `taskflow.getNeedsYouContext`（来源 `orchestrator`/`downstream`、`limit` 逐次扩页），渲染完整 Markdown（表格/引用/代码块）、多条待拍板 `1/N` 切换与来源切换；拍板走 `taskflow.answerNeedsYou` 的 CAS/幂等，冲突给出刷新而非静默关闭。
- **手机网页版（PWA 390px）**：下游 Bot / Worker 显示真实圆形头像（经 `GET /api/avatar/:botId?v=` 字节端点按 `botId+fingerprint` 缓存，不在快照内联 base64）、点击直达所属会话；新增 Worker 只读进展页（`GET /api/worker/:dispatchId/transcript`，`limit≤100`），needs-you 审阅页补强完整解释与来源 Bot 原话切换。
- **后端服务与状态机**：新增 `GET /api/chat/:chatId/needs-you-context`（清洗 Markdown、来源切换、`hasMore`）、Worker transcript 只读与头像字节服务（ETag/304/`immutable`），节点级递归「推进中」与子树活跃 Worker 去重聚合，`taskflow.answerNeedsYou` 双端共享同一 CAS 提交服务（桌面另带 `clientRequestId` 幂等，CAS 与状态双端均可挡重复）；15 秒快照仍守 200KiB 上限。

## 0.8.3 · 看板交付态收敛、持久化交付证据与清理协议对齐

- **交付态聚合收敛到直接 1:N 绑定枝**：`allDownstreamDone` 仅对直接绑定目标求值，孙辈 0-Item 协助子会话不再把主卡拖回「推进中」；`hasActiveWork`/`hasBlockingFault` 仍按全子树聚合（活跃 Worker/working Agent/blocked 仍保持推进中/异常阻塞）；无结构化绑定的历史图回退既有全后代聚合（保持旧语义，不含新剔除）。
- **0-Item 轻量协助会话安全剔除**：`isNonBlockingHelper` 仅在「0 Item + `itemsKnown===true` + 无活跃 Worker/working Agent/blocked-failed Worker + 有客观结束证据(已关/已回传/静默≥15min) + 非新于派单(`binding.updatedAt` 护栏)且绑定非 working/blocking/confirm」时视为不阻塞；刚派单/未知 Item 仍 fail-safe 阻塞。
- **持久化/方向化回传证据**：回传识别按方向严格化（`handoff`/reply 类/`Re:` 主题均要求 `to` 为该发送方的祖先/编排方向；派单/清理方向不计回传、不丢派单边）；插件 storage `bindings[]` 新增可选 `deliveredAt/deliveredMessageId/deliveredKind`（旧数据零迁移兼容），`observeDeliveryEvidence` 按本 binding 真实祖先链观测方向性回传并持久化，跨 60 条 inbox 窗口保持交付态；重新派单刷新 `updatedAt` 并使旧证据失效。
- **清理协议对齐（保留 handoff 唤醒，未改 `--type status`）**：`prompt-hook` 识别 `[上游清理]`、`[小秘书清理]`、`[task-flow:cleanup]`、`[orchestrator:cleanup]` 清理标记（确定性 marker，不因正文「关闭本会话」误判）；`plugin:task-flow` 发来的清理保持「勿 reply」；Bot 会话发来的清理指引接收方**在本会话自己**执行 `orca orchestration reply --id <msg> --body '已回收'` 结算发送方 `open_bot_requests`（无 id 时给出 inbox 查询兜底）；`cleanup-orchestrator` 文案对齐「清理统一由 task-flow 看板发起、不鼓励 Bot 自行外发无回执清理 handoff」。
- **兼容与边界**：零新增权限/依赖、无 DB schema 迁移；不改小秘书派单架构、不改 Orca 宿主；清理仍保留可唤醒 Bot 的 `handoff`。

## 0.8.1 · 手机网页版聊天安全 Markdown 渲染

- **安全 Markdown 渲染器**：新增 `markdown.js` 纯 JS 无依赖渲染器，替换聊天气泡的纯文本转义；输出经单一 `escapeHtml` 收口，链接先过 `http`/`https`/`mailto` 协议白名单再属性转义，其余降级为惰性文本，整体 XSS fail-closed；可渲染标题、粗/斜/删除线、行内与围栏代码、嵌套列表与任务项、引用、GFM 表格、分割线、`[text](url)` 与裸链接。
- **气泡布局与主题**：代码块/表格在气泡内部横向滚动、气泡 `min-width:0` 防止撑破单列泳道；补齐明暗两套 Markdown token。
- **PWA/SW 与静态服务**：`sw.js` 壳缓存与 `web-server.ts` 静态表登记 `/mobile/markdown.js`，离线可用。
- **Preview 与验收**：新增明暗两条 `.ux-audit` 移动剧本 `task-flow-mobile-markdown-render*.json`。

## 0.8.0 · 手机网页版看板（PWA）

- **独立 HTTP 服务与端口**：新增设置 `enableMobileWeb`（默认关闭）与 `mobileWebPort`（默认 `41744`，范围 1024–65535；被占时自动顺延至 `41744–41753`，全被占给中文错误不崩溃）。开启后 worker 监听 `0.0.0.0`，切换开关/端口 50ms 去抖串行即时生效（无需重启 Orca）并发出开启/无地址/关闭三态系统通知；本地 MCP `127.0.0.1:41743` 始终只锁回环。
- **网络发现与安全边界**：实时枚举 `os.networkInterfaces()`（不缓存），过滤 `127.0.0.0/8`、`169.254.0.0/16` 与虚拟网卡，保留 `100.64.0.0/10` 并标注 Tailscale；Host/Origin 每请求实时校验（兼容局域网 IP、Tailscale IP 与 `*.ts.net` MagicDNS、`http`/`https` 与 80/443），写请求要求 JSON Content-Type、Origin 与 Host 主机一致、拒绝 `Sec-Fetch-Site: cross-site` 与 `no-cors`；`/api/settings`、`/api/agent-clis*`、`/api/open*`、`/api/focus*`、`/api/board/open`、`/api/select-chat` 仅本机访问（非 loopback 403 `local_only`，入口与 handler 双重校验）。
- **移动端 1A 全功能**：单列 5 泳道（待办/推进中/待你确认/异常阻塞/已完成）与计数徽标；待办 CRUD 与一键开始；卡片详情查看 1:N 下游与最近对话（`orca agent read --limit 50` 按需读取、工具调用折叠为胶囊、`[图片]` 占位、已关闭会话只读）；发追问（`orca agent send`，per-chat 在途锁 + `clientRequestId` 去重）；待你确认拍板（完整问题/背景/选项/推荐/多选/补充文字；提交以 `[task-flow:owner-answer]` 确定性协议发给编排会话，2s 轮询确认离开 `needs-you`，超时提示与一键重试，版本冲突 409 刷新；支持纯 `storedDecisions` 与多 needs-you Item）；完成收尾（先 `taskflow.moveCard` 权威预检，干净卡片直接流转、脏态才弹保护框；支持档位与重试关闭）；健康巡检查看与一键转交。
- **PWA 与断连**：`manifest.webmanifest` + 静态 PNG 图标 + 轻量 Service Worker（`/api/*` 严格 network-only、静态壳 network-first、版本化 cache）；HTTP 局域网下按规范不注册 SW（无 Secure Context，可添加主屏），HTTPS（如 Tailscale Serve）下支持完整 PWA；5s heartbeat 签名轮询 + `visibilitychange` 回前台立即刷新；断连显示「与电脑 Orca 连接中断，正在重连…」并禁用写按钮，指数退避恢复后自动刷新。
- **桌面设置分区**：设置抽屉「看板设置」新增「手机网页版看板」分区：开关/端口校验/实际端口与顺延说明/局域网与 Tailscale 地址列表/一键复制（HTTP 下 `execCommand` 降级）/内联纯地址 SVG 二维码/无地址提示；手机端不暴露 Agent CLI 安装、`orcaCli` 路径与监听开关等本机管理入口。
- **Preview 与验收**：`sources/task-flow/preview/` 新增 `/mobile/` 路由与场景 mock（明暗、空态、断连恢复、已关闭会话、拍板成功/超时/版本冲突/stored-only/多 Item、收尾脏态、Watchdog），配套 14 条明暗 `.ux-audit` 移动剧本；桌面既有 17 条剧本零回归。

## 0.7.0 · Agent CLI 管理器

- **设置抽屉双 Tab（视图 F）**：配置抽屉分为「看板设置」与「Agent CLI 工具」两个 Tab，切 Tab 保留草稿。Agent CLI 页基于静态官方目录（Orca 托管 Agent + `pi` 等外部 CLI）与本机探测（`orca agent installed --json`、白名单环境变量下的 PATH 与常见安装目录版本探测）展示安装状态、版本、来源徽标（Orca 托管 / 外部工具链）与可用包管理器（npm / pnpm / yarn / brew / mise / winget）。
- **两步确认与白名单执行**：点击「安装」/「检查更新」先展开只读命令预览（如 `npm install -g opencode-ai@latest`，由服务端按静态模板生成且不可篡改），只有点击「确认执行」后才通过 `execFile` / `planSpawn` 执行；不调用 sudo、不修改 shell rc。执行中通过 `taskflow.agentCliProgress` 流式回传 stdout/stderr 尾部（日志行 `whitespace-nowrap` + 横向滚动），可随时取消（`taskflow.cancelAgentCliAction`）；结束后重新探测并展示结果。失败时保留退出码与日志尾部，提供「复制命令」与「重试」；无可用包管理器时只给出手动命令提示。
- **预览与 UX 审计剧本**：新增 `?open=cli` 预览入口，以及 `cli-missing|cli-installed|cli-no-manager|cli-confirm|cli-running|cli-failed|cli-cancelled` 场景；新增 `.ux-audit/flows/task-flow-cli-manager*.json`，明暗双主题覆盖。

## 0.6.0 · 收尾关闭、MCP 决策协作与 Watchdog 纠偏

- **收尾清理先调用 `closeChats`**：`cleaning` 阶段满足 Condition B（0 开放 Item、0 活跃 Worker、无 working Agent、已结清）时，按归属 Bot 批量调用 `orca bot chats close <ids...> --bot <bot> --json`（每批 ≤100）。`closed` / `already-closed` 判为已回收；拒绝原因按固定英文原文映射为三类中文：
  - `Someone is looking at it.` → 保持 `cleaning`，提示「标签页正被查看，切离后自动完成」并给可重试标记，卡片提供「一键重试关闭」按钮（RPC `taskflow.retryCloseChats`），保留 45s 提示与 180s 硬超时；
  - 仍有开放 Item / working / 运行中 Worker / 未读邮件 / 待回复 → 明确中文阻塞原因并转 `blocked`；
  - automation / Home / group / 外部应用 / 其他 → 标「需人工处理」并写阻塞原因，不做无效重试。
- **`closeOrchestratorOnReclaim`（默认开启）**：`reclaimed` 且解绑 handoff 已发出后，若编排根会话不是 Home、0 开放 Item、0 活跃 Worker、非 working，则调用 `closeChats` 关闭根会话；被拒绝（含正被查看）只写日志并在收尾结果保留温和提示，绝不阻塞卡片完成。设置抽屉与 manifest 同步新增「收尾完成后自动关闭编排会话」开关。
- **结构化绑定与决策存储**：插件自有 `orca.storage` 新增 `bindings[]`（`sessionId,targetChatId,targetBot,status,roleTopic,currentAction,updatedAt`）与 `decisions[]`（含下游 `chatId`、问题、选项、推荐项、上下文与 resolved 答案/路由会话）。看板以插件存储为主事实，同时只读合并旧 `bindingFilePath` Markdown 表并按 `(sessionId,targetChatId)` 去重。
- **本地 loopback MCP 服务（`contributes.mcpServers`）**：固定监听 `http://127.0.0.1:41743/mcp`（仅 `127.0.0.1`，Host/Origin 校验，body ≤256KiB；端口占用 `EADDRINUSE` 时只记日志不崩溃）。四个工具均严格 JSON Schema 校验、长度/枚举限制、无任意 shell、无敏感信息泄漏、幂等：
  - `taskflow_dispatch`：实时 `bot chats` 验证目标会话（closed/不存在自动 `--chat new`），发送 handoff，原子写入 `bindings[]`，返回 `chatId` / `messageId`；
  - `taskflow_request_decision`：校验 `ask ≤ 140` 字符、`options[{label,detail}]`、`recommended?`、`multi?`、`context`，落盘 decision 并向 `orchestratorBot` 发送带机器可读 payload 与标准卡片创建指引（`orca bot item add/set --status needs-you ...`）的结构化 handoff，返回 `decisionId`；
  - `taskflow_answer_decision`：按 `decisionId` 把 owner 决定通过 `orca orchestration send --from plugin:task-flow` 路由回原下游会话（已关闭则 `--chat new` 并带上下文摘要），标记 resolved，重复调用幂等；
  - `taskflow_close_downstream`：核验 0 开放 Item、0 活跃 Worker、非 working 后调用 `closeChats`，把绑定更新为 `released`。
  - 说明：`orca bot item` 写命令不支持 `--from plugin:task-flow`，插件不依赖直接写 owner/Bot Item；卡片由编排 Bot 在自己的会话内创建。
- **Watchdog 自动关孤儿 + needs-you 纠偏**：新增 `orphan_downstream_chat` 执行动作 `auto_close_chat`：对已结清、静默超过 `watchdogStaleHours`、无活跃绑定、上游已关闭/回收的下游会话静默调用 `closeChats`；`Someone is looking at it.` 降级为抽屉内温和提示，不升级不熔断；绝不关闭编排根会话、Home 或有活跃绑定的会话。下游 `needs_you` 时读取 Item 的 `question/options` 生成结构化 decision 通知编排 Bot，并向下游发送固定标记 `[task-flow:downgrade]` 的单命令纠偏 handoff；连续 2 个巡检周期仍未收敛才升为人工可见告警。
- **Prompt Hook 第二道防线**：协议块引用四个 MCP 工具名与硬规则，保留幂等 marker；`[task-flow:downgrade]` 纠偏指令直接放行不追加协议。
- **旧版 Orca 降级**：首次遇到 CLI 未知子命令/参数（`bot chats close` 不支持）时缓存 `closeChatsSupported=false`，后续不再 spawn；既有 Condition A/B 回收流程照常工作，并在快照 `warnings` 给一次温和降级提示，看板顶部显示提示条。
- **预览与 UX 审计剧本**：`?scenario=old-cli`（旧版降级提示）、`?scenario=wave1a&open=watchdog`（auto_close 与 needs-you relay）；新增 `.ux-audit/flows/task-flow-needs-you-relay*.json`、`task-flow-closeout-retry*.json`、`task-flow-settings-wave1a*.json`，明暗双主题覆盖。

## 0.5.10 · 收尾安全护栏 + 完成收尾 loading + 已完成动态分页

- **主 worktree 禁删硬护栏**：收尾请求体对 `isMainWorktree === true` 的节点施加硬约束——即便请求档位 B，主 worktree 也只允许档位 A 精准提交推送，**严禁删除主 worktree、严禁删除或切换主分支**；当待收尾的 Git worktree **全部**是主 worktree 时，后端 `closeoutTierForInspection` 自动把实际清理语义降级为档位 A（不发送「清理分支与 worktree」的破坏性指令），前端弹窗同步隐藏「档位 B」勾选框并标注「主工作区（仅提交推送，不删除）」。
- **已外部删除 / 非 Git / 超 24 worktree 放行**：`probeGit` 把 `ENOENT`（明确不存在）判为幽灵 worktree（`missing`，不产生 `probeError`）、把「不是 Git 仓库」判为 `isRepo === false`（无变动）而绝不吞掉 `EACCES` 等真实执行异常；`pruneReclaimedWorktrees` 以磁盘存在性（`pathPresenceOf`，仅 ENOENT/ENOTDIR 视为不存在）裁掉幽灵，即使 `orca worktree ps` 缓存仍列着它；`inspectionFor` 与 `advanceCleanups` 对 `closing_out` 目标卡全量实时探测其所有 live worktree，不受看板 `MAX_PROBED_WORKTREES = 24` 截断。
- **0-worktree 零委派噪音**：仅因活跃 Worker 而 `isClean === false`、且无任何 Git worktree 时，弹窗只保留「停止活跃 Worker 并关闭所有关联会话」主按钮；后端 `executeCleanup` 在 `delegate_closeout_then_clean` 分支检测到目标 Git worktree 为空时安全降级为标准级联，绝不发送「0 个 worktree」的空委派。
- **2A 干净子 worktree 顺带清理**：`inspectCleanup` 新增 `cleanChildWorktrees`（干净、`isRepo !== false`、非主 worktree）。拖到「已完成」时：有脏 worktree / 活跃 Worker → 脏态保护弹窗；否则若存在干净子 worktree → 轻量选择弹窗（「仅关闭会话，保留 worktree」走 `keep_changes_close_sessions`，「顺带委派收尾 Bot 清理（档位 B）」走 `delegate_closeout_then_clean`）；都没有则零弹窗 `auto_clean` 秒级回收。
- **完成收尾 loading 防重**：`movingCardIds` 记录进行中的卡片，点「✓ 完成收尾」或拖拽入「已完成」时立即 `disabled` + 旋转 spinner +「收尾中…」并把卡片置 busy；弹窗内提交同样 `disabled` + spinner +「处理中…」，`finally` 精确清理并重渲染，仅在真正进入收尾时弹成功 toast。
- **已完成动态分页**：首屏 10 条、每次追加 10 条（`doneVisibleLimit` 模块状态跨 15s 轮询保持，滚动位置尽量不回顶），列底「加载更多（剩余 X 条）· 已加载/总数」按钮 + 滚动近底自动加载；列头徽标仍是筛选后总数。后端 `hardTrimSnapshot` 两阶段裁剪：先只精简 `lane === 'done'` 卡片重型字段，仍超 `200KiB` 才裁剪其他活跃泳道。
- **首轮评审加固**：`isConfirmedNonGit(wt) = wt.isRepo === false && 无探测异常`，把 `EACCES` 等执行失败与「已确认非 Git」严格区分——失败仍是受保护的脏态、非 Git 才放行；混合「主 worktree + 非 Git 目录」时 `closeableWorktrees` 只计可收尾的真实 Git worktree，档位 B 仍强制降级为 A 且请求体不出现非 Git 路径；`spawn git ENOENT`（Git 二进制缺失）绝不当作已删除 worktree；`git -C` 探测固定 `LC_ALL/LANG/LANGUAGE=C` 并收紧「非 Git 仓库」正则，损坏的 linked worktree 仍报探测失败；`closing_out` 复检仅在「已观测到收尾回复」时对全部 worktree 并发（上限 6）重探，尾部不被 24 截断；弹窗每个提交按钮各自独立 spinner，仅被点的那一个进入「处理中…」；「已完成」滚动近底先做 O(1) 守卫再过滤，搜索 / 仓库筛选 / 折叠 / 清空筛选时重置分页。

## 0.5.5 · 收尾回收判定不再只认 `chat.closed`，并加硬超时兜底

- **问题**：`cleaning` 阶段把「下游会话已回收」只认 `chat.closed === true`，而 Orca 对已完工且 0 未关 Item 的非 Home 会话并不一定立即置 `chat.closed = true`，于是卡片永久卡在「收尾中」。
- **修复**：某个 `pendingChatId` 满足「已关闭」（`chat.closed === true`，会话不再出现在打开列表沿用现有逻辑）**或**「已结清静默」（名下 0 个开放 Item、0 个活跃 Worker、无 `working` Agent，且 `lastActivityAt >= startedAt` 或距开始已过 15s grace 窗口）即从 `pendingChatIds` 移除，全部清空后照常转入 `reclaimed` 并触发编排 Bot 解绑。
- **未知不算零**：只有明确核验过该会话所属 Bot 的 items（其 `bot item list` 拉取未出错）才允许走「已结清」；拉取失败 / 未覆盖的 Bot 记入未知集合，其会话只能经「已关闭」回收，绝不把「未知」当成 0 个开放 Item。
- **硬超时终态**：保留 45s 的「前台标签页」提示；新增 180s 硬超时——超过后仍未结清则转 `blocked` 并点名是哪些下游会话仍有未关闭 Item / 运行中任务，停止无限「收尾中」，供人工介入或拖拽重置。

## 0.5.4 · Git 预检忽略已注册的嵌套 worktree

- **问题**：主工作树里存在嵌套 worktree（如 `<repo>/.worktrees/feature-a`）且仓库 `.gitignore` 未忽略 `.worktrees/` 时，`git status --porcelain=v1 -uall` 会报出一条 `?? .worktrees/feature-a/`。旧 `probeGit` 把所有 `??` 一律记入未跟踪列表并置 `isDirty = true`，于是主工作树永远被判脏，点「完成收尾」必然在收尾助手回复后落入 `blocked`。
- **修复**：仅当 `git status` 解析结果里存在 `??` 条目时，才追加一次只读 `git worktree list --porcelain` 探测（无未跟踪条目时零额外子进程；命令失败则优雅降级为不过滤，绝不吞掉真实错误）。收集**探测根目录内**已注册的嵌套 worktree 路径（`realpathSync` 兜底 `path.resolve` 归一，Windows 忽略大小写，macOS/Linux 归一 `/var` ↔ `/private/var`），把落在某个嵌套 worktree 自身或其内部的 `??` 条目忽略掉（既不计入变更列表也不置脏）。
- **绝不误放行**：只放行已注册 worktree（及其内部），普通未跟踪文件（如 `.worktrees/stray.txt`）与未在 `git worktree list` 注册的普通目录仍如实报脏；被探测目录本身是嵌套子 worktree 时也绝不把自己过滤掉，其未提交文件照常上报。
- **编码安全**：正确处理 Git porcelain 的 C-style 引号与八进制转义（`unquotePorcelainPath`），含空格 / 中文名字的嵌套 worktree（如 `.worktrees/feat 中文`）也能准确匹配。

## 0.5.3 · 红线告警「一键交给编排 Bot 处理」

- **抽屉不堆技术按钮，只留一个高辨识主按钮**：红线项（`remediationMode === 'escalate_only'`）与熔断项（`status === 'circuit_broken'`）的主动作统一为 **`交给 <编排 Bot 名> 处理`**（高对比 `tf-primary-btn`，26px 热区，`busy` 时禁用防重）；未配置编排 Bot 时按钮 `disabled` 并给 `title="请先在配置中选择编排 Bot"`。不提供「查看日志 / 手动 stop / 手动 abandon」这类底层按钮——那些交给编排 Bot 路由给专业 Bot 去做；熔断项仍以 `手动重试` 作为次按钮（原有能力不变）。非红线的 `open` 项仍保留「立即处置」，「跳转定位」与「忽略 24h」作为次按钮（热区 ≥ 24px，全部文案经 `escapeHtml`）。
- **每条红线配一句人话 `humanHint`**：探针在生成红线告警时同步写入 `WatchdogAlert.humanHint`（`unverifiable_worker` / `stalled_worker` / `orphan_worktree` / `ghost_in_progress` 与额度红线），卡片在 `detail` 下方以高对比（明暗双主题 ≥ 4.5:1）左竖线块展示，说清「为什么」与「交出去会发生什么，不会删代码」。
- **转交即标准编排新任务**：`taskflow.delegateWatchdogToOrchestrator` 用纯函数 `buildDelegationToOrchestrator(alert)` 生成 `{ subject, body }`，**绝不含 `[task-flow:watchdog]` / `[task-flow:escalate]` 标记**（因此不会被静默闭环），也不硬编码任何 Bot 名；经 `sendHandoff({ bot: <编排 Bot>, chat: 'new', … })` 新建编排会话，自动出现在看板「推进中」列，由编排 Bot 路由给专业 Bot 查明并安全善后。五类告警各有专属人话文案（存活未知 / 疑似僵死 / 残留 Worktree / 假忙 Item / 额度恢复未续跑），兜底项给「安全前提下直接处置闭环，有风险请列出选项让我拍板」。
- **转交后零噪隐藏 24 小时**：发送成功后 `stored.watchdog[alertId]` 写入 `delegatedUntil = now + 24h` 与 `delegatedChatId`，`WatchdogAlertStatus` 新增 `'delegated'`；`watchdogView()` 把 `delegated` 与 `auto_dispatched` 一并从可见告警列表与顶栏「巡检 N」计数中隐藏，`planWatchdogActions` 在该窗口内**既不自动重派也不再次升级**。告警在后续扫描中消失时 `pruneWatchdogState` 自动清历史；24 小时后异常仍在则自动重新浮现提醒。发送失败**绝不写 `delegatedUntil`**，返回真实错误原因。
- **顺滑反馈与快捷直达**：成功后该卡片立即从抽屉消失，顶部 notice 显示 `已交给 <编排 Bot> 处理：<标题>`，并在返回 `newChatId` 时紧跟一个「立即前往对话」按钮（≥24px，点击直接 `host.onJump({ chatId })` 跳去该新建对话并关闭抽屉）；即使抽屉已无剩余异常，notice 与跳转按钮仍保留可见。
- **预览**：`?open=watchdog` 的 mock 增加 `unverifiable_worker`（红线待人工，完整展示 `humanHint` +「交给编排 Bot 处理」主按钮）与 `orphan_worktree`、`circuit_broken`；mock RPC 实现 `taskflow.delegateWatchdogToOrchestrator`，点击后卡片消失、显示顶部 notice +「立即前往对话」，并同步往看板「推进中」列加一条对应卡片。
- **A1 分级自动委派（设置项 `watchdogAutoDelegate`，默认开启）**：手动按钮之外，后台也可对**持续 2 个巡检周期**仍未消失的存活未知 Worker（`unverifiable_worker`）与自动恢复失败已熔断的异常（`circuit_broken`）**自动新建编排 Bot 会话**做只读排查与安全结案；残留 Worktree 永不被自动委派。自动文案（`buildDelegationToOrchestrator(alert, { mode: 'auto' })`）明确 A1 动作边界：先只读核查归属 / 运行状态 / 是否留有未提交或未推送改动，**仅当确认彻底退出且无任何残留改动**时才允许 `worker-stop`（`stop_unknown` 则 `worker-abandon`）或修正明显失真的 Item 状态无损结案，其余情况一律只汇报现状与选项让 owner 拍板，**严禁删除任何代码 / 分支 / worktree**；两种模式都不携带 `[task-flow:watchdog]` / `[task-flow:escalate]` 标记。看板配置抽屉同步提供「自动委派异常给编排 Bot」开关。

## 0.5.2 · 首次安装即用：全局唯一看板 + 零配置打开 + 首次配置引导卡

- **全局唯一看板，`contributes.newFiles` 移除**：清单不再注册「新建 Task Flow 看板」模板（`plugins/task-flow/templates/board.taskflow` 一并删除），从源头杜绝 `+` 菜单新建出第二个 `.taskflow` 窗口。看板锚点始终是同一个插件数据文件 `<userData>/plugins-data/dale0525.task-flow/Task Flow/board.taskflow`（`board-file.ts` 兼容 Windows `ORCA_USER_DATA_PATH` / `APPDATA` 与 macOS `Library/Application Support/orca`）。
- **启动即准备锚点，首次安装自动打开一次**：worker 启动初始化即容错调用 `ensureBoardFile(pluginDataDir(env))`，文件安装后立即可用；`StoredState` 新增 `onboardingOpened`，仅在**真正打开成功**（原生打开成功，或 `workspace.list` 确认全局 `Task Flow` 工作区已存在并已打开）后才置 `true` 并持久化，此后每次重启 Orca 都不再自动抢焦点。
- **双通道打开，快路径零子进程、失败必弹通知**：`openBoard()` 先 `workspace.list` 找 `kind === 'folder'` 且路径就是看板目录的工作区（跨平台规范化：去尾斜杠、统一分隔符、Windows 忽略大小写），命中后 `workspace.open` + `editor.open`（纯宿主调用，不起子进程）；未注册或原生打开失败再走自动探测的 `orca plugin open <key> --editor <绝对路径>` 兜底注册并打开；两条都失败时写 `orca.log` 并 `notifications.show` 明确告知真实原因与排查方法（例如填写 `orcaCli` 路径），彻底消灭「点状态栏毫无反应」的死按钮。
- **跨平台 `orca` 自动探测（零配置）**：新增纯函数 `resolveOrcaBinary()`，按「显式 `orcaCli` → `ORCA_CLI_COMMAND` → 平台已知安装位置 → PATH 上的 `orca`」解析；macOS 探 `/Applications/Orca.app/…`、`~/Applications/…`、Homebrew 与 `/usr/local/bin`；Windows 优先原生 `.exe` 再 `.cmd`，**只用白名单变量** `LOCALAPPDATA` / `USERPROFILE` / `SYSTEMDRIVE`（以及 `ORCA_CLI_COMMAND` / `ORCA_USER_DATA_PATH` / `APPDATA`），不依赖会被 Worker 剥离的 `PROGRAMFILES` / `HOMEDRIVE`；Linux 探 `/usr/local/bin`、`~/.local/bin`、`/usr/bin`。Windows 的 `.cmd` / `.bat`（Node 新版 `execFile` 直跑会抛 `EINVAL`）**先找同目录同名 `.exe` 直跑**；确实必须走批处理时用 `cmd.exe /d /s /c "…"` + `windowsVerbatimArguments`，并对路径与每个参数做严格 cmd.exe + 批处理 `%*` 转义（含空格、反斜杠、双引号与 `()!^"<>&|` 等元字符），含 `\0`/`\r`/`\n` 或 `%VAR%` 的令牌直接拒绝执行（CVE-2024-27980 / BatBadBut），其余一律无 shell 的 `execFile` 参数数组。
- **结构化的 CLI 诊断，绝不静音失败**：`Snapshot.cliError` 在 `bot list` 失败时携带中文诊断（含**尝试过的二进制路径**与解决指引），成功即清空；看板据此把「本机没有 Bot」与「`orca` 跑不起来」区分开，而不是都显示成「未配置」。
- **首次配置引导卡（严格不预选）**：未配置编排 Bot 时，右侧 4 列区域居中呈现一张对齐 Orca 碳灰 1px 设计语言的「欢迎使用 Task Flow · 首次配置」卡，左侧「待办」列保持可用，本地待办完全不丢；编排 Bot（必选）与收尾 Bot（可选）两个下拉默认空白（`（请选择编排 Bot）` / `（暂不指定，由一级执行 Bot 处理）`），**绝不自动预选**，选项来自本机实时 `snapshot.bots`；「保存并进入看板」在未选编排 Bot 前禁用，右上角提供「刷新 Bot 列表」。
- **空列表 / CLI 异常双态区分**：`cliError` 非空时卡内展示高对比红色诊断条（真实失败原因）+ 可直接填写并测试的 `orcaCli` 路径输入框 +「重试检测」；`cliError` 为空且 `bots` 为空时提示「当前本机还没有创建任何 Bot，请先在 Orca 创建 Bot 后点击刷新」。
- **配置不丢值（修现象 2）**：设置抽屉的 Bot 下拉在「已保存但当前列表认不出」（CLI 失败或手填名称）时保留并选中 `<option …>（已保存，暂未识别）</option>`，绝不悄悄重置为「（未配置）」；抽屉新增「orca 命令路径（高级，留空自动探测）」输入框，跨平台排障无需切去 Orca 设置页；若已填 `orchestratorBot` 却因 `cliError` 拉不到 Bot，看板顶部文案直接指出**CLI 调用失败（已保留你的配置「XXX」）**，不再误导「未配置，请重新选择」。
- **预览**：`?scenario=no-orchestrator` 展示新的首次配置引导卡（左待办 + 右居中卡，2B 空白未预选）；新增 `?scenario=cli-error` 展示诊断态（红色诊断条 + `orcaCli` 路径输入 + 重试 + 保留已填值回显）。

## 0.5.1 · 专注全宽 5 列看板（减法 + 视觉收敛）

- **右侧面板彻底移除**：`contributes.panels`、`taskFlow.showPanel`、`src/panel/` 三件套（`index.html` / `panel.ts` / `styles.css`）与视图 A 设计稿 `docs/design/ac06f1a6…` 全部删除；`openBoard()` 失败时不再降级切右栏，而是提示「可在 + 菜单里新建一个「Task Flow 看板」文件」。`hooks`（`agent.prompt.before`）与 `statusBarItems`（`task-flow-status`）保持不变，`trusted-worker` 自动激活与 `keepWarm` 保活不受影响；`orca.panels.handle` / `orca.panels.post` 与 `taskflow.openNode` / `taskflow.focusNode` 保留——自定义编辑器 `.taskflow` 看板仍通过这两条通道与 worker 通信。后台那个 2 秒轮询（`probeActive`）只服务于右栏跟随中间栏焦点，看板每次自己的轮询已经重算焦点，所以整段删除，后台 CLI 调用随之减少。
- **主卡头部去掉编排 Bot 头像**：全宽看板里每张主卡本身就是编排 Bot（编排 Bot）的会话，头像属重复噪音；释放出的水平空间全部让给主卡标题，视觉更利落。参与的下游 Bot 头像组与分支行内头像保持不变。
- **下游分支不再重复「等你拍板」**：主卡泳道与头部徽章已经表达「待你确认」，回传待确认的分支只保留一枚 7px 绿色状态圆点（`title` 兜底），只有「推进中」/「异常阻塞」分支保留极简文字标签与 Worker 计数；「已交付：… ▸」折叠行不变。
- **多 Bot 头像零溢出**：副行容器与左侧文本区严格 `min-width: 0`，项目轻徽标改为可缩 `inline-block`（`overflow: hidden + text-overflow: ellipsis`，`title` 带全量项目/分支）；参与者头像组**最多平铺 3 个**（优先「当前焦点」→ 待确认/阻塞 → 推进中 → 其余），其余收进 `+N` 紧凑胶囊（`title` 列出全部参与 Bot 名称），3 头像 + `+N` ≤ ~82px 且 `flex-shrink: 0`，卡片与内部容器统一 `min-width: 0; max-width: 100%; box-sizing: border-box`。1280px / 1440px 下一个任务绑定 5–6 个下游 Bot 加长项目名也零横向溢出（预览 mock 常驻一张 5 Bot + 长项目名的 1:N 卡用于实测）。
- **亮色「推进中 / 进行中」对比度达标**：亮色 `--tf-working` 从 `#b45309`（12% 浅橙底上仅 4.25:1）提深到 `#92400e`（Amber-800），同一底色上实测 5.9:1，越过 WCAG AA 4.5:1；暗色 `--tf-working: #fbbf24` 不动，保持原有高对比。
- **底部状态栏只统计编排 Bot 的任务**：`statusBar.needsConfirm / blocked` 严格只数**已配置编排 Bot 名下**的有效编排会话卡片（`orchestrator !== null && !card.todo && card.orchestratorBotId === orchestrator.id`）；未配置编排 Bot 时一律为 0，其他 Bot 的「待你确认」会话与下游噪声明细绝不进底部状态栏。
- **标题与描述完整显示**：编排主卡的任务标题（`.tf-orch-card__title`）与动态区（`.tf-orch-activity`）、本地待办卡的标题与描述（`.tf-todo-card__title` / `.tf-todo-card__desc`）**取消 2 行截断**（连同 `.tf-clamp-2` 与所有 `-webkit-line-clamp` / `max-height` 隐藏截断一起删除），改为 `white-space: normal; word-break: break-word; overflow-wrap: anywhere` 的自然折行；卡片高度自适应，圆角、内边距、按钮间距与底部 Toast 安全区（`padding-bottom: 64px`）不变。
- **点击卡片跳转极速化**：主卡点击**不再**先 `selectChat`（它会触发一次 60+ 子进程的全量 `refresh()`，实测卡顿 2–4 秒）、也不在打开后 `await load()`；改为本地立即高亮该卡（`is-selected` 同步切换）并直接 fire `taskflow.openNode`。对 Bot 聊天会话（`target.kind === 'chat'`）**不再调用必败的 `terminal.focus`**（Orca 实测拒绝：`is a chat session, not a terminal`，日志报错往返纯属浪费），一步走 `bot chats open <bareChatId> --bot <bot> --focus`；只有 `kind === 'worker'` 仍优先 `terminal.focus`。`taskflow.focusNode` / `taskflow.selectChat` 也不再同步 `await refresh()`，立即返回响应，重建在后台自己落地。
- **后台刷新减负**：常规 15s 看板轮询**复用内存 `gitProbeCache`**（按 worktree path），不再对 24 个 worktree 每轮起 72 个 git 子进程——只有 **Watchdog 扫描周期（默认 5 分钟）**、**手动刷新（`refresh: true`，含顶栏刷新按钮与 `taskFlow.refresh` 命令）** 与**「已完成」预检 / 清理推进（`inspectCleanup` / `advanceCleanups`）** 才实时 `gitProbe` 并回写缓存；新出现的 worktree 会在下一轮补探一次。Bot 头像（`readProfileStateAvatars` + `readBotAvatar`）加了 **5 分钟 TTL**：启动、强制刷新（手动刷新 / Watchdog 周期）或出现新 Bot ID 时才重新读 `profile-state.db` 与 bot 家目录，15s 轮询直接复用上一次的解析结果。
- **缓存不穿透的边界逐条堵上（审查轮）**：`refresh(fresh)` 在已有非新鲜刷新在途时，**不再把那份陈旧快照返回给手动刷新 / Watchdog**——它给排队的那一轮打上 fresh 标记，并 `await` 真正带 `gitProbe` + 头像重扫的那一轮；保存配置或 `orca.settings.onDidChange` 生效时清空 `botFaceCache`（`orcaCli` 变了同时清空 `gitProbeCache`）并以 `refresh(true)` 重建；`advanceCleanups` 返回 changed 时用 `freshestProbes` 把这一轮最新 probe 合进重建的快照（不延到下一轮）；每轮 `collectInput` 拿到 `lastWorktreePaths` 后裁掉已不存在路径的旧 probe（同路径重建的 worktree 不会误命中过期缓存）；`taskflow.openNode` 跳转成功后在内存里同步 `selectedChatId`，避免下一轮快照把刚点选的高亮弹回旧会话。

## 0.5.0 · 1:N 编排体验

- **5 泳道收口为 2A 顺序**：`待办`（灰点）| `推进中`（琥珀呼吸点）| `待你确认`（绿点）| `异常阻塞`（红点）| `已完成`（绿勾）。普通 `waiting` 不再进「异常阻塞」，只有真实故障（绑定异常 / Worker 失败 / 清理受阻 / `hasBlockingFault`）才抬升；其余等待折叠进「推进中」。计数仍按可见卡片实时计算。
- **主卡 1:N 展示**：头部标题（2 行截断 + `title`）+ 中文状态徽章；副行为项目微标（带 `title`）+ 阶段时长（`运行 14m` / `已等你 2h` / `阻塞 28m`，阻塞态 100% 不透明 `#fca5a5` / 亮色 `--tf-danger`）+ 参与者头像组（**正间距 4–5px**，≤1280px 收到 `4px`，绝不因负边距裁掉 6px 状态点；0.5.1 起最多平铺 3 个 + `+N` 溢出胶囊）；中部 `activityText` 软底（推进中软琥珀底 / 待你确认绿软框 / 异常阻塞红软框）；活动下游为紧凑行（头像 + Bot 名 + 状态 + 单行活动 + `N 个 Worker 运行中`），点击原地展开详情并「查看现场」；**4A** 已交付参与者折叠成一行「已交付：调研专家、UI 设计师 ▸」，展开态跨 15s 轮询保持。
- **3A 整卡点击与完成收尾**：单击主卡（内嵌按钮除外）即聚焦/打开该编排会话，并在卡上保留本地选中态高亮；非「待办」/「已完成」卡片右下角有轻量「✓ 完成收尾」（≥ 26px，`stopPropagation()`，走与拖拽同一套 `moveToDone` 脏态预检）。
- **5B 留在看板的 Toast**：从待办「开始」或拖入「推进中」建会话后**不跳走**，底部居中悬浮 `已创建编排会话「<标题>」` + 高对比「立即前往对话」（用返回的 `newChatId` 跳转）+ ≥24×24px 关闭；每个泳道滚动区留 `padding-bottom: 64px`，Toast 不会盖住卡片。
- **视图 D · 指定首轮处理 Bot**：创建/编辑待办弹窗新增「指定首轮处理 Bot（可选）」`<select>`，默认「由编排 Bot 自动判断」，选项来自 `snapshot.bots` 的真实中文 Bot 名（排除编排 Bot、不出现模型名），`targetBot` 随创建/编辑透传；提示改为「创建后加入「待办」列，点击「开始」即可在后台创建编排会话并留在当前看板。」
- **视图 C · 收尾影响面**：受影响会话逐条列出整棵 1:N 树下所有未关闭的下游会话（`planned` 文案改为「将解除后台保活」/「将关闭」），并说明收尾后会自动解除该编排会话的全部下游绑定。
- **快照瘦身与解绑**：resident 快照剥离深层 `tree.nodes` 历史与全部 `changedFiles`（收尾预检时重探），`cards[].workers` 只留活跃/未结；`Buffer.byteLength > 200KiB` 时硬裁剪并记 `orca.log`（宿主上限 256KiB）。清理到 `reclaimed` 或不再有 `pendingChatIds` 时发一次解绑，由 `cleanup.unboundSent` 去重；`closing_out` 仍有待办时不解绑。


## 0.4.2 巡检零噪：自动处理完的项目不再展示

- **只展示需要人看的项**：已被 Watchdog 自动处置成功、或正在静默自治冷却中（`status === 'auto_dispatched'`、未熔断）的项目，不再出现在巡检抽屉的列表里，也不计入顶栏「巡检 N」胶囊的 `counts.total / critical / warning`。当没有其他需要人看的告警时，顶栏胶囊自动隐藏——巡检真正零噪。抽屉与胶囊只保留 `open`（待处理 / 无法自动分派 / 发信失败待重试）、`circuit_broken`（两次处置 + 冷却期满仍异常，升级 owner 确认）、`escalated`（红线待人工核实）与手动「忽略 24h」的项。（0.5.3 起 `delegated`（已手动交给编排 Bot）同样隐藏。）
- **状态机照常推进，绝不漏报**：隐藏发生在视图层，`stored.watchdog[alertId]` 仍完整持久化 `attempts` / `lastDispatchedAt` / `escalatedAt`。15 分钟冷却期满后异常仍在，就静默执行第 2 次处置（继续隐藏）；第 2 次冷却期满仍未恢复、升级邮件成功送达进入 `circuit_broken` 后，该项**立刻重新浮现在巡检胶囊与抽屉里**提醒 owner 确认。同步 `worker-release` 成功的项也即时从内存可见告警中排除，不残留到下次刷新。
- **抽屉交互同步**：点「立即处置」成功后该卡片立即从列表消失，顶部 notice 给出「已自动处置并隐藏：…」；全部处理完时显示简洁零异常空态「当前没有需要处理的巡检异常」；「立即重扫」的提示与过滤后的可见数量保持一致（如「已自动处置 N 项，当前无待人工处理项」/「发现 K 项待处理」）。

## 三色状态圆点语义

对齐 Orca 原生三色圆点，明暗双主题各取一次对比度达标值（0.5.0 的视图 A 面板已在 0.5.1 删除，这张表仍决定看板的泳道圆点与状态徽章）：

| 语义 | 暗色 | 亮色 | 触发状态 |
| :--- | :--- | :--- | :--- |
| 进行中 | `#fbbf24`（呼吸微动） | `#92400e`（5.9:1） | `working` / `in_progress` |
| 阻塞 | `#fb923c`（失败 `#f87171`） | `#c2410c`（失败 `#b91c1c`） | `blocked` / `waiting` / `failed` |
| 待确认 | `#4ade80` | `#166534` | `needs_you` / `needs_confirm` |
| 保活待命 | `#60a5fa` | `#1d4ed8` | `planned` |
| 空闲 | `#94a3b8` | 宿主次要前景色 | `idle` / `closed` |

## 点击跳转的回退路径（含 `workspace:write`）

点任意看板主卡 / 下游分支的「查看现场」走同一条级联，按目标类型分叉（实测对齐 Orca 1.4.305，行位日志已证实对 Bot 聊天调用 `terminal.focus` 必败）：

1. **`worker` 目标**先 `terminal.focus` 直接聚焦它的确切终端句柄（最快，不起子进程）；句柄不是会话时降级为 `terminal switch <handle>`；
2. **`chat` 目标跳过 `terminal.focus`** —— Bot 聊天不是终端，Orca 会回 `is a chat session, not a terminal`，那一次 IPC 往返纯属浪费；直接一步 `bot chats open <bareChatId> --bot <bot> --focus`（缺 `--bot` 时裸 chatId 在多个 Bot 间有歧义，旧版本因此必然失败）；
3. 最后一档是 `workspace.open` —— 需要 `workspace:write` 能力，失败会写进 `orca plugin logs`（不静默吞掉）。

跳转本身**不等任何快照重建**：看板点击立刻本地高亮该卡并直接发 `taskflow.openNode`，`openNode` 跳转成功后只在内存里更新 `selectedChatId`（不再 `await refresh()`），下一轮快照就不会把刚点选的卡片弹回旧会话；`terminal.focus` 失败一律写日志。


## 0.3.0 体验升级

- **视图 B · 全宽 5 列看板**：「待分配」列即本地待办列表——常驻吸顶「+ 创建待办」主按钮、卡片标题 2 行截断、编辑/删除图标（热区 ≥24px）、可选描述、创建时间与高对比「开始」按钮；支持把待办拖到「进行中」列（拖动时才在列顶显现「释放以创建编排会话并开始」落点槽）即建编排会话。其余 4 列每张顶层卡片**严格只对应 1 个编排 Bot 会话**；未配置编排 Bot 时改为一条简洁引导横幅而非平铺杂乱 Bot 会话。编排卡头部为 2 行标题 + 编排状态徽章（0.3.0 时尚带编排 Bot 头像，0.5.1 已移除）；「等待/阻塞」「待确认」列只反映编排 Bot 自身状态并附 2 行摘要条；卡内紧凑内嵌下游 Bot/Worker 会话（默认折叠单行、点击原地展开显示 `agent · 模型`、开始时间、项目/分支与「打开对话」按钮，展开状态不因 15s 轮询重置）。「已完成」列保留异步清理进度条、拖入先 `inspectCleanup`（脏态弹视图 C）与折叠 24h 开关。
- **视图 D · 创建 / 编辑待办弹窗**：480px 居中模态，创建（「创建待办事项」/「创建待办」）与编辑（「编辑待办事项」/「保存修改」）复用同一套模态壳；「要做什么」必填（为空禁用主按钮 + 失焦单行校验），「补充说明与验收目标」可选多行；`Esc` 关闭、Focus Trap、背景锁定、仅点遮罩层本身关闭、`Cmd/Ctrl + Enter` 快捷提交，提交中 loading + 禁用防重，失败保留弹窗并在动作栏上方展示红字错误条。
- **共享头像工具** `src/ui/avatar.ts`：统一渲染 `AvatarInfo`（上传图 `<img>` 带安全属性 / emoji / 精致 SVG 徽章 / 稳定色调首字母圆形 / Worker 专属终端图标），大号 28px（卡片）与紧凑 18px（看板内嵌行）双尺寸；`src/ui/icons.ts` 补齐 `edit`/`trash`/`terminal`/`play`/`plus`/`chevron-right`/`chevron-down`/`external-link` 等离线内联 SVG。

## 贡献点

| 类型 | 内容 |
| :--- | :--- |
| `customEditors` | `board`：`.taskflow` 全宽 5 列泳道看板（唯一界面，无右侧面板） |
| `commands` | `taskFlow.openBoard` / `taskFlow.refresh` |
| `statusBarItems` | `task-flow-status`：待确认 / 阻塞摘要；有红线巡检项时追加「巡检 N」，点击打开看板 |
| `mcpServers` | `task-flow`：`http://127.0.0.1:41743/mcp`（本地 loopback MCP：dispatch / request_decision / answer_decision / close_downstream） |
| `hooks` | `agent.prompt.before`：给编排链路的下游派发注入确定性状态流转协议（引用 MCP 工具与硬规则） |
| `events` | `workspace.changed` / `workspace.created` / `workspace.removed` / `agent.status.changed` |

## 设置

| key | 说明 |
| :--- | :--- |
| `orchestratorBot` | 编排 Bot 名称或 id（来自 `orca bot list`）；留空时不锁定任何编排会话 |
| `closeoutBot` | 收尾 Bot；未配置时收尾请求降级发给该任务的一级执行 Bot 会话 |
| `bindingFilePath` | 可选，只读绑定表（Markdown 表格）。为空时尝试 `<编排 Bot 家目录>/memory/session-bindings.md`，不存在则只用 Orca 原生数据 |
| `refreshSeconds` | 看板打开时的轮询间隔，默认 15；看板关闭后降频到 60 秒 |
| `autoCollapseArchivedHours` | 已回收卡片的折叠窗口，默认 24 |
| `enablePromptProtocolHook` | 是否注入下游状态流转协议，默认开启 |
| `showHomeChat` | 是否把编排 Bot 的主聊天（Home）也显示为一条泳道会话，默认关闭。关闭时主聊天不进卡片；关闭/开启都只影响主聊天本身 |
| `showBoardProjectInSidebar` | 是否在 Orca 左侧栏显示 `Task Flow` 项目，默认关闭。关闭时首次注册/启动后自动隐藏该项目（全宽看板照常可用，从状态栏或命令打开）；开启时在左侧栏显示。看板设置抽屉与 Orca 原生设置同键同步，切换即时生效 |
| `closeOrchestratorOnReclaim` | 收尾完成并解绑后是否自动关闭非 Home 的编排根会话，默认开启；被拒绝只记温和提示，不阻塞卡片完成 |
| `enableMobileWeb` | 是否启用手机网页版看板（局域网/Tailscale 免密直连），默认关闭。开启后绑定 `0.0.0.0` 并即时生效，无需重启 Orca；桌面设置抽屉列出可用地址、复制与纯地址二维码 |
| `mobileWebPort` | 手机网页版看板固定端口，默认 `41744`，范围 1024–65535；被占时自动顺延至 `41744–41753`。本地 MCP `127.0.0.1:41743` 不受影响 |
| `orcaCli` | `orca` 命令路径；**留空自动跨平台探测**（macOS 应用包 / Windows 安装目录 / Linux 常见路径），再退回 PATH |
| `watchdogEnabled` | 是否启用后台定期健康巡检，默认开启 |
| `watchdogIntervalMinutes` | 后台巡检与自治判定的间隔，默认 5，范围 1–60 |
| `watchdogAutoDispatch` | 发现安全可逆异常时是否静默自动处置，默认开启 |
| `watchdogAutoDelegate` | 是否把**持续 2 个巡检周期**仍未消失的 `unverifiable_worker` 与自动恢复失败的 `circuit_broken` 自动新建编排 Bot 会话只读排查并安全结案，默认开启。单轮最多 1 条、同指纹仅自动派 1 次；`orphan_worktree` 始终不自动委派 |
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
- **0.16.0 巡检可靠性**：额度续跑的「已有后续运行」判定纳入 `followedBy` 正向续跑链（前驱记录的 `followedBy` 指向后继，反向不误抑制告警）；`orphan_chat_or_item` 自动关会话在探针不完整（`worktreePs` / `workerList` 失败、`worktreePs` 被 `truncated`、`supplementFailed`）或任一 `lastTurn=open` 时一律 fail-safe 禁止自动关闭。
- 巡检串行锁防并发重入；扫描复用看板刷新已采集的数据，不额外增加 CLI 调用频率。
- **A1 分级自动委派 + 3 道防风暴护栏**：仅 `unverifiable_worker` 与已熔断的 `circuit_broken` 可被自动委派（`orphan_worktree` 永不可，始终只留抽屉手动按钮）。护栏 1：`stored.watchdog[alertId].seenCycles` **只在真实巡检周期 `runWatchdogCycle()` 中递增**（15 秒一次的常规 `refresh()` 与 UI 重算绝不递增），需 `seenCycles >= 2` 才允许；护栏 2：发送成功即写 `autoDelegated` / `autoDelegatedAt` / `delegatedUntil`（24h 零噪隐藏）/ `delegatedChatId`，指纹未消失前**绝不二次自动委派**（24h 后重新浮现也只留手动），且 `planWatchdogActions` 单轮**最多输出 1 条 `auto_delegate`**；走 `auto_delegate` 时**不再发旧的 `escalationHandoff`**，编排 Bot 绝不会收到双份。护栏 3：`sendHandoff` 失败**绝不写** `autoDelegated` / `delegatedUntil`，只记日志并在下轮重试。`watchdogAutoDelegate === false`、未配置编排 Bot、或告警已 `ignored` / `delegated` / `autoDelegated` 时均不自动委派。
- 看板顶栏在 0 异常时**完全不显示**巡检胶囊；有异常时才出现紧凑「巡检 N」（红线用 danger、仅 warning 用 warning 色调，热区 ≥ 24px），点击打开健康巡检抽屉，支持「立即重扫 / 立即处置 / 跳转定位 / 忽略 24h」。

## 只读优先，写动作最小

- 所有 `orca` 调用都是 `execFile` 参数数组，从不拼接 shell 字符串；多行正文写入临时文件后走 `--body-file`，用完即删。
- 只读采集：`bot list` / `bot chats` / `bot item list` / `bot work list` / `worktree ps` / `orchestration inbox` / `orchestration worker-list` / `orchestration worker-show` / `agent list`，外加本地 `git status` / `rev-parse` / `rev-list`。
- 写动作只有五个：`orchestration worker-stop`、`orchestration worker-release`、`orchestration send`（清理、收尾、巡检处置与决策 handoff）、`bot chats open`、`bot chats close`（收尾回收 / 自动关孤儿下游 / 自动关闭编排根会话，均带明确前置核验）。
- 清理从不删除 worktree、从不丢弃本地代码：只停 Worker、释放已结束 Worker、逐级关闭下游会话。巡检同样不删除任何 worktree 或分支。

## 看板文件为什么不在工作区里

`orca.host.call('editor.open', { workspaceId, path })` 实测有两条硬约束：

1. 需要 `workspace:write` 能力；
2. `path` 必须是**相对路径且位于该 workspace 内**（错误原文：`path: path must be relative and inside the workspace`）。

因此 `editor.open` 只能打开**工作区内**的相对文件。`openBoard`（0.5.2 起的双通道）的做法是：

1. 把锚点文档写到插件自己的数据目录 `<userData>/plugins-data/<pluginKey>/Task Flow/board.taskflow`；
2. **快路径（零子进程）**：`workspace.list` 找到路径就是这个目录的 `folder` 工作区（跨平台规范化匹配）后，`workspace.open` 再 `editor.open { workspaceId, path: 'board.taskflow' }` 直接打开/聚焦该标签页；
3. **CLI 兜底 / 首次注册**：工作区尚未注册或原生 `editor.open` 不可用时，调用自动探测到的 `orca plugin open <pluginKey> --editor <绝对路径>` 完成工作区注册并打开；
4. **失败必弹通知**：两条都失败时写 `orca.log` 并 `notifications.show` 告知真实原因（含尝试过的 `orca` 路径）与排查方法，不再有「点了没反应」的死按钮。

实测副作用：Orca 会把这个插件数据目录注册成一个工作区条目（一次性，位于 Orca 自己的数据目录，不是用户的 Git 仓库），除此之外不会在任何用户仓库里生成未跟踪文件。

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

- Stitch 定稿 HTML 在仓库根 `docs/design/`（视图 B 纯净 5 泳道看板 / 视图 D 创建待办弹窗 / 视图 F Agent CLI 管理器，各含暗色与亮色两版），`orca-plugins/.stitch.json` 记录 Stitch `projectId`。视图 A（右侧 1:N DAG 面板）已在 0.5.1 随面板删除，视图 C 多档位收尾保护弹窗已在 v0.11.0 移除。
- 看板是**无构建的原生 CSS**（无 `node_modules/`、安装期不构建）：颜色只来自 Orca 注入的 `--orca-*` 变量，语义状态色在 `src/ui/base.css` 里按明暗双主题各定义一次；几何、字号、圆角与间距逐像素对齐定稿稿。
- 真实浏览器预览（数据来自 `sources/task-flow/preview/mock.js`，只在本地跑，不进入插件运行时与安装包）：

```sh
node sources/task-flow/preview/server.mjs   # http://127.0.0.1:7788/
```

预览参数：`?theme=light`（缺省暗色）、`?scenario=default|empty|loading|error|no-orchestrator|cli-error|cleanup-closing-out|cleanup-partial|cleanup-blocked|cleanup-residual|cleanup-dirty|cleanup-safety|archived-clean|old-cli|wave1a|cli-*`（移动端另有 `disconnected|decision-sent|decision-timeout|decision-stale|decision-multi|decision-stored-only|decision-batch-conflict|decision-source-stale|decision-invalid-conflict|decision-neighbor-change|decision-hyphen-status|decision-r1-stale-conflict|v090-needs-you|v090-needs-you-closed|needs-you-context|chat-closed` 等）、`?open=finish|todo|toast|drawer|watchdog|cli|needs-you|workers|needs-you-context|worker-transcript`（移动端 `?open=todo|watchdog|decision|detail|bot-chat|worker|cleanup`）。`?scenario=no-orchestrator` 展示首次配置引导卡（左侧待办 + 右侧居中卡，2B 空白未预选下拉含真实中文 Bot 列表），`?scenario=cli-error` 展示 CLI 探测失败诊断态（红色诊断条 + `orcaCli` 路径输入 + 重试按钮 + 保留已填值回显）。收尾三态场景：`cleanup-closing-out`（正在清理文件与分支…）、`cleanup-partial`（正在关闭对话（已关 1/3）…）、`archived-clean`（归档干净：已收尾）；`cleanup-blocked` 展示阻塞态中文原因与重试，`cleanup-safety` 配合 `?open=finish` 展示安全阻断仅中文 Toast（无多档位弹窗），`cleanup-dirty` / `cleanup-residual` 展示脏态与残留委派。`?open=todo` 直接打开创建待办弹窗（视图 D），`?open=toast` 点击待办「开始」以稳定复现 5B 悬浮 Toast（亮暗两色均可审），`?open=finish` 点击「完成收尾」触发收尾/安全阻断提示，`?open=watchdog` 直接打开健康巡检抽屉（无遗留分组；mock 提供需要人看的合成数据，点「立即处置」后该项即时隐藏、计数减少）。

## 已知边界

- 没有上游分支的 worktree 会被判为「无法确认是否已推送」，因此预检不干净；这是保守判断，避免把未推送的提交当成已交付。
- 会话回收优先调用 `orca bot chats close`；旧版 Orca 无该子命令时缓存降级为既有 Condition A/B 流程并提示；若下游会话仍停留在前台标签页，会提示「标签页正被查看，切离后自动完成」并提供「一键重试关闭」。
- 收尾 Bot 的「已回报」判定基于该会话是否已回复或已关闭；轮询窗口内未回报则停止自动清理并置为 `blocked`。

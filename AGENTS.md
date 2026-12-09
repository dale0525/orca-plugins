# Orca Plugins 仓库规范

## 核心原则

- **最小充分**：只解决已确认的问题；新增文件、函数、配置必须能指名它挡住的真实故障或用户明确要求。
- **未请求即不做**：需求之外的重构、抽象、文档、测试、清理一律不做；范围外发现只报告。
- **动态验证优先**：优先运行真实命令与真实安装态测试，静态检查只作补充。
- **无变更禁止复测**：相关代码或配置未变化时不重复跑同一测试；实现中跑针对性测试，收尾跑一次全量。

## 公开仓库门禁

- 本仓库是公开仓库。禁止写入个人绝对路径、本机用户名、私人作品名或私人正文、token / API key / 凭据。
- `plugins/<name>/` 必须自包含：只使用插件目录内的相对引用；安装时 Orca 只拷贝该目录。
- `plugins/novel-workbench/runtime/server/dist/` 必须随插件提交，安装时不执行构建。
- 发布条目只能由 `orca plugin release-entry` 生成；禁止手写 `commit` 或 `contentHash`。
- 修改插件目录后必须重新运行 `node scripts/sync-catalog.mjs --write` 并单独提交 `orca-catalog.json`。

## 沟通

- 使用 `zh_CN` 与用户交互。
- 区分已验证事实、推论与不确定。
- 发现薄弱假设须直说反对意见与依据。

## 技能索引

项目技能在 `.agents/skills/`。命中触发场景就加载。

| 技能 | 何时加载 |
| :--- | :--- |
| `workbench-runtime` | 改客户端共享片段、插件 runtime/server、MCP 端点、正文可编辑面、会话级 state 或缓存 |
| `workbench-ui` | 改工作台界面样式，动 `tailwind.config.cjs`、`styles.js` 或 `tailwind.css` |
| `stitch-mockups` | 生成、修改、删除工作台屏幕，或核对设计稿内容是否越界 |

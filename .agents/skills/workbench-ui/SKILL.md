---
name: workbench-ui
description: 工作台视图的样式实现规范：按 Stitch 设计稿抄 class、Tailwind 构建、配色 token、字体。改工作台界面样式、动 `tailwind.config.cjs`／`styles.js`／`tailwind.css`、或按设计稿实现新视图时加载。
---

# 工作台界面实现

工作台的样式**以已确认的 Stitch HTML 设计稿为源**：页面上能从设计稿找到的元素，直接抄设计稿的 class，不要从宿主 token 反推一遍。设计稿本身是 Tailwind 写的。

设计稿与截图可能包含私人作品内容，**不入公开仓库**；只在本地或私有目录核对，不要把含私人正文、私人作品名或本机路径的 HTML/PNG 提交到 `orca-plugins`。

**唯一例外是颜色**：设计稿早期把颜色写成任意 hex（`bg-[#111827]`），抄进视图就是一个绕过色板的表面。视图里一律写角色类（`bg-panel`），与设计稿的 hex 一一对应——换色板时它跟着走，主题也填得进来。几何、间距、字号、flex 布局照抄，不必翻译。

要**出或改设计稿**时，加载 `stitch-mockups` 技能。

## 构建

- 配置在 `sources/novel-workbench/tailwind.config.cjs`，入口 `sources/novel-workbench/tailwind.css`（只引 `@tailwind utilities`）。
- `sources/novel-workbench/scripts/build-standalone.mjs` 调 Tailwind CLI 生成 CSS，**注入 `styles.js` 的 `WORKBENCH_TAILWIND_CSS` 槽位**（源码里是占位符 `'/*__NW_TAILWIND_CSS__*/'`），与 `WORKBENCH_CSS` 同处一个 `<style>`。**不得**改成第二个样式表。
- `content` 扫 `sources/novel-workbench/client/**/*.js`；不扫未入库的设计稿。
- `important: '.dn-root'` 把所有工具类限定在工作台根下，宿主样式不可侵犯；`preflight: false` 禁止 Tailwind 重置宿主 DOM。
- 依赖在根 `devDependencies`：`tailwindcss@3.4.17`、`react@18.3.1`、`react-dom@18.3.1`。`pnpm install` 是构建前提；配置存在而 CLI 缺失时构建直接报错，不静默产出无样式的包。
- **`styles.js` 里不许出现反引号，注释里也不行。** 它的全文被内联进一个模板字符串，一个反引号就把字符串提前闭合，整个客户端 bundle 报废。**构建不会报错**，只有真打开页面才看到 `import failed`。判据：改了 `styles.js` 后必须刷新页面确认工作台渲染出来。
- 构建产物在 `plugins/novel-workbench/runtime/server/dist/`，必须随插件提交。

## 配色

**工作台拥有角色，主题填充取值。** 工作台为每个角色声明一个 `--dn-*` 变量，值形如 `var(--novel-workbench-theme-<角色>, <工作台默认值>)`；宿主主题通过覆盖同一组 `--novel-workbench-theme-*` 来填这些角色。默认值让插件脱离主题也能独立渲染。

**写法**：每个色板块里，角色直接声明为 `--dn-X: var(--novel-workbench-theme-X, <本色板默认值>)`。默认值必须是纯颜色（hex / `rgba()` / `color-mix()`），不能塞进需要再解析的关键词。**两套色板都要填全**：漏一个角色会被主题值链一路丢空。

**派生角色只写一次**：`--dn-accent-subtle`、`--dn-border`、`--dn-bg-subtle` 这类由其它角色算出来的值，只在浅色块声明一次，值里读 `var(--dn-*)` 而不是字面量。

- **两套色板**：`.dn-root` 是浅色，`body[data-ds-dark-theme] .dn-root` 是深色——键到宿主自己的属性上。
- **Tailwind 侧**：`tailwind.config.cjs` 的每个颜色名都是 `role('--dn-X')`，用 `color-mix` 承接 `/<alpha>` 修饰符。
- **不许在视图里写字面颜色**：`client/views/`、`client/story/` 下出现任何 hex 都是绕过色板的表面。值只在 `styles.js` 的两块色板里出现。

**验收**：`styles.js` 中不得出现 `var(--dsw-alias-*)`；除 `styles.js` 外客户端源码不得出现 hex 字面颜色；每个角色在浅色与深色两块里都必须是 `var(--novel-workbench-theme-<角色>, …)` 形式（由 `tests/workbench-v3-styles.test.mjs` 与 `tests/ui-workbench-contract.test.mjs` 把关）。

## 字体

正文衬线、界面无衬线，字体栈 CJK 优先，两处 token 必须一致。完整规则见 `references/fonts.md`——只在动 `--dn-font*`、`.dn-prose-edit` 的字形，或排查「字体没变」时读。

// A throw-away preview host for the Task Flow board, for pixel review in a real browser.
// It serves the plugin's own HTML/CSS/TS unchanged (types stripped on the fly with node:module) and
// injects a mock `orca` frame API with the design's sample data, so nothing here ships at runtime.
// It lives outside `plugins/task-flow/` so the install package stays free of preview code.
//
//   node sources/task-flow/preview/server.mjs
//   open http://127.0.0.1:7788/
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { extname, join, normalize, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const PREVIEW_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)))
const PLUGIN_ROOT = resolve(fileURLToPath(new URL('../../../plugins/task-flow', import.meta.url)))
const PORT = Number(process.env.PORT ?? 7788)
const HOST = process.env.HOST ?? '127.0.0.1'

const MOCK_TAG = '<script src="/preview/mock.js"></script>'
const ACTIONS_TAG = '<script src="/preview/actions.js" defer></script>'
const MOBILE_ROOT = resolve(join(PLUGIN_ROOT, 'src', 'mobile'))
const MOBILE_SCRIPT_TAG = '<script src="/preview/mobile-mock.js"></script>'
const PREVIEW_VERSION = `preview-${Date.now()}`
const MOBILE_ROOT_ASSETS = new Set(['/app.js', '/app.css', '/manifest.webmanifest', '/sw.js'])
const MOBILE_ICONS = new Set(['/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png'])

// Tiny valid 1x1 transparent PNG (68 bytes) for the avatar byte-endpoint skeleton.
const AVATAR_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=',
  'base64',
)

// --- v0.9.0 Wave 1 shared-contract skeletons (Refs #27) --------------------------------------
// These three route families are matched by path shape only and answer with a minimal,
// contract-valid sample, so `curl` and future front-end calls get 200s without a real backend.
// The richer, scenario-specific data for the browser previews lives in `mock.js` (desktop RPC) and
// `mobile-mock.js` (mobile `/api/*` interception); downstream tickets (#29 desktop / #30 mobile)
// only extend those mock modules, so this router never needs to change.
function matchApiRoute(pathname) {
  let m = /^\/api\/avatar\/([^/]+)$/.exec(pathname)
  if (m) return { kind: 'avatar', botId: m[1] }
  m = /^\/api\/worker\/([^/]+)\/transcript$/.exec(pathname)
  if (m) return { kind: 'workerTranscript', dispatchId: m[1] }
  m = /^\/api\/chat\/([^/]+)\/needs-you-context$/.exec(pathname)
  if (m) return { kind: 'needsYouContext', chatId: m[1] }
  return null
}

/** A contract-valid `WorkerTranscriptResponse` sample for `GET /api/worker/:dispatchId/transcript`. */
function sampleWorkerTranscript(dispatchId, url) {
  const limit = Math.max(1, Math.min(100, Number(url.searchParams.get('limit')) || 20))
  return {
    dispatchId,
    title: '示例 Worker 进展',
    ownerBotName: 'demo-bot',
    ownerChatId: 'chat-x',
    status: { state: 'working', active: true, elapsedMs: 42000, agent: 'codex', model: 'gpt-5' },
    entries: [
      { kind: 'message', role: 'assistant', text: '正在读取受影响模块并定位根因…', timestamp: '1970-01-01T00:00:00.000Z' },
      { kind: 'tool', label: 'rg "activeWorkerCount" src', timestamp: '1970-01-01T00:00:00.000Z' },
    ].slice(0, limit),
    truncated: false,
  }
}

/** A contract-valid `NeedsYouContextResponse` sample for `GET /api/chat/:chatId/needs-you-context`. */
function sampleNeedsYouContext(chatId, url) {
  const source = url.searchParams.get('source') === 'downstream' ? 'downstream' : 'orchestrator'
  const decisionId = url.searchParams.get('decisionId') || undefined
  return {
    chatId,
    decisionId,
    question: {
      text: '这个改动要覆盖哪些范围？',
      gist: '示例：结构合法的 needs-you 上下文',
      decisions: [
        {
          question: '选择执行范围',
          options: [
            { label: '仅 T0 契约', detail: '只落契约与预览骨架', recommended: true },
            { label: '含后端实现', detail: '一起做 #28' },
          ],
          multi: false,
        },
      ],
      imageCount: 0,
    },
    explanation: {
      source,
      sourceChatId: source === 'downstream' ? 'chat-x' : chatId,
      sourceBotName: source === 'downstream' ? 'demo-bot' : undefined,
      entries: [{ role: 'assistant', markdown: '这里是**示例**解释正文，真实内容由 #28 实时 agentRead 提供。' }],
      hasMore: false,
    },
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.ts': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
}

function landingPage() {
  const rows = [
    ['视图 B · 5 列看板（暗色 1440px）', '/src/editor/index.html?theme=dark&width=1440'],
    ['视图 B · 5 列看板（亮色 1280px）', '/src/editor/index.html?theme=light&width=1280'],
    ['视图 B · 看板（暗色 1280px）', '/src/editor/index.html?theme=dark&width=1280'],
    ['视图 B · 首次配置引导卡（暗色）', '/src/editor/index.html?theme=dark&scenario=no-orchestrator&width=1440'],
    ['视图 B · 首次配置引导卡（亮色）', '/src/editor/index.html?theme=light&scenario=no-orchestrator&width=1280'],
    ['视图 B · CLI 探测失败诊断（暗色）', '/src/editor/index.html?theme=dark&scenario=cli-error&width=1440'],
    ['视图 B · CLI 探测失败诊断（亮色）', '/src/editor/index.html?theme=light&scenario=cli-error&width=1280'],
    ['视图 B · 筛选无命中 / 空态', '/src/editor/index.html?theme=dark&scenario=empty'],
    ['视图 B · 配置抽屉（含自动关闭编排会话）', '/src/editor/index.html?theme=dark&open=drawer'],
    ['视图 B · 阶段1 进度：正在清理文件与分支…（暗色）', '/src/editor/index.html?theme=dark&scenario=cleanup-closing-out&width=1440'],
    ['视图 B · 阶段1 进度：正在清理文件与分支…（亮色）', '/src/editor/index.html?theme=light&scenario=cleanup-closing-out&width=1280'],
    ['视图 B · 阶段2 进度：正在关闭对话（已关 1/3）…（暗色）', '/src/editor/index.html?theme=dark&scenario=cleanup-partial&width=1440'],
    ['视图 B · 阶段2 进度：正在关闭对话（已关 1/3）…（亮色）', '/src/editor/index.html?theme=light&scenario=cleanup-partial&width=1280'],
    ['视图 B · 归档干净：已收尾（暗色）', '/src/editor/index.html?theme=dark&scenario=archived-clean&width=1440'],
    ['视图 B · 归档干净：已收尾（亮色）', '/src/editor/index.html?theme=light&scenario=archived-clean&width=1280'],
    ['视图 B · 阻塞态：中文原因 + 重试（暗色）', '/src/editor/index.html?theme=dark&scenario=cleanup-blocked&width=1440'],
    ['视图 B · 阻塞态：中文原因 + 重试（亮色）', '/src/editor/index.html?theme=light&scenario=cleanup-blocked&width=1280'],
    ['视图 B · 安全阻断：仅中文 Toast、无多档位弹窗（暗色）', '/src/editor/index.html?theme=dark&scenario=cleanup-safety&open=finish&width=1440'],
    ['视图 B · 安全阻断：仅中文 Toast、无多档位弹窗（亮色）', '/src/editor/index.html?theme=light&scenario=cleanup-safety&open=finish&width=1280'],
    ['视图 B · 旧版 Orca 降级提示（暗色）', '/src/editor/index.html?theme=dark&scenario=old-cli&width=1440'],
    ['视图 B · Watchdog 自动关孤儿 + needs-you 纠偏（暗色）', '/src/editor/index.html?theme=dark&scenario=wave1a&open=watchdog&width=1440'],
    ['视图 B · 健康巡检抽屉（无遗留分组 · 暗色）', '/src/editor/index.html?theme=dark&open=watchdog&width=1440'],
    ['视图 B · 健康巡检抽屉（无遗留分组 · 亮色）', '/src/editor/index.html?theme=light&open=watchdog&width=1280'],
    ['视图 B · 开始待办 Toast（暗色）', '/src/editor/index.html?theme=dark&open=toast&width=1440'],
    ['视图 B · 开始待办 Toast（亮色）', '/src/editor/index.html?theme=light&open=toast&width=1280'],
    ['#85 场景 A · 短文说明不折叠（亮色）', '/src/editor/index.html?theme=light&scenario=tf85-a-short&open=needs-you&width=1440'],
    ['#85 场景 A · 超长 Markdown 渐隐折叠（暗色）', '/src/editor/index.html?theme=dark&scenario=tf85-a-long&open=needs-you&width=1440'],
    ['#85 场景 A · 连续两条回复合并（亮色）', '/src/editor/index.html?theme=light&scenario=tf85-a-burst&open=needs-you&width=1440'],
    ['#85 场景 A · 更早对话分页 + windowLimited（暗色）', '/src/editor/index.html?theme=dark&scenario=tf85-a-earlier&open=needs-you&width=1440'],
    ['#85 场景 A · 等待回复 + 回退到上一条说明（暗色）', '/src/editor/index.html?theme=dark&scenario=tf85-a-waiting&open=needs-you&width=1440'],
    ['#85 场景 A · 读取失败重试与去原对话（暗色）', '/src/editor/index.html?theme=dark&scenario=tf85-a-error&open=needs-you&width=1440'],
    ['#85 场景 B · 交付总结完整 Markdown（亮色）', '/src/editor/index.html?theme=light&scenario=tf85-b-delivered&open=needs-you&width=1440'],
    ['#85 场景 B · 追问成功 + 等待态（暗色）', '/src/editor/index.html?theme=dark&scenario=tf85-b-send-ok&open=needs-you&width=1440'],
    ['#85 场景 B · 追问失败保留草稿重试（暗色）', '/src/editor/index.html?theme=dark&scenario=tf85-b-send-fail&open=needs-you&width=1440'],
    ['#85 场景 B · 已关闭只读态（暗色）', '/src/editor/index.html?theme=dark&scenario=tf85-b-closed&open=needs-you&width=1440'],
    ['#85 场景 B · 收尾干净通过（亮色）', '/src/editor/index.html?theme=light&scenario=tf85-b-finish-ok&open=needs-you-finish&width=1440'],
    ['#85 场景 B · 收尾安全阻断 + 中文 Toast（暗色）', '/src/editor/index.html?theme=dark&scenario=tf85-b-finish-blocked&open=needs-you-finish&width=1440'],
    ['视图 D · 创建待办弹窗（暗色）', '/src/editor/index.html?theme=dark&open=todo&width=1440'],
    ['视图 D · 创建待办弹窗（亮色）', '/src/editor/index.html?theme=light&open=todo&width=1280'],
    ['视图 F · 设置抽屉 Agent CLI 工具（暗色）', '/src/editor/index.html?theme=dark&open=cli&width=1440'],
    ['视图 F · 设置抽屉 Agent CLI 工具（亮色）', '/src/editor/index.html?theme=light&open=cli&width=1280'],
    ['视图 F · CLI 已装（暗色）', '/src/editor/index.html?theme=dark&scenario=cli-installed&open=cli&width=1440'],
    ['视图 F · CLI 缺失（暗色）', '/src/editor/index.html?theme=dark&scenario=cli-missing&open=cli&width=1440'],
    ['视图 F · CLI 确认命令（暗色）', '/src/editor/index.html?theme=dark&scenario=cli-confirm&open=cli&width=1440'],
    ['视图 F · CLI 执行中日志（暗色）', '/src/editor/index.html?theme=dark&scenario=cli-running&open=cli&width=1440'],
    ['视图 F · CLI 失败重试（暗色）', '/src/editor/index.html?theme=dark&scenario=cli-failed&open=cli&width=1440'],
    ['视图 F · CLI 取消（暗色）', '/src/editor/index.html?theme=dark&scenario=cli-cancelled&open=cli&width=1440'],
    ['视图 F · CLI 无包管理器（暗色）', '/src/editor/index.html?theme=dark&scenario=cli-no-manager&open=cli&width=1440'],
    ['手机端 · M1 看板（暗色 390×844）', '/mobile/?theme=dark'],
    ['手机端 · M1 看板（亮色 390×844）', '/mobile/?theme=light'],
    ['手机端 · M2 详情 + 拍板 + 对话（暗色）', '/mobile/?theme=dark&lane=needs_confirm&open=detail'],
    ['手机端 · M2 详情 + 拍板 + 对话（亮色）', '/mobile/?theme=light&lane=needs_confirm&open=detail'],
    ['手机端 · M2 拍板等待成功（decision-sent）', '/mobile/?theme=dark&open=decision&scenario=decision-sent'],
    ['手机端 · M2 拍板超时（decision-timeout）', '/mobile/?theme=dark&open=decision&scenario=decision-timeout'],
    ['手机端 · M2 拍板版本冲突（decision-stale）', '/mobile/?theme=dark&open=decision&scenario=decision-stale'],
    ['手机端 · 待办 CRUD / 新建待办弹窗', '/mobile/?theme=dark&lane=unassigned&open=todo'],
    ['手机端 · 健康巡检抽屉（默认）', '/mobile/?theme=dark&open=watchdog'],
    ['手机端 · 健康巡检（watchdog 场景）', '/mobile/?theme=dark&scenario=watchdog&open=watchdog'],
    ['手机端 · 有残留自动委派 closing_out（cleanup-dirty）', '/mobile/?theme=dark&scenario=cleanup-dirty&open=cleanup'],
    ['手机端 · 阶段1 进度：正在清理文件与分支…（暗色）', '/mobile/?theme=dark&scenario=cleanup-closing-out&lane=done'],
    ['手机端 · 阶段1 进度：正在清理文件与分支…（亮色）', '/mobile/?theme=light&scenario=cleanup-closing-out&lane=done'],
    ['手机端 · 阶段2 进度：正在关闭对话（已关 1/3）…（暗色）', '/mobile/?theme=dark&scenario=cleanup-partial&lane=done'],
    ['手机端 · 阶段2 进度：正在关闭对话（已关 1/3）…（亮色）', '/mobile/?theme=light&scenario=cleanup-partial&lane=done'],
    ['手机端 · 归档干净：已收尾（暗色）', '/mobile/?theme=dark&scenario=archived-clean&lane=done'],
    ['手机端 · 归档干净：已收尾（亮色）', '/mobile/?theme=light&scenario=archived-clean&lane=done'],
    ['手机端 · 阻塞态：中文原因 + 重试（暗色）', '/mobile/?theme=dark&scenario=cleanup-blocked&lane=blocked'],
    ['手机端 · 阻塞态：中文原因 + 重试（亮色）', '/mobile/?theme=light&scenario=cleanup-blocked&lane=blocked'],
    ['手机端 · 安全阻断：仅中文 Toast、无多档位弹窗（暗色）', '/mobile/?theme=dark&scenario=cleanup-safety&open=cleanup'],
    ['手机端 · 安全阻断：仅中文 Toast、无多档位弹窗（亮色）', '/mobile/?theme=light&scenario=cleanup-safety&open=cleanup'],
    ['手机端 · 巡检抽屉无遗留分组（暗色）', '/mobile/?theme=dark&scenario=watchdog&open=watchdog'],
    ['手机端 · 巡检抽屉无遗留分组（亮色）', '/mobile/?theme=light&scenario=watchdog&open=watchdog'],
    ['手机端 · 已关闭会话只读（chat-closed）', '/mobile/?theme=dark&scenario=chat-closed&lane=in_progress&open=detail'],
    ['手机端 · 空态（empty）', '/mobile/?theme=dark&scenario=empty'],
    ['手机端 · 加载态（loading）', '/mobile/?theme=dark&scenario=loading'],
    ['手机端 · 错误态（error）', '/mobile/?theme=dark&scenario=error'],
    ['手机端 · 断连重连（disconnected）', '/mobile/?theme=dark&scenario=disconnected'],
    ['手机端 · 多选拍板（decision-multi）', '/mobile/?theme=dark&scenario=decision-multi&open=decision'],
    ['接口 · 头像字节端点（/api/avatar/:botId）', '/api/avatar/testbot?v=fp-testbot'],
    ['接口 · Worker 只读进展（/api/worker/:dispatchId/transcript）', '/api/worker/dispatch-x/transcript?limit=10'],
    ['接口 · needs-you 上下文（/api/chat/:chatId/needs-you-context）', '/api/chat/chat-x/needs-you-context?source=orchestrator&limit=10'],
    ['视图 B · needs-you 上下文契约探针（?open=needs-you-context）', '/src/editor/index.html?theme=dark&open=needs-you-context&width=1440'],
    ['视图 B · Worker 进展契约探针（?open=worker-transcript）', '/src/editor/index.html?theme=dark&open=worker-transcript&width=1440'],
    ['手机端 · needs-you 上下文契约探针（?scenario=needs-you-context）', '/mobile/?theme=dark&scenario=needs-you-context'],
    ['手机端 · Worker 进展契约探针（?scenario=worker-transcript）', '/mobile/?theme=dark&scenario=worker-transcript'],
    ['T4 · viewState 支持（恢复筛选/滚动）', '/src/editor/index.html?theme=dark&scenario=viewstate-restore&width=1440'],
    ['T4 · viewState 缺失降级（旧 Orca）', '/src/editor/index.html?theme=dark&scenario=viewstate-missing&width=1440'],
    ['T4 · choices 冲突温柔提示', '/src/editor/index.html?theme=dark&scenario=choices-conflict&width=1440'],
    ['T4 · choices 单边 self 冲突', '/src/editor/index.html?theme=dark&scenario=choices-self-only&width=1440'],
    ['T4 · choices 单边 chat 冲突', '/src/editor/index.html?theme=dark&scenario=choices-chat-only&width=1440'],
    ['T4 · choices 正常无提示', '/src/editor/index.html?theme=dark&scenario=choices-normal&width=1440'],
    ['T4 · 权限拒绝（含 approvalId）', '/src/editor/index.html?theme=dark&scenario=approval-yes&open=workers&width=1440'],
    ['T4 · 权限拒绝（无 approvalId 指引）', '/src/editor/index.html?theme=dark&scenario=approval-no&open=workers&width=1440'],
    ['T4 · lastTurn 已结算', '/src/editor/index.html?theme=dark&scenario=last-turn&width=1440'],
    ['T4 · worktree 场景', '/src/editor/index.html?theme=dark&scenario=worktree&width=1440'],
    ['T4 手机端 · choices 冲突提示', '/mobile/?theme=dark&scenario=choices-conflict'],
    ['T4 手机端 · choices 单边 self 冲突', '/mobile/?theme=dark&scenario=choices-self-only'],
    ['T4 手机端 · choices 单边 chat 冲突', '/mobile/?theme=dark&scenario=choices-chat-only'],
    ['T4 手机端 · 权限拒绝（含 approvalId）', '/mobile/?theme=dark&scenario=approval-yes&lane=in_progress&open=worker&card=chat-root&dispatch=ctx-approval-mobile'],
    ['T4 手机端 · 权限拒绝（无 approvalId 指引）', '/mobile/?theme=dark&scenario=approval-no&lane=in_progress&open=worker&card=chat-root&dispatch=ctx-approval-mobile'],
    ['T4 手机端 · 立即插队（decision now）', '/mobile/?theme=dark&scenario=now-interrupt&lane=needs_confirm&open=detail'],
    ['T4 手机端 · choices 正常无提示', '/mobile/?theme=dark&scenario=choices-normal'],
  ]
  const items = rows
    .map(([label, href]) => `<li><a href="${href}" target="_blank" rel="noreferrer">${label}</a><code>${href}</code></li>`)
    .join('\n')
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <title>Task Flow 预览</title>
    <style>
      body { margin: 0; padding: 24px 28px; background: #0b0e13; color: #e6edf3;
        font: 13px/1.6 Inter, system-ui, sans-serif; }
      h1 { font-size: 18px; margin: 0 0 4px; }
      p { color: #8b949e; margin: 0 0 18px; }
      ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; max-width: 900px; }
      li { display: flex; align-items: center; gap: 12px; padding: 8px 12px;
        border: 1px solid #262c38; border-radius: 8px; background: #181d27; }
      a { color: #60a5fa; text-decoration: none; min-width: 300px; }
      a:hover { text-decoration: underline; }
      code { color: #8b949e; font: 11px/1.4 'JetBrains Mono', ui-monospace, monospace; }
      .hint { margin-top: 20px; color: #8b949e; font-size: 12px; }
    </style>
  </head>
  <body>
    <h1>Task Flow 预览</h1>
    <p>真实浏览器渲染，数据来自 <code>sources/task-flow/preview/mock.js</code>；<code>&amp;width=</code> 只用于说明目标视口宽度，请自行调整窗口或设备模拟。</p>
    <ul>
      ${items}
    </ul>
    <p class="hint">?open=finish 会点击「完成收尾」以触发收尾/安全阻断提示；?open=todo 打开创建待办弹窗；?open=toast 点击待办「开始」以展示 5B 悬浮 Toast；?open=drawer 会打开配置抽屉；?open=watchdog 会打开健康巡检抽屉；?open=cli 会打开设置抽屉并切到「Agent CLI 工具」Tab；?scenario=empty|loading|error|no-orchestrator|cli-error|cleanup-closing-out|cleanup-partial|cleanup-blocked|cleanup-clean|cleanup-dirty|cleanup-safety|archived-clean|old-cli|wave1a|cli-* 切换边界态；T4 新增 ?scenario=viewstate-restore|viewstate-missing|choices-conflict|choices-normal|choices-self-only|choices-chat-only|approval-yes|approval-no|now-interrupt|last-turn|worktree。</p>
  </body>
</html>`
}

function safePathname(rawPathname) {
  let decoded
  try {
    decoded = decodeURIComponent(rawPathname)
  } catch {
    const error = new Error('malformed path encoding')
    error.code = 'EBADPATH'
    throw error
  }
  // Node refuses NUL in file paths with an internal error; treat it as a bad request instead.
  if (decoded.includes('\u0000')) {
    const error = new Error('NUL in path')
    error.code = 'EBADPATH'
    throw error
  }
  return decoded
}

function injectMobileMock(html) {
  if (html.includes(MOBILE_SCRIPT_TAG)) return html
  const appTag = '<script type="module" src="/app.js"></script>'
  if (html.includes(appTag)) return html.replace(appTag, `    ${MOBILE_SCRIPT_TAG}\n    ${appTag}`)
  return html.replace('</head>', `    ${MOBILE_SCRIPT_TAG}\n  </head>`)
}

async function serveMobileFile(response, relativePath, options = {}) {
  const target = normalize(join(MOBILE_ROOT, relativePath))
  if (target !== MOBILE_ROOT && !target.startsWith(MOBILE_ROOT + sep)) {
    response.writeHead(403).end('forbidden')
    return
  }
  const extension = extname(target)
  const raw = await readFile(target)
  let body = raw
  if (extension === '.html') {
    let text = raw.toString('utf8')
    if (options.inject) text = injectMobileMock(text)
    body = text
  } else if (options.transform && (relativePath === '/sw.js' || relativePath === '/manifest.webmanifest')) {
    body = raw.toString('utf8').replaceAll('__TASK_FLOW_VERSION__', PREVIEW_VERSION)
  }
  response.writeHead(200, {
    'content-type': MIME[extension] ?? 'application/octet-stream',
    'cache-control': 'no-store',
  })
  response.end(body)
}

function injectMock(html) {
  let output = html
  if (!output.includes(MOCK_TAG)) {
    output = output.replace('</head>', `  ${MOCK_TAG}\n  </head>`)
  }
  if (!output.includes(ACTIONS_TAG)) {
    output = output.replace('</body>', `  ${ACTIONS_TAG}\n  </body>`)
  }
  return output
}

async function serveFile(response, filePath, inject) {
  const extension = extname(filePath)
  const raw = await readFile(filePath, 'utf8')
  const body = extension === '.ts' ? stripTypeScriptTypes(raw, { mode: 'strip' }) : inject ? injectMock(raw) : raw
  response.writeHead(200, {
    'content-type': MIME[extension] ?? 'application/octet-stream',
    'cache-control': 'no-store',
  })
  response.end(body)
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`)
    const pathname = safePathname(url.pathname)
    if (pathname === '/favicon.ico') {
      response.writeHead(204).end()
      return
    }
    const apiRoute = matchApiRoute(pathname)
    if (apiRoute && (request.method ?? 'GET').toUpperCase() === 'GET') {
      if (apiRoute.kind === 'avatar') {
        response.writeHead(200, {
          'content-type': 'image/png',
          etag: `"fp-${encodeURIComponent(apiRoute.botId)}"`,
          'cache-control': 'public, max-age=31536000, immutable',
        })
        response.end(AVATAR_PNG)
        return
      }
      const body =
        apiRoute.kind === 'workerTranscript'
          ? sampleWorkerTranscript(apiRoute.dispatchId, url)
          : sampleNeedsYouContext(apiRoute.chatId, url)
      response.writeHead(200, { 'content-type': MIME['.json'], 'cache-control': 'no-store' })
      response.end(JSON.stringify(body))
      return
    }
    if (pathname === '/' || pathname === '/index.html') {
      response.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store' })
      response.end(landingPage())
      return
    }
    if (pathname === '/mobile' || pathname === '/mobile/') {
      await serveMobileFile(response, '/index.html', { inject: true, transform: true })
      return
    }
    if (pathname.startsWith('/mobile/')) {
      const relative = pathname.slice('/mobile'.length)
      await serveMobileFile(response, relative, { inject: relative === '/index.html', transform: true })
      return
    }
    if (MOBILE_ROOT_ASSETS.has(pathname)) {
      await serveMobileFile(response, pathname, { transform: true })
      return
    }
    if (MOBILE_ICONS.has(pathname)) {
      await serveMobileFile(response, pathname)
      return
    }
    if (pathname === '/apple-touch-icon.png') {
      await serveMobileFile(response, '/icons/apple-touch-icon.png')
      return
    }
    // `/preview/*` is served from this folder; everything else is the plugin's own surface.
    const isPreviewAsset = pathname.startsWith('/preview/')
    const root = isPreviewAsset ? PREVIEW_ROOT : PLUGIN_ROOT
    const relative = isPreviewAsset ? pathname.slice('/preview'.length) : pathname
    const target = normalize(join(root, relative))
    if (!target.startsWith(root + sep)) {
      response.writeHead(403).end('forbidden')
      return
    }
    await serveFile(response, target, pathname.endsWith('index.html'))
  } catch (error) {
    const code = error && error.code === 'ENOENT' ? 404 : error && error.code === 'EBADPATH' ? 400 : 500
    response.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' })
    response.end(code === 404 ? 'not found' : code === 400 ? 'bad request' : String(error))
  }
})

server.listen(PORT, HOST, () => {
  process.stdout.write(`Task Flow preview: http://${HOST}:${PORT}/\n`)
})

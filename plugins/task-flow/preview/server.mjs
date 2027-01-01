#!/usr/bin/env node
// Zero-dependency preview server for the Task Flow desktop settings panels.
// Serves preview/desktop.html and the REAL TypeScript panel modules (types stripped by Node) so
// preview screens render exactly the same DOM/CSS/escape paths as production. No npm install needed.
//
//   node plugins/task-flow/preview/server.mjs --port 0
//   open "http://127.0.0.1:<port>/preview/desktop.html?scenario=cli&theme=light"
//   Scenarios: cli, list, list-scoped, import-custom, import-conflict; theme=light|dark.
import { readFileSync } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { stripTypeScriptTypes } from 'node:module'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMobileAppMock } from './mobile-app-mock.mjs'

const previewDir = dirname(fileURLToPath(import.meta.url))
const pluginDir = resolve(previewDir, '..')
const srcDir = resolve(pluginDir, 'src')
const mobileDir = resolve(srcDir, 'mobile')

const TASK_FLOW_VERSION = (() => {
  try {
    const source = readFileSync(resolve(srcDir, 'protocol.ts'), 'utf8')
    const match = /TASK_FLOW_VERSION\s*=\s*'([^']+)'/.exec(source)
    if (match && match[1]) return match[1]
  } catch {
    // fall through to the release fallback
  }
  return '0.20.0'
})()

// Explicit static whitelist: only the preview page and the real modules/styles it imports.
// tests/ and other src/ files are never served, even via encoded separators or symlinks.
const ALLOWED_FILES = new Set([
  '/preview/desktop.html',
  '/preview/mobile.html',
  '/src/protocol.ts',
  '/src/ui/agent-cli-panel.ts',
  '/src/ui/worker-routes-panel.ts',
  '/src/ui/format.ts',
  '/src/ui/icons.ts',
  '/src/ui/base.css',
  '/src/ui/drawer.css',
])

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.ts': 'application/javascript; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
}

const MOBILE_APP_HTML_ROUTES = new Set(['/', '/index.html', '/mobile', '/mobile/', '/mobile/index.html'])
const MOBILE_APP_FILES = new Map([
  ['/app.js', ['app.js', 'application/javascript; charset=utf-8']],
  ['/app.css', ['app.css', 'text/css; charset=utf-8']],
  ['/mobile/markdown.js', ['markdown.js', 'application/javascript; charset=utf-8']],
  ['/markdown.js', ['markdown.js', 'application/javascript; charset=utf-8']],
  ['/manifest.webmanifest', ['manifest.webmanifest', 'application/manifest+json; charset=utf-8']],
  ['/sw.js', ['sw.js', 'application/javascript; charset=utf-8']],
  ['/icons/icon-192.png', ['icons/icon-192.png', 'image/png']],
  ['/icons/icon-512.png', ['icons/icon-512.png', 'image/png']],
  ['/icons/apple-touch-icon.png', ['icons/apple-touch-icon.png', 'image/png']],
  ['/apple-touch-icon.png', ['icons/apple-touch-icon.png', 'image/png']],
])

let mobileMock = createMobileAppMock({ version: TASK_FLOW_VERSION, port: 0 })

function send(res, status, contentType, body) {
  res.writeHead(status, {
    'content-type': contentType,
    'cache-control': 'no-store',
  })
  res.end(body)
}

function decodeRequestPath(rawUrl) {
  const rawPath = (rawUrl || '/').split('?')[0] || '/'
  const raw = rawPath.replace(/^\/+/, '/')
  // Reject encoded separators, NUL and encoded dots before decoding; malformed escapes also fail.
  if (/%2f|%5c|%00|%2e/i.test(raw)) return null
  let decoded
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    return null
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null
  if (decoded.split('/').some((segment) => segment === '.' || segment === '..')) return null
  return decoded
}

async function resolveAllowed(pathname) {
  if (!ALLOWED_FILES.has(pathname)) return null
  const root = pathname.startsWith('/preview/') ? previewDir : srcDir
  const target = resolve(pluginDir, `.${pathname}`)
  if (!target.startsWith(pluginDir + sep)) return null
  try {
    const realTarget = await realpath(target)
    const realRoot = await realpath(root)
    if (!realTarget.startsWith(realRoot + sep)) return null
    const info = await stat(realTarget)
    if (info.isFile()) return realTarget
  } catch {
    // not found or outside the allowed root
  }
  return null
}

async function handle(req, res) {
  const pathname = decodeRequestPath(req.url)
  if (pathname === null) {
    send(res, 404, 'text/plain; charset=utf-8', 'Not Found\n')
    return
  }
  if (pathname === '/' || pathname === '/index.html' || pathname === '/preview' || pathname === '/preview/') {
    const desktop = await resolveAllowed('/preview/desktop.html')
    if (!desktop) {
      send(res, 404, 'text/plain; charset=utf-8', 'Not Found\n')
      return
    }
    const html = await readFile(desktop, 'utf8')
    send(res, 200, CONTENT_TYPES['.html'], html)
    return
  }
  if (pathname === '/favicon.ico') {
    res.writeHead(204)
    res.end()
    return
  }
  const file = await resolveAllowed(pathname)
  if (!file) {
    send(res, 404, 'text/plain; charset=utf-8', 'Not Found\n')
    return
  }
  const extension = extname(file)
  if (extension === '.ts') {
    const source = await readFile(file, 'utf8')
    try {
      const javascript = stripTypeScriptTypes(source, { mode: 'strip', sourceUrl: pathname })
      send(res, 200, CONTENT_TYPES['.ts'], javascript)
    } catch {
      send(res, 500, 'text/plain; charset=utf-8', 'Internal Server Error\n')
    }
    return
  }
  const contentType = CONTENT_TYPES[extension]
  if (!contentType) {
    send(res, 404, 'text/plain; charset=utf-8', 'Not Found\n')
    return
  }
  send(res, 200, contentType, await readFile(file, 'utf8'))
}

async function resolveMobileAppFile(relativePath) {
  const target = resolve(mobileDir, relativePath)
  if (target !== mobileDir && !target.startsWith(mobileDir + sep)) return null
  try {
    const realTarget = await realpath(target)
    const realRoot = await realpath(mobileDir)
    if (!realTarget.startsWith(realRoot + sep)) return null
    const info = await stat(realTarget)
    if (info.isFile()) return realTarget
  } catch {
    // missing file
  }
  return null
}

function cookieValue(header, name) {
  const parts = String(header || '').split(';')
  for (const part of parts) {
    const trimmed = part.trim()
    const eq = trimmed.indexOf('=')
    if (eq <= 0) continue
    if (trimmed.slice(0, eq) === name) {
      try {
        return decodeURIComponent(trimmed.slice(eq + 1))
      } catch {
        return trimmed.slice(eq + 1)
      }
    }
  }
  return null
}

function readJsonBody(req) {
  return new Promise((resolveBody) => {
    const chunks = []
    let total = 0
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > 1024 * 1024) {
        resolveBody(null)
        req.destroy()
        return
      }
      chunks.push(Buffer.from(chunk))
    })
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      if (!text.trim()) {
        resolveBody(null)
        return
      }
      try {
        resolveBody(JSON.parse(text))
      } catch {
        resolveBody(null)
      }
    })
    req.on('error', () => resolveBody(null))
  })
}

async function handleMobileApp(req, res) {
  const pathname = decodeRequestPath(req.url)
  if (pathname === null) {
    send(res, 404, 'text/plain; charset=utf-8', 'Not Found\n')
    return
  }
  if (pathname === '/favicon.ico') {
    res.writeHead(204)
    res.end()
    return
  }
  const url = new URL(req.url || '/', 'http://127.0.0.1')
  const method = (req.method || 'GET').toUpperCase()
  if (pathname.startsWith('/api/') || pathname.startsWith('/__mock/')) {
    const body = method === 'GET' || method === 'HEAD' ? null : await readJsonBody(req)
    const scenarioHint = cookieValue(req.headers.cookie, 'tf_mobile_scenario')
    const modeHint = url.searchParams.get('mode') || null
    const result = await mobileMock.handle({
      url,
      method,
      body,
      scenarioHint,
      modeHint,
    })
    const headers = {
      'content-type': result.contentType,
      'cache-control': 'no-store',
      ...(result.headers || {}),
    }
    res.writeHead(result.status, headers)
    res.end(result.body)
    return
  }
  if (MOBILE_APP_HTML_ROUTES.has(pathname)) {
    const file = await resolveMobileAppFile('index.html')
    if (!file) {
      send(res, 404, 'text/plain; charset=utf-8', 'Not Found\n')
      return
    }
    const scenario = url.searchParams.get('scenario') || 'all'
    const mode = url.searchParams.get('mode') || null
    mobileMock.setScenario(scenario, { mode })
    const html = await readFile(file, 'utf8')
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'set-cookie': `tf_mobile_scenario=${encodeURIComponent(scenario)}; Path=/; SameSite=Lax`,
    })
    res.end(html)
    return
  }
  const entry = MOBILE_APP_FILES.get(pathname)
  if (!entry) {
    send(res, 404, 'text/plain; charset=utf-8', 'Not Found\n')
    return
  }
  const file = await resolveMobileAppFile(entry[0])
  if (!file) {
    send(res, 404, 'text/plain; charset=utf-8', 'Not Found\n')
    return
  }
  const extension = extname(file)
  if (pathname === '/sw.js' || pathname === '/manifest.webmanifest') {
    const text = (await readFile(file, 'utf8')).replaceAll('__TASK_FLOW_VERSION__', TASK_FLOW_VERSION)
    send(res, 200, entry[1], text)
    return
  }
  if (extension === '.png') {
    send(res, 200, entry[1], await readFile(file))
    return
  }
  send(res, 200, entry[1], await readFile(file, 'utf8'))
}

function parsePort(argv) {
  const index = argv.indexOf('--port')
  if (index === -1) return 0
  const raw = argv[index + 1]
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`--port expects an integer between 0 and 65535, got ${raw ?? '(missing)'}`)
    process.exit(2)
  }
  return port
}

const argv = process.argv.slice(2)
const mobileAppMode = argv.includes('--mobile-app')
if (argv.includes('--help') || argv.includes('-h')) {
  console.log('用法: node plugins/task-flow/preview/server.mjs [--port <n>] [--mobile-app]')
  console.log('桌面预览: /preview/desktop.html?scenario=cli|list|list-scoped|import-custom|import-conflict&theme=light|dark')
  console.log('手机应用预览 (--mobile-app): /mobile/?theme=dark&scenario=needs-you|delivered|in_progress|blocked|done-closed|502|empty|interactive|all')
  process.exit(0)
}

const server = createServer((req, res) => {
  const run = mobileAppMode ? handleMobileApp(req, res) : handle(req, res)
  run.catch(() => {
    if (!res.headersSent) send(res, 500, 'text/plain; charset=utf-8', 'Internal Server Error\n')
    else res.destroy()
  })
})

server.on('error', () => {
  console.error('preview server failed')
  process.exit(1)
})

server.listen(parsePort(argv), '127.0.0.1', () => {
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  if (mobileAppMode) {
    mobileMock = createMobileAppMock({ version: TASK_FLOW_VERSION, port })
    console.log(`URL=http://127.0.0.1:${port}/mobile/`)
    console.log(`ROOT_URL=http://127.0.0.1:${port}/`)
    console.log('场景: needs-you, delivered, in_progress, blocked, done-closed, 502, empty, interactive, all')
    console.log(`示例: http://127.0.0.1:${port}/mobile/?theme=dark&scenario=delivered&open=detail`)
    return
  }
  console.log(`URL=http://127.0.0.1:${port}/preview/desktop.html`)
  console.log('场景: cli, list, list-scoped, import-custom, import-conflict')
  console.log(`示例: http://127.0.0.1:${port}/preview/desktop.html?scenario=cli&theme=light`)
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(0), 500).unref()
  })
}

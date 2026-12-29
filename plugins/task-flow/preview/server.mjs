#!/usr/bin/env node
// Zero-dependency preview server for the Task Flow desktop settings panels.
// Serves preview/desktop.html and the REAL TypeScript panel modules (types stripped by Node) so
// preview screens render exactly the same DOM/CSS/escape paths as production. No npm install needed.
//
//   node plugins/task-flow/preview/server.mjs --port 0
//   open "http://127.0.0.1:<port>/preview/desktop.html?scenario=cli&theme=light"
//   Scenarios: cli, list, list-scoped, import-custom, import-conflict; theme=light|dark.
import { readFile, realpath, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { stripTypeScriptTypes } from 'node:module'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const previewDir = dirname(fileURLToPath(import.meta.url))
const pluginDir = resolve(previewDir, '..')
const srcDir = resolve(pluginDir, 'src')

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
}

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
if (argv.includes('--help') || argv.includes('-h')) {
  console.log('用法: node plugins/task-flow/preview/server.mjs [--port <n>]')
  console.log('页面: /preview/desktop.html?scenario=cli|list|list-scoped|import-custom|import-conflict&theme=light|dark')
  process.exit(0)
}

const server = createServer((req, res) => {
  handle(req, res).catch(() => {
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

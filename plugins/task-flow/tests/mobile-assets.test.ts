import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { test } from 'node:test'

// Static contract for the Wave 2 mobile PWA shell: self-contained assets, valid manifest/icons,
// versioned Service Worker and the no-CDN / no-inline-script rules. Runtime behaviour is covered by
// the preview browser audit and the server tests.
const mobileDir = new URL('../src/mobile/', import.meta.url)
const read = (relative: string): string => readFileSync(new URL(relative, mobileDir), 'utf8')
const bytes = (relative: string): Buffer => readFileSync(new URL(relative, mobileDir))

function pngSize(buffer: Buffer): { width: number; height: number } {
  assert.deepEqual([...buffer.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}

test('index.html carries the mobile viewport, PWA metadata, manifest link and module entry', () => {
  const html = read('index.html')
  assert.match(html, /viewport-fit=cover/)
  assert.match(html, /name="theme-color"/)
  assert.match(html, /name="apple-mobile-web-app-capable"/)
  assert.match(html, /rel="apple-touch-icon" href="\/icons\/apple-touch-icon\.png"/)
  assert.match(html, /rel="manifest" href="\/manifest\.webmanifest"/)
  assert.match(html, /<script type="module" src="\/app\.js"><\/script>/)
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, 'CSP script-src self forbids inline scripts')
  assert.doesNotMatch(html, /https?:\/\//i, 'the mobile shell must not load external CDNs')
})

test('manifest.webmanifest is valid standalone JSON with 192/512 icons', () => {
  const manifest = JSON.parse(read('manifest.webmanifest')) as {
    name: string
    short_name: string
    start_url: string
    display: string
    background_color: string
    theme_color: string
    icons: { src: string; sizes: string; type: string }[]
  }
  assert.equal(manifest.display, 'standalone')
  assert.equal(manifest.start_url, '/')
  assert.ok(manifest.name.length > 0)
  assert.ok(manifest.short_name.length > 0)
  assert.match(manifest.background_color, /^#[0-9a-fA-F]{6}$/)
  assert.match(manifest.theme_color, /^#[0-9a-fA-F]{6}$/)
  const sizes = new Set(manifest.icons.map((icon) => icon.sizes))
  assert.ok(sizes.has('192x192'))
  assert.ok(sizes.has('512x512'))
  for (const icon of manifest.icons) {
    assert.equal(icon.type, 'image/png')
    assert.ok(icon.src.startsWith('/icons/'))
  }
})

test('static PNG icons exist, have valid dimensions and stay under 40KB total', () => {
  const targets: [string, number][] = [
    ['icons/icon-192.png', 192],
    ['icons/icon-512.png', 512],
    ['icons/apple-touch-icon.png', 180],
  ]
  let total = 0
  for (const [relative, size] of targets) {
    const buffer = bytes(relative)
    total += buffer.length
    const dimensions = pngSize(buffer)
    assert.equal(dimensions.width, size)
    assert.equal(dimensions.height, size)
    assert.ok(statSync(new URL(relative, mobileDir)).isFile())
  }
  assert.ok(total < 40 * 1024, `icons total ${total} bytes`)
})

test('service worker uses the versioned cache, precaches the shell and keeps /api network-only', () => {
  const sw = read('sw.js')
  assert.match(sw, /taskflow-shell-__TASK_FLOW_VERSION__/)
  assert.match(sw, /'\/app\.js'/)
  assert.match(sw, /'\/mobile\/markdown\.js'/, 'the markdown renderer is precached with the shell')
  assert.match(sw, /'\/app\.css'/)
  assert.match(sw, /'\/manifest\.webmanifest'/)
  assert.match(sw, /'\/icons\/icon-192\.png'/)
  assert.match(sw, /'\/icons\/icon-512\.png'/)
  assert.match(sw, /'\/icons\/apple-touch-icon\.png'/)
  assert.match(sw, /url\.pathname\.startsWith\('\/api\/'\)/)
  assert.match(sw, /request\.method !== 'GET'/)
  assert.match(sw, /caches\.delete/)
  assert.match(sw, /self\.clients\.claim\(\)/)
  assert.match(sw, /request\.mode === 'navigate'/)
})

test('app.css embeds light/dark token fallbacks and mobile layout rules', () => {
  const css = read('app.css')
  assert.match(css, /--orca-background:/)
  assert.match(css, /--tf-accent-button:\s*#2563eb/)
  assert.match(css, /html\.dark[\s\S]*--tf-accent-button:\s*#70a8ff/)
  assert.match(css, /height:\s*100dvh/)
  assert.match(css, /env\(safe-area-inset-bottom\)/)
  assert.match(css, /prefers-reduced-motion/)
  assert.doesNotMatch(css, /@import\s+url\(/i)
  assert.doesNotMatch(css, /https?:\/\//i)
})

test('app.js is self-contained, guards service worker registration and uses same-origin /api', () => {
  const js = read('app.js')
  assert.match(js, /window\.isSecureContext/)
  assert.match(js, /'serviceWorker' in navigator/)
  assert.match(js, /navigator\.serviceWorker\.register\('\/sw\.js'\)/)
  assert.match(js, /\/api\/snapshot/)
  assert.match(js, /\/api\/heartbeat/)
  assert.match(js, /与电脑 Orca 连接中断，正在重连…/)
  assert.match(js, /taskflow\.mobile\.theme/)
  assert.doesNotMatch(js, /https?:\/\//i, 'no external URLs in the mobile runtime')
  // The GitHub Issues glyph reuses the exact icons.ts path.
  const iconsTs = readFileSync(new URL('../src/ui/icons.ts', import.meta.url), 'utf8')
  const githubPath = /github:\s*\n?\s*'([^']+)'/.exec(iconsTs)?.[1]
  assert.ok(githubPath, 'icons.ts github path exists')
  assert.ok(js.includes(githubPath), 'mobile GitHub icon reuses icons.ts path')
})

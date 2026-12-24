import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  copyText,
  DEFAULT_MOBILE_WEB_PORT,
  legacyCopyText,
  MOBILE_WEB_POLL_TIMEOUT_TEXT,
  MOBILE_WEB_STOP_PENDING_TEXT,
  mobileAddressKindLabel,
  mobileOffNotice,
  mobileStateSettled,
  mobileStatusView,
  normalizeMobileAddresses,
  pureMobileUrl,
  validateMobileWebPort,
} from '../src/ui/drawer.ts'
import type { MobileWebView } from '../src/protocol.ts'

function view(overrides: Partial<MobileWebView> = {}): MobileWebView {
  return {
    enabled: true,
    listening: true,
    port: 41744,
    configuredPort: 41744,
    addresses: [],
    ...overrides,
  }
}

test('validateMobileWebPort accepts 1024–65535 integers and rejects illegal values in Chinese', () => {
  assert.deepEqual(validateMobileWebPort('41744'), { ok: true, port: 41744 })
  assert.deepEqual(validateMobileWebPort(1024), { ok: true, port: 1024 })
  assert.deepEqual(validateMobileWebPort('65535'), { ok: true, port: 65535 })
  for (const bad of ['', '  ', '1023', '65536', '41744.5', 'abc', '-1', 0, 70000]) {
    const result = validateMobileWebPort(bad)
    assert.equal(result.ok, false, `${String(bad)} is rejected`)
    if (!result.ok) assert.match(result.message, /端口/)
  }
  assert.equal(validateMobileWebPort(String(DEFAULT_MOBILE_WEB_PORT)).ok, true)
})

test('pureMobileUrl strips query/hash and normalizes the trailing slash', () => {
  assert.equal(pureMobileUrl('http://192.168.1.20:41744'), 'http://192.168.1.20:41744/')
  assert.equal(pureMobileUrl('http://192.168.1.20:41744/'), 'http://192.168.1.20:41744/')
  assert.equal(pureMobileUrl('http://100.64.0.5:41744/?token=secret#x'), 'http://100.64.0.5:41744/')
  assert.equal(pureMobileUrl('   '), '')
})

test('address normalization labels LAN/Tailscale and never exposes 0.0.0.0', () => {
  assert.equal(mobileAddressKindLabel('lan'), '局域网')
  assert.equal(mobileAddressKindLabel('tailscale'), 'Tailscale')
  const list = normalizeMobileAddresses([
    { url: 'http://192.168.1.20:41744/', kind: 'lan', label: 'Wi-Fi' },
    { url: 'http://100.64.0.5:41744/', kind: 'tailscale', label: '' },
    { url: 'http://0.0.0.0:41744/', kind: 'lan', label: 'wildcard' },
    { url: 'http://192.168.1.20:41744/', kind: 'lan', label: 'dup' },
    { url: '  ', kind: 'lan', label: '' },
  ])
  assert.deepEqual(list, [
    { url: 'http://192.168.1.20:41744/', kind: 'lan', label: 'Wi-Fi' },
    { url: 'http://100.64.0.5:41744/', kind: 'tailscale', label: 'Tailscale' },
  ])
  assert.deepEqual(normalizeMobileAddresses(undefined), [])
})

test('mobileStatusView reports actual port, port fallback, errors and closed/pending states', () => {
  assert.deepEqual(mobileStatusView(view(), { enabled: true }), {
    tone: 'ok',
    text: '已开启，实际端口 41744',
  })
  const shifted = mobileStatusView(view({ port: 41745, configuredPort: 41744 }), { enabled: true })
  assert.equal(shifted.tone, 'ok')
  assert.match(shifted.text, /已开启，实际端口 41745/)
  assert.match(shifted.text, /已自动顺延/)
  const occupied = mobileStatusView(view({ listening: false, port: null, error: '10 个候选端口全被占用' }), {
    enabled: true,
  })
  assert.deepEqual(occupied, { tone: 'error', text: '10 个候选端口全被占用' })
  assert.deepEqual(mobileStatusView(view({ enabled: false, listening: false, port: null }), { enabled: false }), {
    tone: 'info',
    text: '已关闭',
  })
  assert.deepEqual(mobileStatusView(view({ enabled: false, listening: false, port: null }), { enabled: true }), {
    tone: 'pending',
    text: '已开启开关，保存配置后生效',
  })
  assert.deepEqual(mobileStatusView(view(), { enabled: true, applying: true }), {
    tone: 'pending',
    text: '正在应用配置…',
  })
})

test('mobileStatusView surfaces a clear timeout notice without hiding real errors', () => {
  assert.deepEqual(
    mobileStatusView(view({ enabled: true, listening: false, port: null }), { enabled: true, timedOut: true }),
    { tone: 'info', text: MOBILE_WEB_POLL_TIMEOUT_TEXT },
  )
  assert.deepEqual(
    mobileStatusView(view({ listening: false, port: null, error: '10 个候选端口全被占用' }), {
      enabled: true,
      timedOut: true,
    }),
    { tone: 'error', text: '10 个候选端口全被占用' },
  )
  assert.deepEqual(
    mobileStatusView(view(), { enabled: true, timedOut: true }),
    { tone: 'ok', text: '已开启，实际端口 41744' },
  )
})

test('mobileOffNotice keeps the stop-on-save hint visible only while a listener is still up', () => {
  assert.equal(mobileOffNotice(view(), false), MOBILE_WEB_STOP_PENDING_TEXT)
  assert.equal(mobileOffNotice(view(), true), null)
  assert.equal(mobileOffNotice(view({ enabled: false, listening: false, port: null }), false), null)
  assert.equal(mobileOffNotice(null, false), null)
})

test('mobileStateSettled waits for the saved enable/port state to land', () => {
  assert.equal(mobileStateSettled(view(), true, 41744), true)
  assert.equal(mobileStateSettled(view({ listening: false, error: '端口全被占用' }), true, 41744), true)
  assert.equal(mobileStateSettled(view({ enabled: false, listening: false }), true, 41744), false)
  assert.equal(mobileStateSettled(view({ configuredPort: 41745 }), true, 41744), false)
  assert.equal(mobileStateSettled(view({ enabled: false, listening: false, port: null }), false, 41744), true)
  assert.equal(mobileStateSettled(view(), false, 41744), false)
})

test('copyText uses the async clipboard first and falls back to execCommand on failure or absence', async () => {
  const written: string[] = []
  const ok = await copyText('http://192.168.1.20:41744/', {
    clipboard: {
      writeText: async (text) => {
        written.push(text)
      },
    },
    legacyCopy: () => false,
  })
  assert.equal(ok, true)
  assert.deepEqual(written, ['http://192.168.1.20:41744/'])

  let legacyCalls = 0
  const fallback = await copyText('http://192.168.1.20:41744/', {
    clipboard: {
      writeText: async () => {
        throw new Error('insecure context')
      },
    },
    legacyCopy: () => {
      legacyCalls += 1
      return true
    },
  })
  assert.equal(fallback, true)
  assert.equal(legacyCalls, 1)

  const noClipboard = await copyText('http://192.168.1.20:41744/', {
    clipboard: null,
    legacyCopy: () => {
      legacyCalls += 1
      return false
    },
  })
  assert.equal(noClipboard, false)
  assert.equal(legacyCalls, 2)
})

test('legacyCopyText creates a temporary textarea and reports execCommand failure cleanly', () => {
  const appended: unknown[] = []
  let removed = 0
  const previousDocument = (globalThis as { document?: unknown }).document
  ;(globalThis as { document?: unknown }).document = {
    createElement: () => ({
      value: '',
      style: {} as Record<string, string>,
      setAttribute: () => undefined,
      focus: () => undefined,
      select: () => undefined,
      remove: () => {
        removed += 1
      },
    }),
    body: {
      appendChild: (element: unknown) => {
        appended.push(element)
      },
    },
    execCommand: (command: string) => command === 'copy',
  }
  try {
    assert.equal(legacyCopyText('http://192.168.1.20:41744/'), true)
    assert.equal(appended.length, 1)
    assert.equal(removed, 1)
  } finally {
    ;(globalThis as { document?: unknown }).document = previousDocument
  }
})

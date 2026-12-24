import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renderQrSvg } from '../src/mobile-qr.ts'

function viewBox(svg: string): { total: number; width: number } {
  const match = /viewBox="0 0 (\d+) \1" width="(\d+)"/.exec(svg)
  assert.ok(match, 'svg carries a square viewBox and width')
  return { total: Number(match[1]), width: Number(match[2]) }
}

test('renderQrSvg emits a complete deterministic SVG with defaults', () => {
  const svg = renderQrSvg('http://192.168.1.20:41744')
  assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'))
  assert.ok(svg.endsWith('</svg>'))
  assert.ok(svg.includes('shape-rendering="crispEdges"'))
  assert.ok(svg.includes('fill="#ffffff"'))
  assert.ok(svg.includes('fill="#111827"'))
  const box = viewBox(svg)
  // A 25-byte URL fits version 2 (25 modules) + quiet zone 2 on each side, moduleSize 4.
  assert.equal(box.total, 29)
  assert.equal(box.width, 116)
  assert.equal(renderQrSvg('http://192.168.1.20:41744'), svg)
})

test('renderQrSvg honors custom options and grows versions for long URLs up to 200 chars', () => {
  const custom = renderQrSvg('http://acme.test', {
    ecc: 'L',
    moduleSize: 6,
    quietZone: 4,
    dark: '#0f172a',
    light: '#f8fafc',
  })
  assert.ok(custom.includes('fill="#f8fafc"'))
  assert.ok(custom.includes('fill="#0f172a"'))
  const box = viewBox(custom)
  assert.equal(box.total, 21 + 8)
  assert.equal(box.width, box.total * 6)

  const url200 = `http://192.168.1.20:41744/${'a'.repeat(200 - 'http://192.168.1.20:41744/'.length)}`
  assert.equal(url200.length, 200)
  const medium = renderQrSvg(url200, { ecc: 'M' })
  const low = renderQrSvg(url200, { ecc: 'L' })
  // 200 bytes needs version 10 under M (57 modules) and fits in version 9 under L (53 modules).
  assert.equal(viewBox(medium).total, 57 + 4)
  assert.equal(viewBox(low).total, 53 + 4)
  assert.ok(medium.length > 1000)
})

test('renderQrSvg rejects empty, non-string and over-capacity input clearly', () => {
  assert.throws(() => renderQrSvg(''), /不能为空/)
  assert.throws(() => renderQrSvg(null as never), /必须是字符串/)
  assert.throws(() => renderQrSvg('x'.repeat(400), { ecc: 'M' }), /内容过长/)
  assert.throws(() => renderQrSvg('http://a.test', { ecc: 'H' as never }), /纠错等级/)
  assert.throws(() => renderQrSvg('http://a.test', { moduleSize: 0 }), /moduleSize/)
  assert.throws(() => renderQrSvg('http://a.test', { quietZone: -1 }), /quietZone/)
})

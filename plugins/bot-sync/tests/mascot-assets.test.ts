import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { relativeLuminance, resolveMascotSvg, tintMascotSvg } from '../src/core/mascot-assets.ts'

/** Original placeholder artwork: the same two placeholders Orca's own Mascots carry, nothing copied. */
function placeholderSvg(label: string): string {
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">',
    '<rect width="64" height="64" rx="12" fill="var(--avatar-bg,#b3dbf4)"/>',
    '<circle cx="32" cy="32" r="14" fill="none" stroke="#18181b" stroke-width="var(--avatar-rim,0)"/>',
    `<text x="32" y="38" text-anchor="middle" font-size="12">${label}</text>`,
    '</svg>',
  ].join('')
}

interface AssetsFixture {
  root: string
  cleanup: () => void
}

/** A throwaway install tree: `<root>/app.asar.unpacked/out/renderer/assets`. */
function makeAssets(unpacked: Record<string, string>, asar: Record<string, string> = {}): AssetsFixture {
  const root = mkdtempSync(join(tmpdir(), 'bot-sync-mascot-'))
  const unpackedDir = join(root, 'app.asar.unpacked', 'out', 'renderer', 'assets')
  const asarDir = join(root, 'app.asar', 'out', 'renderer', 'assets')
  for (const [name, content] of Object.entries(unpacked)) {
    mkdirSync(unpackedDir, { recursive: true })
    writeFileSync(join(unpackedDir, name), content)
  }
  for (const [name, content] of Object.entries(asar)) {
    mkdirSync(asarDir, { recursive: true })
    writeFileSync(join(asarDir, name), content)
  }
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test('a Mascot is found by id whatever the bundler hash is', () => {
  const first = makeAssets({ 'R3-aBcD1234.svg': placeholderSvg('R3') })
  try {
    const svg = resolveMascotSvg('R3', null, first.root)
    assert.ok(svg)
    assert.match(svg, /<svg/)
    assert.match(svg, /fill="#b3dbf4"/, 'the default background is applied')
  } finally {
    first.cleanup()
  }

  // A different build produces a different hash; the resolver must not remember the first name.
  const second = makeAssets({ 'R3-zZ9_y-8.svg': placeholderSvg('R3') })
  try {
    assert.ok(resolveMascotSvg('R3', null, second.root))
  } finally {
    second.cleanup()
  }
})

test('the packed app.asar folder is the fallback when nothing is unpacked', () => {
  const fixture = makeAssets({}, { 'D1-abc12345.svg': placeholderSvg('D1') })
  try {
    const svg = resolveMascotSvg('D1', null, fixture.root)
    assert.ok(svg)
    assert.match(svg, /D1/)
  } finally {
    fixture.cleanup()
  }
})

test('a missing install folder answers null instead of throwing', () => {
  const fixture = makeAssets({ 'A1-abc.svg': placeholderSvg('A1') })
  try {
    assert.equal(resolveMascotSvg('A1', null, join(fixture.root, 'nowhere')), null)
    assert.equal(resolveMascotSvg('A1', null, null), null)
  } finally {
    fixture.cleanup()
  }
})

test('the id and colour whitelists refuse anything unexpected', () => {
  const fixture = makeAssets({
    'A1-abc.svg': placeholderSvg('A1'),
    'a1-lower.svg': placeholderSvg('lower'),
    'A1-traversal.svg': placeholderSvg('A1'),
  })
  try {
    assert.equal(resolveMascotSvg('A1', null, fixture.root) !== null, true)
    assert.equal(resolveMascotSvg('a1', null, fixture.root), null, 'the id is case sensitive')
    assert.equal(resolveMascotSvg('../A1', null, fixture.root), null)
    assert.equal(resolveMascotSvg('A1\n', null, fixture.root), null)
    assert.equal(resolveMascotSvg('', null, fixture.root), null)
    assert.equal(resolveMascotSvg(42, null, fixture.root), null)
    assert.equal(resolveMascotSvg('A1', 'red', fixture.root), null)
    assert.equal(resolveMascotSvg('A1', '#12345', fixture.root), null)
    assert.equal(resolveMascotSvg('A1', '#1234567', fixture.root), null)
    assert.equal(resolveMascotSvg('A1', '#12345g', fixture.root), null)
    assert.equal(resolveMascotSvg('A1', ' #123456', fixture.root), null)
    assert.equal(resolveMascotSvg('A1', '#ABCDEF', fixture.root) !== null, true, 'upper case hex is fine')
  } finally {
    fixture.cleanup()
  }
})

test('the Bot colour tints the background and a deep colour turns the rim on', () => {
  const light = tintMascotSvg(placeholderSvg('A1'), '#f4c4cf')
  assert.match(light, /fill="#f4c4cf"/)
  assert.match(light, /stroke-width="var\(--avatar-rim,0\)"/, 'a pale colour keeps the rim off')

  const dark = tintMascotSvg(placeholderSvg('A1'), '#101010')
  assert.match(dark, /fill="#101010"/)
  assert.match(dark, /stroke-width="1"/, 'a deep colour turns the light rim on')

  assert.ok(relativeLuminance('#b3dbf4') > 0.18)
  assert.ok(relativeLuminance('#101010') < 0.18)
})

test('an oversized or empty asset is refused rather than sent to the panel', () => {
  const huge = `<svg>${'x'.repeat(256 * 1024)}</svg>`
  const fixture = makeAssets({ 'B1-huge.svg': huge, 'C1-empty.svg': '' })
  try {
    assert.equal(resolveMascotSvg('B1', null, fixture.root), null)
    assert.equal(resolveMascotSvg('C1', null, fixture.root), null)
  } finally {
    fixture.cleanup()
  }
})

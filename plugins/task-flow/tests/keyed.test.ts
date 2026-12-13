import assert from 'node:assert/strict'
import { test } from 'node:test'
import { KEY_ATTR, patchKeyedList, type KeyedItem } from '../src/ui/keyed.ts'

/**
 * A hand-rolled micro-DOM that implements exactly the surface `patchKeyedList` uses
 * (`children`/`firstChild`/`nextSibling`/`parentNode`/`insertBefore`/`replaceChild`/`removeChild`/
 * `getAttribute`/`setAttribute`). It lets a unit test prove the keyed patcher reuses unchanged nodes
 * — the guarantee that keeps a lane's scroll container and decoded avatar `<img>` alive across a
 * data refresh — without a browser or jsdom.
 */
class MockNode {
  children: MockNode[] = []
  parent: MockNode | null = null
  attrs = new Map<string, string>()
  html = ''

  get firstChild(): MockNode | null {
    return this.children[0] ?? null
  }
  get nextSibling(): MockNode | null {
    if (!this.parent) return null
    const i = this.parent.children.indexOf(this)
    return this.parent.children[i + 1] ?? null
  }
  get parentNode(): MockNode | null {
    return this.parent
  }
  getAttribute(name: string): string | null {
    return this.attrs.has(name) ? (this.attrs.get(name) as string) : null
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value)
  }
  insertBefore(node: MockNode, reference: MockNode | null): MockNode {
    if (node.parent) node.parent.removeChild(node)
    const index = reference ? this.children.indexOf(reference) : this.children.length
    if (index < 0) throw new Error('insertBefore: reference is not a child')
    this.children.splice(index, 0, node)
    node.parent = this
    return node
  }
  appendChild(node: MockNode): MockNode {
    return this.insertBefore(node, null)
  }
  replaceChild(next: MockNode, previous: MockNode): MockNode {
    const index = this.children.indexOf(previous)
    if (index < 0) throw new Error('replaceChild: previous is not a child')
    if (next.parent) next.parent.removeChild(next)
    this.children[index] = next
    next.parent = this
    previous.parent = null
    return previous
  }
  removeChild(node: MockNode): MockNode {
    const index = this.children.indexOf(node)
    if (index >= 0) this.children.splice(index, 1)
    node.parent = null
    return node
  }
}

const dom = (node: MockNode): HTMLElement => node as unknown as HTMLElement
const keyOf = (node: MockNode): string | null => node.getAttribute(KEY_ATTR)

function makeFactory(): { create: (html: string) => HTMLElement; nodes: MockNode[] } {
  const nodes: MockNode[] = []
  const create = (html: string): HTMLElement => {
    const node = new MockNode()
    node.html = html
    nodes.push(node)
    return dom(node)
  }
  return { create, nodes }
}

test('a repeated identical snapshot reuses every card node (scroll/avatars survive)', () => {
  const parent = new MockNode()
  const { create } = makeFactory()
  const items: KeyedItem[] = [
    { key: 'a', html: 'A1' },
    { key: 'b', html: 'B1' },
  ]
  patchKeyedList(dom(parent), items, create)
  const [firstA, firstB] = parent.children
  assert.deepEqual(parent.children.map(keyOf), ['a', 'b'])

  const stats = patchKeyedList(dom(parent), items, create)
  assert.equal(stats.created, 0, 'no node is created for an unchanged card')
  assert.equal(stats.updated, 0, 'no node is replaced for an unchanged card')
  assert.equal(parent.children[0], firstA, 'the first card keeps its DOM node')
  assert.equal(parent.children[1], firstB, 'the second card keeps its DOM node')
})

test('only the card whose HTML changed is replaced; the others keep their nodes', () => {
  const parent = new MockNode()
  const { create } = makeFactory()
  patchKeyedList(dom(parent), [
    { key: 'a', html: 'A1' },
    { key: 'b', html: 'B1' },
  ], create)
  const [firstA, firstB] = parent.children

  const stats = patchKeyedList(dom(parent), [
    { key: 'a', html: 'A1' },
    { key: 'b', html: 'B2' },
  ], create)
  assert.equal(stats.updated, 1, 'exactly one card was re-rendered')
  assert.equal(parent.children[0], firstA, 'the unchanged card is not touched')
  assert.notEqual(parent.children[1], firstB, 'the changed card is a fresh node')
  assert.equal((parent.children[1] as MockNode).html, 'B2')
})

test('adding, reordering and removing cards patches the list by key without a full rebuild', () => {
  const parent = new MockNode()
  const { create } = makeFactory()
  patchKeyedList(dom(parent), [
    { key: 'a', html: 'A' },
    { key: 'b', html: 'B' },
    { key: 'c', html: 'C' },
  ], create)
  const a = parent.children[0]

  // Reorder to [c, a], add d, and drop b.
  const stats = patchKeyedList(dom(parent), [
    { key: 'c', html: 'C' },
    { key: 'a', html: 'A' },
    { key: 'd', html: 'D' },
  ], create)
  assert.deepEqual(parent.children.map(keyOf), ['c', 'a', 'd'])
  assert.equal(parent.children[1], a, 'the still-present card a is moved, not recreated')
  assert.equal(stats.created, 1, 'only the new card d was created')
  assert.equal(stats.removed, 1, 'the removed card b was dropped')
})

test('the scroll container node is never replaced, so its scrollTop is stable', () => {
  // A body holds a list; only the list's children are patched, never the body/list themselves.
  const body = new MockNode()
  const list = new MockNode()
  body.appendChild(list)
  const { create } = makeFactory()

  patchKeyedList(dom(list), [{ key: 'a', html: 'A1' }], create)
  patchKeyedList(dom(list), [{ key: 'a', html: 'A2' }, { key: 'b', html: 'B1' }], create)

  assert.equal(body.children[0], list, 'the scroll body still references the very same list node')
  assert.deepEqual(list.children.map(keyOf), ['a', 'b'])
})

/**
 * Tests for canon-entity views, descriptor-driven forms, and focusVolumeId contract.
 * Covers, (P2 slice) and ADDENDUM contract.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import { SPECS, ENUMS } from '../../../plugins/novel-workbench/runtime/core/src/story-schema.mjs'
import { validateRecord } from '../../../plugins/novel-workbench/runtime/core/src/story-validate.mjs'
import { createMiniReact } from './workbench-v2-harness.mjs'

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../..')
const CLIENT_DIR = resolve(REPO_ROOT, 'client')

/**
 * Load the canon-entity client scope with dependencies into a simulated environment.
 */
function loadCanonScope(mini = createMiniReact()) {
  const React = mini.react
  const h = React.createElement
  const files = [
    'constants.js',
    'runtime.js',
    'styles.js',
    'ui.js',
    'views/craft-presets.js', 'views/canon-entity.js',
  ]
  const src = files.map((file) => readFileSync(resolve(CLIENT_DIR, file), 'utf8')).join('\n')
  const factory = new Function(
    'React',
    'h',
    src + '\nreturn { clientYamlSpecForPath, specDisplayName, CanonEntityView, CANON_FORMS, getByPath, setByPath, SelectField, TextArea, canonEntityOptions, stripLabelGloss }\n'
  )
  return { ...factory(React, h), mini }
}

/**
 * Helper to recursively collect all declared dot-paths from Host SPECS.
 */
function collectSpecPaths(fieldsObj, prefix = '') {
  const paths = []
  for (const [key, desc] of Object.entries(fieldsObj || {})) {
    const full = prefix ? `${prefix}.${key}` : key
    paths.push(full)
    if (desc && desc.kind === 'object' && desc.fields) {
      paths.push(...collectSpecPaths(desc.fields, full))
    } else if (desc && desc.kind === 'array' && desc.items) {
      if (desc.items.kind === 'object' && desc.items.fields) {
        paths.push(...collectSpecPaths(desc.items.fields, full))
      }
    }
  }
  return paths.sort()
}

/**
 * Helper to recursively collect all declared dot-paths from CANON_FORMS descriptors.
 */
function collectFormPaths(descriptors, prefix = '') {
  const paths = []
  for (const item of descriptors || []) {
    const full = prefix ? `${prefix}.${item.path}` : item.path
    paths.push(full)
    if (item.kind === 'object' && Array.isArray(item.fields)) {
      paths.push(...collectFormPaths(item.fields, full))
    } else if (item.kind === 'collection' && Array.isArray(item.itemFields)) {
      paths.push(...collectFormPaths(item.itemFields, full))
    }
  }
  return paths.sort()
}

// ── ① clientYamlSpecForPath 路径覆盖 ─────────────────────────────────────────

test('① clientYamlSpecForPath covers book, world, relations, blueprint and all entity types', () => {
  const { clientYamlSpecForPath } = loadCanonScope()
  assert.equal(clientYamlSpecForPath('canon/book.yaml'), 'book')
  assert.equal(clientYamlSpecForPath('canon/book.yml'), 'book')
  assert.equal(clientYamlSpecForPath('canon/world.yaml'), 'world')
  assert.equal(clientYamlSpecForPath('canon/relations.yaml'), 'relations')
  assert.equal(clientYamlSpecForPath('01_novel/outlines/blueprint.yaml'), 'blueprint')
  assert.equal(clientYamlSpecForPath('works/p1/canon/entities/char_demo_lead.yaml'), 'character')
  assert.equal(clientYamlSpecForPath('canon/entities/faction_tian.yaml'), 'faction')
  assert.equal(clientYamlSpecForPath('canon/entities/loc_city.yaml'), 'location')
  assert.equal(clientYamlSpecForPath('canon/entities/item_ring.yaml'), 'item')
  assert.equal(clientYamlSpecForPath('canon/entities/art_sword.yaml'), 'technique')
  assert.equal(clientYamlSpecForPath('canon/foreshadowing/fs_secret.yaml'), 'foreshadowing')
  assert.equal(clientYamlSpecForPath('unknown/path.txt'), null)
})

// ── ② 描述符表与 Host SPECS 对齐 ─────────────────────────────────────────────

test('② CANON_FORMS descriptor table aligns with Host SPECS across all 10 specs', () => {
  const { CANON_FORMS } = loadCanonScope()
  assert.ok(CANON_FORMS, 'CANON_FORMS must be exposed')

  const canonSpecs = [
    'book',
    'world',
    'relations',
    'blueprint',
    'character',
    'faction',
    'location',
    'item',
    'technique',
    'foreshadowing',
  ]

  for (const specName of canonSpecs) {
    const spec = SPECS[specName]
    assert.ok(spec, `Host SPECS must declare ${specName}`)
    const formDescriptors = CANON_FORMS[specName]
    assert.ok(Array.isArray(formDescriptors), `CANON_FORMS must declare descriptors for ${specName}`)

    const expectedPaths = collectSpecPaths(spec.fields)
    const actualPaths = collectFormPaths(formDescriptors)

    assert.deepEqual(
      actualPaths,
      expectedPaths,
      `Spec ${specName} fields must match Host SPECS without omission or drift`
    )
  }
})

// ── ③ spec 渲染路径内无 JSON.stringify ──────────────────────────────────────

test('③ spec render path contains NO JSON.stringify calls', () => {
  const canonSource = readFileSync(resolve(CLIENT_DIR, 'views/canon-entity.js'), 'utf8')

  // Bound the body by the next top-level declaration rather than a hardcoded end, so
  // the scope tightens automatically if a helper is added after it. The sibling
  // relational-lens block this used to also scan was removed, so the form render path
  // is now the whole surface.
  const renderSpecIndex = canonSource.indexOf('const renderSpecFields =')
  assert.notEqual(renderSpecIndex, -1, 'renderSpecFields must exist')
  const nextTopLevelDecl = canonSource.indexOf('\n  const ', renderSpecIndex + 1)
  const renderSpecBody = canonSource.slice(renderSpecIndex, nextTopLevelDecl === -1 ? undefined : nextTopLevelDecl)

  assert.ok(
    !renderSpecBody.includes('JSON.stringify'),
    'renderSpecFields (including default fallback) must not contain JSON.stringify'
  )
})

// ── ④ world 渲染 rules 四字段与 progression 四字段 ────────────────────────

test('④ world renders rules 4 fields and progression stages 4 fields', () => {
  const { CANON_FORMS, stripLabelGloss } = loadCanonScope()
  const worldForm = CANON_FORMS.world

  const rulesField = worldForm.find((f) => f.path === 'rules')
  assert.ok(rulesField, 'world must declare rules collection')
  assert.equal(rulesField.kind, 'collection')
  const rulePaths = rulesField.itemFields.map((f) => f.path).sort()
  assert.deepEqual(rulePaths, ['boundary', 'category', 'id', 'statement'])
  // The rule's identifier reaches no surface. Frame 06 headed each card with `rule_1`,
  // and the author ruled that out: an id they neither chose nor can act on. The
  // descriptor stays declared (the Host Spec requires the key) but renders no row.
  const idField = rulesField.itemFields.find((f) => f.path === 'id')
  assert.equal(idField.hidden, true, 'the rule id renders nowhere — not as a card head, not as a field row')

  // Frame 06 names this dropdown 分类 — the bare noun, like every other label on the
  // frame. The descriptor carries the JSON key as a gloss for discoverability in the
  // source; `stripLabelGloss` removes it at render, so the noun itself must be 分类.
  const category = rulesField.itemFields.find((f) => f.path === 'category')
  assert.equal(stripLabelGloss(category.label), '分类', 'the category dropdown is labelled 分类, as the frame draws it')

  const progField = worldForm.find((f) => f.path === 'progression')
  assert.ok(progField, 'world must declare progression collection')
  assert.equal(progField.kind, 'collection')
  const stagesField = progField.itemFields.find((f) => f.path === 'stages')
  assert.ok(stagesField, 'progression must declare stages collection')
  const stagePaths = stagesField.itemFields.map((f) => f.path).sort()
  assert.deepEqual(stagePaths, ['breakthrough_cost', 'name', 'rank', 'unlocked_options'])

  // Frame 06 split each rule card into two unequal columns, and the author found it too
  // cramped to write in: at their 1929px window 法则陈述's box was 548px wide but only
  // 58px tall, so a two-row statement already scrolled. The card is a stacked form now —
  // one full-width field per line, every one of them labelled.
  assert.equal(rulesField.cardLayout, 'stacked', 'the rule card body is one full-width field per line')
  const statement = rulesField.itemFields.find((f) => f.path === 'statement')
  const boundary = rulesField.itemFields.find((f) => f.path === 'boundary')
  for (const field of [statement, boundary]) {
    assert.equal(field.rows, 4, `${field.path} is a prose box, not the frame's two-line slot`)
    assert.equal(field.lead, undefined, 'no cell claims a column of a split body any more')
    assert.equal(field.hideLabel, undefined, 'every field carries its own label now')
  }
  // 边界与例外 used to render its box with an empty label slot, which is why the author
  // could not tell what the box was for.
  assert.equal(stripLabelGloss(boundary.label), '边界与例外', 'the third box is labelled now')
  // Frame 06's 成长阶梯 table draws nothing beneath itself — the last ink above the
  // panel's bottom border (y 640) is the table's final row at y 627. The hint belongs
  // to frame 20's 境界阶梯 alone, so carrying it here printed a line the frame omits.
  assert.equal(stagesField.hint, undefined, 'frame 06 draws no hint under the 成长阶梯 table')
})

// ── ⑤ relations 渲染 4 必填 + 7 可选 ────────────────────────────────────────

test('⑤ relations renders 4 required + 7 optional fields with human-readable decorator', () => {
  const { CANON_FORMS } = loadCanonScope()
  const relationsForm = CANON_FORMS.relations

  const relsField = relationsForm.find((f) => f.path === 'relations')
  assert.ok(relsField, 'relations must declare relations collection')
  assert.equal(relsField.kind, 'collection')

  const relPaths = relsField.itemFields.map((f) => f.path).sort()
  const expectedPaths = [
    'direction',
    'from',
    'id',
    'label',
    'plot_function',
    'rationale',
    'sentiment',
    'strength',
    'summary',
    'to',
    'type',
  ]
  assert.deepEqual(relPaths, expectedPaths, 'relations must contain exactly 4 required + 7 optional fields')

  // Check decorate function exists for summary header
  assert.equal(typeof relsField.decorate, 'function', 'relations must provide decorate function for readable header')
  const summaryLine = relsField.decorate(
    { from: 'char_chen', to: 'char_lin', type: 'alliance', sentiment: 'positive', direction: 'mutual' },
    new Map([['char_chen', '沈砚'], ['char_lin', '林小满']])
  )
  assert.match(summaryLine, /沈砚/)
  assert.match(summaryLine, /林小满/)
  assert.match(summaryLine, /同盟/)
  assert.match(summaryLine, /正面/)
})

// ── ⑥ SelectField 对未知当前值追加选项 ───────────────────────────────────────

test('⑥ SelectField appends unknown current value as option with （当前） label', () => {
  const { SelectField, mini } = loadCanonScope()
  const options = [
    { value: 'protagonist', label: '主角' },
    { value: 'supporting', label: '重要配角' },
  ]

  // Known value: no duplicate or extra
  const knownTree = SelectField({
    label: '定位',
    value: 'supporting',
    options,
    onChange: () => {},
  })
  const knownOptions = knownTree.children.map((c) => ({ value: c.props.value, text: c.children[0] }))
  assert.equal(knownOptions.length, 2)
  assert.equal(knownOptions[1].value, 'supporting')

  // Unknown value: appended
  const customRole = '重生者 / 早期加密资产玩家'
  const unknownTree = SelectField({
    label: '定位',
    value: customRole,
    options,
    onChange: () => {},
  })
  const unknownOptions = unknownTree.children.map((c) => ({ value: c.props.value, text: c.children[0] }))
  assert.equal(unknownOptions.length, 3)
  const lastOption = unknownOptions[unknownOptions.length - 1]
  assert.equal(lastOption.value, customRole)
  assert.equal(lastOption.text, `${customRole}（当前）`)
})

// ── ⑦ 表单容器可滚动 ────────────────────────────────────────────────────────

test('⑦ every canon record form body is its own scroll container', () => {
  const canonSource = readFileSync(resolve(CLIENT_DIR, 'views/canon-entity.js'), 'utf8')

  // The record layer mounts under Pane flush, whose body is overflow: hidden. Measured
  // live before this fix: the pane body scrolled 1425px of content inside 630px with
  // overflow hidden, and the form below it carried no overflow rule at all, so a record
  // taller than the pane could not be reached by the wheel. Every branch that draws
  // fields is therefore the bounded flex item that scrolls.
  const expected = [
    "className: 'flex-1 min-h-0 overflow-y-auto p-5 space-y-5'",
    "className: 'flex-1 min-h-0 overflow-y-auto space-y-5'",
    "className: 'flex-1 min-h-0 overflow-y-auto p-4'",
  ]
  for (const branch of expected) {
    assert.ok(canonSource.includes(branch), 'a form branch is not a scroll container: ' + branch)
  }
  // Three forms share the same body now: the two-panel entity record (角色/势力/空间/
  // 道具/功法 all draw the same left panel), the 伏笔档案 panel inside its bordered
  // card, and the relations form. Frame 10 draws those panels as bordered cards whose
  // bodies scroll, so the scroll owner is the body rather than the two-column row
  // that used to carry it.
  assert.equal(canonSource.split("className: 'flex-1 min-h-0 overflow-y-auto p-5 space-y-5'").length - 1, 3)
  assert.doesNotMatch(canonSource, /className: 'dn-canon-form/)
})

// ── ⑧ 路径写回 setByPath 嵌套赋值与 Host validateRecord 验证 ─────────────────

test('⑧ setByPath writes deep paths immutably and passes Host validateRecord', () => {
  const { setByPath, getByPath } = loadCanonScope()

  // 1. Immutable deep set
  const initial = { title: '测试作品', writing_constraints: { taboo: ['旧禁忌'] } }
  const updated = setByPath(initial, 'writing_constraints.taboo', ['禁忌一', '禁忌二'])
  assert.notEqual(initial, updated, 'setByPath must be immutable')
  assert.deepEqual(initial.writing_constraints.taboo, ['旧禁忌'])
  assert.deepEqual(getByPath(updated, 'writing_constraints.taboo'), ['禁忌一', '禁忌二'])
  assert.equal(updated.title, '测试作品')

  // 2. Validate full book.yaml record produced via setByPath against Host validateRecord
  let bookData = {
    schema: 'novel.book.v2',
    title: '十年首手',
  }
  bookData = setByPath(bookData, 'subtitle', '副标题')
  bookData = setByPath(bookData, 'premise', '一段长长的前提叙述')
  bookData = setByPath(bookData, 'genre', '都市商战')
  bookData = setByPath(bookData, 'audience', '青年')
  bookData = setByPath(bookData, 'strategic_spine', '战略脊柱')
  bookData = setByPath(bookData, 'reader_promises', ['承诺A', '承诺B'])
  bookData = setByPath(bookData, 'selling_points', ['卖点1'])
  bookData = setByPath(bookData, 'continuity_notes', ['设定条目1', '设定条目2'])
  bookData = setByPath(bookData, 'writing_constraints.taboo', ['不圣母', '不后宫'])

  const issues = validateRecord('book', bookData)
  const errors = issues.filter((i) => i.severity === 'error')
  assert.deepEqual(errors, [], `book record constructed via setByPath must pass validateRecord with 0 errors: ${JSON.stringify(errors)}`)
})

// ── ⑨ focusVolumeId 契约与 blueprint 锚定高亮 ───────────────────────────────

test('⑨ CanonEntityView accepts focusVolumeId, marks data-dn-volume-item, and highlights focused volume', () => {
  const { CANON_FORMS } = loadCanonScope()
  const canonSource = readFileSync(resolve(CLIENT_DIR, 'views/canon-entity.js'), 'utf8')

  // 1. CanonEntityView accepts focusVolumeId prop
  assert.match(
    canonSource,
    /function CanonEntityView\(\s*\{[^}]*focusVolumeId\s*=\s*null[^}]*\}\s*\)/,
    'CanonEntityView must accept focusVolumeId with default null'
  )

  // 2. useEffect keyed on [formData, focusVolumeId]
  assert.match(
    canonSource,
    /React\.useEffect\(\s*\(\)\s*=>[\s\S]*?,\s*\[formData,\s*focusVolumeId\]\s*\)/,
    'blueprint volume scroll/focus effect must be keyed on [formData, focusVolumeId]'
  )

  // 3. Markings: data-dn-volume-item and is-focused class
  assert.match(
    canonSource,
    /data-dn-volume-item/,
    'rendered blueprint volume elements must carry data-dn-volume-item'
  )
  assert.match(
    canonSource,
    /is-focused/,
    'focused volume element must carry is-focused class'
  )
})

// ── ⑩ resolveProtagonist 容错 ────────────────────────────────────────────────

test('⑩ resolveProtagonist matches /protagonist|主角/ and reports clear message when missing', () => {
  const canonSource = readFileSync(resolve(CLIENT_DIR, 'views/canon-entity.js'), 'utf8')
  assert.match(
    canonSource,
    /\/protagonist\|主角\/\.test/,
    'resolveProtagonist must match both "protagonist" and "主角" in role'
  )
  assert.match(
    canonSource,
    /请在角色档案里把 role 设为 protagonist/,
    'status warning must ask to set role to protagonist'
  )
})

// ── ⑪ mini-React 真实执行验证 focusVolumeId 解析与高亮标记 ─────────────────

test('⑪ CanonEntityView renders blueprint volumes with mini-React and marks is-focused on target volume', async () => {
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = async (url) => {
      const payload = {
        version: '1',
        data: {
          schema: 'novel.blueprint.v2',
          volumes: [
            { id: 'vol_1', order: 1, status: 'active', title: '第一卷' },
            { id: 'vol_2', order: 2, status: 'planned', title: '第二卷' },
          ],
        },
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () => JSON.stringify(payload),
        json: async () => payload,
      }
    }

    const { CanonEntityView } = loadCanonScope(mini)
    const tree = await mini.render(
      mini.react.createElement(CanonEntityView, {
        project: { path: 'works/test', bible_summary: { entities: [] } },
        filePath: '01_novel/outlines/blueprint.yaml',
        focusVolumeId: 'vol_2',
      })
    )

    assert.ok(tree, 'CanonEntityView must render a component tree')
    const volumeItems = mini.collect(tree, (node) => Boolean(node.props && node.props['data-dn-volume-item']))
    assert.equal(volumeItems.length, 2, 'must render two volume items with data-dn-volume-item')

    const item1 = volumeItems.find((node) => node.props['data-dn-volume-item'] === 'vol_1')
    const item2 = volumeItems.find((node) => node.props['data-dn-volume-item'] === 'vol_2')
    assert.ok(item1, 'item1 exists')
    assert.ok(item2, 'item2 exists')

    assert.ok(!item1.props.className.includes('is-focused'), 'vol_1 must not be marked is-focused')
    assert.ok(item2.props.className.includes('is-focused'), 'vol_2 must be marked is-focused')

    // The volume card is the one undecorated collection that is NOT stacked, so it keeps
    // the head text the shared path composes from the identifier and the title. The
    // 世界法则 card dropped that head, and only that card may.
    const item1Text = mini.collect(item1, (node) => typeof node.text === 'string').map((node) => node.text)
    assert.ok(item1Text.includes('vol_1 (第一卷)'), 'an undecorated non-stacked card keeps its identifier head')
  } finally {
    globalThis.fetch = originalFetch
  }
})

// ── ⑫ 分卷固定不增删（非目标） ────────────────────────────────────────

test('⑫ blueprint is editable field by field but offers NO volume add/delete control (non-goal)', async () => {
  // Creating or deleting a volume changes chapter assignment and the uniqueness of
  // `order`, which the plan keeps on a separate acceptance line. A "+ 新增分卷" the
  // writer can press would silently break a contract this slice may not change.
  const { CANON_FORMS } = loadCanonScope()
  const volumes = CANON_FORMS.blueprint.find((desc) => desc.path === 'volumes')
  assert.equal(volumes.fixedCount, true, 'the volumes collection must declare itself fixed-count')
  assert.equal(volumes.makeItem, undefined, 'a fixed-count collection must not carry a factory for new rows')
  // The collections the plan DOES require to be addable must stay addable.
  for (const path of ['rules', 'relations']) {
    const descriptor = Object.values(CANON_FORMS).flat()
      .find((desc) => desc.path === path && desc.kind === 'collection')
    assert.ok(descriptor, `${path} collection must exist`)
    assert.notEqual(descriptor.fixedCount, true, `${path} must keep its add control`)
  }

  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    const payload = {
      version: '1',
      data: {
        schema: 'novel.blueprint.v2',
        volumes: [
          { id: 'vol_1', order: 1, status: 'active', title: '第一卷', summary: '', narrative_goal: '', ending_hook: '', climax_payoff: null },
          { id: 'vol_2', order: 2, status: 'planned', title: '第二卷', summary: '', narrative_goal: '', ending_hook: '', climax_payoff: null },
        ],
      },
    }
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(payload),
      json: async () => payload,
    })

    const { CanonEntityView } = loadCanonScope(mini)
    const tree = await mini.render(
      mini.react.createElement(CanonEntityView, {
        project: { path: 'works/test', bible_summary: { entities: [] } },
        filePath: '01_novel/outlines/blueprint.yaml',
      })
    )

    const texts = mini.collect(tree, (node) => Boolean(node.props && typeof node.props.children === 'string'))
      .map((node) => node.props.children)
    assert.equal(texts.some((text) => String(text).startsWith('+ 新增分卷')), false, 'no add-volume control')
    assert.equal(texts.some((text) => text === '删除'), false, 'no delete-volume control')
    // The fields stay editable: the count is fixed, the content is not.
    assert.equal(texts.some((text) => String(text).includes('叙事目标')), true, 'volume fields must still render')
    assert.equal(texts.some((text) => String(text).includes('高潮兑现')), true, 'climax_payoff must still render')
  } finally {
    globalThis.fetch = originalFetch
  }
})

// ── ⑬ U2 引用字段改为实体选择器（P5） ──────────────────────────
//
// The five cross-file reference fields were free text while `entity_select`
// already existed. They must now offer candidates filtered by the ID prefix the
// contract names, and they must keep free input: the contract does not enforce
// these as foreign keys, so a historical value pointing at a deleted or
// hand-written id has to stay editable rather than be silently dropped.

/** The six reference fields and the prefix their candidates are restricted to. */
const ENTITY_SELECT_FIELDS = [
  { spec: 'faction', path: 'leader_id', prefix: 'char' },
  { spec: 'faction', path: 'headquarters_id', prefix: 'loc' },
  { spec: 'location', path: 'parent_location_id', prefix: 'loc' },
  { spec: 'location', path: 'controlling_faction_id', prefix: 'faction' },
  { spec: 'item', path: 'initial_owner', prefix: 'char' },
  { spec: 'foreshadowing', path: 'related_entity_ids', prefix: null },
]

test('⑬a the six cross-file reference fields declare an entity selector kind with the contract ID prefix', () => {
  const { CANON_FORMS } = loadCanonScope()

  for (const entry of ENTITY_SELECT_FIELDS) {
    const descriptor = CANON_FORMS[entry.spec].find((desc) => desc.path === entry.path)
    assert.ok(descriptor, `${entry.spec}.${entry.path} must be declared`)
    assert.equal(
      descriptor.kind,
      entry.prefix === null ? 'entity_select_multi' : 'entity_select',
      `${entry.spec}.${entry.path} must be an entity selector, not free text`
    )
    assert.equal(
      descriptor.entityPrefix ?? null,
      entry.prefix,
      `${entry.spec}.${entry.path} must restrict candidates to the ${entry.prefix ?? 'all'} prefix`
    )
  }

  // The plan's own evidence line for the fallback is `canon-entity.js:143-146`,
  // but the effective `SelectField` implementation lives in `client/ui.js`
  // (`ui.js:142-154`). Assert the fallback that keeps historical data editable.
  const uiSource = readFileSync(resolve(CLIENT_DIR, 'ui.js'), 'utf8')
  assert.match(uiSource, /（当前）/, 'SelectField must keep rendering an unknown current value as an extra option')
})

test('⑬b canonEntityOptions filters candidates by ID prefix and sorts them by id', () => {
  const { canonEntityOptions } = loadCanonScope()
  const entities = [
    { id: 'loc_capital', name: '王都' },
    { id: 'char_demo_lead', name: '沈砚' },
    { id: 'faction_tian', name: '天机阁' },
    { id: 'char_lin', name: '林小满' },
    { id: 'item_ring', name: '储物戒' },
  ]

  const characters = canonEntityOptions(entities, 'char')
  assert.deepEqual(characters.map((option) => option.value), ['char_demo_lead', 'char_lin'])
  assert.equal(characters[0].label, '沈砚 (char_demo_lead)')

  assert.deepEqual(canonEntityOptions(entities, 'loc').map((option) => option.value), ['loc_capital'])
  assert.deepEqual(canonEntityOptions(entities, 'faction').map((option) => option.value), ['faction_tian'])
  assert.deepEqual(
    canonEntityOptions(entities, null).map((option) => option.value),
    ['char_demo_lead', 'char_lin', 'faction_tian', 'item_ring', 'loc_capital'],
    'an unprefixed selector offers every entity'
  )

  // Degenerate inputs must not throw: a partial catalogue is normal.
  assert.deepEqual(canonEntityOptions(null, 'char'), [])
  assert.deepEqual(canonEntityOptions([null, {}, { id: 7 }], 'char'), [])
})

test('⑬c the entity selector keeps free input and preserves an out-of-candidate current value', async () => {
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    const payload = {
      version: '1',
      data: {
        schema: 'novel.entity.faction.v2',
        id: 'faction_tian',
        type: 'faction',
        name: '天机阁',
        aliases: [],
        tier: 'major',
        // A historical value the catalogue no longer carries: the field must
        // still render it and stay hand-editable.
        leader_id: 'char_departed_master',
        headquarters_id: null,
        description: '',
        goals: [],
      },
    }
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(payload),
      json: async () => payload,
    })

    const { CanonEntityView } = loadCanonScope(mini)
    const tree = await mini.render(
      mini.react.createElement(CanonEntityView, {
        project: {
          path: 'works/test',
          bible_summary: {
            entities: [
              { id: 'char_demo_lead', name: '沈砚', type: 'character' },
              { id: 'loc_capital', name: '王都', type: 'location' },
            ],
          },
        },
        filePath: 'canon/entities/faction_tian.yaml',
      })
    )

    // Frame 16 draws each reference field as an entity chip, not a dropdown beside a
    // free-text box. The candidate set and the free-entry guarantee both survive:
    // candidates come from a datalist and the chip's id input stays editable.
    const chips = mini.collect(tree, (node) => node.props && node.props['data-dn-entity-select'])
    assert.ok(chips.length >= 2, 'leader_id and headquarters_id must each render an entity chip field')

    // The lookup key is the form's own label, which frame 16 draws as 统领 — with
    // no JSON-key gloss beside it.
    const leaderChip = chips.find((node) => node.props['data-dn-entity-select'] === '统领')
    assert.ok(leaderChip, 'leader_id must render an entity chip field')
    const leaderOptions = mini.collect(
      leaderChip,
      (node) => node.type === 'option' && node.props && typeof node.props.value === 'string'
    ).map((node) => node.props.value)
    assert.ok(leaderOptions.includes('char_demo_lead'), 'leader_id candidates must include the character')
    assert.ok(!leaderOptions.includes('loc_capital'), 'leader_id candidates must exclude locations')

    // An out-of-candidate current value must still render as a chip carrying its own
    // id, rather than being dropped or snapped to the first candidate.
    const leaderValue = mini.collect(
      leaderChip,
      (node) => node.props && node.props['data-dn-entity-value'] === 'char_departed_master'
    )
    assert.equal(leaderValue.length, 1, 'an out-of-candidate current value stays shown as a chip')

    // Free input: each chip field keeps a text control bound to the same path — the
    // search box while empty, the id input once a value is shown — so a reference is
    // always hand-editable and a since-removed id can be corrected.
    const freeInputs = mini.collect(
      tree,
      (node) => node.type === 'input' && typeof node.props['aria-label'] === 'string'
        && node.props.list !== undefined
    )
    assert.ok(freeInputs.length >= 2, 'each reference chip field must keep an editable input')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('⑬h the completion counter never calls a freshly-added blank row complete', async () => {
  // Frame 20's amber strip names a field that is genuinely still empty. A collection
  // row is created with a generated id (and, for 世界法则, a default 分类), so a row the
  // author added but never typed into still contains values — counting those made
  // 世界法则 flip from 未完成 to 已完成 the instant the add button was pressed, and the
  // amber strip vanished while the row on screen was blank.
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    const payload = {
      version: '1',
      data: {
        schema: 'novel.world.v2',
        rules: [],
        progression: [{ track_name: '', stages: [] }],
      },
    }
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(payload),
      json: async () => payload,
    })

    const { CanonEntityView } = loadCanonScope(mini)
    // Keep the element: re-rendering must go through it, not through the rendered
    // tree, or the click's state update never reaches a new pass.
    const element = mini.react.createElement(CanonEntityView, {
      project: { path: 'works/test' },
      filePath: 'canon/world.yaml',
    })
    const tree = await mini.render(element)
    const readCounter = (node) => {
      const counter = mini.collect(node, (n) => n.props && n.props['data-dn-completion'])
      return counter[0].props['data-dn-completion'].split('/').map(Number)
    }
    assert.deepEqual(readCounter(tree), [0, 2], 'an empty 世界法则 counts as nothing filled')

    // Press the collection's add button and settle. The new row carries a generated id
    // and a default 分类, but the author has typed nothing.
    const addRule = mini.collect(tree, (node) => (
      node.type === 'button' && /新增法则/.test(mini.text(node))
    ))[0]
    assert.ok(addRule, 'the add-rule button renders')
    addRule.props.onClick()
    const after = await mini.render(element)

    assert.deepEqual(
      readCounter(after),
      [0, 2],
      'adding a blank row does not count as completing 世界法则',
    )
    const hint = mini.collect(after, (node) => node.props && node.props['data-dn-completion-hint'])
    assert.equal(hint.length, 1, `the amber strip still shows, got ${hint.length}`)
    assert.match(
      JSON.stringify(hint[0]),
      /世界法则/,
      `the strip still names 世界法则 as unfinished, got ${JSON.stringify(hint[0]).slice(0, 300)}`,
    )

    // Once the author actually writes the statement, the field counts.
    const statement = mini.collect(after, (node) => (
      node.type === 'textarea' && String((node.props || {}).className || '').includes('dn-input')
    ))[0]
    assert.ok(statement, 'the new row carries an editable statement cell')
    statement.props.onChange({ target: { value: '灵气浓度随月相涨落' } })
    const typed = await mini.render(element)
    assert.deepEqual(readCounter(typed), [1, 2], 'typing into the row completes the field')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('⑬e the completion counter never calls an empty nested block complete', async () => {
  // Frame 16 draws `6 / 7 已完成` and an amber strip naming a field that is genuinely
  // still empty. A nested object whose every child is empty renders as an empty block,
  // so counting the object itself as filled would make the counter claim a field is
  // complete while the panel visibly shows nothing — the counter and the strip would
  // then contradict the form.
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    const payload = {
      version: '1',
      data: {
        schema: 'novel.entity.character.v2',
        id: 'char_demo_lead',
        type: 'character',
        name: '沈砚',
        aliases: [],
        role: 'protagonist',
        // Present but wholly empty: the block renders, and every control inside is blank.
        profile: { appearance: '', personality: [], capabilities: [] },
        speech_style: '',
      },
    }
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(payload),
      json: async () => payload,
    })

    const { CanonEntityView } = loadCanonScope(mini)
    const tree = await mini.render(
      mini.react.createElement(CanonEntityView, {
        project: { path: 'works/test' },
        filePath: 'canon/entities/char_demo_lead.yaml',
      })
    )

    const counter = mini.collect(tree, (node) => node.props && node.props['data-dn-completion'])
    assert.equal(counter.length, 1, 'the counter renders')
    const [filled, total] = counter[0].props['data-dn-completion'].split('/').map(Number)
    assert.ok(total > 0, 'the denominator counts the editable fields')

    // The character spec's editable top-level fields are 姓名, 别名, 定位, 身份定位 and
    // 档案画像 (schema/id/type are readonly and excluded). Only 姓名 and 定位 carry a
    // value, so the empty 身份定位 and the empty nested 档案画像 must both be counted as
    // missing rather than as done. 立场 is not among them: it is derived from the relation
    // register, so the form has no control for it and nothing to count.
    assert.equal(filled, 2, 'only the genuinely filled fields count')
    assert.equal(total, 5, 'every editable top-level field is in the denominator')

    const hint = mini.collect(tree, (node) => node.props && node.props['data-dn-completion-hint'])
    assert.equal(hint.length, 1, 'the amber strip renders while something is missing')
    assert.match(mini.text(hint[0]), /未完成/, 'the strip names what is left')
    // The strip names a field that is genuinely empty, so it can never point at the
    // nested block as though it were done.
    assert.match(mini.text(hint[0]), /别名/, 'the strip names the first still-empty field')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('⑬q the profile tag fields are one row of chips that toggles on a second press', async () => {
  // The four profile fields are closed tag vocabularies, and the pool is the whole
  // control: pressing a chip selects it, pressing it again takes it back out. There
  // is deliberately no list under the pool — a tag drawn twice, once as a chip and
  // once as a row, makes the author check two places to answer "what does this
  // record say". A record written before the field became a list holds prose that
  // no chip can represent; it gets its own 其他 group so it stays visible and
  // removable instead of being silently kept in the file.
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    const payload = {
      version: '1',
      data: {
        schema: 'novel.entity.character.v2',
        id: 'char_demo_lead', type: 'character', name: '沈砚', aliases: [],
        role: 'protagonist', identity: '',
        profile: { appearance: '常年案牍的单薄体态', personality: ['谨慎'], capabilities: [] },
        speech_style: '',
      },
    }
    globalThis.fetch = async () => ({
      ok: true, status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(payload),
      json: async () => payload,
    })

    const { CanonEntityView } = loadCanonScope(mini)
    const element = mini.react.createElement(CanonEntityView, {
      project: { path: 'works/test' },
      filePath: 'canon/entities/char_demo_lead.yaml',
    })
    const tree = await mini.render(element)

    const groups = mini.collect(tree, (node) => node.props && node.props['data-dn-preset'])
    assert.deepEqual(
      groups.map((node) => node.props['data-dn-preset']).sort(),
      ['profile.appearance', 'profile.capabilities', 'profile.personality', 'profile.speech_style'],
      'every profile field offers a vocabulary',
    )

    const chips = mini.collect(tree, (node) => node.props && node.props['data-dn-preset-chip'])
    assert.ok(chips.length >= 150, `the pool is worth offering, got ${chips.length}`)
    const chip = (node, label) => mini.collect(node, (n) => (
      n.props && n.props['data-dn-preset-chip'] === label
    ))[0]

    // A chosen word stays in the pool and is drawn as selected, so the panel shows
    // the record's own tags without the author reading anywhere else.
    const chosen = chip(tree, '谨慎')
    assert.equal(chosen.props.disabled, undefined, 'a chosen word stays pressable — it is how you unchoose it')
    assert.equal(chosen.props['data-dn-tag-selected'], 'true')
    assert.match(chosen.props.className, /border-accent/)
    assert.match(chosen.props.title, /取消/)

    // There is no second list: the pool is the whole control. A row would repeat
    // what the chips already say and reintroduce a place to type an off-pool word.
    assert.equal(
      mini.collect(tree, (n) => n.props && n.props.className === 'dn-list-input').length,
      0,
      'a tag field offers no text box — a word outside the pool must not get in',
    )
    assert.equal(
      mini.collect(tree, (n) => n.props && n.props['data-dn-list-tag'] !== undefined).length,
      0,
      'a tag field draws no separate row list — the chips are the record',
    )

    // The prose this record was written with is not in any pool, so it is drawn as
    // a selected chip of its own rather than dropped from view.
    const outside = chip(tree, '常年案牍的单薄体态')
    assert.ok(outside, 'a value from outside the pool stays visible')
    assert.equal(outside.props['data-dn-tag-selected'], 'true')
    const outsideGroups = mini.collect(tree, (n) => n.props && n.props['data-dn-preset-group'])
    assert.ok(
      outsideGroups.some((n) => n.props['data-dn-preset-group'] === '其他'),
      'and it is filed under its own group, got ' + JSON.stringify(outsideGroups.map((n) => n.props['data-dn-preset-group'])),
    )

    // The record's own tags are pinned above the pool, because at 94 words a field
    // the answer to "what does this character say" must not be somewhere in the
    // middle of the scroll. The count is on the row so an empty field says so.
    const pinned = mini.collect(tree, (n) => n.props && n.props['data-dn-preset-selected'] !== undefined)
    assert.equal(pinned.length, 4, 'each profile field pins its own selected row')
    const appearanceRow = pinned.find((n) => n.props['data-dn-preset-selected'] === '1')
    assert.ok(appearanceRow, 'appearance holds one tag and the row says so')
    assert.equal(chip(appearanceRow, '常年案牍的单薄体态').props['data-dn-tag-selected'], 'true')

    // Every group is a folding header, so the pool costs one line per group until
    // it is asked for. The chips stay in the tree under a hidden box, which is what
    // makes folding cheap: display:none takes no height.
    const headers = mini.collect(tree, (n) => n.props && n.props['data-dn-preset-group-header'])
    assert.ok(headers.length >= 30, `every group is a header, got ${headers.length}`)
    const header = (node, name) => mini.collect(node, (n) => (
      n.props && n.props['data-dn-preset-group-header'] === name
    ))[0]
    // A folded group still has to say whether it holds part of this character.
    // The header carries the count and the accent, so the answer is visible with
    // every group closed rather than only after opening them one by one.
    const chosenHeaders = mini.collect(tree, (n) => (
      n.props && n.props['data-dn-preset-group-chosen'] && n.props['data-dn-preset-group-chosen'] !== '0'
    ))
    assert.ok(chosenHeaders.length >= 1, 'a group holding a selected tag is marked')
    for (const node of chosenHeaders) {
      assert.ok(
        /text-accent/.test(String(node.props.className)),
        'and it is drawn in the accent, got ' + String(node.props.className),
      )
    }
    // The mark counts only the record's own tags, so a group that holds none
    // stays unmarked — otherwise every header would light up and mean nothing.
    const emptyHeader = header(tree, '身形体态')
    assert.equal(emptyHeader.props['data-dn-preset-group-chosen'], '0')
    assert.ok(!/text-accent/.test(String(emptyHeader.props.className)), 'an untouched group stays muted')

    const folded = header(tree, '处世态度')
    assert.equal(folded.props['aria-expanded'], 'false', 'a group starts folded')
    folded.props.onClick()
    const openedTree = await mini.render(element)
    assert.equal(
      header(openedTree, '处世态度').props['aria-expanded'], 'true',
      'pressing a group header opens it',
    )

    // The filter narrows every group at once; a group with no match drops out.
    const filter = mini.collect(tree, (n) => n.props && n.props['data-dn-preset-filter'] !== undefined)[0]
    assert.ok(filter, 'each field offers a filter')
    filter.props.onChange({ target: { value: '谨' } })
    const searched = await mini.render(element)
    const visible = mini.collect(searched, (n) => n.props && n.props['data-dn-preset-chip'])
    assert.ok(
      visible.some((n) => n.props['data-dn-preset-chip'] === '谨慎'),
      'a search keeps the chips that match',
    )
    assert.ok(
      !visible.some((n) => n.props['data-dn-preset-chip'] === '魁梧'),
      'and the ones that do not match are gone rather than merely hidden',
    )

    const fresh = chip(tree, '外冷内热')
    assert.equal(fresh.props['data-dn-tag-selected'], 'false')
    fresh.props.onClick()
    const after = await mini.render(element)
    assert.equal(chip(after, '外冷内热').props['data-dn-tag-selected'], 'true', 'pressing an unused chip selects it')

    // Pressing the same chip again removes it — the tag is revocable.
    chip(after, '外冷内热').props.onClick()
    const undone = await mini.render(element)
    assert.equal(chip(undone, '外冷内热').props['data-dn-tag-selected'], 'false', 'pressing a chosen chip takes it back out')

    // The off-pool value is removable the same way, which is the point of showing it.
    chip(undone, '常年案牍的单薄体态').props.onClick()
    const cleared = await mini.render(element)
    assert.equal(
      mini.collect(cleared, (n) => n.props && n.props['data-dn-preset-chip'] === '常年案牍的单薄体态').length,
      0,
      'the legacy value is gone once removed',
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('⑬d related_entity_ids renders as the record\'s own chip list with a dashed add row', async () => {
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    const payload = {
      version: '1',
      data: {
        schema: 'novel.foreshadowing.v2',
        id: 'fs_secret',
        title: '断剑的来历',
        description: '沈砚在旧战场拾得断剑',
        priority: 'high',
        category: 'mystery',
        related_entity_ids: ['char_demo_lead'],
        target: { expected_before_chapter: 12 },
        declared_not_planted: true,
      },
    }
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(payload),
      json: async () => payload,
    })

    const { CanonEntityView } = loadCanonScope(mini)
    const tree = await mini.render(
      mini.react.createElement(CanonEntityView, {
        project: {
          path: 'works/test',
          bible_summary: {
            entities: [
              { id: 'char_demo_lead', name: '沈砚', type: 'character' },
              { id: 'loc_capital', name: '王都', type: 'location' },
              { id: 'faction_tian', name: '天机阁', type: 'faction' },
            ],
          },
        },
        filePath: 'canon/foreshadowing/fs_secret.yaml',
      })
    )

    // Frame 15 (docs/design/stitch/15-item-art-foreshadowing-forms.html) draws
    // 关联实体 as "a list of two entity chips … closed by a dashed add row" — the
    // record's OWN references, not a toggle grid over every entity in the work. The
    // grid grew with the cast rather than with the record, so the field read as a
    // picker instead of as the thread's related entities. The candidate ids stay
    // reachable through the chip's datalist, asserted below.
    const chips = mini.collect(tree, (node) => Boolean(node.props && node.props['data-dn-entity-value']))
    assert.deepEqual(chips.map((node) => node.props['data-dn-entity-value']), ['char_demo_lead'],
      'only the ids the record actually holds are drawn as chips')
    const addRow = mini.collect(tree, (node) => Boolean(node.props && node.props['data-dn-entity-chip-add']))
    assert.equal(addRow.length, 1, 'the list is closed by the dashed add row')
    assert.match(mini.text(addRow[0]), /关联新实体/, 'the dashed row names the action the frame draws')
    // Every entity is still a candidate: the datalist the chip input reads carries
    // all three ids, so an unrelated entity can still be added.
    const list = mini.collect(tree, (node) => Boolean(node.props && node.props['data-dn-entity-chip-list']))[0]
    assert.ok(list, 'the chips live in the entity chip list')
    const options = mini.collect(list, (node) => node.type === 'option')
    assert.deepEqual(options.map((node) => node.props.value).sort(),
      ['char_demo_lead', 'faction_tian', 'loc_capital'],
      'every entity stays offered as a candidate for the next chip')
  } finally {
    globalThis.fetch = originalFetch
  }
})


test('⑬n a resolved foreshadowing never also reports the blocking warning', async () => {
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    // The Host's summary register row carries `state` but no per-stage `events`
    // list (`story-index-v2.mjs` builds it from id/text/…/state/description only).
    // `isBlocking` was `!hasEvents && !isDeclared`, so it was true for every thread
    // without a declaration — including a thread the Ledger had already resolved.
    // The panel then printed 已闭合 and "⚠️ 阻断告警：未铺设且未声明 … 当前全书尚无任何
    // 事件提及此伏笔" side by side: two mutually exclusive verdicts, one screen.
    const payload = {
      version: '1',
      data: {
        schema: 'novel.foreshadowing.v2',
        id: 'fs_closed',
        title: '已经回收的伏笔',
        description: '第三章埋设，第九章回收',
        priority: 'high',
        category: 'mystery',
        related_entity_ids: [],
        target: { expected_before_chapter: 9 },
        declared_not_planted: false,
      },
    }
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(payload),
      json: async () => payload,
    })

    const { CanonEntityView } = loadCanonScope(mini)
    const tree = await mini.render(
      mini.react.createElement(CanonEntityView, {
        project: {
          path: 'works/test',
          bible_summary: {
            entities: [],
            // the lifecycle state reaches this panel through the summary.
            foreshadowing: [{ id: 'fs_closed', text: '已经回收的伏笔', state: 'resolved', declared_not_planted: false }],
          },
        },
        filePath: 'canon/foreshadowing/fs_closed.yaml',
      })
    )

    const texts = mini.collect(tree, (node) => node.props && typeof node.props.children === 'string')
      .map((node) => String(node.props.children))
    assert.equal(texts.some((text) => text.includes('已闭合')), true, 'a resolved thread is reported as closed')
    assert.equal(
      texts.some((text) => text.includes('阻断告警')),
      false,
      'a thread the Ledger resolved must not also be reported as blocking',
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('⑬f the field count badge renders only on the panel frame 20 draws it on', async () => {
  // Frame 20 draws two stacked panels: 道具器物 carries the completion counter, and
  // 功法秘籍 carries "a small muted badge reading 11 个字段". Only the second has the
  // badge, so a spec that is not drawn with one must not render it — the badge was
  // previously emitted for every spec, which put a control on the 道具器物 panel that
  // the mockup does not draw.
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    const payload = {
      version: '1',
      data: {
        schema: 'novel.entity.item.v2',
        id: 'item_black_notebook',
        type: 'item',
        name: '黑色硬壳本',
        aliases: [],
        tier: 'mortal',
        category: 'legacy',
        initial_owner: null,
        capabilities: [],
        constraints: [],
        description: '',
        status: 'active',
      },
    }
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(payload),
      json: async () => payload,
    })

    const { CanonEntityView, CANON_FORMS } = loadCanonScope(mini)
    const tree = await mini.render(
      mini.react.createElement(CanonEntityView, {
        project: { path: 'works/test' },
        filePath: 'canon/entities/item_black_notebook.yaml',
      })
    )

    const badge = mini.collect(tree, (node) => node.props && node.props['data-dn-field-count'])
    assert.equal(badge.length, 0, 'the 道具器物 panel draws no field count badge')

    // And the panel the frame does draw it on still carries it, so the gate cannot be
    // satisfied by removing the badge everywhere.
    const artPayload = {
      version: '1',
      data: {
        schema: 'novel.entity.technique.v2',
        id: 'art_starfall_sword',
        type: 'technique',
        name: '落星剑诀',
        aliases: [],
        tier: 'heaven',
        practitioners: [],
        stages: [],
        cost: [],
        counter: [],
        description: '',
      },
    }
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(artPayload),
      json: async () => artPayload,
    })
    const artTree = await mini.render(
      mini.react.createElement(CanonEntityView, {
        project: { path: 'works/test' },
        filePath: 'canon/entities/art_starfall_sword.yaml',
      })
    )
    const artBadge = mini.collect(artTree, (node) => node.props && node.props['data-dn-field-count'])
    assert.equal(artBadge.length, 1, 'the 功法秘籍 panel carries the badge frame 20 draws')
    assert.equal(
      artBadge[0].props['data-dn-field-count'],
      String(CANON_FORMS.technique.filter((desc) => !desc.hidden).length),
      'the badge counts every field the panel draws, readonly rows included and hidden ones not',
    )

    // The counter is a different measure and still renders: it counts only what the
    // author can fill, while the badge (where drawn) counts every field the panel shows.
    const counter = mini.collect(tree, (node) => node.props && node.props['data-dn-completion'])
    assert.equal(counter.length, 1, 'the completion counter still renders')
    assert.equal(
      counter[0].props['data-dn-completion'].split('/')[1],
      String(CANON_FORMS.item.filter((desc) => desc.kind !== 'readonly').length),
      'the counter counts only the fields the author can fill',
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('⑬g the technique panel counts only the fields a writer can fill', async () => {
  // Frame 20: the 功法秘籍 panel carries "a small muted badge reading 11 个字段". The
  // spec does declare eleven fields, but three of them are Host bookkeeping the panel
  // deliberately does not draw: schema, type, and the record's own id — this panel *is*
  // the technique's own form, so a row printing 'technique' or 'art_starfall_sword'
  // tells the writer nothing the head card has not. The badge therefore reports the
  // eight fields that are actually fillable, and this test says so when a field is
  // added or dropped.
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    const payload = {
      version: '1',
      data: {
        schema: 'novel.entity.technique.v2',
        id: 'art_starfall_sword',
        type: 'technique',
        name: '落星剑诀',
        aliases: [],
        tier: 'heaven',
        practitioners: [],
        stages: [],
        cost: [],
        counter: [],
        description: '',
      },
    }
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(payload),
      json: async () => payload,
    })

    const { CanonEntityView } = loadCanonScope(mini)
    const tree = await mini.render(
      mini.react.createElement(CanonEntityView, {
        project: { path: 'works/test' },
        filePath: 'canon/entities/art_starfall_sword.yaml',
      })
    )
    const badge = mini.collect(tree, (node) => node.props && node.props['data-dn-field-count'])
    assert.equal(badge.length, 1, 'the technique panel carries a field count badge')
    assert.equal(badge[0].props['data-dn-field-count'], '8',
      'the panel shows 8 of the 11 declared fields: schema, type and the id are not drawn')
    assert.match(mini.text(badge[0]), /^8 个字段$/, 'and the badge reads it verbatim')

    // Frame 20 draws 境界阶梯 as a three-column table headed 阶次, 名称, 解锁能力.
    const table = mini.collect(tree, (node) => node.props && node.props['data-dn-collection-table'] === 'stages')
    assert.equal(table.length, 1, 'the technique stages render as a table')
    const headers = mini.collect(table[0], (node) => node.type === 'th').map((node) => mini.text(node))
    assert.deepEqual(headers.slice(0, 3), ['阶次', '名称', '解锁能力'], 'the three columns are headed as drawn')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('⑬i 修习者 is edited as entity chips, not as free text', async () => {
  // Frame 20: "a 修习者 list of two entity chips each with an indigo circle glyph, a
  // Chinese character name and a monospace char_ id, closed by a dashed add row". The
  // field stores entity ids — the 战力与资产 panel resolves them to find who practises
  // this technique — so a free-text list let one mistyped character break that lookup
  // with nothing on screen to show it had.
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    const payload = {
      version: '1',
      data: {
        schema: 'novel.entity.technique.v2',
        id: 'art_starfall_sword',
        type: 'technique',
        name: '落星剑诀',
        aliases: [],
        tier: 'heaven',
        practitioners: ['char_demo_lead', 'char_emperor'],
        stages: [],
        cost: [],
        counter: [],
        description: '',
      },
    }
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(payload),
      json: async () => payload,
    })

    const { CanonEntityView } = loadCanonScope(mini)
    const tree = await mini.render(
      mini.react.createElement(CanonEntityView, {
        project: {
          path: 'works/test',
          bible_summary: {
            entities: [
              { id: 'char_demo_lead', name: '沈砚', type: 'character' },
              { id: 'char_emperor', name: '大周皇帝', type: 'character' },
            ],
          },
        },
        filePath: 'canon/entities/art_starfall_sword.yaml',
      })
    )

    // The field renders as a chip list, one chip per stored id.
    const list = mini.collect(tree, (node) => node.props && node.props['data-dn-entity-chip-list'])
    assert.equal(list.length, 1, '修习者 renders as one chip list')
    const chips = mini.collect(list[0], (node) => node.props && node.props['data-dn-entity-value'])
    assert.deepEqual(
      chips.map((node) => node.props['data-dn-entity-value']),
      ['char_demo_lead', 'char_emperor'],
      'each stored id gets its own chip',
    )

    // Each chip names the person and carries the kind the glyph is coloured by.
    const chipText = chips.map((node) => mini.text(node))
    assert.ok(chipText.some((value) => value.includes('沈砚')), 'a chip shows the Chinese name')
    assert.ok(chipText.some((value) => value.includes('大周皇帝')), 'a chip shows the Chinese name')
    for (const chip of chips) {
      const glyph = mini.collect(chip, (node) => node.props && node.props['data-dn-chip-kind'])[0]
      assert.equal(glyph.props['data-dn-chip-kind'], 'character', 'a person chip is marked as a character')
    }
    // The id stays editable, so a since-removed reference can still be corrected — but
    // the input starts empty: the identifier it used to display is exactly the raw id the
    // chip is not allowed to print. The id itself rides on `data-dn-entity-value`.
    const ids = mini.collect(list[0], (node) => node.type === 'input' && String((node.props || {}).className || '').includes('dn-entity-chip-id'))
    assert.equal(ids.length, 2, 'each chip keeps an editable input')
    assert.ok(ids.every((node) => node.props.value === ''), 'no chip displays its raw id')
    // Asserted per chip, not on the whole list: the list also holds the candidate
    // datalist, whose option labels legitimately carry ids as search keys.
    assert.ok(
      chips.every((node) => !mini.text(node).includes('char_')),
      'a chip prints the Chinese name and no raw id',
    )

    // The dashed add row frame 20 draws closes the list.
    const add = mini.collect(list[0], (node) => node.props && node.props['data-dn-entity-chip-add'] !== undefined)
    assert.equal(add.length, 1, 'the list closes with a dashed add row')
    assert.match(mini.text(add[0]), /^\+ /, 'the add row is drawn as a dashed action')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('⑬j only the 伏笔 form still closes with a footer line', async () => {
  // Frames 16/20 closed each entity form with "a small muted footer line" about the
  // ids its reference fields store, and frame 12 drew a beside panel titled
  // 引用字段为什么必须是选择器. All of that prose is gone: the picker only ever offers
  // entities whose prefix matches the field, so the rule restated a guarantee the
  // control already keeps. Frame 22's rule stays — it says what the thread id must
  // MEAN, which no control can enforce. A spec the mockups draw no footer on must
  // not grow one either.
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  const HINTS = [
    '引用字段保存的是稳定的实体编号，改名不会断开引用',
    '引用字段为什么必须是选择器',
    '实体编号只使用小写字母与下划线',
  ]
  try {
    const cases = [
      ['canon/entities/faction_demo.yaml', { schema: 'novel.entity.faction.v2', id: 'faction_demo', type: 'faction', name: '万象宗' }, 'faction'],
      ['canon/entities/loc_zhongzhou.yaml', { schema: 'novel.entity.location.v2', id: 'loc_zhongzhou', type: 'location', name: '中州' }, 'location'],
      ['canon/entities/item_black_notebook.yaml', { schema: 'novel.entity.item.v2', id: 'item_black_notebook', type: 'item', name: '黑色硬壳本' }, 'item'],
      ['canon/entities/art_starfall_sword.yaml', { schema: 'novel.entity.technique.v2', id: 'art_starfall_sword', type: 'technique', name: '落星剑诀' }, 'technique'],
      ['canon/foreshadowing/fs_broken_sword.yaml', { schema: 'novel.foreshadowing.v2', id: 'fs_broken_sword', title: '断剑' }, 'foreshadowing'],
    ]
    const { CanonEntityView } = loadCanonScope(mini)
    for (const [filePath, data, spec] of cases) {
      const payload = { version: '1', data }
      globalThis.fetch = async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () => JSON.stringify(payload),
        json: async () => payload,
      })
      const tree = await mini.render(
        mini.react.createElement(CanonEntityView, { project: { path: 'works/test' }, filePath })
      )
      const text = mini.text(tree)
      for (const hint of HINTS) {
        assert.ok(!text.includes(hint), `${spec} no longer prints ${hint}`)
      }
      assert.equal(
        mini.collect(tree, (node) => node.props && node.props['data-dn-reference-panel'] !== undefined).length,
        0,
        `${spec} no longer draws the reference panel`,
      )
      const footer = mini.collect(tree, (node) => node.props && node.props['data-dn-form-footer'] !== undefined)
      if (spec === 'foreshadowing') {
        assert.equal(footer.length, 1, 'the 伏笔 form keeps its footer line')
        assert.equal(footer[0].props['data-dn-form-footer'], spec, 'the footer is keyed by its spec')
        assert.ok(mini.text(footer[0]).trim().length > 8, 'the footer carries a real sentence')
        assert.ok(!/[A-Za-z]/.test(mini.text(footer[0])), 'and it reads Chinese only')
      } else {
        assert.equal(footer.length, 0, `${spec} no longer closes with a footer line`)
      }
    }

    // A spec the mockups draw no footer on must not grow one.
    const bookPayload = { version: '1', data: { schema: 'novel.book.v2', title: '永夜行者' } }
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(bookPayload),
      json: async () => bookPayload,
    })
    const bookTree = await mini.render(
      mini.react.createElement(CanonEntityView, { project: { path: 'works/test' }, filePath: 'canon/book.yaml' })
    )
    assert.equal(
      mini.collect(bookTree, (node) => node.props && node.props['data-dn-form-footer'] !== undefined).length,
      0,
      'a form the mockups do not close with a footer stays without one',
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('⑬k both enum control families word an option the same way', async () => {
  // Frames 16/20 draw the option words without their English gloss: the 层级 control
  // reads 主要/次要/背景, and frame 20's dropdowns read "exactly one of the five labels
  // 凡品, 灵品, 法宝, 灵宝, 仙器". The gloss used to be stripped only on the segmented
  // path, so one panel printed `凡品 (mortal)` beside a segmented `主要`.
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    const payload = {
      version: '1',
      data: {
        schema: 'novel.entity.item.v2',
        id: 'item_black_notebook',
        type: 'item',
        name: '黑色硬壳本',
        aliases: [],
        tier: 'mortal',
        category: 'legacy',
        initial_owner: null,
        capabilities: [],
        constraints: [],
        description: '',
        status: 'active',
      },
    }
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(payload),
      json: async () => payload,
    })

    const { CanonEntityView } = loadCanonScope(mini)
    const tree = await mini.render(
      mini.react.createElement(CanonEntityView, {
        project: { path: 'works/test' },
        filePath: 'canon/entities/item_black_notebook.yaml',
      })
    )

    // The dropdowns frame 20 draws: 品阶 / 类别 / 状态.
    const options = mini.collect(tree, (node) => node.type === 'option').map((node) => mini.text(node))
    for (const expected of ['凡品', '灵品', '法宝', '灵宝', '仙器', '兵器', '防具', '器物', '消耗品', '传承', '可用', '沉寂', '受损', '已毁']) {
      assert.ok(options.includes(expected), `the dropdown offers the drawn label ${expected}`)
    }
    // No gloss survives into an option, which is what makes the two families agree.
    assert.equal(
      options.some((value) => /\([a-z_]+\)/.test(value)),
      false,
      `no option carries its English gloss, got ${JSON.stringify(options)}`,
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('⑬l the segmented 层级 control and a neighbouring dropdown use one wording rule', async () => {
  // The same decision — strip the gloss — has to hold for both control families, so
  // this mounts a faction (segmented 层级 + 世界归属) and asserts its segmented options
  // are the bare words frame 16 names.
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    const payload = {
      version: '1',
      data: {
        schema: 'novel.entity.faction.v2',
        id: 'faction_demo',
        type: 'faction',
        name: '万象宗',
        aliases: [],
        tier: 'major',
        leader_id: null,
        headquarters_id: null,
        goals: [],
        description: '',
      },
    }
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(payload),
      json: async () => payload,
    })

    const { CanonEntityView } = loadCanonScope(mini)
    const tree = await mini.render(
      mini.react.createElement(CanonEntityView, {
        project: { path: 'works/test' },
        filePath: 'canon/entities/faction_demo.yaml',
      })
    )
    const segmented = mini.collect(tree, (node) => node.props && node.props['data-dn-segmented-value'] !== undefined)
      .map((node) => mini.text(node).trim())
    assert.ok(segmented.includes('主要'), 'the 层级 control reads 主要')
    assert.ok(segmented.includes('次要'), 'the 层级 control reads 次要')
    assert.ok(segmented.includes('背景'), 'the 层级 control reads 背景')
    assert.equal(segmented.some((value) => value.includes('(')), false, 'no segmented option carries a gloss')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('⑬m the panel carries no second, disagreeing completeness signal', async () => {
  // The header used to print a 待补充 marker from a hand-written per-spec field list
  // (`faction` only required `name`) while the amber strip beneath it counted the
  // descriptor list (which requires `tier`/`description`/`goals` too). A faction with
  // a name and nothing else therefore showed no marker beside a strip reporting three
  // unfinished fields — two signals in one panel disagreeing. No mockup draws the
  // marker: frames 16/20's completeness surface is the counter plus the amber strip,
  // so the marker is removed rather than given a third source.
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    const payload = {
      version: '1',
      data: {
        schema: 'novel.entity.faction.v2',
        id: 'faction_demo',
        type: 'faction',
        // No name: the removed hand-written list flagged exactly this (`!formData.name`),
        // so this record is the one that used to print the marker.
        name: '',
        aliases: [],
        tier: 'major',
        leader_id: null,
        headquarters_id: null,
        goals: [],
        description: '',
      },
    }
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(payload),
      json: async () => payload,
    })

    const { CanonEntityView } = loadCanonScope(mini)
    const tree = await mini.render(
      mini.react.createElement(CanonEntityView, {
        project: { path: 'works/test' },
        filePath: 'canon/entities/faction_demo.yaml',
      })
    )

    // The strip frame 16 draws is present and names a genuinely empty field.
    const strip = mini.collect(tree, (node) => node.props && node.props['data-dn-completion-hint'] !== undefined)
    assert.equal(strip.length, 1, 'the amber completion strip renders')
    assert.ok(mini.text(strip[0]).includes('名称'), 'the strip names the empty 名称 field')

    // The header carries no 待补充 marker, even for the record the old list flagged.
    const rendered = mini.text(tree)
    assert.equal(rendered.includes('待补充'), false, 'no 待补充 marker competes with the strip')

    // The counter frame 16 draws is the single completeness surface.
    const counter = mini.collect(tree, (node) => node.props && node.props['data-dn-completion'] !== undefined)
    assert.equal(counter.length, 1, 'the completion counter renders')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('⑬o the rule card is a headless stacked form — no identifier, every field labelled', async () => {
  // Frame 06 headed each rule card with `rule_1` and split its body into two unequal
  // columns, measured card x 331..759 / body x 341..752 with 边界与例外's box starting
  // flush at x 590 under an empty label slot. The author ruled both out: the identifier
  // is plumbing they cannot act on, and the split left 法则陈述 a 548x58px box that
  // scrolled on a two-row statement while the third box was unidentifiable.
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    const payload = {
      version: '1',
      data: {
        schema: 'novel.world.v2',
        rules: [{ id: 'rule_1', statement: '永夜笼罩大地', category: 'physics_and_magic', boundary: '某些区域仍有微光' }],
        progression: [{ track_name: '', stages: [] }],
      },
    }
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(payload),
      json: async () => payload,
    })

    const { CanonEntityView } = loadCanonScope(mini)
    const tree = await mini.render(
      mini.react.createElement(CanonEntityView, {
        project: { path: 'works/test' },
        filePath: 'canon/world.yaml',
      })
    )

    const card = mini.collect(tree, (node) => (
      node.props && String(node.props.className || '').split(/\s+/).includes('dn-canon-collection-item')
    ))[0]
    assert.ok(card, 'the rule card renders')

    // The identifier is nowhere in the card — not in a head band, not as a readonly
    // row. `rule_1` is a key the author never chose; the card is what they wrote in it.
    assert.doesNotMatch(mini.text(card), /rule_1/, `no rule id reaches the card, got ${JSON.stringify(mini.text(card))}`)

    // The body carries the stacked marker, so the stylesheet gives each field the
    // card's full width instead of the uniform two-column grid.
    const body = mini.collect(card, (node) => (
      node.props && String(node.props.className || '').split(/\s+/).includes('dn-chapter-meta-list')
    ))[0]
    assert.ok(body, 'the card body grid renders')
    assert.ok(
      String(body.props.className).split(/\s+/).includes('is-stacked-rows'),
      `the rule card body is the stacked form, got ${body.props.className}`,
    )

    // Three rows, one per declared field, each carrying its own label. The id row is
    // absent — the descriptor is declared but hidden.
    const rows = mini.collect(card, (node) => (
      node.props && String(node.props.className || '').split(/\s+/).includes('dn-chapter-meta-row')
    ))
    assert.equal(rows.length, 3, `three field rows, got ${rows.length}`)
    const labels = mini.collect(card, (node) => node.type === 'dt').map((node) => mini.text(node))
    assert.deepEqual(
      labels,
      ['法则陈述', '分类', '边界与例外'],
      `every field is labelled, got ${JSON.stringify(labels)}`,
    )

    // Both prose boxes stay editable and bound to their own field.
    const textareas = mini.collect(card, (node) => node.type === 'textarea')
    assert.equal(textareas.length, 2, 'both 法则陈述 and 边界与例外 stay editable')
    assert.ok(
      textareas.some((node) => node.props.value === '某些区域仍有微光'),
      'the boundary value is bound to its own field, not to the statement',
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('⑬p only frame 20\'s 境界阶梯 states the 解锁能力 hint', async () => {
  // Frame 20's prompt asks for "a small muted hint line beneath the table" stating
  // that a 解锁能力 cell describes a newly opened behaviour rather than a numeric
  // bonus, and the frame draws it. Frame 06's 成长阶梯 prompt asks for no such line
  // and the frame draws none (its panel is blank between the last table row at y 627
  // and the bottom border at y 640), so sharing one constant printed a line the
  // frame omits.
  const { CANON_FORMS } = loadCanonScope()
  const HINT = '提示：解锁能力请描述新增的行为或能力，而非数值加成。'

  const techniqueStages = CANON_FORMS.technique.find((f) => f.path === 'stages')
  assert.equal(techniqueStages.hint, HINT, 'the technique table states the rule in the frame\'s own words')

  const progressionStages = CANON_FORMS.world
    .find((f) => f.path === 'progression').itemFields
    .find((f) => f.path === 'stages')
  assert.equal(progressionStages.hint, undefined, 'the 成长阶梯 table states nothing beneath itself')
})

test('⑬r the entity forms draw no raw identifier, path or enum', async () => {
  // The writer reads these panels; `char_demo_lead`, `novel.entity.faction.v2`,
  // `canon/entities/faction_*.yaml` and `mortal` are all plumbing. The form keeps
  // the fields, the labels and the pickers — only the machine words go.
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    const cases = [
      ['canon/entities/faction_demo.yaml', {
        schema: 'novel.entity.faction.v2', id: 'faction_demo', type: 'faction', name: '万象宗',
        tier: 'major', leader_id: 'char_demo_lead', headquarters_id: 'loc_zhongzhou',
      }, 'faction'],
      ['canon/entities/loc_zhongzhou.yaml', {
        schema: 'novel.entity.location.v2', id: 'loc_zhongzhou', type: 'location', name: '中州',
        world_scope: 'ancient', parent_location_id: 'loc_capital', controlling_faction_id: 'faction_demo',
      }, 'location'],
      ['canon/entities/item_black_notebook.yaml', {
        schema: 'novel.entity.item.v2', id: 'item_black_notebook', type: 'item', name: '黑色硬壳本',
        tier: 'mortal', category: 'tool',
      }, 'item'],
      ['canon/entities/art_starfall_sword.yaml', {
        schema: 'novel.entity.technique.v2', id: 'art_starfall_sword', type: 'technique', name: '落星剑诀',
        tier: 'heaven',
      }, 'technique'],
    ]

    const { CanonEntityView } = loadCanonScope(mini)
    for (const [filePath, data, spec] of cases) {
      const payload = { version: '1', data }
      globalThis.fetch = async () => ({
        ok: true, status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () => JSON.stringify(payload),
        json: async () => payload,
      })
      const tree = await mini.render(
        mini.react.createElement(CanonEntityView, { project: { path: 'works/test' }, filePath })
      )
      const text = mini.text(tree)

      // The record's own id is not a field the writer reads. `id` stays declared in
      // the spec — the descriptor table must name every field the Host validates —
      // but it is drawn as nothing.
      const rows = mini.collect(tree, (node) => node.type === 'dt').map((node) => mini.text(node))
      assert.equal(
        rows.some((label) => /ID$/.test(label.trim())),
        false,
        `${spec} draws no raw-id row (found: ${rows.filter((l) => /ID$/.test(l.trim())).join(', ')})`,
      )
      // No schema string, no file path, no bare lowercase enum token.
      assert.ok(!text.includes('novel.'), `${spec} never prints the schema`)
      assert.ok(!/canon\/|\.yaml/.test(text), `${spec} never prints a file path`)
      assert.ok(!/\b(ancient|mortal|spiritual|magic_treasure|artifact|divine|major|minor|background)\b/.test(text),
        `${spec} never prints a raw enum value`)
      // The reference pickers are still there, named in Chinese. 修习者 is the chip
      // list rather than the single-select chip field, so both families count.
      const pickers = mini.collect(tree, (node) => node.props
        && (node.props['data-dn-entity-select'] || node.props['data-dn-entity-chip-list']))
      assert.ok(pickers.length > 0, `${spec} still draws its reference pickers`)
    }
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('⑬s the reference pickers read Chinese only, and the faction form no longer explains them', async () => {
  // 统领 / 据点 / 上级空间 / 所属势力 are the drawn field names; the English parenthetical
  // the spec carried named the same field twice, once in a language the UI is not
  // written in. The footer rule is stated in Chinese for the same reason.
  const mini = createMiniReact()
  const scope = loadCanonScope(mini)
  const { CANON_FORMS } = scope
  const label = (spec, path) => CANON_FORMS[spec].find((f) => f.path === path).label

  // 统领 must stay exactly 统领: it is the key the chip is addressed by.
  assert.equal(label('faction', 'leader_id'), '统领')
  assert.equal(label('faction', 'headquarters_id'), '据点')
  assert.equal(label('location', 'parent_location_id'), '上级空间')
  assert.equal(label('location', 'controlling_faction_id'), '所属势力')
  assert.equal(label('faction', 'tier'), '层级')
  assert.equal(label('location', 'world_scope'), '世界范畴')

  // The rule the faction form used to close with is gone and nothing took its place:
  // the form must not explain its reference fields at all. The one surviving footer,
  // on the 伏笔 form, carries that form's own rule and is checked in ⑬j.
  const originalFetch = globalThis.fetch
  try {
    const payload = { version: '1', data: { schema: 'novel.entity.faction.v2', id: 'faction_x', type: 'faction', name: '万象宗' } }
    globalThis.fetch = async () => ({
      ok: true, status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(payload),
      json: async () => payload,
    })
    const tree = await mini.render(
      mini.react.createElement(scope.CanonEntityView, { project: { path: 'works/test' }, filePath: 'canon/entities/faction_x.yaml' })
    )
    const footer = mini.collect(tree, (node) => node.props && node.props['data-dn-form-footer'] !== undefined)
    assert.equal(footer.length, 0, 'the faction form no longer closes with a footer line')
    assert.ok(!/引用字段|实体编号/.test(mini.text(tree)), 'the faction form no longer explains its reference fields')
  } finally {
    globalThis.fetch = originalFetch
  }
})

// ── ⑬t 预置池接入设定表单 ────────────────────────────────────────────────────

test('⑬t 世界法则与成长阶梯表单给出预置，且插入的是完整条目', async () => {
  // These two forms used to open blank. Each now offers ready-made material from
  // `views/craft-presets.js`, and the point of the test is that a chip inserts a
  // WHOLE entry — a rule arrives with its category and boundary, a ladder with its
  // stages. A chip that filled only the visible box would leave the author a
  // half-formed record and the form would still be empty everywhere else.
  //
  // 伏笔 has no preset pool and must not grow one: a character trait is a property
  // that stands on its own, while a hook is a debt that only exists relative to what
  // this book will do later, so no library of hooks can be enumerated in advance.
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  const serve = (data) => {
    const payload = { version: '1', data }
    globalThis.fetch = async () => ({
      ok: true, status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(payload),
      json: async () => payload,
    })
  }
  const chip = (tree, label) => mini.collect(tree, (n) => (
    n.props && n.props['data-dn-preset-chip'] === label
  ))[0]
  try {
    const { CanonEntityView } = loadCanonScope(mini)

    // 世界法则: the chip must carry the statement, its category and its boundary.
    serve({ schema: 'novel.world.v2', rules: [], progression: { track_name: '', stages: [] } })
    const worldEl = mini.react.createElement(CanonEntityView, {
      project: { path: 'works/test' }, filePath: 'canon/world.yaml',
    })
    const worldTree = await mini.render(worldEl)
    const worldGroups = mini.collect(worldTree, (n) => n.props && n.props['data-dn-preset'])
    assert.deepEqual(worldGroups.map((n) => n.props['data-dn-preset']), ['rules', 'progression'],
      'the 世界法则 collection offers laws and the 成长阶梯 object offers ladders')
    const ruleChip = mini.collect(worldTree, (n) => n.props && n.props['data-dn-preset-chip'])[0]
    assert.ok(ruleChip, 'the rules collection offers at least one law')
    ruleChip.props.onClick()
    const withRule = await mini.render(worldEl)
    // The rules collection draws cards, not table rows, so the row count comes from
    // the card class both layouts share rather than from `data-dn-collection-row`.
    const ruleRows = mini.collect(withRule, (n) => n.props && typeof n.props.className === 'string'
      && n.props.className.includes('dn-canon-collection-item'))
    assert.equal(ruleRows.length, 1, 'pressing a law chip adds exactly one rule')
    const ruleText = mini.text(withRule)
    assert.ok(/等价|反噬|代价|法则|威压|灵气|灵根|气血|契约/.test(ruleText),
      'the inserted law carries its statement into the form')
    // The chip dims rather than offering to add the same law twice.
    assert.equal(chip(withRule, ruleChip.props['data-dn-preset-chip']).props.disabled, true,
      'a law already in the record is not offered again')

    // 成长阶梯: a ladder chip fills the track name AND its stages. The chip is looked
    // up inside the progression group, not by excluding the rule chip's label — the
    // rules collection offers dozens of laws, so the next chip in document order is
    // another law.
    const ladderTree = await mini.render(worldEl)
    const progressionGroup = mini.collect(ladderTree, (n) => (
      n.props && n.props['data-dn-preset'] === 'progression'
    ))[0]
    assert.ok(progressionGroup, 'the 成长阶梯 block carries its own preset group')
    const ladderChip = mini.collect(progressionGroup, (n) => n.props && n.props['data-dn-preset-chip'])[0]
    assert.ok(ladderChip, 'the 成长阶梯 block offers at least one ladder')
    ladderChip.props.onClick()
    const withLadder = await mini.render(worldEl)
    const stageRows = mini.collect(withLadder, (n) => n.props && n.props['data-dn-collection-table'] === 'stages')
    assert.equal(stageRows.length, 1, 'a ladder lands as the stages table')
    const ladderText = mini.text(withLadder)
    assert.ok(ladderText.includes('阶次'), 'the table is populated with the ladder stages')

    // 伏笔: the form offers no chip pool at all. Asserting the ABSENCE is the point —
    // the pool was deleted deliberately, and a re-added `presets:` key would put the
    // template library back on screen without failing anything else.
    serve({
      schema: 'novel.foreshadowing.v2', id: 'fs_x', title: '', description: '',
      priority: 'medium', category: 'mystery', related_entity_ids: [],
    })
    const fsEl = mini.react.createElement(CanonEntityView, {
      project: { path: 'works/test' }, filePath: 'canon/foreshadowing/fs_x.yaml',
    })
    const fsTree = await mini.render(fsEl)
    const fsChips = mini.collect(fsTree, (n) => n.props && n.props['data-dn-preset-chip'])
    assert.equal(fsChips.length, 0, 'the 伏笔 form offers no preset chips')

    // 「指向谁」is one of the three questions a hook must answer, so a record with no
    // entity must count as unfinished rather than silently saveable-but-wrong. The
    // strip names only the FIRST empty field (标题 here), so what is assertable is the
    // tally: 5 fields are still open. Dropping 关联实体 from the count would make the
    // form claim the record is closer to done than it is.
    const fsHint = mini.collect(fsTree, (n) => n.props && n.props['data-dn-completion-hint'])
    assert.equal(fsHint.length, 1, 'the 伏笔 form shows the completion strip')
    assert.match(mini.text(fsHint[0]), /5 项未完成/, 'an unlinked hook counts as unfinished')
  } finally {
    globalThis.fetch = originalFetch
  }
})

// ── ⑬u 角色页新建关联角色：关系边挂到当前角色，而非作品的第一主角 ─────────────

test('⑬u a character page files its new acquaintance under THAT character, not the lead', async () => {
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    // The work declares 洪溪苒 as its 第一主角 — the anchor the DIRECTORY layer uses.
    // The page under test is 洪霁霁's, so a correct implementation must ignore the
    // declaration and file the edge under 洪霁霁.
    const CHARACTER = {
      schema: 'novel.entity.character.v2',
      id: 'char_hong_jiji', type: 'character', name: '洪霁霁',
      role: 'protagonist', aliases: [],
      profile: { appearance: '', personality: [], capabilities: [], speech_style: '' },
    }
    const RELATIONS = {
      schema: 'novel.relations.v2',
      relations: [{ id: 'rel_xiran_jiji', from: 'char_hong_xiran', to: 'char_hong_jiji', type: 'family' }],
    }
    const saves = []
    globalThis.fetch = async (url, options) => {
      const method = (options && options.method) || 'GET'
      const asJson = (data) => ({
        ok: true, status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () => JSON.stringify(data),
        json: async () => data,
      })
      if (method === 'POST') {
        const body = JSON.parse(options.body)
        saves.push(body)
        // The first call previews and mints the confirm token; the second applies.
        return asJson({ confirm_token: 'WRITE ' + body.files.length + ' FILES' })
      }
      const decoded = decodeURIComponent(String(url))
      if (decoded.includes('relations.yaml')) return asJson({ version: 'v1', data: RELATIONS })
      if (decoded.includes('char_hong_jiji')) return asJson({ version: 'v1', data: CHARACTER })
      return asJson({ version: 'v1', data: {} })
    }

    const { CanonEntityView } = loadCanonScope(mini)
    const element = mini.react.createElement(CanonEntityView, {
      project: {
        path: 'works/test',
        project_id: 'p1',
        bible_summary: {
          book: { lead_character: 'char_hong_xiran' },
          entities: [CHARACTER, { id: 'char_hong_xiran', type: 'character', name: '洪溪苒', role: 'protagonist' }],
        },
      },
      filePath: 'canon/entities/char_hong_jiji.yaml',
    })
    const tree = await mini.render(element)

    const buttons = mini.collect(tree, (n) => n.props && n.props['data-dn-create-related'])
    assert.equal(buttons.length, 2, 'a character page offers both a 关联盟友 and a 关联对手 slot')
    const ally = buttons.find((b) => b.props['data-dn-create-related'] === 'ally')
    assert.ok(ally, 'the 关联盟友 slot must be present')

    await ally.props.onClick()
    await mini.render(element)

    assert.ok(saves.length >= 1, 'creating a related character writes to disk')
    const applied = saves[saves.length - 1]
    const relFile = applied.files.find((f) => String(f.path).endsWith('canon/relations.yaml'))
    assert.ok(relFile, 'the new character and its first relation are saved together')

    const newChar = applied.files.find((f) => String(f.path).includes('canon/entities/') && String(f.path).includes('ally'))
    assert.ok(newChar, 'the new character file is part of the same write')
    const newId = newChar.data.id

    const edge = relFile.data.relations.find((r) => r.to === newId)
    assert.ok(edge, 'the register gains an edge pointing at the new character')
    assert.equal(edge.from, 'char_hong_jiji',
      'the edge is filed under the character whose page created it, not under book.lead_character')
    assert.notEqual(edge.from, 'char_hong_xiran',
      'the declared 第一主角 must not capture an edge authored on another character page')
    assert.equal(edge.type, 'alliance', 'the 关联盟友 slot writes an alliance')
    assert.ok(relFile.data.relations.some((r) => r.id === 'rel_xiran_jiji'),
      'the pre-existing register is preserved, not replaced')
  } finally {
    globalThis.fetch = originalFetch
  }
})

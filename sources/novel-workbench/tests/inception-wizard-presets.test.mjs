// 立项向导的预置芯片（预置落点之二）。
//
// 工作台把同一批预置同时装在设定表单和立项向导上，两处的池子都来自
// `views/craft-presets.js`。表单那一侧由 `canon-entity-views.test.mjs` 的 ⑬q/⑬t 覆盖；
// 向导这一侧此前只有源码字符串断言（「源码里出现过 PRESET_CHARACTER」），那无法
// 证明芯片真的渲染出来、也证明不了按下去会写进哪个字段。这里把向导挂起来跑真渲染。
//
// 向导的主角字段是**逗号分隔的文本**，不是列表，所以芯片的行为与表单不同：按一次
// 追加一项，已在值里的那项置灰不再提供。

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test } from 'node:test'

import { CLIENT_DIR, createMiniReact } from './workbench-v2-harness.mjs'

/** Mount the wizard on its own, with the fragments it reaches. */
async function mountWizard(mini = createMiniReact()) {
  const files = [
    'constants.js', 'runtime.js', 'styles.js', 'ui.js',
    'views/craft-presets.js',
    'views/inception/genres.js', 'views/inception/templates.js',
    'views/inception/scales.js', 'views/inception/prompt.js',
    'views/inception-wizard.js',
  ]
  const sources = await Promise.all(files.map((file) => readFile(resolve(CLIENT_DIR, file), 'utf8')))
  const React = mini.react
  const h = React.createElement
  const factory = new Function('React', 'h',
    sources.join('\n') + '\nreturn { InceptionWizard }\n')
  const { InceptionWizard } = factory(React, h)
  const element = React.createElement(InceptionWizard, {
    onCancel: () => {},
    onCreated: () => {},
    onSubmit: () => {},
    onLaunch: () => {},
    onLaunched: () => {},
    onLaunchOutcome: () => {},
  })
  return { mini, element, tree: await mini.render(element) }
}

/**
 * Every preset chip in the tree.
 *
 * The wizard's chips are found by the class they already carry rather than by a
 * test-only attribute: the label is the button's own child text, so the test reads
 * exactly what the author sees.
 */
function chipsOf(mini, tree) {
  return mini.collect(tree, (node) => (
    node.props && typeof node.props.className === 'string'
      && node.props.className.split(' ').includes('dn-preset-chip')
  )).map((node) => ({
    node,
    label: mini.text(node),
    used: node.props.className.includes('is-used'),
  }))
}

/** Press a button whose visible label matches, then re-render. */
async function press(mini, element, label) {
  const button = mini.collect(await mini.render(element), (node) => (
    node.props && node.props['aria-label'] === label
  ))[0]
  assert.ok(button, '找不到按钮：' + label)
  button.props.onClick()
  return mini.render(element)
}

test('立项向导的主角字段给出预置芯片，且来自与设定表单同一个池子', async () => {
  const { mini, element, tree } = await mountWizard()

  // 进入专家向导（模式 C），再走到第 3 步「主角与配置」——主角字段只在第 3 步渲染。
  await press(mini, element, '起手模式 C：专家向导')
  const atStep3 = await press(mini, element, '3. 主角与配置 *')

  const chips = chipsOf(mini, atStep3)
  assert.ok(chips.length >= 20, '向导应该给出一批可选词，实际拿到 ' + chips.length + ' 个')

  // 芯片的标签必须真的出现在池子里——不是源码里写死的一串字。
  const pool = await readFile(resolve(CLIENT_DIR, 'views/craft-presets.js'), 'utf8')
  for (const chip of chips.slice(0, 12)) {
    assert.ok(pool.includes(chip.label), '芯片「' + chip.label + '」不在预置池里')
  }
})

test('向导的芯片把词追加进逗号分隔的字段，且不重复追加', async () => {
  const { mini, element } = await mountWizard()
  await press(mini, element, '起手模式 C：专家向导')
  await press(mini, element, '3. 主角与配置 *')

  const fieldValue = (tree, ariaLabel) => {
    const input = mini.collect(tree, (node) => node.props && node.props['aria-label'] === ariaLabel)[0]
    assert.ok(input, '找不到输入框：' + ariaLabel)
    return input.props.value
  }

  // 找一个还没被用掉的能力芯片，按下去。能力芯片排在性格芯片前面，所以取第一个即可。
  let tree = await mini.render(element)
  const fresh = chipsOf(mini, tree).filter((chip) => !chip.used)
  assert.ok(fresh.length > 0, '至少应有一个可用的能力芯片')
  const picked = fresh[0]
  picked.node.props.onClick()
  tree = await mini.render(element)

  const after = fieldValue(tree, '主角核心能力')
  assert.ok(after.includes(picked.label),
    '按下芯片后该词应出现在能力字段里，实际值：' + after)

  // 同一个词不再提供第二次。
  const again = chipsOf(mini, tree).find((chip) => chip.label === picked.label)
  assert.ok(again, '芯片按完之后仍应留在界面上，只是置灰')
  assert.equal(again.used, true, '已采用的词应置灰，不再提供第二次')
})

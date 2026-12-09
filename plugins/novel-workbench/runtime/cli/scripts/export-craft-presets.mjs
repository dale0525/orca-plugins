#!/usr/bin/env node
/**
 * Render the craft preset pools into the writing skill's references.
 *
 * The presets exist so an author can pick a disposition, a world law, a hook or a
 * ladder instead of facing a blank box. The workbench offers them as chips, and the
 * writer subagent — which never sees the workbench — gets the same vocabulary here,
 * so a dispatch and the form the author filled in are talking about the same things.
 *
 * The output is a catalogue, not a template: it lists what the pools contain. It is
 * deliberately not a writing instruction, and it is not a style sample — the samples
 * in `style-samples/` remain the few-shot source, and mixing the two is how a
 * dispatch ends up reading like a spec sheet.
 *
 * The skill directory is not part of this repository, so this script is the only
 * link between the two: re-run it after changing a pool.
 *
 * Usage:
 *   node cli/scripts/export-craft-presets.mjs            # write the reference
 *   node cli/scripts/export-craft-presets.mjs --check    # fail when it is stale
 *   node cli/scripts/export-craft-presets.mjs --out <path>
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { DATA_DIR } from './validate-craft-presets.mjs'

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** Default output when the caller does not pass `--out`. */
export const DEFAULT_OUT = resolve(process.cwd(), 'craft-presets.md')

const FAMILIES = [
  { id: 'character', file: 'preset_character.js', exportName: 'PRESET_CHARACTER' },
  { id: 'world', file: 'preset_world.js', exportName: 'PRESET_WORLD' },
  { id: 'progression', file: 'preset_progression.js', exportName: 'PRESET_PROGRESSION' },
]

const HEADER = "# 预置池（角色 / 世界观 / 境界）\n\n这些条目是给作者点选的选项。\n\n工作台把它们做成设定表单上的芯片；这份文件是同一批内容的文字版，供派单与写作时查阅。\n\n> 由 `scripts/export-craft-presets.mjs` 生成，**不要手改**。改内容请改 `preset-data/`，\n> 再跑一次导出。\n\n## 怎么用\n\n这些是**选项**，不是要求。挑一条当起点，再按自己的故事改。\n\n- 骨架里的 `<…>` 是留给你填的位置，不是要照抄的字。\n- 一条预置只是一个动作或一条规矩；它有没有用，取决于你的故事里谁在什么处境下遇到它。\n- 同一条预置在不同作品里会长成完全不同的东西，这是正常的。\n"

/** A bare string is a tag; an object carries a label and the text it inserts. */
function labelOf(item) {
  return typeof item === 'string' ? item : item.label
}

function textOf(item) {
  return typeof item === 'string' ? item : item.text
}

function renderCharacter(preset) {
  const out = ['## 角色', '']
  const fields = [
    ['性格与行事倾向', preset.fields.personality],
    ['能力与底牌', preset.fields.capabilities],
    ['外貌与身架', preset.fields.appearance],
    ['说话的样子', preset.fields.speech_style],
  ]
  for (const [title, groups] of fields) {
    out.push('### ' + title, '')
    for (const group of groups) {
      out.push('**' + group.group + '**', '')
      for (const item of group.items) {
        const text = textOf(item)
        if (typeof item === 'string' || text === labelOf(item)) out.push('- ' + labelOf(item))
        else out.push('- **' + labelOf(item) + '**：' + text)
      }
      out.push('')
    }
  }
  return out.join('\n')
}

function renderWorld(preset) {
  const out = ['## 世界观法则', '']
  for (const group of preset.rules) {
    out.push('### ' + group.group, '')
    for (const item of group.items) {
      out.push('**' + item.label + '**', '')
      out.push('- 法则：' + item.text)
      out.push('- 边界与例外：' + item.boundary)
      out.push('')
    }
  }
  return out.join('\n')
}

function renderProgression(preset) {
  const out = ['## 境界阶梯', '', '每条是一整套阶次。阶名可以换，**突破代价**才是这套阶梯真正的骨架。', '']
  for (const ladder of preset.ladders) {
    out.push('### ' + ladder.name + '（' + ladder.family + '）', '')
    out.push('轨道名称：' + ladder.track_name, '')
    for (const stage of ladder.stages) {
      out.push('**' + stage.rank + '. ' + stage.name + '**', '')
      out.push('- 解锁：' + stage.unlocked_options)
      out.push('- 突破代价：' + stage.breakthrough_cost)
      out.push('')
    }
  }
  return out.join('\n')
}

const RENDERERS = {
  character: renderCharacter,
  world: renderWorld,
  progression: renderProgression,
}

/** The exact reference text for the pools currently staged. */
export async function renderCraftPresetReference() {
  const chunks = [HEADER]
  for (const family of FAMILIES) {
    const mod = await import(join(DATA_DIR, family.file))
    chunks.push(RENDERERS[family.id](mod[family.exportName]))
  }
  return chunks.join('\n') + '\n'
}

function parseArgs(argv) {
  const args = { check: false, out: DEFAULT_OUT }
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--check') args.check = true
    else if (argv[i] === '--out') args.out = argv[++i]
  }
  return args
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const next = await renderCraftPresetReference()
  if (args.check) {
    let current = null
    try { current = readFileSync(args.out, 'utf8') } catch { current = null }
    if (current !== next) {
      console.error('craft-presets.md is stale: run node cli/scripts/export-craft-presets.mjs')
      process.exit(1)
    }
    console.log('craft-presets.md matches the staged pools')
    return
  }
  writeFileSync(args.out, next)
  console.log('[export] wrote ' + args.out + ' (' + next.length + ' chars)')
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) main()

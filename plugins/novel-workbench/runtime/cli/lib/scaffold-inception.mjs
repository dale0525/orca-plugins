#!/usr/bin/env node
/**
 * Inception scaffold CLI (D6).
 *
 * This is the one command the inception instruction gives the Agent. It exists
 * because the Agent cannot reach the plugin's HTTP route (it sits behind the
 * Web connection auth and answers 401 to a bare `curl`), while `scaffoldWork` can
 * run inside the repository perfectly well. The CLI turns "we finished talking
 * about the book" into "the project is on disk" without a manual form submission.
 *
 * Command surface is deliberately three flags and nothing else:
 *
 *   --payload <path>   validate and create from a JSON file (the only form the
 *                      instruction uses);
 *   --print-schema     print the accepted payload shape and exit 0;
 *   --help             usage.
 *
 * `--dry-run` is NOT provided (D12): the Agent can describe its plan in prose,
 * and a second exit does not need a second behaviour to maintain and test.
 * stdin is NOT read: nothing would consume it, and listening on an
 * interactive terminal blocks until EOF.
 *
 * Exit codes stay inside 0–3 because POSIX truncates them to 8 bits — 409 is
 * observed by the parent as 153, which was measured, not assumed (R13). The
 * precise meaning therefore rides the `code` field on stderr, never the number.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { ENUMS } from '../../core/src/story-schema.mjs'
import { runScaffold } from '../../core/src/story-scaffold-payload.mjs'

/** Exit codes: small integers only (R13). */
const EXIT_OK = 0
const EXIT_FAILED = 1
const EXIT_INVALID_PAYLOAD = 2
const EXIT_PROJECT_EXISTS = 3

const USAGE = [
  '用法：',
  '  node cli/scripts/scaffold-inception.mjs --payload <payload.json>',
  '  node cli/scripts/scaffold-inception.mjs --print-schema',
  '  node cli/scripts/scaffold-inception.mjs --help',
  '',
  '说明：--payload 指定的 JSON 文件会被校验并用于创建 works/<slug>/。',
  '      --print-schema 打印可接受的载荷规格（含枚举与最小样例）。',
].join('\n')

/** Fail with a machine-readable `code` on stderr and a small exit code. */
function fail(code, message, exitCode, extra) {
  process.stderr.write(JSON.stringify({ code, error: message, ...(extra || {}) }) + '\n')
  process.exit(exitCode)
}

/** The workspace root, resolved by the same rule the Host uses (R5). */
export function workspaceRoot() {
  return resolve(process.env.NOVEL_WORKBENCH_ROOT || process.env.NOVEL_WORKS_ROOT || process.cwd())
}

/**
 * Project an enum straight out of `story-schema.mjs`'s `ENUMS`.
 *
 * This is the cure for F14: the retired brief carried a hand-copied enum table
 * that had drifted, and a drifted table does not merely misinform the Agent — it
 * makes `scaffoldWork` abort the write with `scaffold_invalid`. Reading `ENUMS`
 * removes the possibility of drift; the CLI test locks the equality.
 * @param {string} name - key into `ENUMS`.
 * @returns {string[]} the enum values.
 */
function enumValues(name) {
  const values = ENUMS[name]
  if (!Array.isArray(values)) throw new Error(`unknown enum: ${name}`)
  return values.slice()
}

/**
 * The accepted payload shape.
 *
 * `example` is a payload that passes every static check `scaffoldWork` applies,
 * so the Agent has a skeleton it can copy instead of guessing. It is built from
 * the same `enumValues` projection as the field list, so it cannot drift either.
 * @returns {object} the frozen schema description.
 */
export function printSchema() {
  return {
    command: 'node cli/scripts/scaffold-inception.mjs --payload <payload.json>',
    exit_codes: {
      '0': 'created',
      '1': 'other failure (read the stderr `code`)',
      '2': 'invalid payload',
      '3': 'project already exists (code: project_exists)',
    },
    required: ['slug', 'title', 'book', 'protagonist', 'firstChapter'],
    properties: {
      slug: { type: 'string', required: true, description: '单个目录名，不能含路径分隔符；项目落在 works/<slug>/' },
      title: { type: 'string', required: true, description: '作品名（书名）' },
      volumes: { type: 'integer', description: '非负整数；与 volumePlan 二选一，通常用 volumePlan' },
      overwrite: { type: 'boolean', description: '默认 false；为 true 时允许重写已有 project.yaml' },
      book: {
        type: 'object',
        required: true,
        description: 'canon/book.yaml 的全书契约',
        properties: {
          title: { type: 'string', description: '书名；缺省时回落到顶层 title' },
          subtitle: { type: 'string' },
          genre: { type: 'string', required: true, description: '题材，如「玄幻仙侠 / 传统升级」' },
          premise: { type: 'string', required: true, description: '六段式：[诱因] → [主角] → [当下欲望] → [特有策略] → [核心阻力] → [失败代价]' },
          strategic_spine: { type: 'string', description: '全书战略主轴（故事发动机）' },
          audience: { type: 'string', required: true, description: '目标受众画像' },
          reader_promises: { type: 'array', items: { type: 'string' }, description: '可观察的读者承诺，≥3 条' },
          selling_points: { type: 'array', items: { type: 'string' }, description: '卖点：读者为什么选这本而不是同类里的另一本（与同类对照的差异句），≥3 条' },
          taboo: { type: 'array', items: { type: 'string' }, description: '写作禁忌，≥3 条' },
          continuity_notes: { type: 'array', items: { type: 'string' }, description: '跨卷连续性约束：跨卷生效、会与后续章节冲突的硬口径（时间线、人物活动范围、规则例外、篇幅与结构前提）。不装单卷剧情、人物小传、读者承诺或写作纪律' },
          writing_constraints: {
            type: 'object',
            description: '落盘为 writing_constraints.taboo；缺省时由顶层 taboo 回填',
            properties: {
              taboo: { type: 'array', items: { type: 'string' } },
            },
          },
        },
      },
      protagonist: {
        type: 'object',
        required: true,
        description: '富载荷必须提供主角（缺省会被拒绝为 missing_protagonist）',
        properties: {
          id: { type: 'string', description: '小写字母开头的 slug，如 char_lu_chen；缺省时由姓名推导' },
          name: { type: 'string', required: true },
          role: { type: 'string', required: true, description: '身份定位' },
          aliases: { type: 'array', items: { type: 'string' } },
          profile: {
            type: 'object',
            description: '金手指与人物设定必须放在 profile 之下；平铺的同名字段会被忽略',
            properties: {
              capabilities: { type: 'array', items: { type: 'string' }, description: '金手指/核心能力及其代价与限制，≥1 条' },
              personality: { type: 'array', items: { type: 'string' } },
              appearance: {
                oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
                description: '外貌特征；一个字符串或一组标签',
              },
              speech_style: {
                oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
                description: '语言风格；一个字符串或一组标签',
              },
            },
          },
        },
      },
      volumePlan: {
        type: 'array',
        description: '分卷规划；每卷一块',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', description: '卷 id，如 vol_part_1' },
            order: { type: 'integer' },
            status: { type: 'string', enum: enumValues('volume_status') },
            title: { type: 'string' },
            summary: { type: 'string' },
            narrative_goal: { type: 'string', description: '本卷叙事目标' },
            ending_hook: { type: 'string', description: '卷末钩子' },
            climax_payoff: {
              type: 'object',
              properties: {
                promise: { type: 'string' },
                stakes: { type: 'string', description: '赢则…，输则…' },
                target_chapter_range: { type: 'array', items: { type: 'integer' }, description: '如 [15, 20]' },
                status: { type: 'string', enum: enumValues('climax_payoff_status') },
              },
            },
          },
        },
      },
      firstChapter: {
        type: 'object',
        description: '首章种子设定',
        properties: {
          title: { type: 'string', description: '首章标题，缺省「序章」' },
          follow_goal: { type: 'string', description: '本章让读者产生什么追读冲动' },
        },
      },
      starterItem: {
        type: 'object',
        description: '初始法宝（可选）',
        properties: {
          id: { type: 'string' },
          name: { type: 'string', required: true },
          tier: { type: 'string', enum: enumValues('item_tier') },
          category: { type: 'string', enum: enumValues('item_category') },
          capabilities: { type: 'array', items: { type: 'string' } },
          constraints: { type: 'array', items: { type: 'string' } },
          description: { type: 'string' },
          status: { type: 'string', enum: enumValues('item_status') },
          initial_owner: { type: 'string', description: '初始持有者的实体 id；可为 null' },
          aliases: { type: 'array', items: { type: 'string' } },
        },
      },
      starterArt: {
        type: 'object',
        description: '初始功法（可选）',
        properties: {
          id: { type: 'string' },
          name: { type: 'string', required: true },
          tier: { type: 'string', enum: enumValues('technique_tier') },
          cost: { type: 'array', items: { type: 'string' } },
          counter: { type: 'array', items: { type: 'string' } },
          description: { type: 'string' },
          practitioners: { type: 'array', items: { type: 'string' } },
          stages: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                stage: { type: 'integer' },
                name: { type: 'string' },
                unlocked_options: { type: 'string' },
              },
            },
          },
          aliases: { type: 'array', items: { type: 'string' } },
        },
      },
      grandHook: {
        type: 'object',
        description: '全书战略级悬念（可选）；也可直接传一个字符串',
        properties: {
          id: { type: 'string' },
          title: { type: 'string', required: true },
          description: { type: 'string' },
          priority: { type: 'string', enum: enumValues('foreshadowing_priority') },
          category: { type: 'string', enum: enumValues('foreshadowing_category') },
          declared_not_planted: { type: 'boolean', description: '默认 true（先声明、尚未埋设）' },
          related_entity_ids: { type: 'array', items: { type: 'string' } },
          target: {
            type: 'object',
            properties: {
              expected_before_chapter: { type: 'integer' },
              expected_before_volume: { type: 'integer' },
            },
          },
        },
      },
      progression: {
        type: 'array',
        description: '成长轨道列表，落盘为 canon/world.yaml 的 progression 段（可选）。注意它属于富载荷字段：一旦出现，主角必须同时提供',
        items: {
          type: 'object',
          properties: {
            track_name: { type: 'string' },
            stages: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  rank: { type: 'integer' },
                  name: { type: 'string' },
                  unlocked_options: { type: 'string' },
                  breakthrough_cost: { type: 'string' },
                },
              },
            },
          },
        },
      },
    },
    example: {
      slug: 'example-work',
      title: '示例作品',
      book: {
        title: '示例作品',
        genre: '玄幻仙侠 / 传统升级',
        premise: '[诱因] 宗门破产 → [主角] 架构师 → [当下欲望] 稳住灵石流 → [特有策略] 灵气工业化 → [核心阻力] 垄断门阀 → [失败代价] 宗破人亡。',
        audience: '喜爱科技修真的连载读者',
        strategic_spine: '以现代工程手段重构宗门产业并反噬垄断势力',
        reader_promises: ['体系严密', '智商在线', '绝不憋屈'],
        selling_points: ['硬核修真', '基建种田', '群像协作'],
        taboo: ['强行降智', '圣母妥协', '送女送宝'],
      },
      protagonist: {
        id: 'char_lu_chen',
        name: '陆沉',
        role: '破落宗门赘婿 / 阵道架构师',
        // 必须在 profile 之下：平铺的 capabilities 会被 sanitizer 丢掉，
        // 主角的金手指就会静默变成空数组。
        profile: {
          capabilities: ['阵道解析：拆解任意阵法的灵力走向；代价是每拆一策需以自身灵力偿还', '灵力逆流：短时倒灌阵眼；上限为九次，第十次反噬经脉'],
          personality: ['算计先行', '不提旧事'],
          appearance: '清瘦，指节有常年刻阵留下的薄茧',
          speech_style: '先问代价，再谈条件',
        },
      },
      progression: [
        {
          track_name: '阵道九阶',
          stages: [
            { rank: 1, name: '引灵', unlocked_options: '睁眼可见灵纹', breakthrough_cost: '连续七日不眠' },
          ],
        },
      ],
      firstChapter: { title: '序章 破庙雨夜', follow_goal: '用暴雨中的杀机建立强烈的生存危机' },
    },
  }
}

/**
 * Parse `--payload <path>` / `--print-schema` / `--help` out of argv.
 *
 * Every token is accounted for: an unrecognised flag is an error rather than
 * being ignored, so `--dry-run` cannot silently degrade into "no payload given"
 * (D12 requires it to be rejected outright).
 * @param {string[]} argv - the process argv.
 * @returns {{mode: string, path?: string, message?: string}} the parsed request.
 */
function parseArgs(argv) {
  const args = argv.slice(2)
  if (args.length === 0) return { mode: 'help' }

  let mode = null
  let payloadPath = null
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '--help') {
      if (mode !== null) return { mode: 'error', message: `参数重复或冲突：${args.join(' ')}` }
      mode = 'help'
    } else if (arg === '--print-schema') {
      if (mode !== null) return { mode: 'error', message: `参数重复或冲突：${args.join(' ')}` }
      mode = 'schema'
    } else if (arg === '--payload') {
      if (mode !== null) return { mode: 'error', message: `参数重复或冲突：${args.join(' ')}` }
      const next = args[i + 1]
      if (!next || next.startsWith('--')) return { mode: 'error', message: '--payload 需要一个 JSON 文件路径' }
      payloadPath = next
      mode = 'payload'
      i += 1
    } else {
      return { mode: 'error', message: `未知参数：${arg}` }
    }
  }
  if (mode === 'payload') return { mode: 'payload', path: payloadPath }
  return { mode }
}

function main() {
  const parsed = parseArgs(process.argv)

  if (parsed.mode === 'help') {
    process.stdout.write(USAGE + '\n')
    process.exit(EXIT_OK)
  }
  if (parsed.mode === 'error') {
    fail('invalid_arguments', `${parsed.message}\n\n${USAGE}`, EXIT_FAILED)
  }
  if (parsed.mode === 'schema') {
    process.stdout.write(JSON.stringify(printSchema(), null, 2) + '\n')
    process.exit(EXIT_OK)
  }

  const payloadPath = resolve(process.cwd(), parsed.path)
  let payload
  try {
    payload = JSON.parse(readFileSync(payloadPath, 'utf8'))
  } catch (error) {
    fail('invalid_payload_file', `无法读取或解析载荷文件 ${payloadPath}：${error.message}`, EXIT_INVALID_PAYLOAD)
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    fail('invalid_payload_file', '载荷必须是一个 JSON 对象', EXIT_INVALID_PAYLOAD)
  }

  const result = runScaffold(payload, { workspaceRoot: workspaceRoot() })
  if (result.ok) {
    process.stdout.write(JSON.stringify(result.report, null, 2) + '\n')
    process.exit(EXIT_OK)
  }
  if (result.code === 'project_exists') {
    fail('project_exists', result.error, EXIT_PROJECT_EXISTS)
  }
  if (result.code === 'invalid_slug'
    || result.code === 'invalid_volumes'
    || result.code === 'invalid_volume_plan'
    || result.code === 'missing_protagonist') {
    fail(result.code, result.error, EXIT_INVALID_PAYLOAD, { issues: result.issues })
  }
  fail(result.code || 'scaffold_failed', result.error, EXIT_FAILED, { issues: result.issues })
}

// Guard against a test importing this module and running the CLI by accident.
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main()
}

#!/usr/bin/env node
/**
 * Find candidate passages in the reference corpus for one dispatch category.
 *
 * The sample library (`.agents/skills/web-novel-craft/references/style-samples/`)
 * answers two kinds of question:
 *
 *   genre/     「这类作品读起来是什么语域」  — 按题材，人写的，稳定
 *   element/   「这个具体动作怎么做」        — 按手法，人写的，稳定
 *
 * Those two axes are curated by hand and do not need this script. What this
 * script serves is the third kind of question a dispatch keeps hitting:
 * **这场戏发生在什么地方**（法庭 / 病房 / 发布会 / 饭局 …）。The story walks
 * into a courtroom and there is no sample of what a courtroom sounds like.
 *
 * ## Why the categories here are scenes, industries and objects
 *
 * Categorisation only works when the category is a property of the *text*
 * rather than of the *author's intent*. 「审判长」 is a word that appears if
 * and only if there is a courtroom; 「眼前一黑」 appears when someone is
 * punched, poisoned, exhausted, or genuinely ill, so it cannot identify the
 * move being made. Measured on the full corpus, a single action pattern returns
 * thousands of hits of which a minority fit — see the git history of this file.
 * So every category below is a place, a trade, or a physical object: things the
 * prose has to name.
 *
 * ## What it does and does not decide
 *
 * It narrows 418 million characters to a few dozen paragraphs. It does not
 * choose which paragraph goes into the library — that is a reading judgement
 * (the same word can appear in a scene that is not really that scene: the
 * 医院 category is full of medical-procedure novels, the 旧物 category matches
 * any sentence containing 一直). Selection stays with whoever reads the pool.
 *
 * Usage:
 *   node cli/lib/find-excerpts.mjs --list
 *   node cli/lib/find-excerpts.mjs --category scene/courtroom --limit 30
 *   node cli/lib/find-excerpts.mjs --all
 *   node cli/lib/find-excerpts.mjs --pattern '自定义正则' --limit 10
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { CATALOG_PATH, decodeText } from './index-corpus.mjs'
import { paragraphsOf, looksLikeNoise } from './scan-corpus.mjs'

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
export const STAGE_DIR = resolve(REPO_ROOT, 'corpus', 'style-candidates')

/** Passages shorter than this are a fragment, not a scene worth imitating. */
const MIN_PASSAGE_CHARS = 120

/**
 * Register noise that looks like a scene but is not one.
 *
 * Cultivation backlash and esports tension both produce courtroom-sounding
 * legalese-free drama ("判决" in a sect, "开庭" in a guild war), so the same
 * domain guard used by scan-corpus applies here.
 */
const DOMAIN_NOISE = /真气|灵气|丹田|经脉|斗气|元力|法力|元神|修为|灵力|内息|真元|魔气|神通|法宝|屏幕|鼠标|键盘|副本|玩家|血条|属性|装备|公会/

/**
 * Every category the dispatch can ask for, grouped by axis.
 *
 * Each entry carries two signal groups. Requiring both is what keeps the pool
 * readable: the first group names the place or trade, the second names what
 * actually happens there, so a paragraph that merely mentions 医院 in passing
 * does not qualify. Counts in the comments are measured against the full
 * corpus (284 books) and are the reason each entry is here rather than a
 * category that sounded good.
 */
export const AXES = {
  scene: {
    label: '场合',
    question: '这场戏发生在什么地方',
    categories: {
      courtroom: {
        label: '法庭',
        signals: { 场所: /审判长|法官|原告|被告|法庭|开庭|庭审/, 动作: /举证|质证|辩论|判决|辩护|休庭|起诉/ },
      },
      hospital: {
        label: '医院病房',
        signals: { 场所: /病房|病床|输液|查房|住院|急诊|手术室/, 动作: /医生|护士|主任|病历|诊断|手术/ },
      },
      press: {
        label: '发布会与媒体',
        signals: { 场所: /发布会|记者会|媒体|闪光灯/, 动作: /提问|话筒|通稿|报道|发言人|镜头/ },
      },
      banquet: {
        label: '饭局酒桌',
        signals: { 场所: /饭局|酒桌|包厢|敬酒|推杯换盏/, 动作: /酒杯|筷子|服务员|干了|菜/ },
      },
      office: {
        label: '办公室谈判',
        signals: { 场所: /办公室|会议室|会客室|谈判桌/, 动作: /合同|方案|条款|报价|签字|对方/ },
      },
      set: {
        label: '片场与试镜',
        signals: { 场所: /片场|试镜|剧组|摄影棚|拍摄现场/, 动作: /导演|演员|镜头|开机|剧本/ },
      },
      awards: {
        label: '颁奖与红毯',
        signals: { 场所: /颁奖|红毯|典礼|领奖|奖杯/, 动作: /舞台|掌声|颁奖嘉宾|获奖|话筒/ },
      },
      home: {
        label: '家门独处',
        signals: { 场所: /推开门|进了门|家门|客厅|卧室|厨房/, 动作: /沙发|茶几|灯|窗|碗|安静/ },
      },
      car: {
        label: '车内路上',
        signals: { 场所: /车里|车内|副驾|后座|开着车/, 动作: /方向盘|车窗|后视镜|红灯|停下车/ },
      },
      street: {
        label: '街头偶遇',
        signals: { 场所: /街上|路口|人行道|迎面走来|擦肩/, 动作: /脚步|抬头|认出|愣|站住|回头/ },
      },
      eatery: {
        label: '小馆吃饭',
        signals: { 场所: /面馆|小馆|路边摊|大排档|馄饨|面摊|小饭馆/, 动作: /老板|碗|筷子|坐下|点|热汤|汤面/ },
      },
      outdoor: {
        label: '野外户外',
        signals: { 场所: /雪山|戈壁|荒野|山脊|旷野|营地/, 动作: /风|帐篷|登山|跋涉|海拔|寒冷|喘/ },
      },
      studio: {
        label: '摄影棚内',
        signals: { 场所: /摄影棚|棚里|布景|打光|机位/, 动作: /灯|轨道|监视器|布景|演员|拍摄/ },
      },
      maternity: {
        label: '产房月子',
        signals: { 场所: /产房|月子|新生儿|待产|临盆|婴儿/, 动作: /护士|抱|喂奶|哭声|阵痛|出生/ },
      },
      study: {
        label: '书房独处',
        signals: { 场所: /书房|书桌|抽屉|书架/, 动作: /翻开|信|文件|坐下|台灯|合上/ },
      },
      bedroom: {
        label: '卧室夜谈',
        signals: { 场所: /卧室|床边|被窝|枕头/, 动作: /关灯|躺下|睡不着|翻身|轻声|呼吸/ },
      },
      cinema: {
        label: '影院排片',
        signals: { 场所: /院线|排片|场次|影院|票房/, 动作: /上映|撤档|黄金场|午夜场|预售|拷贝/ },
      },
      bank: {
        label: '银行办事',
        signals: { 场所: /柜台|银行|营业厅|取号|叫号|流水/, 动作: /存款|转账|打印|窗口|存折|业务|办理/ },
      },
      interrogation: {
        label: '讯问室',
        signals: { 场所: /讯问室|审讯室|提审|笔录/, 动作: /警官|办案|嫌疑人|交代|签字|民警/ },
      },
      detention: {
        label: '看守所',
        signals: { 场所: /看守所|拘留所|会见室|铁窗|羁押/, 动作: /探视|律师|手铐|号子|狱|提押/ },
      },
      notary: {
        label: '公证处',
        signals: { 场所: /公证处|公证员|公证书/, 动作: /签字|录像|材料|办理|原件|证明|公证/ },
      },
    },
  },
  industry: {
    label: '行业',
    question: '这一行的日常是怎么运转的',
    categories: {
      entertainment: {
        label: '娱乐经纪',
        signals: { 行业: /经纪人|通告|试镜|片场|导演|剧组|热搜|公关|通稿/, 日常: /演员|艺人|明星|粉丝|媒体|宣传/ },
      },
      litigation: {
        label: '律政诉讼',
        signals: { 行业: /律师|起诉|诉讼|开庭|法院|判决/, 日常: /证据|代理人|当事人|驳回|上诉|赔偿/ },
      },
      capital: {
        label: '资本商战',
        signals: { 行业: /董事会|股东|收购|并购|对赌|股权|融资/, 日常: /估值|协议|表决|股价|投资方|份额/ },
      },
      media: {
        label: '舆论公关',
        signals: { 行业: /热搜|舆论|公关|通稿|营销号|评论/, 日常: /网友|转发|骂|洗白|话题|风向/ },
      },
    },
  },
  object: {
    label: '器物',
    question: '这一场里反复要出现的实物是什么',
    categories: {
      document: {
        label: '文书合同',
        signals: { 器物: /合同|协议|条款|签字|盖章|公章|公证书|催款函|律师函/, 动作: /一份|原件|复印件|签名|档案|文件/ },
      },
      money: {
        label: '钱与账目',
        signals: { 器物: /欠款|借款|还款|催款|垫付|违约金|赔偿金|账户/, 动作: /万|元|利息|余额|转账|账单|数字/ },
      },
      keepsake: {
        label: '旧物纪念',
        signals: { 器物: /旧外套|旧衬衫|旧大衣|旧衣服|相册|老照片|合照|照片|信纸|泛黄|木盒|铁盒|怀表|钢笔|遗物|信物|旧物/, 动作: /舍不得|还留着|收在|压在|抽屉|箱底|摩挲|抚摸|睹物|留念|当年/ },
      },
      schedule: {
        label: '档期与日程',
        signals: { 器物: /档期|通告|日程|行程|排期|约好/, 动作: /几点|当天|提前|推掉|改期|时间/ },
      },
      phone: {
        label: '电话与微信',
        signals: { 器物: /微信|短信|来电|未接|拨通|电话/, 动作: /屏幕|消息|响了|接起|挂断|未读/ },
      },
    },
  },
}

/** Flatten the axes into `{ id: spec }` with a display label on each. */
export function allCategories() {
  const out = {}
  for (const [axis, group] of Object.entries(AXES)) {
    for (const [name, spec] of Object.entries(group.categories)) {
      out[axis + '/' + name] = { ...spec, axis, axisLabel: group.label }
    }
  }
  return out
}

/** The book title and author clause out of a catalog record. */
export function credit(book) {
  const author = book.author && book.author !== '—' ? String(book.author).trim() : ''
  return author ? '《' + book.title + '》（作者：' + author + '）' : '《' + book.title + '》'
}

/**
 * Which signal groups a paragraph hits.
 * @param {string} text - one paragraph.
 * @param {object} signals - group name to pattern.
 * @returns {string[]} the matching group names, in declaration order.
 */
export function matchedSignals(text, signals) {
  return Object.entries(signals)
    .filter(([, pattern]) => pattern.test(text))
    .map(([name]) => name)
}

/**
 * Assemble the contiguous run that carries one beat.
 *
 * A single matched paragraph is often a fragment; the library's own samples are
 * contiguous runs of 8-18 paragraphs. So the passage grows forward from the
 * match until the next paragraph would overflow, which keeps the beat's lead-in
 * and its consequence inside the excerpt.
 *
 * @param {string[]} paragraphs - the book's paragraphs, in reading order.
 * @param {number} anchor - index of the matching paragraph.
 * @param {number} maxChars - upper bound on the assembled passage.
 * @returns {string[]} the paragraph run, or [] when nothing usable follows.
 */
export function assemblePassage(paragraphs, anchor, maxChars) {
  const out = []
  let length = 0
  for (let i = anchor; i < paragraphs.length; i += 1) {
    const line = paragraphs[i]
    if (!line || looksLikeNoise(line)) break
    if (out.length > 0 && length + line.length > maxChars) break
    if (line.length > maxChars) return []
    out.push(line)
    length += line.length
  }
  return length >= MIN_PASSAGE_CHARS ? out : []
}

/**
 * One pass over the corpus, collecting candidates for every requested category.
 *
 * A single pass matters: scanning per category would decode all 284 books once
 * per category, which is ~20s each and 18 categories. Round-robin across books
 * for the same reason scan-corpus uses it — a plain limit would spend the whole
 * budget on whichever batch sorts first and report that the other 250 books
 * have nothing, which is a sampling artefact.
 *
 * @param {object} options - categories (`[[id, spec], …]`), perBook, maxChars, limit, minSignals.
 * @returns {{byCategory: object, scanned: number}}
 */
export function findExcerpts(options) {
  const catalog = JSON.parse(readFileSync(CATALOG_PATH, 'utf8'))
  const books = catalog.batches.flatMap((batch) => batch.books)
  const perBook = options.perBook ?? 2
  const maxChars = options.maxChars ?? 900
  const minSignals = options.minSignals ?? 2
  const limit = options.limit ?? 30
  const categories = options.categories

  const byCategory = {}
  const seenByCategory = {}
  for (const [id] of categories) {
    byCategory[id] = { passages: [], matched: 0, passed: 0 }
    seenByCategory[id] = new Set()
  }
  // One array PER BOOK, not one flat array. The round-robin below interleaves
  // books by taking hits[round] from each book's list, so a flat array makes
  // `hits.length` undefined and the whole pass silently returns nothing.
  const hitsByCategory = {}
  for (const [id] of categories) hitsByCategory[id] = []

  for (const book of books) {
    let text
    try {
      text = decodeText(readFileSync(resolve(REPO_ROOT, book.repoPath)), book.encoding)
    } catch {
      continue
    }
    const paragraphs = paragraphsOf(text)
    for (const [id, spec] of categories) {
      const hits = []
      hitsByCategory[id].push(hits)
      for (let i = 0; i < paragraphs.length; i += 1) {
        if (hits.length >= perBook) break
        const line = paragraphs[i]
        if (line.length < 60 || looksLikeNoise(line)) continue
        const signals = matchedSignals(line, spec.signals)
        if (signals.length === 0) continue
        byCategory[id].matched += 1
        if (signals.length < minSignals) continue
        if (DOMAIN_NOISE.test(line)) continue
        byCategory[id].passed += 1
        const run = assemblePassage(paragraphs, i, maxChars)
        if (run.length === 0) continue
        const key = run[0].slice(0, 40)
        if (seenByCategory[id].has(key)) continue
        seenByCategory[id].add(key)
        hits.push({ title: book.title, author: book.author, signals, paragraphs: run })
      }
    }
  }

  // Round-robin the per-book hits so the first `limit` entries span many books
  // instead of all coming from the one book that happened to match first.
  for (const [id] of categories) {
    const perBookHits = hitsByCategory[id]
    const passages = []
    const deepest = Math.max(0, ...perBookHits.map((hits) => hits.length))
    for (let round = 0; round < deepest; round += 1) {
      for (const hits of perBookHits) if (hits[round]) passages.push(hits[round])
    }
    byCategory[id].passages = passages.slice(0, limit)
  }
  return { byCategory, scanned: books.length }
}

/**
 * Render excerpts as sample-library entries.
 *
 * The shape is fixed by that library's README: a `## 样本 N ·《书名》（作者：X）`
 * heading, then the passage as a blockquote. Each source line keeps its leading
 * full-width indent inside the quote, so the dispatch's `cleanExcerpt` can strip
 * the marker and hand over a line byte-identical to the book.
 *
 * @param {Array<object>} passages - output of findExcerpts.
 * @param {number} startAt - the sample number to start from.
 * @returns {string} the paste-ready block.
 */
export function renderSampleEntries(passages, startAt) {
  const out = []
  passages.forEach((passage, index) => {
    out.push('## 样本 ' + (startAt + index) + ' ·' + credit(passage))
    for (const line of passage.paragraphs) out.push('> ' + line)
    out.push('')
  })
  return out.join('\n')
}

/** Render the candidate report a reader works through before picking excerpts. */
export function renderReport(id, spec, result, options) {
  const books = [...new Set(result.passages.map((p) => p.title))]
  const minSignals = options.minSignals ?? 2
  const out = []
  out.push('# ' + spec.label + ' · 候选段落')
  out.push('')
  out.push('**这是候选池，不是成品。** 下面的段落是按信号匹配出来的，其中一部分属于同词不同域')
  out.push('（医院类里有大量医疗职业文、旧物类里「一直」会匹配到任何句子），必须逐段读过再决定用不用。')
  out.push('')
  out.push('- 分类：`' + id + '`（' + spec.axisLabel + '轴）')
  out.push('- 单信号命中：' + result.matched + ' 处')
  out.push('- 满足 ≥' + minSignals + ' 组信号且非域噪声：' + result.passed + ' 处')
  out.push('- 取出：' + result.passages.length + ' 段，覆盖 ' + books.length + ' 部')
  out.push('- 单段上限 ' + (options.maxChars ?? 900) + ' 字')
  out.push('- 生成：`node scripts/find-excerpts.mjs --category ' + id + '`')
  out.push('')
  out.push('## 下一步')
  out.push('')
  out.push('1. 逐段确认它确实是这个分类，而不是同词不同域。')
  out.push('2. 从里面选 8 段，按样本库格式写入 `' + spec.axis + '/' + id.split('/')[1] + '.md`，')
  out.push('   并写一份同名 `.notes.md` 说明为什么留它。')
  out.push('3. 同步更新样本库 `README.md` 的轴表。')
  out.push('')
  out.push('## 候选')
  out.push('')
  out.push(renderSampleEntries(result.passages, 1))
  return out.join('\n')
}

function parseArgs(argv) {
  const args = { category: null, pattern: null, limit: 30, perBook: 2, maxChars: 900, minSignals: 2, list: false, all: false }
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]
    if (flag === '--list') args.list = true
    else if (flag === '--all') args.all = true
    else if (flag === '--category') args.category = argv[++i]
    else if (flag === '--pattern') args.pattern = argv[++i]
    else if (flag === '--limit') args.limit = Number(argv[++i])
    else if (flag === '--per-book') args.perBook = Number(argv[++i])
    else if (flag === '--max-chars') args.maxChars = Number(argv[++i])
    else if (flag === '--min-signals') args.minSignals = Number(argv[++i])
  }
  return args
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const registry = allCategories()

  if (args.list) {
    for (const [axis, group] of Object.entries(AXES)) {
      console.log('# ' + axis + '/ — ' + group.label + '：' + group.question)
      for (const [name, spec] of Object.entries(group.categories)) {
        console.log('  ' + axis + '/' + name + '\t' + spec.label)
      }
    }
    return
  }

  let categories
  if (args.all) {
    categories = Object.entries(registry)
  } else if (args.pattern) {
    let pattern
    try {
      pattern = new RegExp(args.pattern)
    } catch (error) {
      console.error('--pattern 不是合法正则：' + error.message)
      process.exit(2)
    }
    const id = args.category || 'custom'
    categories = [[id, { label: id, axis: 'custom', axisLabel: '自定义', signals: { 自定义: pattern } }]]
  } else if (args.category) {
    const spec = registry[args.category]
    if (!spec) {
      console.error('未知分类：' + args.category + '（用 --list 看全部）')
      process.exit(2)
    }
    categories = [[args.category, spec]]
  } else {
    console.error('usage: node scripts/find-excerpts.mjs --list')
    console.error('       node scripts/find-excerpts.mjs --category <scene/courtroom|…> [--limit N] [--min-signals N] [--max-chars N]')
    console.error('       node scripts/find-excerpts.mjs --all')
    console.error('       node scripts/find-excerpts.mjs --pattern <正则> [--limit N]')
    process.exit(2)
  }

  const { byCategory, scanned } = findExcerpts({ ...args, categories })
  mkdirSync(STAGE_DIR, { recursive: true })

  let empty = 0
  for (const [id, spec] of categories) {
    const result = byCategory[id]
    if (result.passages.length === 0) {
      console.error('[find] ' + id + '：没有候选（单信号命中 ' + result.matched + '，过阈值 ' + result.passed + '）')
      empty += 1
      continue
    }
    const fileName = id.replace(/\//g, '__')
    writeFileSync(resolve(STAGE_DIR, fileName + '.md'), renderReport(id, spec, result, args) + '\n')
    const books = new Set(result.passages.map((p) => p.title)).size
    console.error('[find] ' + id + '：候选 ' + result.passages.length + ' 段，覆盖 ' + books + ' 部（单信号 ' + result.matched + '，过阈值 ' + result.passed + '）')
  }
  if (empty > 0) process.exitCode = 1
  console.error('[find] 扫描 ' + scanned + ' 部 → ' + STAGE_DIR)
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) main()

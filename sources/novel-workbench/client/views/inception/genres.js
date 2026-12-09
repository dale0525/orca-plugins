// ── Inception catalogue · genres ───────────────────────────────
// Single source of truth for 主类目 / 二级细分 / 四维标签池 / 技能路由.
// Pure data plus three pure helpers (tag normalisation, tag toggling, skill-route
// resolution): no React, no state, no I/O, so it is shared by the wizard, the
// prompt compiler, and the test harness without dragging any UI along.
//
// Provenance (honesty note): the tag pools are an editor's digest of the
// genre vocabulary the skill pages use — they are not platform ranking
// statistics, so the UI must never print a "heat" or "chart rate" number.

/**
 * Coerce any value to trimmed text; `null` / `undefined` become `''`.
 *
 * This fragment is ordered ahead of every other inception fragment (build.mjs),
 * so later fragments may consume `asText` as an ordinary forward dependency.
 * @param {*} value - raw value.
 * @returns {string} trimmed text.
 */
function asText(value) {
  if (value === null || value === undefined) return ''
  return String(value).trim()
}

/**
 * Normalise the wizard's comma-separated tag text into an ordered list:
 * trim, full-width comma → half-width, drop empties, de-duplicate
 * case-insensitively while keeping the first spelling the author used.
 * @param {string|string[]} value raw tag text or an already-split list.
 * @returns {string[]} ordered, de-duplicated tags.
 */
function normalizeTagList(value) {
  const raw = Array.isArray(value)
    ? value.map((item) => asText(item))
    : String(value === null || value === undefined ? '' : value).replace(/，/g, ',').split(',')
  const seen = new Set()
  const out = []
  for (const piece of raw) {
    const tag = asText(piece)
    if (!tag) continue
    const key = tag.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(tag)
  }
  return out
}

// The 13 main categories, aligned with `web-novel-craft`'s type pages.
const MAIN_GENRES = [
  { name: '玄幻仙侠', desc: '逆天改命，登临绝巅' },
  { name: '都市', desc: '隐于市井，执掌乾坤' },
  { name: '科幻', desc: '以理性质问宇宙与人性' },
  { name: '无限流·规则怪谈', desc: '以命试规则，逐副本求生' },
  { name: '悬疑', desc: '真相埋在细节里' },
  { name: '历史', desc: '以一介之身搅动时代洪流' },
  { name: '群像战争·争霸', desc: '势力与势力的长期博弈' },
  { name: '游戏竞技', desc: '机制即世界，技术即力量' },
  { name: '同人', desc: '在既有世界的缝隙里重写故事' },
  { name: '女性复仇', desc: '欠我的，连本带利还回来' },
  { name: '年代重生', desc: '带着记忆重活一遍' },
  { name: '言情', desc: '两个人的关系本身就是主线' },
  { name: '喜剧·轻小说', desc: '用反差和吐槽解构一切' },
]

// 二级细分（UI 建议项， 表第二列）。每一组都是 ≤6 项的候选，点击即追加为标签。
const GENRE_SUBGENRES = {
  玄幻仙侠: ['传统升级', '剑修求道', '宗门基建', '异世大陆', '西幻诡秘', '仙庭官场'],
  都市: ['都市异能', '都市商战', '文娱娱乐', '神医医术', '硬核科技', '都市异闻'],
  科幻: ['星际文明', '赛博朋克', '废土末日', '全球异变', '时间机制', '基建拓荒'],
  '无限流·规则怪谈': ['规则怪谈', '无限闯关', '生存游戏', '副本解谜'],
  悬疑: ['刑侦破案', '本格推理', '犯罪心理', '民俗惊悚'],
  历史: ['穿越争霸', '权谋朝堂', '科技工业', '历史考据', '种田治理'],
  '群像战争·争霸': ['领主国战', '星际战争', '势力争锋', '军团养成'],
  游戏竞技: ['第四天灾', '虚拟网游', '电子竞技', '全球游戏化', '领主争霸'],
  同人: ['综漫', '影视改写', '游戏同人', '历史同人'],
  女性复仇: ['真假千金', '弃妇休夫', '复仇千金', '宫斗宅斗', '觉醒自立'],
  年代重生: ['重生七零', '知青下乡', '年代致富', '工业建设', '市井生活'],
  言情: ['先婚后爱', '破镜重圆', '豪门契约', '娱乐圈甜宠', '双强互宠'],
  '喜剧·轻小说': ['反向迪化', '沙雕日常', '脑洞吐槽', '治愈经营'],
}

// 四维标签池是 UI 概念，不进 brief。tone / pov 跨类目共用，因此只在
// GLOBAL_TAG_POOLS 里维护一份；mechanic / trope 按类目存放。
const GLOBAL_TAG_POOLS = {
  tone: [
    '杀伐果断', '绝不憋屈', '智商在线', '轻松幽默', '沙雕爆笑',
    '高甜无虐', '极致压迫', '硬核考据', '热血燃向', '温馨治愈', '致郁暗黑',
  ],
  pov: [
    '独行侠', '群像伙伴', '师徒传承', '幕后黑手', '双强',
    '奶爸萌娃', '契约夫妻', '第一人称', '多线叙事', '反派视角',
  ],
}

const GENRE_TAG_POOLS = {
  玄幻仙侠: {
    mechanic: ['系统', '签到', '随身空间', '长生', '寿命交易', '推演模拟器', '洞天福地', '灵根变异', '血脉觉醒', '器灵'],
    trope: ['苟道流', '稳健流', '无敌流', '打脸逆袭', '退婚', '宗门流', '散修流', '炼丹流', '御兽流', '飞升流', '天骄争锋'],
  },
  都市: {
    mechanic: ['系统', '签到', '读心', '预知', '异能觉醒', '神医传承', '鉴宝眼', '科技外挂'],
    trope: ['装逼打脸', '打脸逆袭', '扮猪吃虎', '医术', '商战', '文娱', '重生', '战神归来', '隐世高人'],
  },
  科幻: {
    mechanic: ['随身空间', '系统', '时间循环', '推演模拟器', '基因改造', '机械义体', '数据灵魂'],
    trope: ['屯物资', '末日求生', '基建种田', '星际拓荒', '赛博朋克', '机甲', '硬科幻考据', '序列进化'],
  },
  '无限流·规则怪谈': {
    mechanic: ['系统', '副本机制', '读档回溯', '死亡惩罚', '道具合成'],
    trope: ['规则怪谈', '无限闯关', '生存游戏', '副本解谜', '苟道流', '智商在线'],
  },
  悬疑: {
    mechanic: ['读心', '预知', '侧写天赋', '通灵', '记忆回溯'],
    trope: ['本格推理', '刑侦破案', '犯罪心理', '民俗惊悚', '连环命案', '暴风雪山庄', '双重反转'],
  },
  历史: {
    mechanic: ['系统', '随身空间', '工业外挂', '过目不忘', '先知记忆'],
    trope: ['种田治理', '科技兴国', '权谋朝堂', '争霸篡位', '屯田基建', '历史考据', '外交博弈'],
  },
  '群像战争·争霸': {
    mechanic: ['领地系统', '兵种进化', '科技树', '领主面板', '全局沙盘'],
    trope: ['领主建设', '万国争霸', '军团养成', '势力争锋', '群像叙事', '种田基建', '国战'],
  },
  游戏竞技: {
    mechanic: ['第四天灾', '玩家面板', '数据化现实', 'NPC 觉醒', '游戏系统'],
    trope: ['虚拟网游', '电子竞技', '全球游戏化', '领主争霸', '职业选手', '开荒通关', '战术博弈'],
  },
  同人: {
    mechanic: ['穿越', '系统', '金手指', '世界线偏移'],
    trope: ['综漫', '影视改写', '游戏同人', '历史同人', '原著改写', '群像互动', '设定补完'],
  },
  女性复仇: {
    mechanic: ['读心', '系统', '重生记忆', '医术传承', '鉴谎'],
    trope: ['真假千金', '弃妇休夫', '复仇千金', '宫斗宅斗', '觉醒自立', '绝不原谅', '虐渣打脸', '掌控家业'],
  },
  年代重生: {
    mechanic: ['重生记忆', '随身空间', '系统', '先知优势'],
    trope: ['重生七零', '知青下乡', '年代致富', '工业建设', '市井生活', '考学翻身', '婚恋选择'],
  },
  言情: {
    mechanic: ['读心', '契约绑定', '先婚后爱', '破镜重圆'],
    trope: ['豪门契约', '娱乐圈甜宠', '双强互宠', '追妻火葬场', '破镜重圆', '青梅竹马', '先婚后爱', '身份反转'],
  },
  '喜剧·轻小说': {
    mechanic: ['读心', '迪化误解', '系统', '脑洞设定'],
    trope: ['反向迪化', '沙雕日常', '脑洞吐槽', '治愈经营', '日常流', '误会流', '单元剧'],
  },
}

// 技能路由唯一真源（三规则）。`dedicated_page` 全方案统一这一个名字；
// 游戏竞技 是唯一的 false，其 pages 由通用页承担，brief 会明确告知 Agent
// "本类目没有专属类型页，不要臆造"。
const SKILL_ROUTE_BY_GENRE = {
  玄幻仙侠: { primary: '$web-novel-genre-craft', dedicated_page: true, genre_pages: ['xianxia-progression.md', 'progression.md'] },
  都市: { primary: '$web-novel-genre-craft', dedicated_page: true, genre_pages: ['urban-business.md'] },
  科幻: { primary: '$web-novel-genre-craft', dedicated_page: true, genre_pages: ['science-fiction-worldbuilding.md'] },
  '无限流·规则怪谈': { primary: '$web-novel-genre-craft', dedicated_page: true, genre_pages: ['infinite-horror.md'] },
  悬疑: { primary: '$web-novel-genre-craft', dedicated_page: true, genre_pages: ['mystery.md'] },
  历史: { primary: '$web-novel-genre-craft', dedicated_page: true, genre_pages: ['historical-research.md'] },
  '群像战争·争霸': { primary: '$web-novel-genre-craft', dedicated_page: true, genre_pages: ['ensemble-war-factions.md'] },
  游戏竞技: { primary: '$web-novel-genre-craft', dedicated_page: false, genre_pages: ['progression.md', 'structure.md'] },
  同人: { primary: '$web-novel-genre-craft', dedicated_page: true, genre_pages: ['fanfiction-source-craft.md'] },
  女性复仇: { primary: '$web-novel-genre-craft', dedicated_page: true, genre_pages: ['female-revenge-era-rebirth.md'] },
  年代重生: { primary: '$web-novel-genre-craft', dedicated_page: true, genre_pages: ['female-revenge-era-rebirth.md'] },
  言情: { primary: '$web-novel-genre-craft', dedicated_page: true, genre_pages: ['romance.md'] },
  '喜剧·轻小说': { primary: '$web-novel-genre-craft', dedicated_page: true, genre_pages: ['comedy-dialogue.md'] },
}

// 无论选哪个类目都要先读这两页。
const REQUIRED_FIRST_PAGES = ['narrative-effect-contract.md', 'genre-craft.md']
// 仅当体量为 epic / saga 时追加（取舍表）。
const LONG_FORM_PAGE = 'long-form-endings.md'

/**
 * Resolve the skill route for a category and a scale.
 * @param {string} genreMain one of MAIN_GENRES.
 * @param {string} scaleId one of SCALE_SUGGESTIONS ids.
 * @returns {{primary: string, dedicated_page: boolean, required_first: string[], genre_pages: string[], extra: string[]}}
 */
function resolveSkillRoute(genreMain, scaleId) {
  const route = SKILL_ROUTE_BY_GENRE[genreMain]
  const scale = SCALES_BY_ID[scaleId]
  // is a scale condition, not an id list: epic and saga are exactly
  // the tiers whose declared floor reaches 200 万字.
  const longForm = Boolean(scale) && scale.minWords >= 200
  return {
    primary: route ? route.primary : '',
    dedicated_page: route ? route.dedicated_page : false,
    required_first: REQUIRED_FIRST_PAGES.slice(),
    genre_pages: route ? route.genre_pages.slice() : [],
    extra: longForm ? [LONG_FORM_PAGE] : [],
  }
}

/**
 * The four-dimension candidate pools for one category (progressive disclosure).
 * @param {string} genreMain one of MAIN_GENRES.
 * @returns {{mechanic: string[], trope: string[], tone: string[], pov: string[]}}
 */
function tagsForMainGenre(genreMain) {
  const own = GENRE_TAG_POOLS[genreMain] || { mechanic: [], trope: [] }
  return {
    mechanic: own.mechanic.slice(),
    trope: own.trope.slice(),
    tone: GLOBAL_TAG_POOLS.tone.slice(),
    pov: GLOBAL_TAG_POOLS.pov.slice(),
  }
}

/**
 * Append the tag when absent, strip it when present, preserving the
 * author's click order. Normalisation lives in `normalizeTagList` above.
 */
function toggleTag(value, tag) {
  const wanted = String(tag == null ? '' : tag).trim()
  if (!wanted) return String(value == null ? '' : value)
  const current = normalizeTagList(value)
  const key = wanted.toLowerCase()
  const exists = current.some((item) => item.toLowerCase() === key)
  const next = exists
    ? current.filter((item) => item.toLowerCase() !== key)
    : current.concat([wanted])
  return next.join(', ')
}

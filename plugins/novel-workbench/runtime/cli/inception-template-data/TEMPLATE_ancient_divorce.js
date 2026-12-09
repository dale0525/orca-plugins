// Staging preset — family F · ancient_divorce.
// Format contract for every staged file:
//   `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
const TEMPLATE_ancient_divorce = {
  id: 'ancient_divorce',
  title: '弃妇休夫 / 医毒双绝',
  tagline: '一纸休书 · 九枚银针 · 换来一纸和离',
  depth: 'full',
  genreMain: '女性复仇',
  genreTags: '弃妇休夫, 医术传承, 觉醒自立, 掌控家业, 智商在线',
  targetScale: 'standard',
  batch: 2,
  differentiator: '别的弃妇文靠新夫君撑腰，这本靠一箱银针和半部毒经：主角给自己开验伤单，把休妻依法改成和离，全程不借任何一个男人的势。',
  selling_points: ['开局用银针验出夫家全家慢性中毒', '每次毒理推演都给得出药材与剂量', '和离不是终点而是拿回嫁妆的手段', '公堂对峙句句扣着律条'],
  reader_promises: [
    '每次验毒都写明药材、剂量与发作时辰，读者可以跟着一起推',
    '主角引用的每一条律条都在前文查过，有出处可翻',
    '夫家每一次反扑都对应前文埋下的一处把柄',
    '和离与嫁妆的进度每卷可查，绝不靠某位贵人临时施恩推进',
  ],
  taboo: [
    '让主角为了体面放弃和离、忍到丈夫回心转意',
    '用「其实丈夫一直爱她」翻转弃妇处境',
    '让主角靠某位王爷的一句话压下公堂判决',
    '把医术写成念咒，不给药材和剂量',
  ],
  strategic_spine: '以被休弃妇的身份在夫家药铺正对面重开一间医馆，用验伤、验毒与《和离律》把夫家把持的药材行会一寸寸拆开，让他家的门第优势变成他家的把柄。',
  premise: '[诱因] 被夫家以「七出无子」写下休书、当夜就要抬出正门 → [主角] 精通医毒却藏了七年手艺的弃妇苏青梧 → [当下欲望] 拿到一纸和离书而不是休书，并把陪嫁与药铺原样抬回来 → [特有策略] 用银针验出丈夫与婆母长期服用的慢性毒，把休妻案翻成投毒案逼夫家谈和离 → [核心阻力] 把持本县药材行会、又与县衙仵作联姻的夫家程氏 → [失败代价] 和离一旦不成，她被以妒妇投毒反坐，嫁妆与陪嫁药铺全部充公，人发卖入官媒。',
  audience: '喜欢弃妇休夫、医毒双绝、公堂与宅斗博弈，且不接受以原谅收尾的女频读者',
  grandHook: {
    title: '陪嫁药铺地窖里的第三口药瓮',
    description: '地窖里并排三口药瓮，两口装着母亲的嫁妆药材，第三口封着程家老太爷暴毙那年剩下的药渣，她只需验出一味就能翻天。',
  },
  protagonist: {
    id: 'su_qingwu',
    name: '苏青梧',
    role: '被休弃妇 / 苏氏医馆唯一传人',
    capabilities: ['银针验毒与验伤', '能背《和离律》全文', '识得七百余味药材的性味与剂量'],
    aliases: ['苏氏三娘', '程家弃妇'],
    personality: ['手稳话冷', '先取证再开口', '从不欠人药钱'],
    appearance: '素色布裙外罩一件洗旧的青灰比甲，右手常戴一枚用来试药温的银戒',
    speech_style: '慢声细语，句句带着剂量与时辰',
  },
  starterItem: {
    name: '陪嫁的九针银囊',
    tier: 'spiritual',
    category: 'artifact',
    capabilities: ['九枚粗细不同的银针，可验毒、验伤、封穴', '针身遇砒霜类毒会发暗，可以直接当庭示人'],
    constraints: ['只能验出七日内所中之毒', '银囊离身超过一日便会被人认出旧主来路'],
    description: '褪色的青布囊，抽开时九枚银针依次排开，针尖磨得像新的一样亮。',
  },
  starterArt: {
    name: '医毒通辨手',
    tier: 'yellow',
    cost: ['每亲口尝一次药渣就要耗掉半日味觉，尝多了连砒霜的苦都分辨不出'],
    counter: ['遇到不入口、只外敷的慢毒就验不出来'],
    description: '以舌辨味、以指辨脉、以银辨毒三重相参的独门手法，出手即报药材与分量。',
  },
  volumePlan: [
    {
      title: '第一卷 休书抬出正门',
      narrative_goal: '被休当日不哭不闹，先给自己验伤并抄下休书上的错处',
      ending_hook: '休书上写「七出无子」，而她的脉象显示三年前那场小产是人为',
      climax_promise: '在程家门口当众验出婆母茶中的慢毒，逼程家不敢立刻发卖她',
      climax_stakes: '赢则争到三日搬嫁妆的期限，输则当日被发卖入官媒',
      climax_range: '8-12',
    },
    {
      title: '第二卷 对面开馆',
      narrative_goal: '在程家药铺正对面重开苏氏医馆，靠义诊立住脚',
      ending_hook: '第一个上门的病人带着程家的包药纸，纸上的药味与方子对不上',
      climax_promise: '在药材行会的验方会上当众验出程家一批药材掺假',
      climax_stakes: '赢则拿到行会许可正式行医，输则医馆被封、苏氏牌匾当街被砸',
      climax_range: '26-32',
    },
    {
      title: '第三卷 中毒的账簿',
      narrative_goal: '拿到程家老太爷暴毙的旧档，把休妻案翻成投毒案',
      ending_hook: '旧档里记录的仵作与今日县衙那位仵作是同一个人',
      climax_promise: '在县衙公堂上以药渣为证指出当年验尸被人改过',
      climax_stakes: '赢则程家主动求和离，输则以诬告尊长反坐杖八十',
      climax_range: '50-58',
    },
    {
      title: '第四卷 和离书上的印',
      narrative_goal: '逼程家在族中长辈面前签下和离书并吐出全部嫁妆',
      ending_hook: '和离书上的族印是假的，真正的族印在程家族兄手里',
      climax_promise: '在祠堂谈判桌上把程家三房私分的嫁妆清单一条条念完',
      climax_stakes: '赢则拿回陪嫁药铺与地窖，输则被判七出之条、净身出户',
      climax_range: '76-86',
    },
    {
      title: '第五卷 行会与药典',
      narrative_goal: '把苏氏药方写进县里药典，让程家的行会垄断彻底作废',
      ending_hook: '药典审定那日，程家族兄亮出了当年苏家被抄的旧案卷',
      climax_promise: '在药典审定会上以七百味药材的实证压过程家一房',
      climax_stakes: '赢则苏氏医馆成为县中药典的定稿方，输则苏家旧案重审、医馆充公',
      climax_range: '102-114',
    },
  ],
  firstChapter: {
    title: '第一章 休书上的第七个错字',
    follow_goal: '让读者在主角被抬出正门的同一章里看见她掏出银针验自己的伤，急着看她怎么把这张休书作废',
  },
}

INCEPTION_TEMPLATES.push(TEMPLATE_ancient_divorce)

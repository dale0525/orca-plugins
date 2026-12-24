// ── Inception catalogue · templates ────────────────────────────────
// GENERATED FILE — do not hand-edit. Every preset is authored as its own file
// under `scripts/inception-template-data/TEMPLATE_<id>.js`; run
// `node scripts/assemble-inception-templates.mjs` (or any build) to regenerate.
// The 36 presets are plain data in two depths: full (with the cast, the starter
// assets, and the volume plan) and contract (reader contract only).

const INCEPTION_TEMPLATES = []

// Staging preset — family A · A1.
// Format: `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
const TEMPLATE_revenge_upgrade = {
  id: 'revenge_upgrade',
  title: '退婚逆袭 / 传统升级',
  tagline: '退婚开局 · 三年之约 · 打脸不隔章',
  depth: 'full',
  genreMain: '玄幻仙侠',
  genreTags: '传统升级, 退婚, 打脸逆袭, 血脉觉醒, 杀伐果断, 独行侠',
  targetScale: 'epic',
  batch: 1,
  differentiator: '同族都在争「谁先突破」，这套争的是「谁先修好宗门那口断掉的护山灵脉」——主角的成长线绑在基建线上。',
  selling_points: ['退婚当场立三年之约', '每章都有可兑现的小胜', '敌人智商在线但必被反杀', '血脉伏笔层层回收'],
  reader_promises: [
    '每一次境界突破都在正文写清代价，绝无凭空顿悟',
    '当众立下的约誓必然在读者预期章节内兑现',
    '反派先动手的每一步都留有前文线索',
  ],
  taboo: [
    '为推进感情让主角原谅当年的退婚者',
    '把宗门长辈写成只会拖后腿的工具人',
    '用「突然觉醒上古记忆」直接跳过苦修过程',
  ],
  strategic_spine: '以被逐出宗门的废柴身份，靠可复现的锻体法与灵脉修复术逐层反打，把「修不好路的宗门」变成自己的势力根基。',
  premise: '[诱因] 退婚当日被逐出宗门且灵根被判为废 → [主角] 曾以锻器闻名的废徒萧羽 → [当下欲望] 在三年之内赢回一场当众的对决 → [特有策略] 用没人肯学的锻体法修复断脉并借脉聚气 → [核心阻力] 垄断灵脉的旧宗门长老会 → [失败代价] 三年之约败北后神魂被抽去做祭器。',
  audience: '喜爱传统升级、退婚开局、明确复仇线且不接受憋屈剧情的男频连载读者',
  grandHook: {
    title: '九曜古玉佩为何只认废灵根',
    description: '玉佩在前代主人手中碎裂过一次，据传只有被判定为废的灵根才能重新点亮它。',
  },
  protagonist: {
    id: 'xiao_yu',
    name: '萧羽',
    role: '被逐出宗门的废徒 / 锻器学徒',
    capabilities: ['焚天引气诀', '断脉重构双手', '以一敌众的近身搏杀'],
    aliases: ['废徒', '断脉萧羽'],
    personality: ['恩怨分明', '话少手狠', '不欠人情'],
    appearance: '一身洗旧的青灰外门服，右手虎口有常年握锤留下的厚茧',
    speech_style: '短句，先给结论再给理由',
  },
  starterItem: {
    name: '九曜古玉佩',
    tier: 'mystery',
    category: 'legacy',
    capabilities: ['压制一次必死之伤', '照出灵脉断口的位置'],
    constraints: ['每月至多动用一次，用后三日无法聚气'],
    description: '没有纹饰的旧玉佩，贴着皮肤时能听见极轻的锤声。',
  },
  starterArt: {
    name: '焚天引气诀',
    tier: 'yellow',
    cost: ['每引一次气便烧去一分寿元'],
    counter: ['寒属灵域内无法引气'],
    description: '以自身血气为炉的引气法，练成后外放的气带有灼痕。',
  },
  volumePlan: [
    {
      title: '第一卷 退婚与断脉',
      narrative_goal: '在全宗面前被退婚并逐出，同时第一次听见玉佩的锤声',
      ending_hook: '断脉处浮出一缕金线，玉佩上裂痕少了一道',
      climax_promise: '当众接下三年之约并立誓不回宗',
      climax_stakes: '赢则保住锻器学徒身份，输则当场被废去手足',
      climax_range: '12-16',
    },
    {
      title: '第二卷 锻体成脉',
      narrative_goal: '在小镇铁铺靠锻器活下来，把焚天引气诀练到能重修第一条断脉',
      ending_hook: '铺子地底挖出一截刻着宗门旧徽的断脉石',
      climax_promise: '以一炉废铁打出的刀击败来收铺的旧宗执法者',
      climax_stakes: '赢则保住铺子与断脉石，输则被押回宗门充作祭器材料',
      climax_range: '30-36',
    },
    {
      title: '第三卷 断脉归位',
      narrative_goal: '借断脉石重修三脉，第一次在正面战场压过旧宗门的同辈',
      ending_hook: '长老会公开宣布当年判他灵根为废的人是奉了谁的令',
      climax_promise: '在试炼台上连破两人，逼长老会当场翻案',
      climax_stakes: '赢则夺回名字，输则三年之约提前作废并立即处刑',
      climax_range: '52-60',
    },
    {
      title: '第四卷 护山灵脉',
      narrative_goal: '接手一条废弃护山灵脉，把散修与铁匠聚成自己的第一支人手',
      ending_hook: '灵脉深处镇压的东西开始按他的心跳呼吸',
      climax_promise: '以灵脉之力挡下旧宗门清算队的第一波围剿',
      climax_stakes: '赢则立住据点，输则追随者被逐散并贴上叛徒名',
      climax_range: '74-84',
    },
    {
      title: '第五卷 三年之约',
      narrative_goal: '赴约并当众击败退婚者，完成全书第一次总兑现',
      ending_hook: '败者背后浮出比长老会更高的手',
      climax_promise: '在约定的宗门大殿上正面击溃退婚者',
      climax_stakes: '赢则三年之约兑现并拿回祖宅，输则神魂当场被抽作祭器',
      climax_range: '98-108',
    },
    {
      title: '第六卷 灵脉之争',
      narrative_goal: '把灵脉修复术卖到各大势力，成为所有人不得不保的对象',
      ending_hook: '三大宗门同时宣布要「收编」他手上的修复术',
      climax_promise: '在拍卖场上让两大宗门为一条断脉互相压价',
      climax_stakes: '赢则修复术成为护身符，输则被按上「通敌」罪名围杀',
      climax_range: '126-138',
    },
    {
      title: '第七卷 长老会的账本',
      narrative_goal: '拿到长老会当年的判罚卷宗，把私仇变成全宗的公案',
      ending_hook: '卷宗最后一页写着玉佩前代主人的名字',
      climax_promise: '在宗门大比上公开卷宗并当场击溃执法长老',
      climax_stakes: '赢则长老会解散，输则被全宗通缉并夺去姓氏',
      climax_range: '156-170',
    },
    {
      title: '第八卷 锤声再响',
      narrative_goal: '点亮完整玉佩，把修为推到当世可及的最高处',
      ending_hook: '玉佩背后的铸者开口问他要拿这条命换什么',
      climax_promise: '以圆满断脉之身与旧宗门的幕后执棋人决战',
      climax_stakes: '赢则废徒之名彻底翻成传说，输则九曜佩碎、灵根永绝',
      climax_range: '188-204',
    },
  ],
}

INCEPTION_TEMPLATES.push(TEMPLATE_revenge_upgrade)

// Staging preset — family A · A2 cyber_cultivation.
// 赛博仙侠 / 工业化宗门 — full · standard。
const TEMPLATE_cyber_cultivation = {
  id: 'cyber_cultivation',
  title: '赛博仙侠 / 工业化宗门',
  tagline: '灵根可以量产 · 修行可以排产',
  depth: 'full',
  genreMain: '玄幻仙侠',
  genreTags: '宗门基建, 灵根变异, 硬核考据, 系统, 群像伙伴',
  targetScale: 'standard',
  batch: 1,
  differentiator: '别的宗门流写主角如何招到天赋最好的弟子，这套写主角如何让没有天赋的人也修得动——变强路径是把灵根做成可插拔的量产件，阻力是垄断灵石能源与符文专利、卡着散修修行许可的天枢集团。',
  selling_points: [
    '修行被拆成工序表，每一道工序都有良品率与报价',
    '主角的对手是能源与专利，不是某个老怪物',
    '义体改装与丹道互为替代方案，读者能看到技术路线之争',
    '散修排队买插件，宗门从零长成产业链',
  ],
  reader_promises: [
    '每一次插件的量产与失效都在正文给出良品率与批次编号',
    '主角的战斗力始终受灵力续航与配件寿命限制，不出现无限输出',
    '每一条技术路线在铺开前都写明成本，事后不许凭空升级',
  ],
  taboo: [
    '让主角凭一块天降残片直接解析出全部符文专利',
    '把散修写成只负责鼓掌、不参与生产与议价的背景板',
    '用一次义体暴走清场替代能源与产能层面的正面竞争',
  ],
  strategic_spine: '把修行工业化：以灵根插槽为入口，把天赋改造成可替换配件，用流水线把引气、淬体、结丹拆成标准工序并按批次卖给散修，再靠配件供给与售后维修把客户变成长期依附者。',
  premise: '[诱因] 靠替散修改装灵根糊口的黑市工坊被天枢集团以侵犯符文专利为名当场查封 → [主角] 修真城底层义体改装师、只信工序不信天赋的池砚 → [当下欲望] 在被通缉之前建起一条不依赖集团灵石的灵根生产线 → [特有策略] 把灵根改造成可量产可插拔的义体插件，用流水线把修行拆成标准工序卖给散修，再靠配件与售后回收利润 → [核心阻力] 垄断灵石能源与符文专利、卡着所有散修修行许可的天枢集团 → [失败代价] 生产线被判定侵权后，他身上的义体会被远程锁死，连走路都要重新学一遍。',
  audience: '喜欢机制设计、产业升级与工程细节，同时要看宗门从零做大的男频连载读者',
  grandHook: {
    title: '是谁给灵根申请了专利',
    description: '天枢集团的符文专利册第一页没有署名，只盖着一枚下界早已废止的宗门印。',
  },
  protagonist: {
    id: 'chi_yan',
    name: '池砚',
    role: '修真城底层义体改装师 / 流水线宗门的发起人',
    capabilities: ['灵根插件的临场改装与兼容调校', '把修行工序拆成可批量复制的标准动作', '以极低灵力驱动义体的省电打法'],
    aliases: ['池工', '给散修换灵根的那个'],
    personality: ['把一切都看成可优化的工序', '对客户守诺但报价很硬', '讨厌天赋这种说法'],
    appearance: '深灰工装外套，左臂是可拆卸的义体接口，护目镜常年推到额头上',
    speech_style: '术语夹着报价，说事必给工序编号',
  },
  starterItem: {
    name: '二手灵根插槽',
    tier: 'mortal',
    category: 'tool',
    capabilities: ['把任意灵根碎片装成可插拔的插件', '临时旁路一条被堵死的灵脉'],
    constraints: ['每插拔一次，插件寿命减少一成', '无法提升天赋上限，只能重排已有资质'],
    description: '从废品站淘来的旧插槽，外壳上还留着前一位使用者的名字缩写和干涸血渍。',
  },
  starterArt: {
    name: '节流引气诀',
    tier: 'yellow',
    cost: ['单位时间内引气量只有正统心法的三成'],
    counter: ['在灵脉断绝的荒区完全无法启动'],
    description: '为义体量身改写的省电心法，讲究用最小气量走最短回路。',
  },
  volumePlan: [
    {
      title: '第一卷 黑市工坊被查封',
      narrative_goal: '从查封现场带走插槽与被扣的客户名单，在废区重启一间只做散修生意的小铺',
      ending_hook: '客户名单上有一位署名用了天枢集团内部编号',
      climax_promise: '用一批临时改装的插件在废区当众修好一名被判废的散修',
      climax_stakes: '赢则散修口口相传、小铺排到订单，输则被举报并押去集团专利庭受审',
      climax_range: '6-10',
    },
    {
      title: '第二卷 第一条生产线',
      narrative_goal: '把引气与淬体拆成十二道工序，建起第一条不依赖集团灵石的插件产线',
      ending_hook: '产线上第一件不良品的故障点与集团专利册的附图完全一致',
      climax_promise: '在散修市集上以整批报价压过集团的零售价',
      climax_stakes: '赢则产线拿到第一批长期订单，输则产线被以劣质损害修行论处查封',
      climax_range: '24-30',
    },
    {
      title: '第三卷 灵石断供',
      narrative_goal: '在集团切断灵石供给后，为产线找出一条替代能源路线',
      ending_hook: '替代能源的源头是集团早年废弃的一处灵脉井',
      climax_promise: '带人重启废井并与守井的集团外包队正面交锋',
      climax_stakes: '赢则产线不断供并可对外供电，输则全城散修被停发修行许可',
      climax_range: '46-54',
    },
    {
      title: '第四卷 专利反诉',
      narrative_goal: '比对符文专利册，找出集团自己也侵犯下界旧宗门图纸的证据',
      ending_hook: '专利册第一页的旧宗门印属于一个早已被抹去的名字',
      climax_promise: '在专利庭上以旧图纸原件反诉集团专利无效',
      climax_stakes: '赢则符文专利公开、散修可自行生产，输则所有产线与插槽一并判归集团',
      climax_range: '70-80',
    },
    {
      title: '第五卷 标准之战',
      narrative_goal: '把自己的工序标准推成全城通行标准，并把宗门做成能自持的产业共同体',
      ending_hook: '第一版标准印出来时，署名栏留着一个空位',
      climax_promise: '在标准议定会上与集团代表就最后三项指标对赌',
      climax_stakes: '赢则标准通行、宗门立住并接手下城修行许可，输则义体被远程锁死、产线被拆解',
      climax_range: '96-108',
    },
  ],
}

INCEPTION_TEMPLATES.push(TEMPLATE_cyber_cultivation)

// Staging preset — family A · A3 xianxia_longevity.
// 长生苟道 / 稳健散修 — full · saga。
const TEMPLATE_xianxia_longevity = {
  id: 'xianxia_longevity',
  title: '长生苟道 / 稳健散修',
  tagline: '寿命是最硬的货币 · 每一次出手都要先在账上算赢',
  depth: 'full',
  genreMain: '玄幻仙侠',
  genreTags: '苟道流, 稳健流, 长生, 寿命交易, 散修流, 智商在线, 独行侠',
  targetScale: 'saga',
  batch: 1,
  differentiator: '同门比谁先突破境界，这套比谁先把「剩余寿数」攒够三百年——主角的每一次变强都必须先在账本上算得出盈余，算不赢就宁可不出手，阻力是一整套把散修当寿源收割的行业秩序。',
  selling_points: [
    '寿元账簿摊在明面上，每一次出手都能倒推成本',
    '主角九成篇幅在避战与议价，剩下一次出手就是收官',
    '敌人按寿数收割散修，主角反过来给他们记坏账',
    '长线回收：第一卷欠下的一笔寿债在第十一卷才还清',
  ],
  reader_promises: [
    '每动用一次寿元都在正文写清扣减数字，前后账目可逐章对照',
    '主角每一条关键情报都由角色在行动前至少提前两章亲口交代',
    '主角绝不因一时热血推翻既定避战方针，若要破例必在当章写明代价',
  ],
  taboo: [
    '让主角为救人凭空燃烧千年寿元却毫发无伤',
    '用「顿悟突破」跳过寿数不够就必须长期闭关的硬约束',
    '把散修同伴写成随时可牺牲、事后无人追责的消耗品',
  ],
  strategic_spine: '以一本只有自己能读的寿元账簿为锚，把修行从「搏命」改造成「算账」：先靠替人代账与倒卖寿数攒够本钱，再逐层买下能替自己兜底的规则与身份。',
  premise: '[诱因] 被师门当作试药人抽走四十年寿元并逐出药庐 → [主角] 出身药庐、精于记账的散修苏问渠 → [当下欲望] 在余寿耗尽之前凑够三百年寿数并彻底脱离被人抽寿的命运 → [特有策略] 用随身账簿把每一次出手折算成可承受的最小寿数支出，靠代账、倒卖寿数与旧物利滚利 → [核心阻力] 靠定期收割散修寿元维持运转、垄断寿数路引与交易渠道的续命行会 → [失败代价] 账簿被夺后他的余寿会被一次性划走，连转世投胎的资格都不剩。',
  audience: '偏好慢热布局、爽点来自「算准了」而不是「打爆了」的稳健流男频连载读者',
  grandHook: {
    title: '那本账簿为什么只翻得动他一个人的字',
    description: '账簿的前任主人也在同一间药庐试过药，最后一页留着半句没写完的「别还清」。',
  },
  protagonist: {
    id: 'su_wenqu',
    name: '苏问渠',
    role: '被师门抽走寿元的药庐散修 / 行脚账房',
    capabilities: ['折算术：把一次出手的代价预先换算成寿数支出', '药庐常识：辨药、配药、尝出毒性', '过目不忘的账目记忆'],
    aliases: ['苏账房', '四十年短命鬼'],
    personality: ['惜命到近乎刻薄', '应下的承诺必做', '不记仇只记账'],
    appearance: '洗得发白的青色行脚衫，腰间挂着两把算筹和一只缺角铜秤',
    speech_style: '先报数字再讲道理，谈价时一句废话都没有',
  },
  starterItem: {
    name: '缺角铜秤',
    tier: 'mystery',
    category: 'legacy',
    capabilities: ['称出一件物事上附着的剩余寿数', '把自愿献出的寿数暂存进秤砣'],
    constraints: ['只对自愿之物或已死之物生效，强取活人寿数无效', '每称一次，秤主要按所称寿数的十分之一付息'],
    description: '秤杆上刻满密密麻麻却数不清的细痕，秤砣比看上去重得多。',
  },
  starterArt: {
    name: '龟息折算诀',
    tier: 'yellow',
    cost: ['每避战一日修为停滞一日，寿元只减不增'],
    counter: ['闭息期间无法动用任何法术，被近身即是死局'],
    description: '把周身气机压低到近乎死物的呼吸法，练成后连妖兽都懒得看他第二眼。',
  },
  volumePlan: [
    {
      title: '第一卷 药庐抽寿',
      narrative_goal: '从师门药庐逃出，靠一纸欠条在小镇立住脚并第一次听见铜秤的响动',
      ending_hook: '账簿自己多出一行不是他笔迹的数字',
      climax_promise: '用提前算好的三日断粮逼药庐主事当众承认抽寿',
      climax_stakes: '赢则拿回被抽走的四十年中的十年，输则被当作试药废料处理',
      climax_range: '8-12',
    },
    {
      title: '第二卷 行脚账房',
      narrative_goal: '靠替人代记账攒下第一笔可用寿数，摸清续命行会的路引规矩',
      ending_hook: '一桩代账生意的账本上盖着行会路引的残印',
      climax_promise: '在岁末市集当众拆穿有人用死人寿数冲抵活人欠账',
      climax_stakes: '赢则拿到路引资格，输则被行会列入坏账名单逐出城镇',
      climax_range: '26-32',
    },
    {
      title: '第三卷 秤砣里的第一笔',
      narrative_goal: '用铜秤接下第一笔自愿献寿，并第一次称出对手的剩余寿数',
      ending_hook: '秤砣里多出一声不属于他的呼吸',
      climax_promise: '用一笔寿数买通守关人，换来对手闭关的确切日子',
      climax_stakes: '赢则提前一月掌握对手虚实，输则铜秤被行会扣下当众销毁',
      climax_range: '48-56',
    },
    {
      title: '第四卷 续命行会的坏账',
      narrative_goal: '混进行会账房当差，摸清收割散修寿元的整条链路',
      ending_hook: '账房最深处锁着一册写满散修名字的到期簿',
      climax_promise: '在年终核账时把行会自己的坏账做成公开亏空',
      climax_stakes: '赢则带走半册到期簿，输则被当成盗账者当众折寿',
      climax_range: '72-82',
    },
    {
      title: '第五卷 到期簿上的人',
      narrative_goal: '按到期簿找到第一批将被收割的散修，把他们变成同盟',
      ending_hook: '名单第一个名字是三年前救过他的人',
      climax_promise: '以账簿为凭据在荒原上拦下行会的收割队',
      climax_stakes: '赢则救下十七人并立起第一支人手，输则连同被救者一起被记为逃户',
      climax_range: '98-110',
    },
    {
      title: '第六卷 长寿坊',
      narrative_goal: '用救命之恩盘下一座小镇，改造成只认契约不认出身的落散户',
      ending_hook: '镇底灵脉被人提前埋下抽寿阵',
      climax_promise: '在开坊当日当众拆阵，反手扣下布阵者自己的寿数',
      climax_stakes: '赢则长寿坊立住并引来第一批投奔者，输则全镇被抽成空壳替行会顶罪',
      climax_range: '128-142',
    },
    {
      title: '第七卷 三百年之约',
      narrative_goal: '把余寿第一次推过一百年，成为行会无法随手碾死的对象',
      ending_hook: '行会递来一纸收编契约，署名处已有人替他签好',
      climax_promise: '在行会议事堂上把收编契约改成对赌条款',
      climax_stakes: '赢则拿到行会一席之地与豁免权，输则全部寿数被抵作行会公产',
      climax_range: '160-176',
    },
    {
      title: '第八卷 寿数的源头',
      narrative_goal: '追查行会寿数来源，发现被圈养数百年的长命村',
      ending_hook: '村里最老的人报出的年纪比行会成立还早',
      climax_promise: '强行开村并放走被圈养的献寿者',
      climax_stakes: '赢则行会失去稳定寿源开始内乱，输则长寿坊被断供寿数、一月内反噬',
      climax_range: '196-214',
    },
    {
      title: '第九卷 坏账结算日',
      narrative_goal: '联合所有被收割过的散修一起向行会集体讨账',
      ending_hook: '行会账房自焚，烧剩的一页指向仙庭',
      climax_promise: '在总账房公开到期簿并当众销账',
      climax_stakes: '赢则行会解散、寿数路引归公，输则所有讨账者被一次性划走余寿',
      climax_range: '236-256',
    },
    {
      title: '第十卷 仙庭的应收',
      narrative_goal: '把寿数生意做到仙庭账面上，换一个合法身份',
      ending_hook: '仙庭批文里写着要他代管下界寿数',
      climax_promise: '用一纸批文反将仙庭派来的收账使',
      climax_stakes: '赢则洗白身份并拿回被抽的四十年，输则被打成私贩寿数的妖人',
      climax_range: '282-304',
    },
    {
      title: '第十一卷 账簿的前任',
      narrative_goal: '找到账簿前任主人留在药庐的最后半页',
      ending_hook: '半页上写着「别还清」，落款却是他的名字',
      climax_promise: '在药庐旧址与前代账房留下的残魂对账',
      climax_stakes: '赢则弄清账簿的真正代价并续上寿数上限，输则被残魂换走身份永困账簿',
      climax_range: '336-360',
    },
    {
      title: '第十二卷 长生',
      narrative_goal: '用账簿重整下界寿数规则，把长生从特权变成可结算的公共账',
      ending_hook: '新账簿第一页空着，等他写下第一个名字',
      climax_promise: '与靠吞寿续命的旧仙在药庐原址决战',
      climax_stakes: '赢则寿数归众、散修不再被抽，输则账簿碎裂、他连这一世都不剩',
      climax_range: '396-424',
    },
  ],
}

INCEPTION_TEMPLATES.push(TEMPLATE_xianxia_longevity)

// Staging preset — family A · A4 xianxia_clan.
// 家族修仙 / 资源经营 — full · epic。
const TEMPLATE_xianxia_clan = {
  id: 'xianxia_clan',
  title: '家族修仙 / 资源经营',
  tagline: '族产可以分割、抵押、转让 · 除了祖训',
  depth: 'full',
  genreMain: '玄幻仙侠',
  genreTags: '宗门基建, 传统升级, 智商在线, 群像伙伴, 灵根变异',
  targetScale: 'epic',
  batch: 2,
  differentiator: '其他家族流写主角如何打赢外敌，这套写主角如何把自家的灵田、人口与祖坟都折算成一张能流通的族产券——增长点来自族内资产的流动性，阻力来自靠祖训冻结契书的嫡脉三房族老会。',
  selling_points: [
    '族内资源明码标价，每一场族争都能算出输赢差额',
    '主角不靠天赋，靠把祖产拆开再重组',
    '嫡脉三房是讲规矩的对手，不是无脑反派',
    '每一支被并购的支脉都会在后续卷里回本',
  ],
  reader_promises: [
    '每一次族产转手都在正文附上份额与亩产数字，读者可自行核账',
    '主角每一次开口许诺，兑现或违约都在三章内落到正文',
    '族老会每一次反对都建立在既有的成文祖训之上，不临时新编规矩',
  ],
  taboo: [
    '让主角凭血脉觉醒一夜翻盘，绕开经营与积累的全部过程',
    '把族中长辈写成只会拖后腿、集体降智的障碍',
    '用一场灭门惨案清空家族矛盾，替代族产与权力的正面博弈',
  ],
  strategic_spine: '把血缘家族改造成可以增发、抵押、并购的股份制：以灵田亩产与人口为锚发行族产券，用经营手段把衰败支脉变成自己的股东，再回头买下嫡脉三房手里的契书解释权。',
  premise: '[诱因] 嫡脉以「祖训不可分割」为由夺走三房最后三十亩灵田 → [主角] 裴家三房记账子弟、手里握着半匣旧契的裴无咎 → [当下欲望] 在族祭之前把三房被夺的灵田按份额折算回来 → [特有策略] 把族产按亩产与人口拆成可抵押可流通的族产券，用经营与并购把衰败支脉绑上自己的账 → [核心阻力] 把持灵田契书与祖训解释权、靠冻结族产流转吃绝户的嫡脉三房族老会 → [失败代价] 三房被正式除名，他与母亲一起被逐出族地，连灵根启蒙都被收回。',
  audience: '喜欢家族经营、资源换算与长期博弈，能接受主角先吃亏再翻盘的男频连载读者',
  grandHook: {
    title: '祖训为何单列「族产不可分割」',
    description: '契匣第九格空着，垫底的一页写着：若有一日第九格被打开，裴家就已经不是裴家了。',
  },
  protagonist: {
    id: 'pei_wujiu',
    name: '裴无咎',
    role: '裴家三房记账子弟 / 族产券的发起人',
    capabilities: ['族产折算术：把灵田亩产、人口与护山大阵折成可流通份额', '经营谈判：用对赌条款换取支脉支持', '筑基初期剑术，够自保不够逞强'],
    aliases: ['三房账房', '卖祖产的那个'],
    personality: ['认账不认亲', '把规矩摆在人情前面', '受过的恩必用契约还'],
    appearance: '半旧靛蓝长衫，袖口常年沾墨，腰间挂着族中发的铜牌',
    speech_style: '开口先摆条款，情分留到最后一句',
  },
  starterItem: {
    name: '裴氏族产契匣',
    tier: 'spiritual',
    category: 'artifact',
    capabilities: ['把族产按份额拆成可转让的券', '记录每一笔族产的转手与抵押'],
    constraints: ['只在族地界内生效', '每次开匣需一炷香内无人打断'],
    description: '祖上传下的乌木契匣，内里分九格，每格压着一支不同支脉的旧契。',
  },
  starterArt: {
    name: '九转归元诀',
    tier: 'yellow',
    cost: ['每转一次折损当年灵田收成一成', '转数不足时无法动用族中大阵'],
    counter: ['在族地灵田之外运转无效，等于凡人体质'],
    description: '裴家祖传的养脉法，练的是自己的灵脉，吃的是族里的收成。',
  },
  volumePlan: [
    {
      title: '第一卷 三房的三十亩',
      narrative_goal: '在族祭前找到被夺灵田的旧契凭据，逼嫡脉承认三房还在册',
      ending_hook: '契匣第一格底下压着一张写着他名字的旧券',
      climax_promise: '在族学考绩上以亩产账目压过嫡脉同辈',
      climax_stakes: '赢则三房保住灵田并拿回记账权，输则当月被除名逐出族地',
      climax_range: '10-14',
    },
    {
      title: '第二卷 族产券',
      narrative_goal: '发行第一批族产券，把两支持观望态度的支脉拉进自己的账',
      ending_hook: '第一张券在族外被人接手，买主不是裴家人',
      climax_promise: '在族市上当场兑付第一笔券息，压倒嫡脉的拆台',
      climax_stakes: '赢则族产券被认可为可流通凭证，输则被定成私改族产、废去记账权',
      climax_range: '30-36',
    },
    {
      title: '第三卷 账对不上',
      narrative_goal: '查出族库亏空出自嫡脉三房，把亏空做成公开账目',
      ending_hook: '亏空的最后一笔流向族外一处无名灵矿',
      climax_promise: '在季度核账上把三房经手的烂账摊在全族面前',
      climax_stakes: '赢则三房交出部分灵田经营权，输则被反咬成做假账的贼',
      climax_range: '54-62',
    },
    {
      title: '第四卷 支脉联盟',
      narrative_goal: '联合六支已被吃绝户的边缘支脉，成立族产券的联合兑付',
      ending_hook: '联盟名单上多出一位本该已死的上一代族老',
      climax_promise: '在支脉联席会上以多数票推翻一项旧族规',
      climax_stakes: '赢则联名席位的票权落定，输则联盟被逐条拆散、发起者被逐出族谱',
      climax_range: '80-90',
    },
    {
      title: '第五卷 灵田之争',
      narrative_goal: '与嫡脉争夺一条决定全族收成的下等灵脉归属',
      ending_hook: '灵脉下游挖出裴家以外另一姓的界碑',
      climax_promise: '在灵脉勘界现场以契书与水路账目赢下裁断',
      climax_stakes: '赢则拿到灵脉六成份额，输则三房所有田产被并入嫡脉公账',
      climax_range: '108-120',
    },
    {
      title: '第六卷 族祭翻案',
      narrative_goal: '在族祭上公开祖训原文，夺回被嫡脉垄断的解释权',
      ending_hook: '祖训原件背面写着当年订立者的私印与另一个姓氏',
      climax_promise: '在族祭大典上当众开匣验契',
      climax_stakes: '赢则三房恢复嫡系待遇并改组族老会，输则全族按叛族论处、夺姓逐出',
      climax_range: '138-152',
    },
    {
      title: '第七卷 并购嫡脉',
      narrative_goal: '用族产券反向收购嫡脉抵押在外的灵田与矿权',
      ending_hook: '被收购矿权的原主找上门，开口叫的是他父亲的名字',
      climax_promise: '在族老会改选上以持券份额拿下多数席位',
      climax_stakes: '赢则族政与契匣钥匙同时到手，输则族产券被宣布作废、他一夜间破产',
      climax_range: '172-186',
    },
    {
      title: '第八卷 契匣第九格',
      narrative_goal: '打开契匣第九格，把裴家从血缘家族改成可对外招股的山门',
      ending_hook: '第九格里只有一张空券，等着全族签名',
      climax_promise: '在族地大阵前与不肯改制的守旧长老决战',
      climax_stakes: '赢则新族约生效、裴家立成一方山门，输则契匣被毁、族产散尽、他母亲被逐',
      climax_range: '208-226',
    },
  ],
}

INCEPTION_TEMPLATES.push(TEMPLATE_xianxia_clan)

// Staging preset — family A · A5 western_occult.
// 诡秘西幻 / 序列晋升 — full · standard。
const TEMPLATE_western_occult = {
  id: 'western_occult',
  title: '诡秘西幻 / 序列晋升',
  tagline: '晋升不是赌博 · 是一份可以先请律师看过条款的契约',
  depth: 'full',
  genreMain: '玄幻仙侠',
  genreTags: '西幻诡秘, 硬核考据, 智商在线, 独行侠, 血脉觉醒',
  targetScale: 'standard',
  batch: 2,
  differentiator: '同类序列文让主角靠运气与胆量扛过失控，这套让主角把晋升写成一份份带违约条款的仪式契约——变强的路径建立在把代价合法转嫁给签过字的担保人之上，阻力是垄断安全配方与序列名录的审查庭。',
  selling_points: [
    '每次服食魔药前都把代价、替身与见证人列成清单',
    '敌我双方都要受契约约束，翻脸成本写进条款',
    '序列知识靠考古式比对残缺抄本还原，不靠金手指',
    '失控值是一条可见的进度条，读者始终知道还剩多少余地',
  ],
  reader_promises: [
    '每一份仪式契约的条款在签字前完整写出，事后逐条兑现',
    '主角每次晋升的失控值与剩余额度都在当章写明',
    '配方里被抹去的那一行由正文中的抄本比对推出，不靠角色直觉',
  ],
  taboo: [
    '让主角凭意志力硬扛过失控，跳过替身与见证人的布置',
    '把教会与审查庭写成纯恶势力，不给出其维持垄断的成文理由',
    '用一次意外获得高序列能力直接跳过晋升仪式与代价',
  ],
  strategic_spine: '以「仪式对账」为核心方法：把每一次魔药与晋升都拆成可签署、可追责的条款，让失控的代价落在提前签字的担保人身上，再用一批批被销毁的残缺抄本还原被审查庭抹掉的配方。',
  premise: '[诱因] 抄经时抄到自己名字被列进必除名名录，当天被逐出修道院 → [主角] 精通古语与契约格式的除名抄经员艾德里安·福斯特 → [当下欲望] 在失控值涨满之前安全走完序列九到序列七的第一步 → [特有策略] 把每次服食魔药与晋升都做成仪式对账，提前写好替身、见证人与违约条款，让失控代价落在签过字的担保人身上 → [核心阻力] 把持唯一安全晋升配方与序列名录、靠销毁副本维持垄断的圣典审查庭 → [失败代价] 失控值涨满后他会被写成一份公开的神话生物出没记录，连名字都不会剩下。',
  audience: '喜欢规则清晰、代价明确、以智性博弈推进的西幻与诡秘流男频连载读者',
  grandHook: {
    title: '被抹掉的那一行配方是什么',
    description: '所有幸存的序列配方里，第七步的第三行都被同一把刀刮去，而刮痕的运笔习惯完全一致。',
  },
  protagonist: {
    id: 'adrian_foster',
    name: '艾德里安·福斯特',
    role: '被教会除名的抄经员 / 序列仪式的对账人',
    capabilities: ['仪式对账：把晋升步骤写成带违约条款的契约', '古语辨读：从残缺抄本里看出被抹掉的一行', '低阶序列「抄书人」的速记与暗示'],
    aliases: ['福斯特先生', '除名的抄经员'],
    personality: ['对条款较真到不近人情', '不信神只信签名', '少言但记性极好'],
    appearance: '黑色旧呢外套，袖口有洗不掉的墨渍，右手小指戴着一枚磨平的印章戒',
    speech_style: '用条款说话，习惯把问题变成一份待签的清单',
  },
  starterItem: {
    name: '天平会见证章',
    tier: 'spiritual',
    category: 'tool',
    capabilities: ['让一份仪式契约在双方签名后不可单方撕毁', '照出契约里被隐瞒的一条代价'],
    constraints: ['必须有两名自愿见证人同时在场', '每用一次就要以本人一段记忆作押'],
    description: '一枚黄铜印章，印面刻着一架缺了左盘的秤。',
  },
  starterArt: {
    name: '抄书人呼吸法',
    tier: 'yellow',
    cost: ['每次动用后必须照抄一遍当天所读之书，否则失控值累积'],
    counter: ['在教堂与神殿范围内完全失效'],
    description: '序列九的基础冥想法，靠复写别人的字句把自己的心神钉在纸面上。',
  },
  volumePlan: [
    {
      title: '第一卷 除名',
      narrative_goal: '在被逐出修道院后活过第一夜，弄清除名名录上的编号含义',
      ending_hook: '编号对应的不是人，而是一批被销毁的抄本',
      climax_promise: '用一份伪造的旁听证混进审查庭的销毁场',
      climax_stakes: '赢则拿到一本残缺的序列九配方，输则当场被当作窃书贼处决',
      climax_range: '6-10',
    },
    {
      title: '第二卷 第一份契约',
      narrative_goal: '完成第一次仪式晋升，并让替身条款第一次真正生效',
      ending_hook: '替身死前的最后一句话叫的是他母亲的名字',
      climax_promise: '在失控边缘以对账条款把代价转给违约的担保人',
      climax_stakes: '赢则稳住序列九并立起契约模板，输则失控值涨满被当街清除',
      climax_range: '22-28',
    },
    {
      title: '第三卷 审查庭的副本',
      narrative_goal: '比对各城抄本，推出被抹掉的第七步第三行到底是什么',
      ending_hook: '推出来的那一行写着「签名者须为至亲」',
      climax_promise: '在审查庭的公开听证上以抄本比对当众质疑配方完整性',
      climax_stakes: '赢则配方原件被启封重验，输则所有副本连同他一起被列为禁书处理',
      climax_range: '46-54',
    },
    {
      title: '第四卷 序列七的门票',
      narrative_goal: '凑齐晋升序列七所需的担保人，把审查庭内部的人拉进契约',
      ending_hook: '担保名单上有一位审查官的名字被人提前划掉又写回',
      climax_promise: '在晋升仪式上以违约条款反制中途反悔的担保人',
      climax_stakes: '赢则踏进序列七、拿到进入总庭书库的资格，输则失控成神话生物、被写入出没记录',
      climax_range: '72-82',
    },
    {
      title: '第五卷 第七步第三行',
      narrative_goal: '进入总庭书库，验证被抹掉的那一行并决定是否公开',
      ending_hook: '原件末尾有他尚未出生时就已经按下的印章',
      climax_promise: '在总庭书库与守着配方的最后一任编纂官对账',
      climax_stakes: '赢则序列路径公开、审查庭失去垄断，输则契约反噬、他成为配方里被抹掉的那一行',
      climax_range: '100-114',
    },
  ],
}

INCEPTION_TEMPLATES.push(TEMPLATE_western_occult)

// Staging preset — family A · A6 xianxia_sword.
// 剑修求道 / 极于情极于剑 — contract · standard。契约深度：只给读者承诺，不给主角卡与卷纲。
const TEMPLATE_xianxia_sword = {
  id: 'xianxia_sword',
  title: '剑修求道 / 极于情极于剑',
  tagline: '此生只出一剑 · 情不断则剑不利',
  depth: 'contract',
  genreMain: '玄幻仙侠',
  genreTags: '剑修求道, 极致压迫, 独行侠, 器灵, 传统升级',
  targetScale: 'standard',
  batch: 2,
  differentiator: '其他剑修流写剑意如何越来越强，这套写主角的剑只随「放下」而利——每斩断一段情，剑身便重铸一次，阻力是他自己不肯放的那一部分，而不是更强的剑客。',
  selling_points: [
    '每一式剑招都对应一段被他亲手斩断的关系',
    '剑会替他记得所有不愿再提的名字',
    '对手多是同样走在断情路上的旧友',
    '全篇只出十余剑，每一剑都有名有账',
  ],
  reader_promises: [
    '每次剑身重铸都在正文写出被斩断的是哪一段情、由哪个具体动作完成',
    '主角的剑力上限始终等于他已斩断的情缘数目，剑力不凭情绪临时暴涨',
    '每一场决战都以剑本身的形制与旧痕决定胜负，不靠场外救兵',
  ],
  taboo: [
    '让主角在决战前夜靠回忆旧情凭空提升剑意',
    '把断情的代价写成事后一句心理描写就交代过去',
    '让配角反复复活来免除主角斩情的实际损失',
  ],
  strategic_spine: '反用「情之所至，剑之所向」：把断情当作唯一的淬火工艺，主角每放下一个人就重铸一次剑，以失去换取锋利，并把每一段被斩断的情都留作剑上的刻痕。',
  premise: '[诱因] 剑冢试剑时被同门设计，亲手折断了自己佩剑的剑脊 → [主角] 一生只练一剑、以情养剑的剑修谢照雪 → [当下欲望] 在剑意反噬耗尽神魂之前重铸一柄不会被任何人折断的剑 → [特有策略] 每斩断一段至亲至近的情缘便重铸一次剑身，把放下当成唯一的淬火工艺 → [核心阻力] 以断情为教义、专门收编重铸失败者并夺其剑的斩情宗 → [失败代价] 剑身第七次重铸时若仍未斩断最后一情，他的神魂会被熔进剑里，从此再也拿不动它。',
  audience: '偏好极情与极道对撞、能接受主角一路做减法并付出真实损失的剑修题材读者',
}

INCEPTION_TEMPLATES.push(TEMPLATE_xianxia_sword)

// Staging preset — family A · A7 immortal_bureaucracy.
// 仙庭官场 / 飞升后打工人 — contract · epic。契约深度：只给读者承诺，不给主角卡与卷纲。
const TEMPLATE_immortal_bureaucracy = {
  id: 'immortal_bureaucracy',
  title: '仙庭官场 / 飞升后打工人',
  tagline: '飞升不是终点 · 是三十五级仙班的起点',
  depth: 'contract',
  genreMain: '玄幻仙侠',
  genreTags: '仙庭官场, 智商在线, 飞升流, 群像伙伴, 轻松幽默',
  targetScale: 'epic',
  batch: 2,
  differentiator: '其他仙侠写飞升之后如何更强，这套写飞升之后如何被编进仙庭的绩效表——主角的每一次变强都要先通过考功司的量化考核，阻力是一整套把飞升者当耗材的官僚流程，而非某个更强的仙人。',
  selling_points: [
    '仙庭的每一道流程都有编号，主角靠编号找漏洞',
    '升迁、功德与差事全部可量化，爽点是批文批下来',
    '同僚各有算盘，跨部门推诿写得比斗法好看',
    '主角从三十五级仙班往上爬，每一级都有具体待遇差',
  ],
  reader_promises: [
    '每一次仙职升迁都在正文写明考核项、分值与排名，读者可自行核对',
    '主角钻的每一个流程漏洞都出自前文已出现的仙庭条令',
    '每一桩差事的赏罚在接差当章写清，事后不得临时改判',
  ],
  taboo: [
    '让主角靠一次大战功直接越过所有仙职等级',
    '把仙庭写成毫无规则、上级想杀谁就杀谁的草台班子',
    '用下界旧敌追上来寻仇替代仙庭内部的考核博弈',
  ],
  strategic_spine: '把下界账房的手艺搬进仙庭：将功德、香火与差事全部换算成可比较的绩效数字，顺着跨部门流程的缝隙取权限，用合规的文书工作把一整套把人当耗材的制度改成自己的台阶。',
  premise: '[诱因] 飞升当日被编入最末等的三十五级仙班，分派去看守一口早已不用的丹炉 → [主角] 带着下界账房手艺飞升、连仙职名目都没弄懂的顾行之 → [当下欲望] 在第一个考核期结束前把仙职从三十五级抬到能自选差事的位置 → [特有策略] 把仙庭的功德考核换算成可量化的绩效指标，再顺着跨部门流程的缝隙给自己批权限 → [核心阻力] 用飞升名额做赏罚、把持功德账本与升迁名录的考功司 → [失败代价] 考核连败后他被降为不入流的丹炉杂役，名录上再不记录任何升迁。',
  audience: '喜欢体制内博弈、流程攻防与职场幽默，同时要看修仙爽感的男频连载读者',
}

INCEPTION_TEMPLATES.push(TEMPLATE_immortal_bureaucracy)

// Staging preset — family B · B1. Full depth, medium scale.
const TEMPLATE_urban_system = {
  id: 'urban_system',
  title: '都市异能 / 系统脑洞',
  tagline: '报修开局 · 工单换命 · 一座修不完的城市',
  depth: 'full',
  genreMain: '都市',
  genreTags: '都市异能, 系统, 异能觉醒, 智商在线, 独行侠, 扮猪吃虎',
  targetScale: 'medium',
  batch: 1,
  differentiator: '同题材的系统都在给主角加属性点，这套把整座城市当成一台待保修的机器——他想变强，就必须先替系统把一笔笔维修账结清。',
  selling_points: [
    '每张工单都是一次当众可兑现的解决',
    '系统只派活、不发奖励，变强全靠干活挣',
    '被登记成「设备本体」的人可以一个个赎回来',
    '工单编号本身就是贯穿全书的主线线索',
  ],
  reader_promises: [
    '每一张工单的故障原理都在动手前讲清，主角只用读者已经知道的信息解决它',
    '主角说出口要结清的工单，都在读者数得过来的章节内结清',
    '「设备本体」名单上出现过的每个名字，最后都给出明确下落',
  ],
  taboo: [
    '把系统写成张口就送能力、无条件发奖励的许愿池',
    '让主角靠一次凭空觉醒的异能跳过维修过程直接翻盘',
    '把被登记为「设备本体」的人写成没有名字的一次性背景板',
  ],
  strategic_spine: '以城中村手机维修铺店主的身份靠给现实里的异常开维修工单维生，把每一张结清的收据攒成运维点数，再用点数一点点赎回被安泰维保登记为「设备本体」的人。',
  premise: '[诱因] 送修的一台旧手机会自己拨出一通没人接的电话，并报出一串不属于任何运营商的故障编号 → [主角] 靠修手机维生、做过七年家电厂维修工的岑照 → [当下欲望] 攒够运维点数补上母亲欠在医院的手术费 → [特有策略] 用「随手拍·城市报修」给现实里的异常开工单，靠替系统干活换点数 → [核心阻力] 把持异常收容权、靠压着工单不修吃补贴的安泰维保处置科 → [失败代价] 逾期未结的工单累积满一百小时，他会连同自己的名字被判定为设备本体就地回收。',
  audience: '喜欢系统流、异能觉醒与轻悬疑，能接受主角靠一单一单干活变强、不接受开局无敌的男频都市读者',
  grandHook: {
    title: '挂在系统最上面那张关不掉的工单 0001',
    description: '它永远无法结项，申请人一栏写着岑照自己的名字，受理时间是他十岁那年——也正是他母亲被登记成第一个「设备本体」的那一天。',
  },
  protagonist: {
    id: 'cen_zhao',
    name: '岑照',
    role: '城中村手机维修铺店主 / 前家电厂维修工',
    capabilities: ['异常目视成像', '工单质押', '故障定位'],
    aliases: ['岑师傅', '编号 0347'],
    personality: ['认死理', '不欠账', '嘴上不饶人'],
    appearance: '常年一件洗得发白的工装外套，右耳挂着一只只剩一边响的旧蓝牙耳机',
    speech_style: '像开维修单一样说话：先报故障，再报价，最后问一句修不修',
  },
  starterItem: {
    name: '随手拍·城市报修',
    tier: 'mystery',
    category: 'tool',
    capabilities: ['把现实里的异常拍成可派发的工单', '按工单难度预付运维点数'],
    constraints: ['每天最多提交三张工单', '工单未结清之前不能下线休息', '点数透支会被系统登记为设备本体'],
    description: '手机里一个删不掉的预装应用，图标是一把扳手压着一张派工单，打开时能听见极轻的电流声。',
  },
  starterArt: {
    name: '接单手',
    tier: 'yellow',
    cost: ['每接一张工单，他身上就会留下一处与故障同源的痕迹'],
    counter: ['在地铁隧道深处、限电的旧城区等系统离线区完全无法接单'],
    description: '把「接单」本身练成一门手法：别人修的是东西，他修的是这座城市出错的那一段规则。',
  },
  volumePlan: [
    {
      title: '第一卷 三张工单',
      narrative_goal: '在城中村的维修铺里靠报修攒出第一笔运维点数，并查清第一起反复出现的同一场事故',
      ending_hook: '系统里翻出一张申请人写着他自己名字的旧工单，受理年份是十年前',
      climax_promise: '暴雨夜用三张工单把困在塌方地下车库的三十个人全捞出来',
      climax_stakes: '赢则保住工单权限并拿到第一笔系统奖励，输则点数清零、被登记为设备本体当场回收',
      climax_range: '14-18',
    },
    {
      title: '第二卷 安泰维保',
      narrative_goal: '打进那家压着工单不修的外包公司，拿到异常收容权的名册',
      ending_hook: '名册第一页写着本市第一个「设备本体」的编号，户主是他母亲',
      climax_promise: '在维保公司年会上把压了七年的工单一次性派发出去',
      climax_stakes: '赢则接管城南片区的报修权，输则被按上制造异常的罪名当场收容',
      climax_range: '32-38',
    },
    {
      title: '第三卷 工单 0001',
      narrative_goal: '顺着名册查到十年前的第一个故障点，弄清系统为什么以他的名义立项',
      ending_hook: '系统提示：本项目结项后，申请人将被注销',
      climax_promise: '在故障源点把自己填成工单标的，亲手完成这一次报修',
      climax_stakes: '赢则关掉那张挂了十年的旧工单并从设备本体名单上划掉自己，输则被就地注销、连同他修好过的一切归零',
      climax_range: '54-62',
    },
  ],
}

INCEPTION_TEMPLATES.push(TEMPLATE_urban_system)

// Staging preset — family B · B2. Full depth, standard scale.
const TEMPLATE_urban_tycoon = {
  id: 'urban_tycoon',
  title: '都市商战 / 资本崛起',
  tagline: '第一份清算令 · 把死账拆成活钱 · 资本不认人',
  depth: 'full',
  genreMain: '都市',
  genreTags: '都市商战, 商战, 智商在线, 幕后黑手, 装逼打脸, 极致压迫',
  targetScale: 'standard',
  batch: 1,
  differentiator: '同题材靠先知优势和内幕消息起飞，这套的主角只会算账：别人看到的是资产，他看到的是负债结构，赢法永远是把一笔死账拆成能卖钱的零件。',
  selling_points: [
    '第一份委托就在债权人会上掀翻银行给的底价',
    '每一场胜利都对应一张算得清的报表',
    '对手用规则压人，主角用规则里的漏洞反打',
    '父辈那笔无息借款从第一卷埋到最后一卷',
  ],
  reader_promises: [
    '每一场收购的资金来源与代价都在正文里算清，绝不出现凭空的巨额资本',
    '主角宣布要拿下的标的，都会在读者预期范围内给出结果',
    '对手每一次出手之前，读者都能回看到至少一处伏笔',
  ],
  taboo: [
    '让主角靠一段没交代来源的内幕消息或一通贵人电话直接翻盘',
    '把对手写成只会涨价使坏的纸片人，不给其财务逻辑',
    '用饭局上的口头承诺代替股权与现金流的实际交割',
  ],
  strategic_spine: '以破产清算行清算专员的身份专挑所有人认定没救的烂资产，把负债结构拆成能单独卖掉的零件，再用重组出的新主体接盘旧势力的坏账，一步步换来资本圈的话语权。',
  premise: '[诱因] 事务所把第一份独立委托交到他手上，标的是一家被城商行判了死刑的市属机械厂 → [主角] 在破产清算行抄了七年账本的清算专员周执 → [当下欲望] 用这一单赚到妹妹换肾的手术费，同时拿下自己的执业资格 → [特有策略] 把没人要的烂资产按负债结构拆开，重组成能自转的新主体再卖掉 → [核心阻力] 靠给烂企业续贷维持账面、由城商行信贷部把持的旧资本圈 → [失败代价] 对赌到期未达标，他要交出执业执照与十年内全部个人资产，并被这座城市整个行业拉黑。',
  audience: '喜欢都市商战、资本博弈与草根逆袭，愿意看主角靠算账和谈判赢、而不是靠内幕消息的男频读者',
  grandHook: {
    title: '账本末页那笔三十年前的无息借款',
    description: '出借人姓周，用途一栏只有一句话：买下这家厂的将来；而借款到期日，恰好是他接下第一份清算令的那一天。',
  },
  protagonist: {
    id: 'zhou_zhi',
    name: '周执',
    role: '破产清算行清算专员 / 不良资产重组操盘手',
    capabilities: ['清算六步法', '并表推演', '把负债结构读成现金流的眼睛'],
    aliases: ['周记账', '清算行的手术刀'],
    personality: ['对数字偏执', '不喝应酬酒', '欠人情必还'],
    appearance: '一身总也熨不平的深灰西装，左胸口袋插着一支用旧的铅笔，指尖常年沾着红蓝铅笔的印子',
    speech_style: '先报数字再给结论，习惯拿资产负债表打比方',
  },
  starterItem: {
    name: '清算行旧账本',
    tier: 'mystery',
    category: 'legacy',
    capabilities: ['记着本市二十年来所有被做平过的坏账', '在他亲手复核过一遍账目后，指出对手账面上真正的窟窿'],
    constraints: ['每一页只在他亲手复核过一遍账目后才显出完整字迹', '内容一旦抄给第二个人，那一页的字迹就会褪尽'],
    description: '牛皮封面翻得起了毛边，夹着一支红蓝铅笔，页脚用铅笔写着一串二十年前的日期。',
  },
  starterArt: {
    name: '清算六步法',
    tier: 'yellow',
    cost: ['每完整清算一家企业，他自己的信用评分就掉一档'],
    counter: ['对手全部走现金交易、不留任何流水时完全失效'],
    description: '师父口传的一套流程：把一家死掉的企业拆成零件卖掉，第一步永远是先数清楚谁在撒谎。',
  },
  volumePlan: [
    {
      title: '第一卷 第一份清算令',
      narrative_goal: '接手城商行委托的第一家烂厂，从废铁堆和假账里算出真正值钱的那部分',
      ending_hook: '账本末页浮出一笔三十年前的无息借款，出借人姓周',
      climax_promise: '在债权人会议上当场推翻银行给出的清算底价，把厂子从贱卖名单上撕下来',
      climax_stakes: '赢则拿到厂子的委托权与第一笔分成，输则背上串通债务人的指控被吊销执照',
      climax_range: '10-14',
    },
    {
      title: '第二卷 并表',
      narrative_goal: '把三家被同一笔续贷捆死的厂子并成一个能自转的盘子',
      ending_hook: '三张报表勾稽出来的缺口，指向城商行信贷部一间早就空掉的办公室',
      climax_promise: '在续贷到期日当天，用一个新主体的现金流替三家厂子完成兑付',
      climax_stakes: '赢则三家厂的控股权到手，输则连带担保把他个人一起拖进破产',
      climax_range: '28-34',
    },
    {
      title: '第三卷 坏账的阳光',
      narrative_goal: '把信贷部做平的坏账摊到监管与同业面前，换来自己的第一块牌照',
      ending_hook: '信贷部主任交出一份名单，名单上第一个名字是他父亲',
      climax_promise: '在听证会上用自己收来的债权反手做成对手的死账',
      climax_stakes: '赢则拿到城商行的资产处置权，输则被同业联手围剿、断掉全部授信',
      climax_range: '52-60',
    },
    {
      title: '第四卷 借来的将来',
      narrative_goal: '顺着无息借款查到父亲当年买下的那块地和一纸从未履行的合同',
      ending_hook: '合同约定的履行日就在下个月，而签字人已经死了三十年',
      climax_promise: '在土地拍卖场上以父亲三十年前的名义举牌',
      climax_stakes: '赢则拿回那块地并重组出全市最大的产业基金，输则父亲的名字被钉上侵占国资的定论',
      climax_range: '80-90',
    },
    {
      title: '第五卷 最后一次清算',
      narrative_goal: '与旧资本圈正面对决，把整座城市的产业盘子重新定价',
      ending_hook: '他给自己签下一份对赌协议，标的是这座城市本身',
      climax_promise: '在年度股东大会上完成对旧资本圈核心持股的敌意收购',
      climax_stakes: '赢则执掌全城产业的话语权，输则十年内全部个人资产归零并按行业黑名单封杀',
      climax_range: '110-124',
    },
  ],
}

INCEPTION_TEMPLATES.push(TEMPLATE_urban_tycoon)

// Staging preset — family B · B3. Full depth, standard scale.
const TEMPLATE_urban_entertainment = {
  id: 'urban_entertainment',
  title: '文娱登顶 / 抄歌抄剧',
  tagline: '三号棚杂工 · 档期套利 · 把署名抢回来',
  depth: 'full',
  genreMain: '都市',
  genreTags: '文娱娱乐, 文娱, 重生, 轻松幽默, 双强, 装逼打脸',
  targetScale: 'standard',
  batch: 2,
  differentiator: '别人抄歌是拿现成爆款换钱，这套的主角专捡这个世界生不逢时的扑街企划，只改一个档期就能把烂牌打成爆款——他的金手指是错配的曲库，不是歌单。',
  selling_points: [
    '每一章都有能当场听见的成品',
    '主角捧红的是这个世界已经判死的弃子项目',
    '打脸打在署名与合同条款上，不靠嘴炮',
    '前世那首歌的谜底从第一章埋到完结',
  ],
  reader_promises: [
    '主角每一首搬来的歌都会写清它在原世界为什么会扑，以及他究竟改动了哪一步',
    '每一次署名或版权争夺都以可查的合同条款收尾，不靠人情解决',
    '被主角捧红的人都在前文出现过，不做天降的爆款工具人',
  ],
  taboo: [
    '让主角把前世的歌一首首原样发出去当榜首就完事，不做任何人与档期的改动',
    '用偷榜、刷数据这类盘外招代替作品本身的胜负',
    '把行业里的对手写成只会泼脏水、没有业务逻辑的无脑反派',
  ],
  strategic_spine: '以唱片公司三号录音棚杂工的身份专捡这个世界生不逢时的扑街企划，把前世的曲库按正确的人与档期重新配一遍，用一次次能被听众听见的成品换回自己的署名权。',
  premise: '[诱因] 他在集团版权库里翻到自己前世被顶替的那首歌，登记日期比他这一世出生还早三年 → [主角] 前世署名权被人抹掉、今生在三号棚打杂的编曲人顾声 → [当下欲望] 用一年时间把自己的名字写进金曲奖的署名栏 → [特有策略] 专捡这个世界生不逢时的扑街企划，把前世的曲库按错配的档期重新发一遍 → [核心阻力] 靠囤版权不发歌来锁死市场的传媒集团「版权冷库」 → [失败代价] 对赌失败后，他此后写的每一首歌在法律上都归对方所有，且他本人十年内不得署名。',
  audience: '喜欢文娱、重生与打脸爽点，爱看抄歌抄剧、又希望主角每一次赢都讲得出道理的男频都市读者',
  grandHook: {
    title: '版权库里那首署名比他出生早三年的歌',
    description: '登记人一栏用的是他前世的笔名，落款日期比他这一世的出生日期早了整整三年，而这世上没有人听过这首歌。',
  },
  protagonist: {
    id: 'gu_sheng',
    name: '顾声',
    role: '前世被抹掉署名的编曲人 / 今生唱片公司打杂企划助理',
    capabilities: ['对轨耳', '把扑街企划重配曲目与档期的判断力', '一晚上写完整张专辑编曲的耐性'],
    aliases: ['三号棚打杂的', '顾编曲'],
    personality: ['嘴上贫', '记仇也记恩', '对成品极度挑剔'],
    appearance: '瘦高个，常年一件洗旧的连帽卫衣，耳朵上永远挂着一副监听耳机',
    speech_style: '爱用行话打岔，认真的时候只抛一句结论',
  },
  starterItem: {
    name: '进过水的旧随身听',
    tier: 'mystery',
    category: 'artifact',
    capabilities: ['放出的歌会带上不属于这个世界的和声', '能把他记忆里任意一首歌的完整编曲录进磁带'],
    constraints: ['每录一首，就会抹掉磁带上原本存在的一首歌', '电量只够录三首，而这种电池已经停产'],
    description: '外壳上留着一道被水泡过的痕迹，按下播放键时先响三秒底噪，才进人声。',
  },
  starterArt: {
    name: '对轨耳',
    tier: 'yellow',
    cost: ['每拆解一次编曲，会有三天听不见任何旋律，只剩节拍'],
    counter: ['面对现场演出与即兴段落时完全失灵'],
    description: '两遍之内把一首歌的人声、伴奏与和声拆成单独音轨，拆得越细，代价越重。',
  },
  volumePlan: [
    {
      title: '第一卷 三号棚的杂工',
      narrative_goal: '靠给一档没人看的深夜电台节目写主题曲，挤进这个圈子的门缝',
      ending_hook: '节目收听率爆了之后，集团把他的署名换成了一个从没进过棚的歌手',
      climax_promise: '在台里的年中看片会上当众放出原始台本与手稿，逼对方把署名改回来',
      climax_stakes: '赢则拿到第一个正式企划位，输则以素材外泄为由被开除并索赔',
      climax_range: '10-14',
    },
    {
      title: '第二卷 被毙掉的十七首歌',
      narrative_goal: '把版权库里被判死刑的十七首 Demo 配到合适的人与档期上',
      ending_hook: '其中一首的登记人栏里写着他的名字，落款日期比他出生早三年',
      climax_promise: '用一首被毙掉的歌，把对家捧了半年的一线歌手压在新歌榜下面',
      climax_stakes: '赢则拿到独立制作权与十七首歌的使用授权，输则十七首歌永久封存、他背上违约债',
      climax_range: '28-34',
    },
    {
      title: '第三卷 冷库',
      narrative_goal: '摸清集团囤版权的「冷库」名单，搞明白他们为什么宁可不发歌',
      ending_hook: '冷库最里面那间锁着的不是歌，是一份为期二十年的独家授权',
      climax_promise: '在版权拍卖会上用一次空拍把冷库的定价体系砸穿',
      climax_stakes: '赢则撬开冷库拿到一批顶级词曲的发行权，输则被全行业拉进不合作名单',
      climax_range: '50-58',
    },
    {
      title: '第四卷 档期',
      narrative_goal: '把自己的剧和歌塞进对手最看重的暑期档，正面抢一次收视',
      ending_hook: '剧播到第七集，弹幕里出现一句只有前世的人才说得出口的话',
      climax_promise: '在两台同期开播的正面撞档里，靠第七集完成翻盘',
      climax_stakes: '赢则登上一线制作人位置并拿回自己的名字，输则剧被腰斩、团队解散',
      climax_range: '76-86',
    },
    {
      title: '第五卷 署名',
      narrative_goal: '查清前世那首歌被提前登记的原因，把自己的名字从版权栏里抢回来',
      ending_hook: '登记人留下的联系地址，指向这个世界里另一个「他」',
      climax_promise: '在年度金曲颁奖礼上现场演唱，并当场公开登记用的原始手稿',
      climax_stakes: '赢则拿回全部署名与版权、站上行业顶点，输则此后十年所作的歌全部归对方且不得署名',
      climax_range: '104-118',
    },
  ],
}

INCEPTION_TEMPLATES.push(TEMPLATE_urban_entertainment)

// Staging preset — family B · B4. Contract depth: reader contract only, no structure.
const TEMPLATE_urban_medical = {
  id: 'urban_medical',
  title: '都市神医 / 绝症圣手',
  tagline: '夜班急诊 · 分期续命 · 绝症不打折',
  depth: 'contract',
  genreMain: '都市',
  genreTags: '神医医术, 神医传承, 医术, 隐世高人, 温馨治愈, 师徒传承',
  targetScale: 'medium',
  batch: 2,
  differentiator: '同题材的神医靠一针起死回生，这套的主角从不许诺治愈：他把绝症拆成十年期的可管理状态，用公开的病例数据逼药企在定价上让步。',
  selling_points: [
    '第一批被宣判只剩三个月的病人，活过了第一个冬天',
    '每一次疗效都由复查单与指标说话',
    '主角治的是病，斗的是定价权',
  ],
  reader_promises: [
    '每一例的病情、方案与失败风险都在动手前摊开，不靠最后一句奇迹收尾',
    '主角签下的每个治疗承诺都带着可复查的期限与指标',
    '正文里出现过的每一位绝症病人，无论生死都给出明确结局',
  ],
  taboo: [
    '让主角靠一次无法解释的针灸治好所有绝症，跳过疗程与复查',
    '把西医与药企一律写成害人的恶人，不给其商业逻辑',
    '用「祖传秘方」当作拒绝向病人说明原理的挡箭牌',
  ],
  strategic_spine: '以被逐出师门的年轻中医叶怀安为主角，他不追求一次治愈，而是用师父留下的紫铜药箱和「续针十二法」把绝症拆成十年期的可管理状态，再拿公开病例数据去和垄断靶向药的药企谈价。',
  premise: '[诱因] 师父被停诊后，他带着一只紫铜药箱顶下老城区夜班急诊，第一个病人就是被三家医院劝返的晚期病例 → [主角] 出身中医世家、被逐出师门却仍守着师父药箱的叶怀安 → [当下欲望] 攒够钱让师父的诊所重新挂牌，并让「续针十二法」被正式承认 → [特有策略] 不承诺一次治愈，把绝症拆成十年期的可管理状态，用公开病例数据换药企降价 → [核心阻力] 垄断进口靶向药在华代理权、并与三甲特需门诊绑定的药业代理体系 → [失败代价] 一旦公开病例里出现一例死亡并被认定处置不当，他将被以非法行医起诉，药箱与药方一并没收，终身不能再执针。',
  audience: '喜欢都市神医、医术传承与人间温情，能接受疗效缓慢但只要结果可查的男频都市读者',
}

INCEPTION_TEMPLATES.push(TEMPLATE_urban_medical)

// Staging preset — family G · urban_hardtech.
// Format contract for every staged file:
//   `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
//
// contract 深度：不含 grandHook / protagonist / starterItem / starterArt / volumePlan。
// 家族注记（硬核科技家族）：技术要具体到原理、良率与成本，钱要具体到来源、
// 用途与剩余时间；不得用系统或外挂直接给出成熟配方。
const TEMPLATE_urban_hardtech = {
  id: 'urban_hardtech',
  title: '硬核科技 / 学霸创业',
  tagline: '固态电解质 · 中试线 · 两年对赌',
  depth: 'contract',
  genreMain: '都市',
  genreTags: '商战, 硬核考据, 智商在线, 群像伙伴',
  targetScale: 'standard',
  batch: 2,
  differentiator: '同类创业文靠系统发配方，这套靠公开论文里的失效数据反推工艺窗口——钱从哪来、烧到哪一步，全写清楚。',
  selling_points: [
    '每一项技术都写清原理、良率与单瓦时成本',
    '融资、对赌与专利封锁全部带具体条款和数字',
    '主角赢在实验记录本而不是灵光一现',
    '对手用专利和验证通道卡人，不搞人身威胁',
  ],
  reader_promises: [
    '每次技术推进都给出可核对的实验条件与良率变化',
    '每一笔钱都写明来源、用途与账面剩余时间',
    '专利与合同里的每一条苛刻条款都会在后文以具体冲突兑现',
  ],
  taboo: [
    '用系统或外挂直接给出成熟配方',
    '把同行写成只会抄袭的无脑反派',
    '让融资靠一次饭局上的贵人点头就解决',
  ],
  strategic_spine: '以博士三年级生手上的固态电解质配方为起点，用公开失效数据反推工艺窗口，靠最小试产批量换车企验证机会，在专利封锁与对赌期限之间把中试线做成第一条能上车的产线。',
  premise: '[诱因] 课题组唯一的在研项目被导师带走，实验室只剩一台借来的电镜和半柜子废片 → [主角] 材料学博士三年级生陆铮 → [当下欲望] 用自己那版固态电解质配方在两年内跑通一条能量产的中试线 → [特有策略] 拿公开论文里的失效数据反推配方与烧结窗口，再用最小试产批量去换车企的装车验证机会 → [核心阻力] 三家同行已把电解质核心专利连同车企的独家验证通道一起锁死 → [失败代价] 中试线烧完全部融资仍不达标，就要按对赌条款把配方以违约价抵给专利方。',
  audience: '喜欢看具体技术细节、融资条款与实验室管理，对「凭灵感顿悟」不耐烦的都市创业文读者',
}

INCEPTION_TEMPLATES.push(TEMPLATE_urban_hardtech)

// Staging preset — family C · apocalypse_hoard.
// Format contract: `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
const TEMPLATE_apocalypse_hoard = {
  id: 'apocalypse_hoard',
  title: '末日天灾 / 安全屋囤货',
  tagline: '尘幕蔽日 · 冷链调度 · 一座地下冷库撑三年',
  depth: 'full',
  genreMain: '科幻',
  genreTags: '废土末日, 屯物资, 末日求生, 基建种田, 硬核考据, 智商在线',
  targetScale: 'standard',
  batch: 1,
  differentiator: '同题材都在写抢物资、打丧尸，这套写的是「怎么把一座废弃地下冷库的排班表变成末日里唯一的秩序」——主角的战力是可复现的仓储调度算力，不是拳头。',
  selling_points: [
    '开局就是一辆装满疫苗的冷藏车与一个不会开枪的主角',
    '每一份物资都写明保质期、热量与可支撑天数',
    '安全屋从毛坯到稳定供暖有一本完整施工账',
    '冲突围绕柴油、水泵阀门与配给表，而不是人头数',
  ],
  reader_promises: [
    '每一次开箱都写明剩余量、剩余天数与换算依据',
    '冷库温度、柴油存量、日用水配给三条数字线每卷都在正文里更新',
    '每一次外出搜寻都交代路线、里程、载重与回程时间',
  ],
  taboo: [
    '不写主角靠突然觉醒异能解决粮食、燃料或供暖问题',
    '不出现能凭空产出食物或净水的空间道具',
    '不让主角为了感情戏放弃已经建立的配给规则',
    '不让任何一次危机靠「刚好捡到一大批物资」收场',
  ],
  strategic_spine: '以冷链调度员的可复现专业能力为唯一底牌，把废弃地下冷库做成区域唯一能稳定供暖与供水的据点，再用时间配给制把散乱幸存者编成可指挥的组织。',
  premise: '[诱因] 近地轨道的尘幕碎片带在三天内遮蔽全部日照，全球均温每月下跌七度 → [主角] 前跨国冷链调度员岑牧，灾难当天正押着一车疫苗困在高速上 → [当下欲望] 在第一个冬天来临前把一座废弃地下冷库改造成能撑过三年的安全屋 → [特有策略] 用冷链排班与保质期算法给全部物资做动态调度，把每一份热量折算成可交易的人日 → [核心阻力] 掌控柴油与抽水机阀门、靠限时供水统治全城的旧粮库守备队 → [失败代价] 冷库断电后整屋人将在四十天内死于低温与脱水，而岑牧本人会被留下当作交换柴油的活体筹码。',
  audience: '喜欢末日求生、硬核物资管理与种田基建，反感无脑爽感与金手指通吃的连载读者',
  grandHook: {
    title: '尘幕为什么停在离地四百公里的高度',
    description: '所有气象模型都算不出它为何不再继续下落，而冷库前任承包人留下的排班表最后一行，写着同一串高度数字。',
  },
  protagonist: {
    id: 'cen_mu',
    name: '岑牧',
    role: '冷链仓储调度员 / 安全屋承包人',
    capabilities: ['极限温区下的物资分拣与保质期推算', '柴油机与制冷机组的现场维修', '把混乱人群编成三班制配给队列'],
    aliases: ['排班员', '冷库老岑'],
    personality: ['先算后做', '不欠人情但守约', '对浪费极度厌恶'],
    appearance: '常年穿一件带反光条的深蓝工装，左手腕缠着一卷写满数字的防水胶带',
    speech_style: '先报数字，再给结论，中间不放形容词',
  },
  starterItem: {
    name: '黄铜机械排班盘',
    tier: 'mortal',
    category: 'tool',
    capabilities: ['把任意一批物资换算成可支撑的人日数', '盘面磨损处会浮出上一任承包人的批注'],
    constraints: ['只能换算已知数量的物资，无法凭空推出来源'],
    description: '一只黄铜外圈的圆形算盘，转满一圈要七秒，盘背刻着一行被磨掉的地名。',
  },
  starterArt: {
    name: '三班配给法',
    tier: 'yellow',
    cost: ['每强制推行一次，岑牧必须把自己的配额减半以服众'],
    counter: ['遇到完全不承认任何规则的武装团体时无效'],
    description: '把幸存者按体能与技能排成三班的配给制度，推行成功后整座冷库的秩序会在两章内稳定下来。',
  },
  volumePlan: [
    {
      title: '第一卷 冷藏车与第一个冬天',
      narrative_goal: '把车上的疫苗换成柴油与种子，并找到那座废弃地下冷库',
      ending_hook: '冷库主控室的排班表上，最后一格填的日期是三年后的同一天',
      climax_promise: '在守备队封锁的收费站上，用手里的疫苗谈成第一批柴油',
      climax_stakes: '赢则拿到入冬前的柴油与种子，输则疫苗被抢、车被扣、人在零度以下的路面过夜',
      climax_range: '12-16',
    },
    {
      title: '第二卷 冷库点火',
      narrative_goal: '修好制冷机组的反向供暖回路，让地下冷库第一次产出稳定热量与净水',
      ending_hook: '供暖回路的冷凝水里检出不属于本地的藻类',
      climax_promise: '在断电七小时的窗口内带人手动盘车重启主机',
      climax_stakes: '赢则冷库撑过第一个零下三十度的夜晚，输则供暖管道全部冻裂、储备水当场报废',
      climax_range: '30-36',
    },
    {
      title: '第三卷 阀门与配给',
      narrative_goal: '从守备队手里夺回抽水机阀门，把供水权从限时制改成按劳配给',
      ending_hook: '阀门的旧铭牌上刻着冷库前任承包人的工号',
      climax_promise: '在守备队断水的第三天带人夜袭泵房并当场接通管路',
      climax_stakes: '赢则全区供水归冷库调度，输则被围困断粮并失去那辆冷链车',
      climax_range: '52-60',
    },
    {
      title: '第四卷 三个据点的账',
      narrative_goal: '用物资交换把周边两个幸存者据点并成联盟，第一次以组织身份面对尘幕的规律变化',
      ending_hook: '尘幕的高度在所有人肉眼可见地下降',
      climax_promise: '在联盟大会上公开全部库存账目，逼三方签下配给公约',
      climax_stakes: '赢则联盟成立且冷库成为调度中心，输则三方火并、库存被抢空',
      climax_range: '74-84',
    },
    {
      title: '第五卷 地下的春天',
      narrative_goal: '在尘幕真正压到地面之前，把冷库改造成能长期封闭运转的地热农业层',
      ending_hook: '排班盘上的批注全部变成同一句话：往下挖',
      climax_promise: '在尘幕隔绝全部日照的三十天里，靠地热与储备粮撑住整个据点',
      climax_stakes: '赢则据点自循环成立、岑牧握稳区域调度权，输则冷库被压埋、所有人成为地表的饿死鬼',
      climax_range: '98-108',
    },
  ],
}

INCEPTION_TEMPLATES.push(TEMPLATE_apocalypse_hoard)

// Staging preset — family C · scifi_fleet.
// Format contract: `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
const TEMPLATE_scifi_fleet = {
  id: 'scifi_fleet',
  title: '星际舰队 / 文明拓荒',
  tagline: '母星将熄 · 四十年航程 · 把配给与宪法一起运过去',
  depth: 'full',
  genreMain: '科幻',
  genreTags: '星际文明, 星际拓荒, 基建拓荒, 机甲, 硬核考据, 群像伙伴',
  targetScale: 'epic',
  batch: 2,
  differentiator: '同题材都在写舰长开火有多爽，这套写的是「一支船团怎么在四十年航程里把口粮、生育与法律一起运到终点」——主角的胜负手是产能表与宪章条款，不是炮口径。',
  selling_points: [
    '补给参谋用一张航程总表指挥百万人的生死',
    '船团政治与舰队战术交替推进，两线互相咬合',
    '从弃舰名单到立国宪法的完整制度成长线',
    '每一次燃料与休眠舱的取舍都写明牺牲人数',
  ],
  reader_promises: [
    '每一卷都给出船团当前人口、燃料与口粮的可核算数字',
    '任何一次配额调整都写明受益方、受损方与表决结果',
    '每一场舰队战都以具体的航道、delta-v 与剩余燃料收尾',
  ],
  taboo: [
    '不写主角靠外星科技凭空解决燃料或粮食短缺',
    '不让任何一场舰队战脱离燃料与弹药的补给上限',
    '不把元老议会议员写成只会拖后腿的蠢货',
    '不用一次表决就让元老议会彻底消失',
  ],
  strategic_spine: '以补给参谋的产能核算能力为唯一底牌，把船团从战时配给制一步步改造成可自我扩产的移动城邦，再用宪章条款把元老议会的燃料垄断变成一桩可以公审的案子。',
  premise: '[诱因] 母星系主序星在四十年内进入不可逆膨胀期，最后一批移民船团必须在十七年内出港 → [主角] 舰团第三舰队补给参谋席砚，出港前刚被剥夺旗舰指挥权 → [当下欲望] 在没有母星补给的航程里让整支船团活着抵达并自主成国 → [特有策略] 用船坞产能表与宪章条款把军民两用补给舰改成会自我扩产的移动城邦 → [核心阻力] 垄断备用反应堆燃料、靠世袭席位控制船团表决的元老船议会 → [失败代价] 船团在抵达前因燃料与口粮分配崩解，数以百万计的休眠舱被强制断电抛弃在航道上。',
  audience: '喜爱文明尺度基建、舰队政治博弈与硬科幻考据的长篇连载读者',
  grandHook: {
    title: '母星最后一条通讯为什么用船团的条款编号',
    description: '那条通讯发出时船团尚未出港，而它援引的条款，是二十年后才写进船团宪法的。',
  },
  protagonist: {
    id: 'xi_yan',
    name: '席砚',
    role: '舰团第三舰队补给参谋 / 拓荒船团执政官',
    capabilities: ['把整支船团的产能折算成逐月航程表', '低重力真空环境下的船坞对接作业', '在表决场上用宪章条款压服元老'],
    aliases: ['补给席', '账本参谋'],
    personality: ['克制少言', '把口头承诺当场写成条款', '从不赌运气'],
    appearance: '灰色参谋制服，左袖别着一枚已停产的旧舰徽，指节因常年拆解补给箱而变形',
    speech_style: '先念条款编号，再说结论，最后才给理由',
  },
  starterItem: {
    name: '船团宪章副本（第三修订版）',
    tier: 'mortal',
    category: 'legacy',
    capabilities: ['任何配给争执都能在其中找到可当场援引的条款', '空白页会缓缓显出一行尚未发生的表决结果'],
    constraints: ['援引条款必须当场有第二名见证官签名，否则表决无效'],
    description: '一本用耐真空合金包边的厚册，页脚压着七代补给官的手写批注与咖啡渍。',
  },
  starterArt: {
    name: '航程总表法',
    tier: 'yellow',
    cost: ['每做一次全船团强制配额调整，执政官本人的口粮与舱位等级都要同步下调一档'],
    counter: ['在失去船坞产能的漂流状态下无表可算'],
    description: '把船团一切资源写成一张按月滚动的总表，读表即可推知三个月后的死亡人数。',
  },
  volumePlan: [
    {
      title: '第一卷 出港名单上没有第三舰队',
      narrative_goal: '在母星系膨胀窗口关闭前替船团拿到出港许可，并把第三舰队从拆解名单上撤下来',
      ending_hook: '出港许可附页上的实际登记人数，比名册多出十一万',
      climax_promise: '在船团联合表决场上用一份燃料配给表压倒元老议会的否决票',
      climax_stakes: '赢则第三舰队获准出港并保留补给权，输则整支舰队被拆解充作元老船团的备用零件',
      climax_range: '12-18',
    },
    {
      title: '第二卷 船坞与配给',
      narrative_goal: '用军民两用补给舰的船坞产能，把船团改造成可自我扩产的移动城邦',
      ending_hook: '船坞深处封着一台不属于人类工艺的旧式反应堆',
      climax_promise: '在船坞产能见底的最后一班岗上完成主机自复制',
      climax_stakes: '赢则船团获得自扩产能力，输则船坞停产、全团进入配给倒计时',
      climax_range: '36-44',
    },
    {
      title: '第三卷 第一次熄灯',
      narrative_goal: '挺过航程第一段能源枯竭期，把照明与供暖从全船团缩编到只保留生命维持',
      ending_hook: '熄灯名单上有三千个休眠舱编号被人提前改过',
      climax_promise: '在元老议会强行提前切电的那一夜抢回配电权',
      climax_stakes: '赢则配给权收回执政官席，输则十万休眠者被当作冗余配额抛弃',
      climax_range: '62-72',
    },
    {
      title: '第四卷 休眠舱的账',
      narrative_goal: '查清被改动的休眠舱编号，把元老议会私藏的备用燃料逼出来',
      ending_hook: '被改号的那些休眠舱里，躺着的全是元老议会自己的血脉',
      climax_promise: '在船团公审庭上当场开舱，验明改号记录',
      climax_stakes: '赢则备用燃料充公并重排休眠顺序，输则执政官席被废、席砚本人被第一个断眠',
      climax_range: '90-102',
    },
    {
      title: '第五卷 裂舰者',
      narrative_goal: '镇压一艘脱离船团自立的武装舰，第一次以船团名义执行宪章里的叛离条款',
      ending_hook: '叛离舰船长交出一份来自母星的最后通讯',
      climax_promise: '以三艘护卫舰对一艘武装舰完成不对等迫降',
      climax_stakes: '赢则船团重新统合并拿到母星通讯，输则叛离舰带走三分之一的燃料与整套船坞',
      climax_range: '120-134',
    },
    {
      title: '第六卷 中继站的旧文明',
      narrative_goal: '在废弃中继站补足航程后半段的反物质，同时清理站内残留的异种生态',
      ending_hook: '中继站日志的最后一条记录，用的是船团宪章的条款编号',
      climax_promise: '在中继站自毁倒计时内完成反物质转注',
      climax_stakes: '赢则后半段燃料到手并解锁一条更短航线，输则船团失去全部反物质储备',
      climax_range: '152-168',
    },
    {
      title: '第七卷 抵达前二十年的宪法',
      narrative_goal: '在抵达之前把船团从战时配给制改成一部能承接到地面政权的宪法',
      ending_hook: '新宪法第一条的原始文本，与席砚手上那本宪章副本的空白页完全一致',
      climax_promise: '在制宪大会上用二十年航程数据驳倒元老议会的世袭席位条款',
      climax_stakes: '赢则船团以公民制进入目的地星系，输则世袭制写入宪法、拓荒者沦为佃户',
      climax_range: '186-204',
    },
    {
      title: '第八卷 新地平线的第一面旗',
      narrative_goal: '指挥船团在目的地星系完成第一次大气进入与地面拓荒，兑现整趟航程的全部代价',
      ending_hook: '落地后的第一次土壤检测显示，这颗星球曾被更早的文明耕过',
      climax_promise: '在减员过半的降落窗口内，把最后一批休眠舱安全投送地面',
      climax_stakes: '赢则船团立国、席砚成为首任执政官，输则百万休眠者被永远留在地表之上的航道上',
      climax_range: '224-244',
    },
  ],
}

INCEPTION_TEMPLATES.push(TEMPLATE_scifi_fleet)

// Staging preset — family C · cyberpunk_noir.
// Format contract: `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
const TEMPLATE_cyberpunk_noir = {
  id: 'cyberpunk_noir',
  title: '赛博朋克 / 义体黑帮',
  tagline: '义体是租的 · 断供即锁死 · 三十天还款期',
  depth: 'full',
  genreMain: '科幻',
  genreTags: '赛博朋克, 机械义体, 数据灵魂, 智商在线, 独行侠, 致郁暗黑',
  targetScale: 'standard',
  batch: 2,
  differentiator: '同题材都在写黑客一键入侵，这套写的是「义体是分期租来的，断供就当场锁死」——主角每一步都被还款日、质保条款与征信记录卡着走。',
  selling_points: [
    '开局不是复仇而是三十天还款期的倒计时',
    '每一场冲突都能折算成具体的债务、费率与违约金',
    '义体产权被拆成制造、抵押、转租三层来打',
    '黑帮、回收商与厂商征信清算所三方互相咬',
  ],
  reader_promises: [
    '每次出场都写明义体型号、剩余保修与当前负债金额',
    '每一次入侵或拆解都交代断电窗口与可暴露的时长',
    '每一个被伪造的产权链都会在后续章节被追查一次',
  ],
  taboo: [
    '不写主角靠无代价的顶级黑客技术一键解决所有对手',
    '不让义体升级脱离租金、还款日与保修条款',
    '不把妹妹写成只会被救的纯受害者',
    '不用一次爆炸就让厂商与清算所同时退场',
  ],
  strategic_spine: '以验货员对型号参数与质保漏洞的记忆为武器，从一台被劫义体的序列号反查整个清算所的产权链，把全城的义体债务变成可以反制三大厂商的把柄。',
  premise: '[诱因] 替黑帮押运的最后一批义体在雨夜被劫，回收商按合同当场判定主角资产损毁并冻结全部账户 → [主角] 前义体回收公司验货员、如今替黑帮跑腿的祁阳 → [当下欲望] 在三十天还款期内赎回自己被抵押的右臂义体与妹妹的维生舱 → [特有策略] 用验货员时代背下的型号参数与质保漏洞，把一整批义体的产权链拆成三层分别伪造 → [核心阻力] 由三大义体厂商共用、握有全城义体远程停用权的征信清算所 → [失败代价] 逾期后义体被远程锁死沦为街头乞讨者，妹妹的维生舱到期即被回收拆成零件。',
  audience: '喜爱赛博朋克都市犯罪、黑帮博弈与债务惊悚，能接受主角长期处在劣势的连载读者',
  grandHook: {
    title: '清算所的停用令为什么漏掉了一个序列号',
    description: '全城义体在那次大规模停用中同时熄火，唯独祁阳的右臂还在运转——而那个序列号本该属于一台报废的军用型号。',
  },
  protagonist: {
    id: 'qi_yang',
    name: '祁阳',
    role: '前义体回收验货员 / 黑帮外围跑腿',
    capabilities: ['凭手感分辨义体型号与翻新批次', '局域断电状态下完成精密机械拆解', '背下三大厂商的质保条款与全部例外'],
    aliases: ['验货的', '独臂祁'],
    personality: ['对条款比对人更信任', '不轻易欠债', '动手前先算违约成本'],
    appearance: '右臂是二手翻新的军用义体，接口处露出未打磨的散热鳍，常年穿一件淋不透的旧风衣',
    speech_style: '短句，习惯用报价与日期代替情绪',
  },
  starterItem: {
    name: '回收公司验货手册（活页本）',
    tier: 'mortal',
    category: 'tool',
    capabilities: ['对照序列号查出义体真实出厂批次与保修归属', '翻到某一页会显出一行被墨涂掉的厂商内部编号'],
    constraints: ['只覆盖三年前的型号，新型号必须现场实测'],
    description: '一本被雨泡皱过的活页手册，边角贴满手写的序列号与日期。',
  },
  starterArt: {
    name: '反向产权拆解法',
    tier: 'yellow',
    cost: ['每伪造一条产权链，祁阳自己的征信记录就多一条无法清除的异常'],
    counter: ['对未接入清算所的黑市义体完全无效'],
    description: '把一台义体的所有权拆成制造、抵押、转租三层分别伪造的技法，做成一单就多一分被追查的风险。',
  },
  volumePlan: [
    {
      title: '第一卷 雨夜的最后一箱货',
      narrative_goal: '在被判定资产损毁的当夜活下来，并确认被劫义体真正的买主是谁',
      ending_hook: '被劫的箱底压着一张写着祁阳自己名字的产权单',
      climax_promise: '在劫货现场用一把拆解刀和半截断电压住三个持械抢手',
      climax_stakes: '赢则拿回一箱义体与那条线索，输则当场被锁死右臂并作为欠债人被拖走',
      climax_range: '12-16',
    },
    {
      title: '第二卷 三十天',
      narrative_goal: '用一条伪造的产权链换到第一笔现钱，先保住妹妹维生舱的续费',
      ending_hook: '维生舱的缴费记录显示，过去两年一直有人在替他们付款',
      climax_promise: '在回收商的验货台上当场翻盘，把报废义体卖出新品价',
      climax_stakes: '赢则续上维生舱并拖延还款期，输则维生舱停机、右臂被清算所远程锁死',
      climax_range: '30-36',
    },
    {
      title: '第三卷 质保漏洞',
      narrative_goal: '把三大厂商共用的质保例外条款做成批量伪造的模板，第一次握住谈判筹码',
      ending_hook: '模板里有一条例外的签署人，用的是黑帮老大的私人密钥',
      climax_promise: '在两家黑帮交易的中立桌上，用一份伪产权链逼双方同时加价',
      climax_stakes: '赢则拿到长期护身符与清算所内网入口，输则被两家黑帮同时列为目标',
      climax_range: '52-60',
    },
    {
      title: '第四卷 清算所',
      narrative_goal: '进入征信清算所内网，查清停用令的真实下发机制与漏掉的那个序列号',
      ending_hook: '那个序列号对应的义体档案里，写的是祁阳十年前的原始出厂记录',
      climax_promise: '在清算所断电的三分钟里完成产权链替换并安全撤出',
      climax_stakes: '赢则掌握全城义体的停用开关，输则被厂商安全部当场击毙或改造成无名义体',
      climax_range: '74-84',
    },
    {
      title: '第五卷 停用令',
      narrative_goal: '在厂商发动全城停用令之前，把清算所的把柄交到足够多的人手里',
      ending_hook: '停用令真正生效时，熄火的义体比厂商登记的少了一整个街区',
      climax_promise: '在停用令生效的同一夜，带着整条街的欠债人守住清算所主机',
      climax_stakes: '赢则清算所被拆解、义体产权归使用者，输则全城欠债人被同步锁死并被清扫出街区',
      climax_range: '98-108',
    },
  ],
}

INCEPTION_TEMPLATES.push(TEMPLATE_cyberpunk_noir)

// Staging preset — family C · global_datatization. Contract depth.
// Format contract: `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
const TEMPLATE_global_datatization = {
  id: 'global_datatization',
  title: '全球数据化 / 概念成神',
  tagline: '世界变成可编辑的数据层 · 谁写下定义，谁就握住那条规则',
  depth: 'contract',
  genreMain: '科幻',
  genreTags: '全球异变, 数据灵魂, 序列进化, 智商在线, 幕后黑手, 硬核考据',
  targetScale: 'standard',
  batch: 2,
  differentiator: '同题材靠打怪堆数值变强，这套靠「给世界写下一条别人没写过的定义」变强——每一次晋升都是一次规则的重新命名，署名权就是神格。',
  selling_points: [
    '成神路径不是杀怪，是抢在别人前面为现象命名',
    '每一条被写下的定义都会立刻产生可验证的世界反应',
    '主角靠档案员的词条与引用功底做降维打击',
    '定义者之间的斗争全部发生在文本与注释里',
  ],
  reader_promises: [
    '每一次定义生效都在正文里给出可观察的现象与影响范围',
    '每一条被写入的词条都交代署名者、生效时间与冲突条款',
    '任何一次删改都会让前文出现过的事实同步改变',
  ],
  taboo: [
    '不写主角靠系统直接赠送顶级词条一步封神',
    '不让定义生效脱离署名权与仲裁会的审查',
    '不把词条战斗写成纯数值对轰',
    '不让已写下的定义在后续章节被无声无息地推翻',
  ],
  strategic_spine: '以档案员对词条、引用与注释的敏感度为唯一优势，抢在仲裁会之前为尚未被命名的现象写下定义并取得署名权，再用注释里的从属关系把十二位定义者的神格彼此拆开。',
  premise: '[诱因] 一次全球范围的量子观测事故把现实重置成可编辑的数据层，所有人身上浮出属性面板 → [主角] 事故当夜在大学档案室给旧报纸做数字化的临时工祝晓 → [当下欲望] 在定义固化之前把自己从无属性杂项里捞出来，拿到一个能长期存活的身份 → [特有策略] 用档案员对词条、引用与注释的敏感，抢先给尚未被命名的现象写下定义并锁定署名权 → [核心阻力] 由最早成名的十二位定义者组成的词条仲裁会，他们靠删改他人词条固化自己的神格 → [失败代价] 名字被从词条里划掉后当场失去形体，连记忆都会被重新归档成别人的注脚。',
  audience: '喜欢设定流、规则博弈与概念战，能接受慢热铺垫与文本推演的连载读者',
}

INCEPTION_TEMPLATES.push(TEMPLATE_global_datatization)

// Staging preset — family C · time_simulation. Contract depth.
// Format contract: `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
const TEMPLATE_time_simulation = {
  id: 'time_simulation',
  title: '时间推演 / 循环回溯',
  tagline: '十一分钟的回卷 · 只有他记得 · 每次记忆都必须能被别人复现',
  depth: 'contract',
  genreMain: '科幻',
  genreTags: '时间机制, 时间循环, 推演模拟器, 硬核考据, 极致压迫, 第一人称',
  targetScale: 'standard',
  batch: 2,
  differentiator: '同题材的循环用来读档重来，这套的循环是一场必须交论文的实验——每次回溯都得留下第三方可复现的记录，否则记忆本身会被判为噪声删除。',
  selling_points: [
    '循环不是外挂，而是要按实验规范提交的记录',
    '十一名站内成员各自掌握闭环的一块拼图',
    '推演装置会按主角写下的记录反向修正下一次循环',
    '每一次循环都用同一套编号与观测口径对齐',
  ],
  reader_promises: [
    '每一次循环都给出编号、日志条数与可复现步骤',
    '任何一条被写下的记录都会在后续循环中被校验或推翻',
    '每次回溯都明确写出主角丢失了哪一部分记忆',
  ],
  taboo: [
    '不写主角靠无限次重来直接试出正确答案',
    '不让记忆成为无需记录的绝对凭据',
    '不把循环写成没有代价的读档',
    '不让任何一名站内成员沦为纯粹的工具人',
  ],
  strategic_spine: '以值班调度员的日志习惯与业余天文观测功底为武器，把每一次十一分钟的回卷编号、记录、交叉验证成第三方可复现的实验，再顺着装置自己留下的迭代痕迹倒推出它的触发条件。',
  premise: '[诱因] 深空观测站被卷进一次持续十一分钟的时间回卷，站内九人只有主角保留记忆 → [主角] 观测站值班调度员兼业余天文爱好者邱岑 → [当下欲望] 在回卷周期归零之前找出触发源，并让全站九人活着出站 → [特有策略] 用值班日志与观测数据的交叉比对给每次循环编号，把记忆变成第三方可验证的可复现实验 → [核心阻力] 回卷源本身是一台由站内同事留下、正在自我迭代的推演装置，它会按主角写下的记录修正下一次循环 → [失败代价] 记录被判为噪声删除后他被留在第零次循环里，成为装置下一次推演的训练样本。',
  audience: '喜欢时间机制、硬科幻推理与压迫感强的高概念设定，愿意跟着主角一起做题的连载读者',
}

INCEPTION_TEMPLATES.push(TEMPLATE_time_simulation)

// Staging preset — family D · D1 infinite_mystery. Full depth.
// Format contract for every staged file:
//   `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
const TEMPLATE_infinite_mystery = {
  id: 'infinite_mystery',
  title: '无限悬疑 / 规则怪谈',
  tagline: '条例成文 · 逐字校勘 · 结算必公示',
  depth: 'full',
  genreMain: '无限流·规则怪谈',
  genreTags: '副本机制, 规则怪谈, 副本解谜, 无限闯关, 苟道流, 极致压迫, 独行侠, 智商在线',
  targetScale: 'standard',
  batch: 1,
  differentiator: '同样是钻规则漏洞，这套把规则当公文办：主角靠逐字校勘与历版措辞比对找出被删掉的旧条款，胜负取决于谁能拿到修订记录，而不是谁胆子更大。',
  selling_points: ['每章一次可复核的条文推理', '条例随卷次改版，被删条款本身就是线索', '主角靠专业能力（校勘）通关而非胆量', '副本结算公示修订记录，读者可自行对账'],
  reader_promises: [
    '每一条被主角利用的规则漏洞，原文都在前文出现过，读者可以回翻逐字复核',
    '每场副本结算都会公示本轮新增与删除的条款，主角的胜负必须能被修订记录解释',
    '任何角色的死亡都能对应到一条已公开的规则，或一次被当场点明的违例',
    '关键线索必然前置，不靠临时引入新设定结案',
  ],
  taboo: [
    '用「主角突然想起一条前文从未写过的规则」来解决死局',
    '让配角为了制造紧张而无理由地违反已经明示的规则',
    '在结算时追加「条例其实还有隐藏第零条」来推翻已经写完的推理',
    '把修订记录写成只有主角看得懂的天书，让读者无法自行复核',
  ],
  strategic_spine: '以校勘学把每一条规则当成公文逐字复核：先标点断句分清「禁止」与「应当」，再比对历版措辞差异，从被删条款里拼出修订者的意图；全书进度以条例版本号推进，主角的终局目标不是躲过规则，而是把修订权拿到自己手里。',
  premise: '[诱因] 深夜加班校对一份送错门的旧条例，抬头时整栋写字楼已按条例开始运行 → [主角] 靠校勘吃饭的法规校对员陆知言 → [当下欲望] 活着走出这栋楼，并弄明白条例的修订者到底是谁 → [特有策略] 把每条规则当公文逐字校勘，靠历版措辞差异找出被删除的旧条款与修订者的笔意 → [核心阻力] 由历届幸存者组成、垄断条例修订权的续修会 → [失败代价] 名字被写进下一版条例的「应予清除」条款，从此在档案与现实里同时不存在。',
  audience: '喜欢规则怪谈、享受与主角同步逐条推理、不接受规则被作者随意改动的无限流读者',
  grandHook: {
    title: '为什么每一版条例都会少一条',
    description: '抄本第零页署着陆知言自己的名字，落款年份却比他出生早六十年；而每修订一次，抄本就会从他记忆里删掉一条他曾经背下来的条款。',
  },
  protagonist: {
    id: 'lu_zhiyan',
    name: '陆知言',
    role: '地方法规校对员 / 第十三次应试者',
    capabilities: ['逐字校勘条文', '历版措辞比对', '速记并默写整页条例'],
    aliases: ['陆校', '第十三人'],
    personality: ['职业病式的较真', '不替别人做决定', '对任何权威先怀疑文本'],
    appearance: '深灰风衣，袖口总插着一支红笔，眼镜片上有常年对光留下的细痕',
    speech_style: '先念原文再下判断，引用条款时一字不改',
  },
  starterItem: {
    name: '《癸卯条陈》抄本',
    tier: 'mystery',
    category: 'legacy',
    capabilities: ['完整收录当前楼层生效的全部条例条款', '在页码边缘显影已被划掉的旧条款'],
    constraints: ['只在副本运行期间可读，合上后再打开只会显示最新一版', '抄本记下的条款不会随副本结束清零，下一场可能与新条例冲突'],
    description: '毛边纸抄本，封面署着一个陌生人的名字。第一页写着：「一、二十二点后不得搭乘三层东侧电梯；二、若电梯自行停在十三层，请勿出声，等它自己关门；三、十三层的门不得从里面推开——除非你已经在门外按下了关门键。」三条彼此矛盾，页边还留着被划掉的第四条的墨痕。',
  },
  starterArt: {
    name: '逐字注',
    tier: 'yellow',
    cost: ['每校勘一条规则，记忆中一条旧条款会永久消失'],
    counter: ['只对成文条款有效，面对口头规矩、约定俗成与被人当场念出的命令一律失效'],
    description: '以批注法读条例的技艺：把条文拆成主语、条件与禁令三截，任何一截被改动都会在手边浮出朱批。',
  },
  volumePlan: [
    {
      title: '第一卷 十三层条例',
      narrative_goal: '摸清写字楼的运行规则，用第一次校勘证明条例是可以被逐字复核的',
      ending_hook: '抄本页边显影出一条被划掉的旧条款，其中出现了他工牌上的编号',
      climax_promise: '在十三层电梯口当众引用三条互相矛盾的条例，逼停一次清算',
      climax_stakes: '赢则拿到抄本与第一张修订记录，输则被登记为「应予清除」并当场抹除',
      climax_range: '12-16',
    },
    {
      title: '第二卷 修订记录',
      narrative_goal: '在三场连开的副本里凑齐历版修订记录，找出被删条款的共同规律',
      ending_hook: '修订记录落款处的笔迹，有四处与他写下的朱批完全一致',
      climax_promise: '用同一场副本两份版本之间的差异，当众拆穿另一位应试者的假身份',
      climax_stakes: '赢则拿到续修会的入场凭证，输则被同场应试者投票送出副本',
      climax_range: '30-36',
    },
    {
      title: '第三卷 续修会',
      narrative_goal: '混进续修会的修订现场，第一次看清条例究竟是怎么被写出来的',
      ending_hook: '修订桌上摊着一份尚未生效的新条例，第一条写着「禁止任何人对条例提出异议」',
      climax_promise: '在修订表决里用一条被删掉的旧条款反将续修会一军',
      climax_stakes: '赢则拿到一个修订席位，输则被续修会当场写进下一版清除名单',
      climax_range: '52-60',
    },
    {
      title: '第四卷 第零页',
      narrative_goal: '追查抄本第零页的署名，弄清条例的第一版作者到底是谁',
      ending_hook: '第零页背面写着一行小字：条例不是用来遵守的，是用来被改的',
      climax_promise: '在楼内全部应试者面前公开完整的条例版本谱系',
      climax_stakes: '赢则续修会解散、修订权归全体应试者，输则条例被一次性重写成只针对他的版本',
      climax_range: '74-84',
    },
    {
      title: '第五卷 条例之外',
      narrative_goal: '把修订权从续修会手里夺回来，并弄清这栋楼被反复清算的真实用途',
      ending_hook: '新一版条例的第一条由他自己写下，而他写的是「本条例自公布之日起失效」',
      climax_promise: '以自订的条款与条例初版作者正面对质',
      climax_stakes: '赢则所有应试者的名字从条例里恢复，输则他自己成为下一版条例的第零页',
      climax_range: '98-108',
    },
  ],
}

INCEPTION_TEMPLATES.push(TEMPLATE_infinite_mystery)

// Staging preset — family D · D2 folk_horror. Full depth.
// Format contract for every staged file:
//   `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
const TEMPLATE_folk_horror = {
  id: 'folk_horror',
  title: '民俗克苏鲁 / 纸扎风水',
  tagline: '纸扎替身 · 名册索命 · 形制即法',
  depth: 'full',
  genreMain: '悬疑',
  genreTags: '民俗惊悚, 通灵, 双重反转, 硬核考据, 致郁暗黑, 独行侠',
  targetScale: 'standard',
  batch: 1,
  differentiator: '同样写民俗惊悚，这套的解法是照着旧谱把东西扎出来：主角的胜负手是形制对不对、纸人的名字写没写对，而不是法器强弱或胆子大小。',
  selling_points: ['一门能自圆其说的纸扎手艺', '每卷一次按形制完成的以假换真', '旧例与名册年年回收伏笔', '没有法器与神通，全靠手艺和考据'],
  reader_promises: [
    '每一次镇邪都当场写明依据的是《糊纸形制谱》第几条形制，读者可以回翻对照',
    '被献祭者的名字必然在此前出现过的名册或祠堂牌位上，绝不凭空多出一个受害者',
    '纸扎的每一件成品都写清用了什么材料、什么时辰，代价当场可见',
    '关键线索必然前置，结案所需的信息都在读者已经看过的场景里出现过',
  ],
  taboo: [
    '用「神佛托梦直接告知真相」代替查证与考据',
    '把镇祠会写成从头到尾疯癫、没有利益逻辑的邪教徒',
    '让主角在卷末临时捡到一件更强的法器来解决危机',
    '把闽南与潮汕的旧俗混成一锅没有出处的编造民俗',
  ],
  strategic_spine: '以形制为唯一的法术：按《糊纸形制谱》的规矩做出与活人一一对应的替身，逼邪祟按形制认领纸人；每卷主角都要先弄清一条形制规矩，再用这条规矩把献祭名册上的一个名字换下来。',
  premise: '[诱因] 替镇上扎完最后一具替身纸人后，献祭名册上出现了他自己的名字 → [主角] 纸扎铺第三代、靠糊纸吃饭的沈烛 → [当下欲望] 在七月半祭典之前把自己的名字从名册上划掉 → [特有策略] 按《糊纸形制谱》的形制扎出与活人对应的替身，逼邪祟按形制认领纸人而不是活人 → [核心阻力] 靠旧神保镇祠香火、把持献祭名册与祭典名次的镇祠会 → [失败代价] 名字被烧进祭册，此后每逢祭典都要以自己为祭，肉身逐年纸化。',
  audience: '喜欢民俗考据与地方志质感、接受慢热压迫感、反感法器流与神通流的悬疑读者',
  grandHook: {
    title: '名册上第一个名字是谁涂掉的',
    description: '被墨涂死的那一格，透光能看出笔迹与沈烛自己的字一致，而那一页的落款年份早于他出生三十年。',
  },
  protagonist: {
    id: 'shen_zhu',
    name: '沈烛',
    role: '纸扎铺第三代 / 糊纸匠',
    capabilities: ['糊纸形制（篾骨、纸面、开脸三道工序）', '看香火辨祠产归属', '替身命名与改名的笔法'],
    aliases: ['阿烛', '糊纸的'],
    personality: ['手比嘴快', '认死理不认人情', '对死者比对活人客气'],
    appearance: '常年一身浆糊味的靛蓝短打，右手食指有一道被篾条划开的旧疤，指甲缝里洗不掉浆糊',
    speech_style: '说事只讲工序与规矩，从不寒暄',
  },
  starterItem: {
    name: '断头篾刀',
    tier: 'mystery',
    category: 'artifact',
    capabilities: ['剖开的篾条能显出被扎过的形制轮廓', '在被划掉的名字上留下纸屑'],
    constraints: ['每天只能动用一次，用后掌心会多出一层薄纸般的死皮'],
    description: '刀身断过一截又被接上，握柄缠着褪色的红绳——按铺里的规矩，接过死人活的篾刀不能换柄。',
  },
  starterArt: {
    name: '糊纸形制谱',
    tier: 'yellow',
    cost: ['每扎成一具替身，身上会多一处纸化：先是皮肤发脆，再是关节作响'],
    counter: ['活人的血或眼泪沾上纸面，形制立即失效，纸人会被认成废纸'],
    description: '手抄的形制谱，一页一形：扎什么、几时扎、脸上开几分开，错一处就成了给邪祟的请帖。',
  },
  volumePlan: [
    {
      title: '第一卷 纸人索名',
      narrative_goal: '弄清替身纸人为什么会认领活人的名字，把第一条形制规矩学到手',
      ending_hook: '名册上第二个名字是他母亲，可母亲的丧事是他亲手办的',
      climax_promise: '在祠堂门口用一具写错名字的纸人反锁住来索名的东西',
      climax_stakes: '赢则保住自己与母亲的名字，输则当场被认作替身烧掉',
      climax_range: '12-16',
    },
    {
      title: '第二卷 形制谱残页',
      narrative_goal: '补齐《糊纸形制谱》被撕掉的四页，弄懂开脸这一步为什么不能照着活人画',
      ending_hook: '残页背面画着一张没有脸的人形，画旁写着他的小名',
      climax_promise: '用一具缺了开脸的替身骗过镇上的收魂队',
      climax_stakes: '赢则拿回被撕的四页形制谱，输则整条街的纸扎都被没收充作祭品',
      climax_range: '30-36',
    },
    {
      title: '第三卷 七月半',
      narrative_goal: '赶在祭典当夜把名册上的人换下来，第一次正面去动献祭名单',
      ending_hook: '祭典上抬出去的花车比往年多了一辆，车里坐着的是活人',
      climax_promise: '在祭典游神的队伍里用替身顶下三个名字',
      climax_stakes: '赢则当夜名册少三个名字，输则整支游神队伍被旧神一并收走',
      climax_range: '52-60',
    },
    {
      title: '第四卷 镇祠会',
      narrative_goal: '掀开镇祠会与旧神之间的香火账，把私仇变成全镇的公案',
      ending_hook: '账本上有一笔支出，写的是「买沈家第三代一具」',
      climax_promise: '在祠产大会上公开香火账与献祭名册',
      climax_stakes: '赢则镇祠会散、祭典停办，输则沈烛被逐出族谱、名字从此不许再写',
      climax_range: '74-84',
    },
    {
      title: '第五卷 旧神的形制',
      narrative_goal: '弄清旧神究竟按什么形制认人，用最后一具替身把整本名册的账了结',
      ending_hook: '扎完最后一具替身他才发现，谱上最后一条形制写的是「扎自己」',
      climax_promise: '按谱上从未用过的那一条形制，扎出一具对得上旧神的替身',
      climax_stakes: '赢则全本名册作废、活人不再被认领，输则沈烛成为旧神新的形制样板',
      climax_range: '98-108',
    },
  ],
}

INCEPTION_TEMPLATES.push(TEMPLATE_folk_horror)

// Staging preset — family D · D3 crime_profiling. Full depth.
// Format contract for every staged file:
//   `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
const TEMPLATE_crime_profiling = {
  id: 'crime_profiling',
  title: '刑侦侧写 / 连环命案',
  tagline: '侧写报告就是钓饵 · 每一版都有人先读过',
  depth: 'full',
  genreMain: '悬疑',
  genreTags: '侧写天赋, 犯罪心理, 连环命案, 双重反转, 智商在线, 独行侠, 极致压迫',
  targetScale: 'standard',
  batch: 2,
  differentiator: '同样是刑侦追凶，这套的战场是主角自己写的报告：凶手能读到每一版侧写，主角必须故意写错一份，再从对方的规避方向里把人钓出来。',
  selling_points: ['每份侧写都写明依据的行为证据', '主角主动写错报告来做局', '凶手按报告反向修正手法', '每次误判都当场复盘错在哪一步'],
  reader_promises: [
    '每一条指向凶手的物证都在案发当章被读者看到过，作者不会在解谜章才补写',
    '主角的每一条侧写结论都同时给出依据的行为证据条目，结论与依据一起出现',
    '每卷至少有一次侧写被证伪，并写明错在哪一步推理',
    '关键线索必然前置，不靠临时引入新设定结案',
  ],
  taboo: [
    '用「凶手其实有双重人格」临时解释他前后行为不一致',
    '让法医或技术科在最后一章才发现早该发现的关键证据',
    '把被害人写成只为推动剧情而存在的工具人',
    '让主角凭直觉锁定凶手，却不给出任何可复核的行为证据',
  ],
  strategic_spine: '把侧写报告本身当成战场：先用可公开的部分把行为证据链条摆到台面上，再故意投放一版写错的侧写，从凶手规避的方向反推他的身份与信息来源；全书以报告版本号推进，每卷都要收回一次上一版的错。',
  premise: '[诱因] 第三具尸体的摆放方式与前两案截然不同，却用了同一个只有警方才知道的现场细节 → [主角] 市局行为分析组侧写师秦砚 → [当下欲望] 在下一个满月之前锁定凶手，阻止第四起命案 → [特有策略] 把每一版侧写报告当成可控的钓饵，故意写错一版投放给内部人，再从对方的规避方向反推其身份 → [核心阻力] 能调阅全部卷宗与侧写报告、按报告逐条修正手法的内部复核人 → [失败代价] 第四具尸体就是他为了做局而写进报告里的那名证人。',
  audience: '喜欢线索公平、看重推理可复核性、不满足于天才直觉破案的刑侦悬疑读者',
  grandHook: {
    title: '第一份侧写报告是谁退回的',
    description: '退回批注只有一行「写得太准了」，笔迹与三年前那宗已结案卷宗的批注完全相同——而写批注的人当时已经下葬。',
  },
  protagonist: {
    id: 'qin_yan',
    name: '秦砚',
    role: '市局行为分析组侧写师 / 前犯罪学讲师',
    capabilities: ['行为证据侧写', '现场行为重建', '跨案作案手法比对'],
    aliases: ['秦老师', '写报告的那个'],
    personality: ['对结论负责到偏执', '不轻易共情但记得住每个死者的名字', '讨厌没有依据的直觉'],
    appearance: '熨得平整的深色衬衫，随身一只磨破角的卷宗提袋，右手小指因旧伤无法完全伸直',
    speech_style: '说结论必带依据，习惯用「第一、第二」分条',
  },
  starterItem: {
    name: '沉默者档案',
    tier: 'mortal',
    category: 'tool',
    capabilities: ['按作案手法对未破命案做横向对照', '逐案记录现场的行为特征条目'],
    constraints: ['只收录已归档的公开卷宗信息，无法凭空补出卷宗里没有的细节'],
    description: '牛皮纸封面的活页本，扉页写着十二个被害人的名字，每个名字后面留着一行空白——他说那一行留给凶手。',
  },
  starterArt: {
    name: '行为证据侧写法',
    tier: 'yellow',
    cost: ['每次做高精度侧写需要连续四十小时不眠，此后两天判断力显著下降'],
    counter: ['现场被伪造或污染时，侧写会自信地指向错误方向'],
    description: '从作案选择反推人格结构的技艺：管住什么、留下什么、绕开什么，三种取舍合起来就是一张脸。',
  },
  volumePlan: [
    {
      title: '第一卷 第三具尸体',
      narrative_goal: '确认三起案件的关联，并发现自己去年的侧写报告被内部人逐条读过',
      ending_hook: '第四起案件的预告被寄到了行为分析组的内部邮箱',
      climax_promise: '用一份故意写错方向的简报逼凶手改动他原本固定的手法',
      climax_stakes: '赢则锁定凶手的信息来源层级，输则那名证人在满月之前被杀',
      climax_range: '12-16',
    },
    {
      title: '第二卷 错误的那一版',
      narrative_goal: '主动放出一版写错的侧写，把凶手从暗处引出来一次',
      ending_hook: '错误版本里唯一正确的那句话，被对方圈了出来',
      climax_promise: '在废弃厂区用错误侧写留下的空档截住凶手',
      climax_stakes: '赢则拿到凶手留在现场的一处痕迹，输则负责布控的两名同事殉职',
      climax_range: '30-36',
    },
    {
      title: '第三卷 卷宗室的夜晚',
      narrative_goal: '排查有权限接触报告的内部人，把范围缩到三个人',
      ending_hook: '三人中有一人的值班记录，恰好与三起案件的案发夜完全错开',
      climax_promise: '在卷宗室当场对质，逼出内部人第一次说谎',
      climax_stakes: '赢则内部人的身份暴露，输则秦砚被停职并交出全部卷宗',
      climax_range: '52-60',
    },
    {
      title: '第四卷 已结案的人',
      narrative_goal: '重开三年前那宗已结案的旧案，追查写批注的人到底是谁',
      ending_hook: '旧案结案报告的署名一栏，被人用同一种笔迹改过一次',
      climax_promise: '在听证会上公开旧案卷宗与笔迹比对结果',
      climax_stakes: '赢则旧案重启、内鬼失去保护伞，输则旧案被永久封存、证人全部改口',
      climax_range: '74-84',
    },
    {
      title: '第五卷 第四起',
      narrative_goal: '在满月前一夜完成最后一次侧写，把凶手从自己人里拽出来',
      ending_hook: '凶手的作案动机指向秦砚十二年前讲的第一堂课上的一句话',
      climax_promise: '用一份故意留了错字的侧写，把凶手引到唯一没有出口的现场',
      climax_stakes: '赢则连环案终结、十二个名字补上最后一行，输则第四具尸体是他自己',
      climax_range: '98-108',
    },
  ],
}

INCEPTION_TEMPLATES.push(TEMPLATE_crime_profiling)

// Staging preset — family D · D4 death_game. Contract depth.
// Format contract for every staged file:
//   `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only. Contract depth carries no
// grandHook / protagonist / starterItem / starterArt / volumePlan.
const TEMPLATE_death_game = {
  id: 'death_game',
  title: '生死游戏 / 大逃杀竞技',
  tagline: '赛制由观众投票生成 · 冷门都是有人在动票',
  depth: 'contract',
  genreMain: '无限流·规则怪谈',
  genreTags: '生存游戏, 死亡惩罚, 无限闯关, 智商在线, 群像伙伴, 极致压迫',
  targetScale: 'medium',
  batch: 2,
  differentiator: '同样是大逃杀，这套把规则从哪来变成主线：每一轮赛制由观众投票生成，主角靠提前交易投票权来改写下一轮规则，而不是靠更能打。',
  selling_points: ['每轮赛制由观众实时投票生成', '主角靠票型预判与投票权交易做局', '每次爆冷都能查出谁动了票', '群像选手各有利益，结盟随时可撕'],
  reader_promises: [
    '每一轮的规则都在开赛前完整公开，读者与选手同时拿到同一份文本',
    '每一次爆冷都写明庄家在哪一步动了票，绝不靠事后解释',
    '结盟与背叛必须在前两轮留下读者能注意到的行为痕迹',
    '每轮淘汰的死亡方式都能对应到已公布的赛制条文或一次判罚',
  ],
  taboo: [
    '让主角说不出规则依据，只凭直觉赌赢一整轮',
    '在终局抛出「其实还有一位隐藏选手」来改写名次',
    '把观众写成只会起哄、不影响规则走向的背景板',
    '用「选手其实早就被内定」抹掉前面每一轮做局的意义',
  ],
  strategic_spine: '把每一轮由观众投票生成的赛制当成一份可预测的赛程：用往届票型估算票权分布，在规则公布之前与选手签下投票权对赌，把赛制改到对自己与盟友有利的一侧；靠改规则而不是打硬仗活到最后一轮。',
  premise: '[诱因] 被当作陪跑补位投入第九届生死竞技，开赛前才发现每一轮赛制都由观众实时投票生成 → [主角] 退役的赛事规则解说员江隼 → [当下欲望] 撑到最后一轮，并把弟弟从往届的常驻嘉宾名单里带出来 → [特有策略] 用解说员对票型的判断在规则公布前和选手签投票权对赌，把下一轮赛制改成对自己有利的赛程 → [核心阻力] 控制票池、靠制造冷门吃差价的赛事庄家 → [失败代价] 输掉决赛后连人带名字被卖给下一届，当开场的示范靶。',
  audience: '喜欢竞技博弈与群像智斗、享受盘外招和规则交易、不接受纯武力碾压的无限流读者',
}

INCEPTION_TEMPLATES.push(TEMPLATE_death_game)

// Staging preset — family D · D5 office_rules. Contract depth, short.
// Format contract for every staged file:
//   `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only. Contract depth carries no
// grandHook / protagonist / starterItem / starterArt / volumePlan.
const TEMPLATE_office_rules = {
  id: 'office_rules',
  title: '公司怪谈 / 职场规则流',
  tagline: '员工手册即规则 · 走完流程就能活到发薪日',
  depth: 'contract',
  genreMain: '无限流·规则怪谈',
  genreTags: '规则怪谈, 死亡惩罚, 苟道流, 智商在线, 群像伙伴, 极致压迫',
  targetScale: 'short',
  batch: 2,
  differentiator: '同样写规则怪谈，这套的对抗工具是公司流程本身：主角靠打卡、抄送、审批这些合规动作把怪谈的判定卡在流程节点上，胜负取决于制度有没有走完。',
  selling_points: ['一本可逐条引用的《员工守则》', '用 OA 流程与邮件抄送反制清算', '每章一次「合规即保命」的操作', '人事部随时签发新规制造压力'],
  reader_promises: [
    '每一条被主角引用的守则条款都在前文原文出现过，读者可以逐条核对',
    '人事部每一次签发新规都写明生效时间与适用范围',
    '主角每一次脱身都能对应到一个走完的流程节点或一份留存的凭证',
    '关键线索必然前置，不靠临时引入新设定结案',
  ],
  taboo: [
    '用「主角突然想起守则还有一条没提过」来解决死局',
    '把同事写成只会尖叫拖后腿、没有自己考核指标的背景板',
    '让人事部在没有利益理由的情况下随意加害主角',
    '把怪谈写成与公司制度无关的纯鬼怪，抽掉规则对抗的骨架',
  ],
  strategic_spine: '把怪谈的判定卡在流程节点上：只要在时限内走完审批、抄送到位并留下凭证，非办公时段就不能对他启动清算。守则是成文且可被逐条引用的，例如「一、十八点整前必须完成当日审批流；二、十八点后不得单独留在工位，如需加班须有第二人在场并抄送人事；三、收到主题为《关于你的评估》的邮件时，不得回复、不得转发，只可标记为已读」。三条规则互相咬合，全书始终盯着这一版守则比上一版新增了哪一条。',
  premise: '[诱因] 入职第三天，工位上多出一本封面印着他工号的《员工守则》修订版 → [主角] 试用期行政助理程小满 → [当下欲望] 在转正评估之前弄清公司到底在清算什么，并且活到发薪日 → [特有策略] 把怪谈的判定卡在流程节点上，用打卡、审批与邮件抄送把每一次清算拖成制度上的不合规 → [核心阻力] 有权随时签发新规、并把已完成合规动作追溯认定为违规的行政人事部 → [失败代价] 试用期评估判为不合格，工牌作废并于当日被归档进人事档案。',
  audience: '喜欢规则怪谈与职场黑色幽默、享受逐条抠守则字眼、要求篇幅短而密的读者',
}

INCEPTION_TEMPLATES.push(TEMPLATE_office_rules)

// Staging preset — family E · fourth_calamity.
const TEMPLATE_fourth_calamity = {
  id: 'fourth_calamity',
  title: '第四天灾 / 幕后制作人',
  tagline: '玩家当副本刷，策划在写更新日志',
  depth: 'full',
  genreMain: '游戏竞技',
  genreTags: '第四天灾, 玩家面板, NPC 觉醒, 虚拟网游, 开荒通关, 幕后黑手, 群像伙伴, 智商在线',
  targetScale: 'epic',
  batch: 1,
  differentiator: '同类第四天灾都在写「玩家怎么变强」，这本写的是「策划怎么用一条版本更新决定玩家去打谁」——主角从不出手，出手的是他改过的世界规则。',
  selling_points: [
    '每一次版本更新都是一次摆在明面上的阳谋',
    '玩家把原住民当怪，原住民把玩家当天气预报',
    '对手公会也会读更新日志并抢跑',
    '主角全程幕后，一次都不亲自下场',
  ],
  reader_promises: [
    '每次版本更新的三项改动都在正文逐条列清，读者能自己算出玩家会往哪打',
    '主角改写的每一条规则都会在后续章节留下可追溯的代价回响',
    '每卷至少兑现一个前面埋下的伏笔，且兑现方式在前文给出过线索',
    '有名有姓的玩家角色每次退场都改变战局，不做无后果的减员',
  ],
  taboo: [
    '让主角亲自下场开无双解决玩家',
    '把玩家写成统一智商的暴民，没有一个会怀疑更新日志',
    '用一句「其实这一切只是游戏」消解原住民的死亡',
    '靠临时追加设定解释前面出现过的规则漏洞',
  ],
  strategic_spine: '用假版本更新、假活动、假 BOSS 三条饵，把第四天灾玩家的灾难性注意力从自己人身上导去外面的敌人，靠一次次改动把玩家养成为自己这把刀。',
  premise: '[诱因] 世界被外来的第四天灾玩家当成副本刷，原住民第一次被当作可以清空的掉落物 → [主角] 唯一能读到世界底层脚本的原住民策划陆无咎 → [当下欲望] 让玩家停手屠村并把他们的刷怪路线引去别处 → [特有策略] 以「版本更新」为饵，用假补丁、假活动与假 BOSS 把玩家的灾难性注意力导流到敌对势力的土地上 → [核心阻力] 掌握玩家公会入口、靠卖副本攻略抽成吃红利的降临者评议团 → [失败代价] 脚本权限被评议团回收后，原住民连被当成怪的资格都没有，全族会被格式化成一串可以一键清空的数据。',
  audience: '喜爱第四天灾、幕后流、看主角用规则与信息差操盘，且不接受主角亲自下场砍怪的男频连载读者',
  grandHook: {
    title: '第一条更新日志是谁写的',
    description: '世界被打造成游戏的那天，底层脚本里留下过一句中文注释；陆无咎认得那个笔迹，因为那是他自己写给自己、随后又被划掉的一行。',
  },
  protagonist: {
    id: 'lu_wujiu',
    name: '陆无咎',
    role: '能读到世界底层脚本的原住民策划 / 自称版本更新作者',
    capabilities: ['撰写一条能改写世界规则的「版本更新」', '只读并伪造玩家面板的一角', '把无名 NPC 抬成精英怪或区域 BOSS'],
    aliases: ['写更新的人', '无面策划', '没有编号的那个'],
    personality: ['先算人心再算数值', '从不亲自下场', '记得住每一个原住民的名字'],
    appearance: '灰布长衫外罩一件没有编号的策划袍，袖口用炭笔写满被划掉的版本号',
    speech_style: '像念版本日志：先说改动，再说理由，最后给上线时间',
  },
  starterItem: {
    name: '空白更新日志',
    tier: 'mystery',
    category: 'legacy',
    capabilities: ['把一条世界规则改写七分钟', '记录被这一条改写覆盖掉的原本规则'],
    constraints: ['每次改写都要以自己的一段记忆作为成本', '同一卷内不能对同一条规则改写第二次'],
    description: '没有封皮的薄册子，翻开时第一页的字会先褪掉再重新长出来。',
  },
  starterArt: {
    name: '造物主视角',
    tier: 'mystery',
    cost: ['每开启一次都会在世界账上留下一条「不属于这里」的标记'],
    counter: ['标记累计到三条时，玩家侧的面板上会出现他的名字'],
    description: '以脚本持有者的身份俯瞰世界的九秒，能看到所有玩家当前的目标与坐标。',
  },
  volumePlan: [
    {
      title: '第一卷 第一条更新日志',
      narrative_goal: '在新手村被推平之前写出第一条假更新，把三百名玩家的刷怪路线骗去北边荒原',
      ending_hook: '更新日志末尾自动多出一行他没写的字，署名处写着「已划掉」',
      climax_promise: '用一条「新副本·灰喉裂谷首通奖励翻倍」的假公告把围村的玩家整队引走',
      climax_stakes: '赢则村子多活一个冬天并拿到脚本的第一条改写权，输则全村连名字一起被清空成待刷新数据',
      climax_range: '9-13',
    },
    {
      title: '第二卷 假活动真粮道',
      narrative_goal: '把玩家的刷怪热情导去敌对领主封地，同时让评议团以为这是一次官方活动',
      ending_hook: '评议团在更新日志里加了一行只有真策划才写得出的校验码',
      climax_promise: '以「世界活动·丰收祭」为饵，让两个玩家公会为同一片矿区互相开战',
      climax_stakes: '赢则原住民的粮道保住并摸清评议团的校验规则，输则更新日志被当场查出没有作者',
      climax_range: '25-31',
    },
    {
      title: '第三卷 造一个不会死的BOSS',
      narrative_goal: '抬出一只杀不死的精英怪当全体玩家的共同目标，把玩家的注意力锁死在一个坐标',
      ending_hook: '那只 BOSS 被围杀到第三十次时，开口问了一句人话',
      climax_promise: '在万人围杀下维持 BOSS 二十一天不死，同时把玩家耗在同一片地图',
      climax_stakes: '赢则原住民得到一个可以反复使用的挡箭牌，输则骗局穿帮后玩家的火会直接烧回村子',
      climax_range: '43-51',
    },
    {
      title: '第四卷 攻略是错的',
      narrative_goal: '拆掉评议团靠卖副本攻略抽成的生意，让玩家不再无条件相信官方攻略',
      ending_hook: '评议团拿出一份真正的底层脚本，证明他们才是世界的合法持有者',
      climax_promise: '在攻略发布会上当场让评议团售出的攻略全部失效',
      climax_stakes: '赢则玩家公会的入口旁落，输则他被评议团以「篡改世界」为名提交回收',
      climax_range: '63-73',
    },
    {
      title: '第五卷 第一个玩家',
      narrative_goal: '让一个玩家真的站到原住民这边，成为他唯一能公开说话的口',
      ending_hook: '那个玩家下线后再上线，角色面板上多了一行「原住民友好度：不可逆」',
      climax_promise: '在两大公会的联合清剿下保住这个玩家的角色不被删号',
      climax_stakes: '赢则原住民第一次拥有玩家视角的情报，输则这条线被掐断且再不会有玩家敢靠近',
      climax_range: '85-97',
    },
    {
      title: '第六卷 版本回滚',
      narrative_goal: '阻止评议团申请的全服回滚，那是唯一能把主角六卷改动一次抹掉的手段',
      ending_hook: '回滚进度条走到一半停住，世界上多出一段没人写过的旧版本',
      climax_promise: '在全服回滚倒计时里改完最后一条规则，让回滚找不到可以对齐的锚点',
      climax_stakes: '赢则过去六卷的改动全部保住，输则所有人退回第一卷之前，只剩他一个人记得',
      climax_range: '109-123',
    },
    {
      title: '第七卷 谁的笔迹',
      narrative_goal: '查到世界被打造成游戏那天留下的中文注释，确认那是他自己的笔迹',
      ending_hook: '那行注释底下还压着一行更旧的字：下一次醒来别再写注释',
      climax_promise: '在评议团的档案库里当面对质，逼他们承认第一批策划是什么人',
      climax_stakes: '赢则拿到世界最初的铸造意图，输则被证明他本身就是这世界的一件遗留物',
      climax_range: '135-151',
    },
    {
      title: '第八卷 关服倒计时',
      narrative_goal: '在现实侧宣布关服、玩家全部撤离、世界将被格式化的最后期限里，把世界的归属从「游戏」改回「世界」',
      ending_hook: '格式化开始的那一刻，原住民的第一个名字被保住了',
      climax_promise: '与评议团和现实侧运营商在最后一份更新日志上摊牌',
      climax_stakes: '赢则世界从副本变成有人住的现实、原住民保住名字，输则所有人连同他一起被清空成一行日志',
      climax_range: '163-181',
    },
  ],
}

INCEPTION_TEMPLATES.push(TEMPLATE_fourth_calamity)

// Staging preset — family E · lord_kingdom.
const TEMPLATE_lord_kingdom = {
  id: 'lord_kingdom',
  title: '领主建设 / 万国争霸',
  tagline: '一块废镇 · 十七户军户 · 缴获即授田',
  depth: 'full',
  genreMain: '群像战争·争霸',
  genreTags: '领主建设, 万国争霸, 军团养成, 势力争锋, 群像叙事, 领地系统, 兵种进化, 全局沙盘, 群像伙伴, 热血燃向',
  targetScale: 'saga',
  batch: 1,
  differentiator: '同类领主文在算「怎么把城建满」，这本在算「怎么把俘虏、粮道和门阀的私心一起编进同一套授田账」——主角的每一场胜仗都要当场付清给士卒。',
  selling_points: [
    '一套从第一卷用到最后一卷的战利分配制',
    '七姓门阀各有账本，倒戈先算钱',
    '降兵、粮道与人事纠纷和打仗一样占篇幅',
    '有名有姓的将领各有诉求与下场',
  ],
  reader_promises: [
    '每一场战役都在正文列出双方兵种、粮道与伤亡，读者能自己复盘胜负原因',
    '有名有姓的将领每次登场都带着自己的诉求，其阵亡或倒戈必然改写下一场战役的部署',
    '授田券每发出一张，都写明用什么粮、盖什么印、什么时候兑现',
    '每卷至少有一次主角在军议上被部下当面反对，且反对的一方有据可依',
  ],
  taboo: [
    '让任何一个有名有姓的将领死得没有战役后果',
    '用「忠心」两个字解决降将与降兵的政治立场问题',
    '让授田制在需要的时候自动生效，绕过兑现所需的粮与印',
    '把敌国君主写成纯傻子，让主角赢得毫无代价',
  ],
  strategic_spine: '以「缴获即登记、登记即授田」为唯一制度核心，把每一次战术胜利即时折算成户籍、田契与兵源，用对手的粮与降兵完成从一座废镇到万国之一的滚雪球。',
  premise: '[诱因] 北境九座烽燧一夜之间被抽走守军，只剩一座没人肯接的废镇 → [主角] 军户出身的末等镇守使裴越 → [当下欲望] 在入冬之前把这座镇子撑到能自己产粮 → [特有策略] 用「缴获即登记、登记即授田」的战利分配制，把每一场小胜当场兑成士卒的田契与户籍，靠俘兵与敌粮滚出自己的军团 → [核心阻力] 控着盐铁与马源、靠不断更换主君保住特权的七姓门阀私兵 → [失败代价] 镇子被划为「弃地」之后，十七户军户连人带户被注销，从此不再出现在任何一版黄册上。',
  audience: '喜爱领主建设、军团养成、群像战争与势力博弈，并愿意看制度与账目如何决定胜负的男频连载读者',
  grandHook: {
    title: '镇印背面的旧图上多画了一座城',
    description: '第七烽燧的镇印背面刻着整幅北境图，唯独第七烽燧的位置画的不是烽燧，而是一座有城墙、有市集、有十二道门的城——画这张图的人显然见过一座还没被建起来的城。',
  },
  protagonist: {
    id: 'pei_yue',
    name: '裴越',
    role: '北境第七烽燧末等镇守使 / 后来的开国领',
    capabilities: ['缴获登记与授田券的发放', '步骑混编的轻装突袭', '把降兵当日编入建制并当场分田'],
    aliases: ['裴镇守', '授田的那个', '十七户的账房'],
    personality: ['先付钱再下令', '认账不认人', '在军议上让所有人把话说完'],
    appearance: '半旧的皮甲外面始终罩着镇守使的青色短袍，左腕上绑着一册随时会翻开的缴获簿',
    speech_style: '开口先报数，再报分法，最后问谁有异议',
  },
  starterItem: {
    name: '第七烽燧镇印',
    tier: 'mortal',
    category: 'tool',
    capabilities: ['按印背旧图把无主之地重新划成田亩', '在黄册上为流民与降兵落下可查的户籍'],
    constraints: ['只在第七烽燧旧图范围内有效，出了北境只是一块旧铜', '盖一次印必须当场附一份可核对的缴获清单'],
    description: '铜印边缘缺了一角，背面刻着整幅北境地图，印面沾过一次血，擦不干净。',
  },
  starterArt: {
    name: '烽燧夜不收',
    tier: 'yellow',
    cost: ['每次远探都要燃烽为号，烧掉的是本镇当月定额的柴炭'],
    counter: ['雨雪封路的季节完全无法使用'],
    description: '十七户军户传下来的夜行斥候法，按烽燧次序传递敌情，最远可探出六十里。',
  },
  volumePlan: [
    {
      title: '第一卷 废镇十七户',
      narrative_goal: '用第一张授田券让十七户军户愿意留下过冬，把缴获当场分完',
      ending_hook: '镇印背面的旧图上，第七烽燧的位置画着一座有十二道门的城',
      climax_promise: '以十七骑夜袭一支过境的运粮队，当场把缴获登记造册并分田',
      climax_stakes: '赢则镇子有粮过冬且授田制立住，输则十七户当夜散尽，裴越以弃镇论斩',
      climax_range: '8-12',
    },
    {
      title: '第二卷 盐与铁的门票',
      narrative_goal: '在七姓门阀断供盐铁之后，靠缴获与私运打开自己的物资来路',
      ending_hook: '门阀管家送来一份「换主君」的契约，落款处的名字还是空白的',
      climax_promise: '在盐道上以一场私兵遭遇战抢下第一批盐引',
      climax_stakes: '赢则拿到与门阀议价的资格，输则全镇被扣上私贩罪名并失去唯一商路',
      climax_range: '22-28',
    },
    {
      title: '第三卷 第一块无主之地',
      narrative_goal: '吞并邻镇之后第一次面对「田分给谁」的内部争论，把授田制的边界定下来',
      ending_hook: '授田名单上有一个名字是老兵石阿六替他战死的兄弟代签的',
      climax_promise: '在镇议上让最激烈的反对者用他自己的账本说服自己',
      climax_stakes: '赢则军户与流民合成一支真正的兵，输则因分田不公当夜发生兵变',
      climax_range: '40-48',
    },
    {
      title: '第四卷 降兵之夜',
      narrative_goal: '收编一整支走投无路的降军，把他们当日编入建制并分田',
      ending_hook: '降军校尉呼延燧半夜登门，问他愿不愿意先收下五千把刀',
      climax_promise: '一夜之内安顿五千降兵的注册与授田，并以他们为先阵打退追兵',
      climax_stakes: '赢则兵力翻三倍且降将归心，输则营啸与内应在同一夜发作',
      climax_range: '60-70',
    },
    {
      title: '第五卷 换主君的契约',
      narrative_goal: '七姓门阀集体改换主君，裴越从被交易的对象变成能够交易别人的一方',
      ending_hook: '签约那天，门阀主事崔明烛把空白处填上了一个已经死了三年的王爷的名讳',
      climax_promise: '在盟誓会上当场揭穿门阀同时与三方签约的证据',
      climax_stakes: '赢则门阀分裂且盐铁两利尽归北境，输则被三方共同出兵剿为叛镇',
      climax_range: '84-96',
    },
    {
      title: '第六卷 北境会战',
      narrative_goal: '以多线并进的正面会战打掉压境的朝廷讨伐军，检验授田制养出的军团',
      ending_hook: '会战清点战场时，斥候柯三娘从敌军中军帐里带回一幅北境旧图',
      climax_promise: '以三路分兵、一路诱敌、两路断粮的部署在平原上完成合围歼灭',
      climax_stakes: '赢则北境独立成势、诸镇来投，输则全军覆没且所有授田券一同变成废纸',
      climax_range: '110-124',
    },
    {
      title: '第七卷 黄册上的名字',
      narrative_goal: '把军镇升格为「领」，让授田制在朝廷黄册上取得合法位置',
      ending_hook: '黄册送到那天，裴越发现自己的名字被写进了「逆臣」那一栏',
      climax_promise: '在户部与转运使的联合勘验下，用三年的缴获与户籍账对平黄册',
      climax_stakes: '赢则授田制入法、流民可以入籍，输则全镇户籍被注销，人变成不存在的人',
      climax_range: '138-154',
    },
    {
      title: '第八卷 会盟与背盟',
      narrative_goal: '在多国角力中把北境变成必须被结盟的一方，同时顶住第一次背盟',
      ending_hook: '背盟的使者在半路被截，怀里带着一份瓜分北境的草图',
      climax_promise: '在会盟台上用粮道与马源两张牌逼三国当场签下互不侵犯',
      climax_stakes: '赢则北境由一镇变为一国之实、马源尽在掌握，输则被三国分食且诸将各被招降',
      climax_range: '168-186',
    },
    {
      title: '第九卷 断粮之冬',
      narrative_goal: '在粮道被彻底掐断的冬天里让授田券第一次兑不出，解决制度的信用危机',
      ending_hook: '最冷的那一夜，石阿六把自家那张授田券塞回了裴越手里',
      climax_promise: '以一次向敌国借粮的外交豪赌换回足以过冬的粮',
      climax_stakes: '赢则授田制熬过第一次违约并补上兑付规则，输则军心散尽、诸将各奔其主',
      climax_range: '200-220',
    },
    {
      title: '第十卷 万国之一',
      narrative_goal: '在诸国承认之下完成立国，把十七户军户的授田制推成一国的根本法',
      ending_hook: '登坛那天，镇印背面旧图上那座十二道门的城终于有了名字',
      climax_promise: '以新国家的第一次国战挡住旧朝与门阀的最后一次联手',
      climax_stakes: '赢则万国之中有他一席，输则北境被夷平、十七户之名从所有版本的黄册里消失',
      climax_range: '234-256',
    },
  ],
}

INCEPTION_TEMPLATES.push(TEMPLATE_lord_kingdom)

// Staging preset — family E · historical_industry.
const TEMPLATE_historical_industry = {
  id: 'historical_industry',
  title: '科技穿古 / 工业强国',
  tagline: '先煤后铁 · 先铁后炮 · 每一级都记在明账上',
  depth: 'full',
  genreMain: '历史',
  genreTags: '工业外挂, 科技兴国, 屯田基建, 种田治理, 历史考据, 先知记忆, 硬核考据, 群像伙伴',
  targetScale: 'epic',
  batch: 1,
  differentiator: '同类工业文一上来就掏蒸汽机，这本逐级写清「先煤、再焦、再钢、再炮、最后才是蒸汽」，每一级都算清它要吃掉多少山、多少人、多少盐引。',
  selling_points: [
    '每卷只升一级技术，升级清单具体到炉型与配比',
    '新技术的第一批成品必然出事故并留下代价',
    '反对者不是蠢人，是账算得比主角还清的人',
    '朝廷的每一次嘉奖都附带新的索取',
  ],
  reader_promises: [
    '每次升炉都写明投入的煤、铁、人工与死伤数字，读者能自己核出成本',
    '每一项新技术的第一次失败都在前文给出过可追溯的工艺原因',
    '朝廷或行会的每一次反扑都动用了前面已经交代过的官面程序',
    '每卷至少有一位工匠用主角教的方法反过来指出主角的错',
  ],
  taboo: [
    '让主角凭记忆直接掏出没有上游工业链支撑的成品',
    '把反对新技术的官员一律写成贪官或者蠢货',
    '用一句「匠人精神」跳过试错与伤亡',
    '让矿工与匠户永远只当没有名字的背景板',
  ],
  strategic_spine: '以铁课明账为武器，按煤、焦、钢、炮、机的次序逐级升炉，把每一项新技术的成本、伤亡与受益方都写进能上奏的账册里，用「可核查」压过「祖法」。',
  premise: '[诱因] 因算错一笔铁课账被贬去守一座快要塌掉的铁矿监 → [主角] 冶金工程师出身的小吏顾临渊 → [当下欲望] 在任内把这座铁矿的产铁量翻上四倍好保住脑袋 → [特有策略] 按先煤后铁、先铁后炮的次序逐级升炉，每一级都把成本与死人风险先写进明账再开工 → [核心阻力] 靠木炭与土铁的垄断差价吃了几十年红利、并买通转运使替他们遮账的炭行行会 → [失败代价] 任何一次炸炉死人都足以让铁监被裁撤，他会以妄改祖法之罪在矿上就地正法，连带三百户矿工被永除匠籍。',
  audience: '喜爱科技兴国、工业建设与种田治理细节，愿意看技术阶梯、成本账与官场阻力如何互相咬合的男频连载读者',
  grandHook: {
    title: '铁监旧账里多出来的那一页',
    description: '铁监封存三十年的旧账册里夹着一页纸，上面用顾临渊自己习惯的符号写着一个他还没敢试的坩埚配比，落款是上一任监正——而那个人三天前刚死在矿洞里。',
  },
  protagonist: {
    id: 'gu_linyuan',
    name: '顾临渊',
    role: '被贬守铁矿监的工部小吏 / 后来的工造总督',
    capabilities: ['土高炉与水力鼓风的全流程搭建', '把一张图纸拆成工匠能照做的工序卡', '用盐引与铁课做出可上奏的成本核算'],
    aliases: ['顾监正', '算账的那个', '写工序卡的人'],
    personality: ['凡事先记账', '认错认得比谁都快', '把工匠的名字记在图纸上'],
    appearance: '洗得发白的青色吏袍，袖口与前襟有洗不掉的煤灰印，怀里永远插着一支炭笔',
    speech_style: '先说数字，再说风险，最后才说好处',
  },
  starterItem: {
    name: '铁监残册',
    tier: 'spiritual',
    category: 'legacy',
    capabilities: ['记下每一炉的煤铁投入与产出，任何一笔涂改都会显形', '按旧账反推出前任监正用过的配比'],
    constraints: ['只认亲手写下的数字，转述与誊抄一律不入册', '册子被水浸过，缺了中间整整一卷的账'],
    description: '牛皮封的窄长账册，页边被翻得起了毛，缺页处留着撕裂的纸茬。',
  },
  starterArt: {
    name: '水力鼓风法',
    tier: 'yellow',
    cost: ['筑堰引水会淹掉下游两村的田，这笔账要记在当地人头上'],
    counter: ['枯水季与结冰期完全带不动风箱'],
    description: '以水轮带动一排木风箱连续送风，让炉温第一次稳定停在能出白口铁的位置。',
  },
  volumePlan: [
    {
      title: '第一卷 木炭快没了',
      narrative_goal: '用土高炉与水力鼓风把铁监日产从三百斤抬到两千斤，同时顶上被砍空的炭山',
      ending_hook: '炉温第一次上到能出白口铁的那天，炉壁里嵌着一样不该出现在矿石里的东西',
      climax_promise: '在炭行断供之后仍以三日三炉出够铁课，保住铁监不被裁撤',
      climax_stakes: '赢则铁监保住并拿到升炉的准许，输则炉废人散，他按误课之罪在矿上就地正法',
      climax_range: '10-15',
    },
    {
      title: '第二卷 把煤烧成焦',
      narrative_goal: '以炼焦替代木炭，代价是煤窑塌方与第一批硫超标的脆铁',
      ending_hook: '塌方矿井的煤壁上，有人用炭条写着下一炉的配比',
      climax_promise: '在炭行鼓动山民封路的情况下把第一批合格焦炭推上炉',
      climax_stakes: '赢则炼铁从此不再受山林限制，输则煤窑案发、他以草菅人命下狱',
      climax_range: '28-34',
    },
    {
      title: '第三卷 坩埚与配比',
      narrative_goal: '用坩埚钢把铁料炼成能铸炮的钢，同时争夺坩埚土与石墨的配额',
      ending_hook: '第一只合格坩埚内壁结出的渣，与旧账册里那一页的配比完全一致',
      climax_promise: '在行会垄断石墨的情况下以一炉好钢敲响验收的那口钟',
      climax_stakes: '赢则拿到铸炮的资格，输则坩埚配额被行会接管、工匠被逐个挖空',
      climax_range: '48-56',
    },
    {
      title: '第四卷 齿轮与磨坊',
      narrative_goal: '把水轮与齿轮传动推给民间，用磨坊和纺织让新铁找到销路',
      ending_hook: '一台水磨在夜里自己转了起来，轴上刻着一个没人刻过的记号',
      climax_promise: '在粮价被囤积商拉高的秋天用新式水磨把面价压下去',
      climax_stakes: '赢则铁有了民用市场与民心，输则被指为夺人工而遭匠户群起驱逐',
      climax_range: '70-80',
    },
    {
      title: '第五卷 硝石与火药',
      narrative_goal: '提纯硝石并按配比做出可用的火药，用在开矿与军器两条线上',
      ending_hook: '第一次成功的配比被抄在墙上，第二天墙上多出一行被改过的数字',
      climax_promise: '在边镇告急时用火药开山修通粮道，并交出第一批堪用的火器',
      climax_stakes: '赢则火药成为边军刚需、铁监升格为局，输则炸窑连带三户工匠一起没命',
      climax_range: '96-106',
    },
    {
      title: '第六卷 炮为什么会炸',
      narrative_goal: '解决铸炮的砂型与壁厚问题，让火炮不再炸膛',
      ending_hook: '炸膛的炮身上有一道从内壁开始的裂纹，那不是铸造的错',
      climax_promise: '在朝廷验收的校场上连打十发不炸，当场替被问罪的铸匠翻案',
      climax_stakes: '赢则火炮定案、铸炮归于铁监，输则验炮死人、他以欺君论处',
      climax_range: '124-136',
    },
    {
      title: '第七卷 第一台蒸汽机',
      narrative_goal: '造出可用的蒸汽机，并为它建起炼铁、铸造与机加工的整条上游',
      ending_hook: '蒸汽机第一次转动时，带动的是上一卷那位被问罪铸匠亲手做的曲轴',
      climax_promise: '在旧党以祖法不可改封驳的时刻，用一台能抽干矿井的机器说话',
      climax_stakes: '赢则工业国策入奏、新学设科，输则机器被砸、铁监被并回行会',
      climax_range: '156-170',
    },
    {
      title: '第八卷 铁与国的账',
      narrative_goal: '把煤铁联合体升为国策，用铁轨、机器与火器定义一个国家的底气',
      ending_hook: '第一段铁轨铺通那天，旧账册上写下坩埚配比的那个名字终于被查了出来',
      climax_promise: '在朝堂与行会的最后一轮围攻下，以十年铁课账证明这条路的收益',
      climax_stakes: '赢则这个国家开始以铁计量自己的国运，输则所有炉子被封、三百户匠籍永除',
      climax_range: '190-206',
    },
  ],
}

INCEPTION_TEMPLATES.push(TEMPLATE_historical_industry)

// Staging preset — family E · historical_intrigue.
const TEMPLATE_historical_intrigue = {
  id: 'historical_intrigue',
  title: '权谋朝堂 / 争霸篡位',
  tagline: '一份错送的奏疏 · 六枚手印 · 一张逐章更新的交换表',
  depth: 'contract',
  genreMain: '历史',
  genreTags: '权谋朝堂, 争霸篡位, 外交博弈, 过目不忘, 历史考据, 智商在线, 多线叙事',
  targetScale: 'epic',
  batch: 2,
  differentiator: '同类权谋文靠主角一句妙语翻转朝局，这本靠一张逐章更新的交换表——每一方要保谁、要卖谁、代价多少都摆在读者眼前，翻脸必须付账。',
  selling_points: [
    '六方势力的账逐章摊开，翻脸之前先算钱',
    '没有一个政治问题能被一句话解决',
    '主角每升一级官就换掉一批能信的人',
    '篡位不是终点，而是最后要兑的那笔账',
  ],
  reader_promises: [
    '每章更新一次六方势力的利益表：谁欠谁、谁在保谁、谁准备卖谁，读者不必靠猜',
    '每一次朝堂翻盘都动用前文出现过的官面程序（廷议、封驳、留中、驳议），不靠口才',
    '任何一方势力的倒戈都先在正文给出其被触动的具体利益',
    '主角每一次得势都同时失去一个原本可以信任的人',
  ],
  taboo: [
    '用主角光环让大臣无缘无故欣赏并投靠主角',
    '让内廷宦官只当纯粹的反派，没有自己的账与诉求',
    '用一场刺杀解决需要三章铺垫的政治局面',
    '把朝堂程序写成摆设，让主角一句话就越过封驳与批红',
  ],
  strategic_spine: '以改一处漕运账、动一颗边镇粮的小切口，连续撬动六个派系的利益交换表，靠替每一方算清「不站我这边会亏多少」，把自己从一个没有资格上朝的人推成必须被推上御座的人。',
  premise: '[诱因] 一份本该送进内库的漕运亏空奏疏被错送到他手上，而疏尾按着六位大臣的手印 → [主角] 太仓署下掌九品仓曹的小吏贺兰铉 → [当下欲望] 用这份奏疏换一个能活得久一点的位置 → [特有策略] 谁也不弹劾，只把六方各自的亏空与把柄编成一张互相牵制的交换表，每次都让对手自己选保谁、卖谁 → [核心阻力] 同时握着批红权与六方把柄的内廷司礼监掌印和他遍布二十四衙门的干儿子网络 → [失败代价] 交换表一旦被证伪，他会以构陷大臣论罪、三族发配岭南，而六派会心照不宣地把这张表烧掉，当作从来没有过。',
  audience: '喜爱权谋朝堂、派系博弈，喜欢看主角靠信息、程序与利益交换而非武力上位的连载读者',
}

INCEPTION_TEMPLATES.push(TEMPLATE_historical_intrigue)

// Staging preset — family E · esports_arena.
const TEMPLATE_esports_arena = {
  id: 'esports_arena',
  title: '电竞竞技 / 全球赛事',
  tagline: '合同倒计时四十七天 · 一个辅助位选手的复盘表',
  depth: 'contract',
  genreMain: '游戏竞技',
  genreTags: '电子竞技, 职业选手, 战术博弈, 游戏系统, 全球游戏化, 数据化现实, 热血燃向, 智商在线',
  targetScale: 'medium',
  batch: 2,
  differentiator: '同类电竞文写天才选手的碾压，这本写一个辅助位选手怎么用录像与数据把「谁该上场」变成俱乐部无法回避的公开事实。',
  selling_points: [
    '每一局都给出可复盘的资源交换数字',
    '对手战队有稳定战术风格，不是送分工具',
    '俱乐部与经纪公司的算计比比赛本身更脏',
    '主角的强不靠手速，而靠让四个人同时变强',
  ],
  reader_promises: [
    '每场比赛都在正文给出关键三分钟的资源与视野数据，胜负原因读者可以自己复盘',
    '主角的每一次登场机会都由前文交代过的规则或者人情换来',
    '对手阵容与战术风格跨卷一致，不会为了输给主角临时改设定',
    '俱乐部、联盟或经纪公司每次出手都援引前文出现过的条款',
  ],
  taboo: [
    '让对手在关键局突然降智或者失误送掉比赛',
    '用主角开挂手速替代战术与配合描写',
    '把队友写成只为衬托主角而存在的工具人',
    '让主角越过赛区注册与转会规则直接上场',
  ],
  strategic_spine: '以逐局视野与资源的可量化复盘为武器，把一个没有话语权的辅助位选手做成赛区无法否认的公共数据，从而在合同的四十七天里逼出一个全球赛席位。',
  premise: '[诱因] 在赛区预选赛的决胜局里被队友当成替罪羊踢出首发，合同只剩四十七天 → [主角] 专打辅助视野位、被解说称作数据上看不见的选手陈砚冰 → [当下欲望] 在合同到期之前拿到一个能进全球赛的正式席位 → [特有策略] 把每一局拆成可量化的视野与资源交换图，用让队友打得更舒服的公开数据反过来逼俱乐部承认他不可替代 → [核心阻力] 靠买卖选手合同与转会抽成赚钱、因此宁愿让他烂在替补席上的经纪公司，以及默许这种操作的赛区注册规则 → [失败代价] 合同到期仍未拿到席位即被注销赛区注册资格，终身不能打官方赛事，连自己的复盘录像都会被一并下架。',
  audience: '喜爱电竞竞技、战队经营与战术复盘，喜欢看选手靠数据和话语权翻身的连载读者',
}

INCEPTION_TEMPLATES.push(TEMPLATE_esports_arena)

// Staging preset — family F · true_daughter.
// Format contract for every staged file:
//   `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
const TEMPLATE_true_daughter = {
  id: 'true_daughter',
  title: '真假千金 / 绝不原谅虐渣',
  tagline: '抱错二十年 · 回门不认亲 · 只认账',
  depth: 'full',
  genreMain: '女性复仇',
  genreTags: '真假千金, 虐渣打脸, 绝不原谅, 觉醒自立, 掌控家业, 智商在线',
  targetScale: 'standard',
  batch: 1,
  differentiator: '别人的真假千金争的是「谁才是亲生的」，这本争的是「二十年的抚养费和精神损害该由谁付」——主角回门第一天就在取证，走的是民事账，不是眼泪账。',
  selling_points: ['回归豪门第一天就开始录音取证', '每一笔被克扣的钱都留着白纸黑字', '养女的每次陷害都留下可当庭出示的反证', '不靠认亲靠判决书翻盘'],
  reader_promises: [
    '每一次当众打脸都发生在主角拿到书面证据之后，不靠巧合和运气',
    '养女设下的每个圈套都在前文交代过手法，读者能提前看见破绽',
    '每卷至少完成一次可查证的资产或身份回收',
    '感情线不换取原谅，任何一次心软都必须付出明确的剧情代价',
  ],
  taboo: [
    '让主角为了推进感情原谅参与调换婴儿的养母',
    '用「其实早就知道你是亲生的」消解二十年的隐瞒',
    '让主角靠亲生父亲的一句宠爱解决法律纠纷',
    '把姐妹冲突写成争夺同一个男人',
  ],
  strategic_spine: '以被抱错的真千金身份回到姜家，不打认亲牌，只用二十年的汇款存根、录音和鉴定报告把每一笔侵占做成可立案的证据，逐卷收回身份、资产和姓氏。',
  premise: '[诱因] 一份错换婴儿的鉴定报告把在便利店上夜班的姜晚推回姜家 → [主角] 在姜家门外长了二十年、替人背了二十年债的亲生女儿姜晚 → [当下欲望] 拿回被顶替的户籍、学费和母亲留下的那间铺子 → [特有策略] 从回门第一天起给每次谈话录音、每笔抚养支出留字据，把自己做成姜家的债权人 → [核心阻力] 握着姜家财务章和全部旧账的养母周慧兰与她常年合作的律师团队 → [失败代价] 败诉后她不只拿不回户籍，还要替姜家背下三百万的连带担保。',
  audience: '喜欢真假千金、绝不原谅、靠证据和账本打脸的女频复仇读者',
  grandHook: {
    title: '那本被烧掉一半的出生登记簿',
    description: '姜家老宅的保险柜里留着半本出生登记簿，被烧掉的那页正是姜晚出生当天的记录，而补上那一页的人至今还在姜家领工资。',
  },
  protagonist: {
    id: 'jiang_wan',
    name: '姜晚',
    role: '被抱错的真千金 / 便利店夜班店员',
    capabilities: ['过目不忘的账目记忆', '三年夜班练出的看人本事', '自己考下来的会计初级证'],
    aliases: ['晚晚', '姜家那个假的'],
    personality: ['不哭穷也不诉苦', '记仇但不急性子', '只信白纸黑字'],
    appearance: '常年洗到发白的牛仔外套，右手食指因为点钞磨出一层薄茧',
    speech_style: '先摆事实再给结论，从不说「你信我」',
  },
  starterItem: {
    name: '母亲的旧铁皮饼干盒',
    tier: 'mortal',
    category: 'legacy',
    capabilities: ['装着二十年的汇款存根与母亲手写的账页', '盒底压着一枚姜家老宅的备用钥匙'],
    constraints: ['一旦被姜家人发现就会被强行拿走，只能随身携带'],
    description: '锈迹斑斑的铁皮饼干盒，打开时有一股旧纸币和樟脑混在一起的味道。',
  },
  starterArt: {
    name: '账目复盘术',
    tier: 'yellow',
    cost: ['每复盘一笔大额流水就要熬一个通宵，连续透支后判断会出错'],
    counter: ['遇到完全不走账的现金交易就抓不到痕迹'],
    description: '把二十年的流水在脑子里重排成一棵树，任何一笔对不上的小数点都会跳出来。',
  },
  volumePlan: [
    {
      title: '第一卷 回门不入席',
      narrative_goal: '在姜家的认亲宴上被当众验明身份后离席，同时拿到第一份关键存根',
      ending_hook: '养母周慧兰连夜叫会计改掉了三年前的账',
      climax_promise: '在认亲宴上当着所有亲戚念出母亲当年的汇款单号',
      climax_stakes: '赢则保住母亲留下的铺子，输则被姜家以诈骗认亲反告并拘留',
      climax_range: '10-14',
    },
    {
      title: '第二卷 户籍与学费',
      narrative_goal: '靠字据和学校档案把被顶替的学籍要回来',
      ending_hook: '教育局档案里那份改名申请书的签名不是母亲的字',
      climax_promise: '在学籍听证会上拿出养女顶替入学的原始申请单',
      climax_stakes: '赢则拿回学籍并让养女失去保研资格，输则二十年的学费被定性为自愿赠与',
      climax_range: '28-34',
    },
    {
      title: '第三卷 铺子地契',
      narrative_goal: '用老宅的备用钥匙找出母亲当年的房契与借据',
      ending_hook: '借据上的担保人正是姜家现在的当家人',
      climax_promise: '在债权人会上当场出示借据并要求姜家还钱',
      climax_stakes: '赢则铺子过户到自己名下，输则被姜家以侵占家产为由送进派出所',
      climax_range: '52-60',
    },
    {
      title: '第四卷 财务章的账',
      narrative_goal: '混进姜家公司做账，摸清养母挪用的完整链条',
      ending_hook: '她从凭证里翻出一张写着亲生父亲名字的空壳公司发票',
      climax_promise: '在年度审计会上把三套账并排投在幕布上',
      climax_stakes: '赢则追回被侵占资产并拿到姜家话语权，输则被以商业窃密送进看守所',
      climax_range: '78-88',
    },
    {
      title: '第五卷 出生登记簿',
      narrative_goal: '查清当年错换的经手人，把这桩家事做成公诉案',
      ending_hook: '登记簿上补写那一页的人，正是养母的姐姐',
      climax_promise: '在庭审上与养母对质并念完母亲留给她的最后一页账',
      climax_stakes: '赢则错换真相公开、姜晚改回本姓，输则二十年证据被判定为非法取证而全部作废',
      climax_range: '104-116',
    },
  ],
}

INCEPTION_TEMPLATES.push(TEMPLATE_true_daughter)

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
}

INCEPTION_TEMPLATES.push(TEMPLATE_ancient_divorce)

// Staging preset — family F · book_villainess.
// Format contract for every staged file:
//   `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
const TEMPLATE_book_villainess = {
  id: 'book_villainess',
  title: '穿书女配 / 苟命搞钱',
  tagline: '原著第五章的死者 · 三百章剧情当财经日历',
  depth: 'full',
  genreMain: '女性复仇',
  genreTags: '虐渣打脸, 觉醒自立, 掌控家业, 重生记忆, 智商在线',
  targetScale: 'standard',
  batch: 2,
  differentiator: '同类穿书都在躲剧情，这本把剧情当财经日历：她知道哪条巷子三年后拆迁、哪只股票会在男主上市前最后一次暴跌，代价是每赚一笔就被剧情补正抹掉一段记忆。',
  selling_points: ['原著剧情直接当投资时间表用', '每笔钱都算得清本金、时点与退出方式', '躲补正靠装傻而不是硬刚', '书里每个配角都有自己的一本账'],
  reader_promises: [
    '每一笔投资都在前文写清本金、时点与退出方式',
    '剧情补正的触发条件与代价逐章明示，绝不临时改规则',
    '被抹掉的记忆必然在她自己留的账本里存有副本',
    '每卷至少完成一次可核对的资产跃迁',
  ],
  taboo: [
    '让主角为了爱情放弃已经到手的资产',
    '用「其实原著作者是她自己」一句话解决所有危机',
    '让补正规则在关键时刻临时改变以求过关',
    '把书中男主写成无条件送钱的金主',
  ],
  strategic_spine: '以注定活不过第五章的炮灰女配身份，把原著剧情当作投资日历逐笔套利，一边攒钱一边用账本对抗会抹除记忆的剧情补正，最后用自己的资产买下改写结局的资格。',
  premise: '[诱因] 一觉醒来成了原著里第五章就被推下楼梯的恶毒女配 → [主角] 熟读全书三百章、连配角台词都背得下来的温知夏 → [当下欲望] 活过第五章，并在剧情结束前攒够一辈子不用看人脸色的钱 → [特有策略] 把剧情节点当财经日历，提前吃下将来会拆迁的老巷与暴涨的旧厂股票，再用装傻避开补正 → [核心阻力] 会强行把偏离的命运拉回原轨的剧情补正，以及握着全书资源分配的书中男主陆时行 → [失败代价] 一旦被补正标记为已偏离，她会被直接写死，连存在痕迹都由剧情顺手抹掉。',
  audience: '喜欢穿书女配、苟命搞钱、用信息差与商战反打主线逻辑的女频读者',
  grandHook: {
    title: '书页边缘那行不是作者写的批注',
    description: '她第一次看到剧情补正显形时，书页边缘浮出一行红笔批注，字迹和她自己一模一样，落款日期却是全书完结之后。',
  },
  protagonist: {
    id: 'wen_zhixia',
    name: '温知夏',
    role: '穿书炮灰女配 / 原著第五章的死者',
    capabilities: ['通背全书三百章剧情与人物台词', '一眼看得出谁在演、谁在怕', '一本从零学起却格外准的资金表'],
    aliases: ['温家那个不省心的', '温小姐'],
    personality: ['怕死但更怕穷', '算账比动情快', '装傻装得毫无破绽'],
    appearance: '齐肩短发别一枚旧发卡，随身一只磨白了角的帆布包，包里永远塞着一本手写账',
    speech_style: '嘴上全是糊涂话，心里全是算计，只在账本里写真话',
  },
  starterItem: {
    name: '写满三百章剧情的软皮笔记本',
    tier: 'spiritual',
    category: 'legacy',
    capabilities: ['记录全书关键剧情节点与日期', '新发生的偏离会以红字自动浮现'],
    constraints: ['每被补正抹去一段记忆，本子上对应那几页就会变空白'],
    description: '封面磨得看不出颜色，翻开时前半本字迹工整，越往后写越急。',
  },
  starterArt: {
    name: '剧情套利眼',
    tier: 'yellow',
    cost: ['每利用一次剧情信息获利，就要被抹去一段与此事相关的记忆'],
    counter: ['剧情被中途改写过的部分不再可靠，照本下注会亏'],
    description: '把即将发生的事折算成价格与时点，看一眼就知道该在哪个月买进哪条巷子。',
  },
  volumePlan: [
    {
      title: '第一卷 活过第五章',
      narrative_goal: '用装病与借势躲开原著里那场楼梯事故，拿到第一笔本金',
      ending_hook: '楼梯没塌，可原著里死在第五章的换成了另一个配角',
      climax_promise: '在温家家宴上让本该推她的人当众摔下台阶',
      climax_stakes: '赢则活过第五章并拿到祖母留下的遗产份额，输则被补正直接抹去存在痕迹',
      climax_range: '8-12',
    },
    {
      title: '第二卷 老巷子的价格',
      narrative_goal: '吃下即将拆迁的旧巷两间铺面，把本金翻三倍',
      ending_hook: '替她牵线的中人背后，站着书中男主陆时行的秘书',
      climax_promise: '在拆迁公告贴出前的最后一天签下两份转让契约',
      climax_stakes: '赢则拿到第一桶金和一处据点，输则本金尽失并被陆时行盯上',
      climax_range: '26-32',
    },
    {
      title: '第三卷 补正的账单',
      narrative_goal: '摸清剧情补正的触发条件，用账本给被抹去的记忆留副本',
      ending_hook: '账本上多出一行她自己没写过的红字：第三次偏离已记账',
      climax_promise: '在股东大会上用一份谁也拿不到的旧年报拆穿陆家一次假重组',
      climax_stakes: '赢则握住陆家一条资金链的把柄，输则被抹去全部剧情记忆沦为真傻子',
      climax_range: '48-56',
    },
    {
      title: '第四卷 女配的产业',
      narrative_goal: '把手里的铺面、股票与医馆整合成一条能自己转起来的现金线',
      ending_hook: '她的产业名单和原著里女主结局要接手的那份清单重合了',
      climax_promise: '在商会竞标上正面压过原著女主背后的靠山',
      climax_stakes: '赢则产业独立、不受任何男主施舍，输则全部资产被陆家以债务名义收走',
      climax_range: '74-84',
    },
    {
      title: '第五卷 改结局的价钱',
      narrative_goal: '用攒下的资产买下改写结局的资格，与补正正面谈判',
      ending_hook: '补正最后给出的条件，是让她自己写下那一章',
      climax_promise: '在全书终章的现场用自己的账本与补正交换结局归属',
      climax_stakes: '赢则重写结局并保住全部记忆，输则被写回第五章的楼梯下，干干净净地消失',
      climax_range: '100-112',
    },
  ],
}

INCEPTION_TEMPLATES.push(TEMPLATE_book_villainess)

// Staging preset — family F · era_rich.
// Format contract for every staged file:
//   `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
const TEMPLATE_era_rich = {
  id: 'era_rich',
  title: '年代致富 / 七零知青',
  tagline: '一九七四年 · 一坛酱菜 · 一本赊账簿',
  depth: 'full',
  genreMain: '年代重生',
  genreTags: '重生七零, 知青下乡, 年代致富, 重生记忆, 考学翻身, 市井生活',
  targetScale: 'standard',
  batch: 1,
  differentiator: '多数年代文靠先知买房，这本靠一坛酱菜和一本赊账簿：主角赚的不是钱而是工分与配给，阻力也不是坏人，是票证和统购统销的铁规矩。',
  selling_points: ['配方与成本精确到每一两盐', '返城名额之争全程按政策条文推进', '每个配角都有自己的生计算盘', '妹妹这条线从头到尾没有掉队'],
  reader_promises: [
    '每次做成一笔买卖都写明原料、成本与销路',
    '所有政策限制都在动手之前交代清楚，事后不追加',
    '主角每一笔赊账都在后续章节里结清或交代去向',
    '每卷完成一次可对照的资产或身份进阶',
  ],
  taboo: [
    '让主角靠突然冒出来的海外亲戚一夜致富',
    '把投机倒把写成毫无风险的自由买卖',
    '让妹妹为了成全姐姐被随意送人后再不提及',
    '用现代金融手段直接碾压七十年代的配给制度',
  ],
  strategic_spine: '以重生回一九七四年的下乡知青身份，用前世的手艺在工分体系内做合规的副业积累，逐卷换回推荐名额、妹妹的户口与一间属于自己的铺子。',
  premise: '[诱因] 一睁眼回到一九七四年秋天，正是她被人顶掉回城名额的那一天 → [主角] 前世在东北插队九年、回城后靠一间酱菜铺活到老的顾小满 → [当下欲望] 攒够本钱把妹妹留在身边，并拿回属于自己的返城推荐 → [特有策略] 用前世的酱菜配方在工分之外做代加工，把鸡蛋、粮票与人情一寸寸换成看得见的资产 → [核心阻力] 把持供销社收购价与返城推荐名额的大队书记一家 → [失败代价] 一旦被定性为投机倒把，她会被没收全部家当、取消推荐资格，妹妹照旧被送养。',
  audience: '喜欢年代致富、七零知青、靠手艺与算计发家且细节讲究的女频读者',
  grandHook: {
    title: '大队仓库那本对不上的收粮账',
    description: '前世她直到回城那天才知道这本账被人做了手脚，重来一次，它就摆在她头一天报到时擦过的窗台上。',
  },
  protagonist: {
    id: 'gu_xiaoman',
    name: '顾小满',
    role: '重生回一九七四年的下乡知青 / 酱菜手艺传人',
    capabilities: ['祖传二十三种酱菜与卤味配方', '一笔不差的心算与赊账记忆', '能把政策条文背到条款'],
    aliases: ['小满', '顾知青'],
    personality: ['手快嘴甜心硬', '不占人便宜也不吃暗亏', '该低头时低头得很干脆'],
    appearance: '两条粗辫子，蓝布褂子的袖口缝过两回，随身一个洗得发白的粗布围裙',
    speech_style: '和长辈说话先递东西，讲价钱时一句废话都没有',
  },
  starterItem: {
    name: '姥姥传下的赊账簿与酱引子',
    tier: 'mortal',
    category: 'legacy',
    capabilities: ['簿上记着二十三种酱菜的配比与销路', '酱引子能反复续接，做出来始终是同一个口味'],
    constraints: ['引子怕冻怕晒，冬天必须贴身存放', '簿子一沾水字迹就会化开'],
    description: '油纸包着的一小块酱引子和一本毛边纸簿子，翻开有一股发酵过的豆香。',
  },
  starterArt: {
    name: '一坛酱菜的手艺',
    tier: 'yellow',
    cost: ['每腌一批酱菜都要占去她夜里三四个钟头，长期熬夜会让她在队里出工时的状态留下把柄'],
    counter: ['没有盐和酱曲就做不出来，物资紧张时只能停产'],
    description: '同样的萝卜，经她的手腌出来就是比别人家的脆三分香一分，尝过的人都记得住。',
  },
  volumePlan: [
    {
      title: '第一卷 报到那天',
      narrative_goal: '在插队第一天就看清大队的账目漏洞，靠一坛酱菜换来第一份人情与住处',
      ending_hook: '她在收粮账上发现多出的一千斤，正好对上书记家新盖的房',
      climax_promise: '在秋收分配会上用一坛酱菜换回自己那份被克扣的口粮',
      climax_stakes: '赢则拿到足额口粮与一间独住的仓房，输则被分到最偏的知青点并扣三个月工分',
      climax_range: '10-14',
    },
    {
      title: '第二卷 工分外的坛子',
      narrative_goal: '在不碰红线的范围内做代加工，攒下第一笔本钱',
      ending_hook: '供销社的收购员私下找她要配方，条件是让出三成利',
      climax_promise: '在集市上以代加工的方式一次卖出三百斤酱菜',
      climax_stakes: '赢则攒够给妹妹落户的本钱，输则以投机倒把论处、全部坛子没收',
      climax_range: '28-34',
    },
    {
      title: '第三卷 推荐名额',
      narrative_goal: '拿到属于自己的返城推荐名额，同时把妹妹的户口落在身边',
      ending_hook: '推荐名单贴出来时，她的名字被换成了书记的侄女',
      climax_promise: '在公社的推荐评议会上把大队的推荐标准与工分表逐条对上',
      climax_stakes: '赢则名字回到名单并争得妹妹的抚养权，输则被扣上闹事的帽子遣送更远的生产队',
      climax_range: '54-62',
    },
    {
      title: '第四卷 一间自己的铺子',
      narrative_goal: '借政策松动的缝隙盘下县城第一间门面，把酱菜做成牌子',
      ending_hook: '开张第三天，有人拿着一张比她更早的登记表来收铺子',
      climax_promise: '在县工商的登记窗口前抢下那块牌子的字号',
      climax_stakes: '赢则铺子归她并带起十来个姑娘做工，输则本钱被套走、牌子拱手让人',
      climax_range: '80-90',
    },
    {
      title: '第五卷 那本收粮账',
      narrative_goal: '把大队多年做假的收粮账查清，为被牵连的知青讨回欠下的口粮与工分',
      ending_hook: '账本最后一页的批注人，正是前世回城那年替她签过字的人',
      climax_promise: '在全县大会上摊开那本被改过七年的账',
      climax_stakes: '赢则洗清多年欠账、顾家铺子成了全县第一个联营门市，输则妹妹的户口被迁回原籍',
      climax_range: '106-118',
    },
  ],
}

INCEPTION_TEMPLATES.push(TEMPLATE_era_rich)

// Staging preset — family F · contract_marriage.
// Format contract for every staged file:
//   `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
const TEMPLATE_contract_marriage = {
  id: 'contract_marriage',
  title: '先婚后爱 / 契约豪门',
  tagline: '三年婚约 · 三十七条附件 · 一条条改软',
  depth: 'full',
  genreMain: '言情',
  genreTags: '先婚后爱, 豪门契约, 双强互宠, 契约绑定, 身份反转, 高甜无虐',
  targetScale: 'standard',
  batch: 1,
  differentiator: '不是霸总宠妻，而是一份被两个人逐条执行的婚约：女主是工程造价师，谈婚姻像谈工程量清单，男主把感情当风险敞口——这里的甜来自条款一条条被改软，不来自误会。',
  selling_points: ['婚约条款逐条谈、逐条改', '女主靠职业能力在豪门里立住脚', '男主先动心但先守约', '全书没有一场靠误会的拉扯'],
  reader_promises: [
    '每一次感情推进都对应一条明写出来的条款变化',
    '双方越界的心动都在当章被自己承认，不留悬念过夜',
    '配角的算计都在前文亮过动机与手法',
    '每卷至少解决一个可核对的现实难题（债务、工程、继承）',
  ],
  taboo: [
    '用误会分手拖三十章',
    '让女主放弃职业身份、只当被保护的金丝雀',
    '用第三者插足制造无脑雌竞',
    '让男主一句「我养你」抹平女主的所有债务与努力',
  ],
  strategic_spine: '以三年期婚约换取母亲的治疗费，用工程造价师的专业把裴家的乱账与旧宅改建做成自己的立身之本，让这桩交易最后变成两个人自愿续签的关系。',
  premise: '[诱因] 父亲的公司一夜爆雷、母亲的靶向药还差两个疗程，一份三年期的婚约递到她面前 → [主角] 靠算量清单吃饭、从不做亏本买卖的工程造价师季明棠 → [当下欲望] 三年内还清债务并拿回被抵押的老宅，让母亲把病治完 → [特有策略] 把这段婚姻当成一个可拆解的项目来管，逐条谈妥权责、里程碑与退出条款，再用专业能力替裴家理清乱账 → [核心阻力] 裴家老爷子设下的继承对赌条款，以及把感情视作风险敞口、宁可按约行事的裴衍 → [失败代价] 违约即失去全部代偿款，老宅被拍卖，母亲的疗程中断。',
  audience: '喜欢先婚后爱、契约豪门、双强互宠且讨厌误会拖沓的女频言情读者',
  grandHook: {
    title: '婚约附件里那张旧宅改建图纸',
    description: '合同的附件里夹着一张二十年前的改建图纸，签名处是她父亲的名字，日期却正好是裴衍父亲出事的那一年。',
  },
  protagonist: {
    id: 'ji_mingtang',
    name: '季明棠',
    role: '工程造价师 / 三年婚约的代偿方',
    capabilities: ['看一眼图纸就能报出工程量与造价区间', '谈判时永远先列清单再开口', '能把一堆乱账按科目归位'],
    aliases: ['季工', '裴太太'],
    personality: ['先算账再动情', '不占人便宜也绝不白干活', '嘴很硬心很软，软在账上都写着'],
    appearance: '常年一身熨得笔挺的深灰套装，随身一只装满图纸的黑色文件夹',
    speech_style: '短句，爱用数字和条款说话，动情时会突然沉默',
  },
  starterItem: {
    name: '磨旧的施工计算器与父亲的老卷尺',
    tier: 'mortal',
    category: 'tool',
    capabilities: ['算量报价值误差不超过百分之三', '卷尺上刻着父亲当年手写的工程编号'],
    constraints: ['计算器一旦进水就再也配不到同型号', '卷尺只能拉到五米，量不了大跨度'],
    description: '计算器按键的数字已经磨白，卷尺的漆掉得只剩半边，刻度却清清楚楚。',
  },
  starterArt: {
    name: '算量清单眼',
    tier: 'yellow',
    cost: ['每算一笔大工程就要连着熬几个通宵，透支后会在关键谈判上说错数字'],
    counter: ['遇上刻意做假账的对手，清单本身救不了她'],
    description: '把一栋楼拆成一张张清单的能力，谁在她面前报虚价，她当场就能把差数报出来。',
  },
  volumePlan: [
    {
      title: '第一卷 三年为期',
      narrative_goal: '签下婚约并搬进裴家，同时立住在裴家的第一条规矩',
      ending_hook: '她在裴家旧账里发现一笔被抹掉的工程款，收款方是自家公司',
      climax_promise: '在裴家家宴上把一份虚报了三成的报价单当场拆穿',
      climax_stakes: '赢则拿到婚约首期代偿与独立账目权，输则婚约作废、母亲的治疗费断供',
      climax_range: '12-16',
    },
    {
      title: '第二卷 同住条款',
      narrative_goal: '与裴衍磨合出一套能各自安好的同居规则，同时接下手里的第一个独立工程',
      ending_hook: '裴衍深夜替她改完图纸，却把署名抹掉了',
      climax_promise: '在工地上以专业意见否掉裴家一位叔伯的偷工方案',
      climax_stakes: '赢则拿到工程主导权与裴衍第一次公开站台，输则被赶出裴家并赔上保证金',
      climax_range: '30-36',
    },
    {
      title: '第三卷 老宅改建',
      narrative_goal: '接下裴家旧宅改建，把父亲当年留下的图纸问题查清',
      ending_hook: '旧宅地基里挖出一批与父亲公司同批号的材料单',
      climax_promise: '在改建评审会上当众指出旧宅结构被人为改过',
      climax_stakes: '赢则保住老宅并逼裴家长辈交出旧档，输则背上工程事故的责任',
      climax_range: '54-62',
    },
    {
      title: '第四卷 对赌条款',
      narrative_goal: '破解老爷子设下的继承对赌，让裴衍不必靠联姻也能接位',
      ending_hook: '对赌条款的最终解释权，在一位从未露面的老股东手里',
      climax_promise: '在股东大会上用一份完整造价复盘替裴衍赢下关键一票',
      climax_stakes: '赢则裴衍接位、婚约改为自愿续签，输则裴衍出局、两人被拆分',
      climax_range: '80-90',
    },
    {
      title: '第五卷 续签',
      narrative_goal: '查清父亲公司爆雷的真相，了结债务问题，并决定这段关系要不要继续',
      ending_hook: '爆雷当天的转账记录里，有裴衍父亲的名字',
      climax_promise: '在债委会与裴家之间同时摊牌，把父亲的名誉要回来',
      climax_stakes: '赢则债务清空、两人以自愿名义续下这段婚姻，输则老宅拍卖、婚约到期各自散场',
      climax_range: '106-118',
    },
  ],
}

INCEPTION_TEMPLATES.push(TEMPLATE_contract_marriage)

// Staging preset — family G · comedy_delusion.
// Format contract for every staged file:
//   `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
const TEMPLATE_comedy_delusion = {
  id: 'comedy_delusion',
  title: '反向迪化 / 我真不是高人',
  tagline: '撑了一把伞 · 被喊了三年先生 · 越解释越像',
  depth: 'full',
  genreMain: '喜剧·轻小说',
  genreTags: '反向迪化, 迪化误解, 沙雕日常, 脑洞吐槽, 误会流, 轻松幽默',
  targetScale: 'standard',
  batch: 1,
  differentiator: '别人靠变强立足，他靠解释失败立足：主角每一句实话都被读成机锋，全书唯一不增长的是他的实力，唯一持续增长的是别人的脑补。',
  selling_points: ['每章一个被误读的名场面', '女主是唯一不信他、也唯一知道真相的人', '三大势力靠互相脑补维持平衡', '笑点全由台词触发，不靠旁白硬挠'],
  reader_promises: [
    '每次迪化都写明是谁、依据哪句话脑补出了什么结论',
    '主角的实力从头到尾没有增长，能不动手就不动手',
    '每个笑点都由具体台词触发，不靠旁白抖机灵',
    '每卷至少有一次脑补直接改变了势力格局',
  ],
  taboo: [
    '让主角在关键一战里突然真的会武功',
    '用旁白直接告诉读者这很好笑',
    '让女主也加入无脑吹捧的行列',
    '用误会解决一切却不交代误会的具体成因',
  ],
  strategic_spine: '以一间撑不过月底的旧书店为据点，靠越解释越坐实的反向迪化被动成为江湖共主，全程不出手，只用一本正经的实话和店里的旧书把三大势力摆平。',
  premise: '[诱因] 随手替一个淋雨的客人撑了把伞，那人当场跪下喊他先生 → [主角] 只想把自家旧书店安稳开到月底的普通店主沈砚 → [当下欲望] 卖完最后一批旧书，别被卷进任何江湖事 → [特有策略] 用最实在的大白话解释自己真的不会武功，结果每句实话都被解读成深不可测的隐喻 → [核心阻力] 越解释越坐实身份的江湖共识，以及借他名头互相牵制的三大势力 → [失败代价] 一旦被拆穿是普通人，三家这些年的账都会算到他头上，书店和师侄都保不住。',
  audience: '喜欢反向迪化、沙雕日常、靠反差与吐槽解构江湖的轻小说读者',
  grandHook: {
    title: '书店后墙那扇从没打开过的门',
    description: '全江湖都认定那扇门后藏着前朝武库，只有他自己知道，门后堆的是前任店主留下的三百斤旧日历。',
  },
  protagonist: {
    id: 'shen_yan',
    name: '沈砚',
    role: '旧书店店主 / 全江湖认证的「先生」',
    capabilities: ['一张能把实话说到没人信的脸', '凡古籍残卷都能报出年份与版本', '极度擅长打圆场'],
    aliases: ['先生', '砚公', '那位'],
    personality: ['怕麻烦怕到出名', '嘴笨但心软', '实在躲不过就顺着演'],
    appearance: '一身洗旧的灰布长衫，袖子总挽到小臂，手里常年拿着一把掸子',
    speech_style: '说话又慢又白，爱拿天气和书价打比方，越解释别人越信',
  },
  starterItem: {
    name: '前任店主留下的铜锁账本',
    tier: 'mystery',
    category: 'legacy',
    capabilities: ['记着全城半数人物的欠书钱与人情往来', '每一笔旁边都有一句看不懂的批注'],
    constraints: ['账本只认本人，旁人翻开只能看见白页'],
    description: '牛皮封面的旧账本，铜锁早就锈死，翻开来全是密密麻麻的人名与书价。',
  },
  starterArt: {
    name: '越解释越像高人',
    tier: 'mystery',
    cost: ['每解释一次就坐实一层身份，往后越难抽身'],
    counter: ['一旦遇上完全不听他说话、直接动手的人就彻底没用'],
    description: '一种关不掉的本事：他越说自己不会武功，围着他的人越确信他在藏拙。',
  },
  volumePlan: [
    {
      title: '第一卷 一把伞的代价',
      narrative_goal: '把伞借出去之后努力澄清自己不是高人，结果全城都认定他是隐世大宗师',
      ending_hook: '三大势力同时派人来书店排队买书，其实都是来看他',
      climax_promise: '在书店门口用「我今天只卖书」一句话逼退上门找事的江湖人',
      climax_stakes: '赢则书店续上半年房租且没人敢来砸店，输则书店当街被拆、师侄被抓去当人质',
      climax_range: '8-12',
    },
    {
      title: '第二卷 旧日历与武库',
      narrative_goal: '想办法证明后墙门后不是武库，结果越证明越像在守密',
      ending_hook: '门被撬开一条缝，掉出来的一页旧日历被人当成藏宝图拓走',
      climax_promise: '在众人围观下打开那扇门，用三百斤旧日历把一场灭门局变成笑话',
      climax_stakes: '赢则三大势力当面收手、书店成中立之地，输则被认定私藏武库、三方合围',
      climax_range: '24-30',
    },
    {
      title: '第三卷 师侄与江湖',
      narrative_goal: '把被卷进来的师侄捞出来，顺手替一场门派之争做个和事佬',
      ending_hook: '师侄回来后开始学他说话，全城又多出一个「小先生」',
      climax_promise: '在两大门派的对峙场上用一句「你们先算算这笔账」让双方各自退兵',
      climax_stakes: '赢则捞回师侄并让两派欠他一份人情，输则师侄被推上台顶罪、书店被牵连查封',
      climax_range: '46-54',
    },
    {
      title: '第四卷 三家的账本',
      narrative_goal: '被推成三家共主之后，被迫真的去管一摊江湖事',
      ending_hook: '他的铜锁账本上多出一行不是他写的批注：第四位先生',
      climax_promise: '在同盟大会上用满桌旧账把三家私下的交易念个底朝天',
      climax_stakes: '赢则三家罢兵、他从此可以合法地只卖书，输则被三家联手推成替罪之人',
      climax_range: '70-80',
    },
    {
      title: '第五卷 我真不是高人',
      narrative_goal: '当着整个江湖拆穿自己是个普通人，同时保住书店和所有人',
      ending_hook: '散场之后，那扇后墙的门自己开了一条缝',
      climax_promise: '在千人围观的场子上把自己这些年说过的实话一条条念完',
      climax_stakes: '赢则所有人接受他真不是高人、书店改成书塾，输则被当成骗子清算、师侄与书店一起陪葬',
      climax_range: '96-108',
    },
  ],
}

INCEPTION_TEMPLATES.push(TEMPLATE_comedy_delusion)

// Staging preset — family G · fanfiction_crossover.
// Format contract for every staged file:
//   `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
//
// 原著态度（同人家族注记）：本预设要求主角在尊重原作人物既定动机与结局重量的
// 前提下改写，靠设定细节借力，而不是覆盖原作。下文出现的动漫 / 影视作品名只作为
// 「改写模式」的举例，本预设不主张任何授权、官方关系或商用许可。
const TEMPLATE_fanfiction_crossover = {
  id: 'fanfiction_crossover',
  title: '同人综漫 / 影视改写',
  tagline: '原作结局之后 · 救一个必死的人 · 世界会补刀',
  depth: 'full',
  genreMain: '同人',
  genreTags: '综漫, 影视改写, 原著改写, 世界线偏移, 群像互动, 智商在线, 群像伙伴',
  targetScale: 'standard',
  batch: 1,
  differentiator: '同类同人比的是「我比原主角强」，这套比的是「能不能在不惊动剧情惯性的前提下救下一个必死的人」——救下一个，世界就补一刀。',
  selling_points: [
    '开局即原作结局三年后的空窗期，绕开了照抄主线的老路',
    '每一次救人都会触发一次性质不同的「补刀」',
    '原作角色按自己的动机行动，主角只能借力不能指挥',
    '每一处改写都建立在公开可查的原作细节上',
  ],
  reader_promises: [
    '每一处改写都能在前文找到对应的原作细节依据',
    '被救角色的存活状态靠具体行为变化写出来，不由旁白宣布',
    '每次「补刀」都先给可观察的征兆，再兑现代价',
  ],
  taboo: [
    '把原作角色写成只为衬托主角的工具人',
    '为爽感直接推翻原作人物既定的性格内核与死亡重量',
    '把具体动漫影视作品的名字当成可以随意取用的免费素材',
  ],
  strategic_spine: '以记得全部剧情的考据党身份进入原作结局之后的空窗期，用小事件逐点替换死亡节点，同时承担世界线补刀的反噬，把「救人」做成一场与剧情惯性的长期博弈。',
  premise: '[诱因] 穿越落在一部作品正式结局之后三年的空窗期 → [主角] 记得全部剧情细节的考据党读者苏墨 → [当下欲望] 让原作里注定死掉的那几个人活过大结局之后的第一个冬天 → [特有策略] 用考据出的设定漏洞提前布下小事件，在死亡节点前替换掉关键条件 → [核心阻力] 剧情惯性的修正力：世界会强行把该发生的死法补回来 → [失败代价] 每改掉一次死亡就要有人顶替那份死，最后一次顶替的会是他自己。',
  audience: '熟悉动漫与影视改编、享受「我比原作更懂设定」式考据乐趣的同人读者（具体作品仅作为改写模式的举例，本预设不主张任何授权或官方关系）',
  grandHook: {
    title: '世界线为什么允许被改写一次',
    description: '空窗期不是留白，而是世界线自己腾出来的修正余量；余量用完之后，补刀开始针对改写者本人。',
  },
  protagonist: {
    id: 'su_mo',
    name: '苏墨',
    role: '考据党读者 / 剧情修正对象',
    capabilities: ['原作设定与细节过目不忘', '节点推演表', '把自己伪装成路人甲的话术'],
    aliases: ['考据党', '补刀先生'],
    personality: ['爱较真', '不轻易说破', '救人心切但账算得很清'],
    appearance: '常年一件深灰连帽衫，背包里塞着写满时间节点的活页本',
    speech_style: '先引一句原作原话，再补自己的判断',
  },
  starterItem: {
    name: '世界线偏移笔记',
    tier: 'mystery',
    category: 'legacy',
    capabilities: ['标出最近一处将被补刀的死亡节点', '记下已被改写的条件'],
    constraints: ['同一节点只能标注一次，改动失败后该页字迹自行消失'],
    description: '封皮磨白的活页本，被改写过的那几页会多出一行不是他笔迹的小字。',
  },
  starterArt: {
    name: '节点替换术',
    tier: 'yellow',
    cost: ['每替换一个死亡条件，便失去一段与该角色相关的记忆'],
    counter: ['在剧情惯性最强的关键场景内无法生效'],
    description: '把致命条件的因果链拆开，再换上一个等价条件；改动越小，补刀来得越迟。',
  },
  volumePlan: [
    {
      title: '第一卷 空窗期的第一个冬天',
      narrative_goal: '在原作结局之后的空窗期站稳脚跟，第一次用考据改掉一个次要角色的死因',
      ending_hook: '被救下的人第二天以另一种方式死在同一个路口',
      climax_promise: '在原作主角团聚会的酒席上悄悄换掉那杯酒',
      climax_stakes: '赢则保住第一个被改写的节点，输则当场被世界线记成该顶替的人',
      climax_range: '6-10',
    },
    {
      title: '第二卷 补刀的规矩',
      narrative_goal: '摸清补刀的三种触发条件，第一次主动设计一次可控的替死',
      ending_hook: '笔记的空白页上浮出一行要他「还一个」的小字',
      climax_promise: '在剧场版时间线上同时救下两个人，只让补刀落空一次',
      climax_stakes: '赢则拿到补刀的规律，输则两人一起被抹去存在记录',
      climax_range: '24-30',
    },
    {
      title: '第三卷 原主角的选择',
      narrative_goal: '与原作主角正面对话，让对方在不知情的前提下自己避开一个死局',
      ending_hook: '原作主角说出一句原作里从未出现过的台词，世界线开始偏离原著',
      climax_promise: '在大结局场景的旧址上挡住补刀对原主角的第一次索命',
      climax_stakes: '赢则原主角脱离必死线，输则主角顶替其死位并被所有人遗忘',
      climax_range: '48-56',
    },
    {
      title: '第四卷 双线的缝合',
      narrative_goal: '把两条互相冲突的改编时间线接在一起，用一部作品的空窗期去补另一部的缺口',
      ending_hook: '两条线的缝合处浮出一个不属于任何原作的第三方角色',
      climax_promise: '在两条线共有的场景里同时完成两处节点替换',
      climax_stakes: '赢则两条线都留下他救下的人，输则两条线的死亡全部集中到同一夜',
      climax_range: '72-82',
    },
    {
      title: '第五卷 余量耗尽',
      narrative_goal: '在空窗期余量用尽之前，把所有被改写的人送到补刀够不到的地方',
      ending_hook: '补刀不再找替身，而是开始重写他这本笔记的第一页',
      climax_promise: '以自己为唯一节点，与剧情惯性谈一次条件',
      climax_stakes: '赢则救下的人全部活到故事之外，输则他被写回原作当一个从没存在过的角色',
      climax_range: '96-108',
    },
  ],
}

INCEPTION_TEMPLATES.push(TEMPLATE_fanfiction_crossover)

// Staging preset — family G · zhihu_short.
// Format contract for every staged file:
//   `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
//
// 模式约定（知乎体短篇家族注记）：第一人称、单一场景、单卷收束，全部反转靠
// 同一段叙述被反读一次来完成，不靠新增事件翻盘。
const TEMPLATE_zhihu_short = {
  id: 'zhihu_short',
  title: '知乎体短篇 / 极限反转',
  tagline: '一晚上 · 一个场景 · 同一段字读两遍',
  depth: 'full',
  genreMain: '喜剧·轻小说',
  genreTags: '脑洞设定, 脑洞吐槽, 误会流, 第一人称, 轻松幽默, 沙雕爆笑',
  targetScale: 'short',
  batch: 2,
  differentiator: '别人的短篇靠最后一句翻盘，这套把「写回答」本身当武器：读者先跟着第一人称误判一次，再被同一段文字反读回来。',
  selling_points: [
    '第一人称视角，读者掌握的信息和叙述者一样少',
    '反转不靠新事件，靠同一段叙述的因果顺序被倒过来',
    '全程只有一个场景、一个夜晚，节奏不留喘息',
    '叙述者本人也在骗自己，读者能抓到他的话柄',
  ],
  reader_promises: [
    '每一处被省略的信息都能在前文找到对应的措辞缝隙',
    '结尾揭晓时不需要新增任何人物或证据',
    '叙述者说过的每一句带情绪的话都会在反转时被重新解释一次',
  ],
  taboo: [
    '用「原来一切都是梦」或精神疾病当作反转解释',
    '为凑反转临时引入前文从未出现的角色或证据',
    '把笑点建立在贬低具体真人群体上',
  ],
  strategic_spine: '以写情感回答攒粉的知乎小答主为叙述者，把一场深夜误会当成选题边观察边改稿，最终靠读者与他一起重读同一段文字完成极限反转。',
  premise: '[诱因] 一条「你怎么看」的邀请把他拉进一场本该旁观的深夜闹剧 → [主角] 靠给网友写情感咨询攒粉的知乎小答主程一苇 → [当下欲望] 在天亮前把这桩说不清的误会写成一条能爆的高赞回答 → [特有策略] 把自己写过的旧回答当剧本套进现实，边观察当事人边改写措辞 → [核心阻力] 当事人每人只肯说半句真话，而每半句都恰好指认另一个人 → [失败代价] 答错半句就让无辜的人被全网定罪，他自己也会成为那条被锤的回答。',
  audience: '习惯在地铁上刷完一篇短篇、追求最后一击反转，且愿意接受叙述者不可靠的读者',
  grandHook: {
    title: '那条回答为什么删不掉',
    description: '草稿夹里多出一个他从未写过的版本，署着他的名字，结论与他准备发布的完全相反。',
  },
  protagonist: {
    id: 'cheng_yiwei',
    name: '程一苇',
    role: '知乎情感话题答主 / 误会的旁观者',
    capabilities: ['三句话内归纳他人诉求', '把生活细节写成金句', '对措辞偏差极度敏感'],
    aliases: ['一苇', '答主'],
    personality: ['爱下结论', '怕当面对质', '对自己写下的字过度自信'],
    appearance: '一件起球的米色毛衣，手机备忘录里存着两百条没写完的草稿',
    speech_style: '先给一句像总结的话，再自己拆掉它',
  },
  starterItem: {
    name: '匿名提问草稿夹',
    tier: 'mystery',
    category: 'tool',
    capabilities: ['同时保存三种互相矛盾的结论', '标出每个版本里最可能被截图的那一句'],
    constraints: ['草稿只存到天亮，过期自动清空且不留痕迹'],
    description: '一个灰色的小本子，写上去的字天亮前会自己淡一层。',
  },
  starterArt: {
    name: '反读法',
    tier: 'mystery',
    cost: ['每用一次，必须先写下自己最不想承认的那半句'],
    counter: ['面对完全不作解释、也不反驳的人无效'],
    description: '把整段叙述的因果顺序倒过来读一遍，找出被第一人称省略掉的那一环。',
  },
  volumePlan: [
    {
      title: '全篇 一条回答的十二小时',
      narrative_goal: '用一个场景、一个夜晚和一次第一人称误判，把「谁在撒谎」在最后一段反读一次',
      ending_hook: '同一段文字在他自己回看时读出了完全相反的意思',
      climax_promise: '在回答发布前的最后一分钟删掉那句最像爆点的话',
      climax_stakes: '赢则误会解开、当事人被放过，输则无辜的人被全网定罪且他成为被锤的回答者',
      climax_range: '1-8',
    },
  ],
}

INCEPTION_TEMPLATES.push(TEMPLATE_zhihu_short)

// Staging preset — family G · healing_daily.
// Format contract for every staged file:
//   `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
//
// contract 深度：不含 grandHook / protagonist / starterItem / starterArt / volumePlan。
// 家族注记（治愈日常家族）：慢生活、低冲突，矛盾只允许来自人情与账本，
// 不允许空降反派或恶意收购者。
const TEMPLATE_healing_daily = {
  id: 'healing_daily',
  title: '治愈日常 / 小镇经营',
  tagline: '外婆的小旅店 · 只剩三位客人 · 一年还清贷款',
  depth: 'contract',
  genreMain: '喜剧·轻小说',
  genreTags: '治愈经营, 日常流, 温馨治愈, 轻松幽默, 群像伙伴',
  targetScale: 'short',
  batch: 2,
  differentiator: '没有反派也没有大事件，这套的钩子是「下一位客人带着什么怪癖进门」——冲突全部来自人情与账本。',
  selling_points: [
    '开局一家只剩三位客人的海边小旅店',
    '每位客人的怪癖都被写成一条可执行的改造需求',
    '冲突靠人情与账目解决，不动刀不见血',
    '菜单与房型按月升级，变化看得见摸得着',
  ],
  reader_promises: [
    '每章至少有一位客人被记住名字和他固定要的那一口口味',
    '每次经营改善都用流水、翻台数或回头客人数写出可核对的变化',
    '任何矛盾都在当章之内以一场对话收束，不拖到下一章',
  ],
  taboo: [
    '为制造冲突空降一个反派或恶意收购者',
    '让笑点建立在贬低具体真人群体上',
    '用「一夜爆红」跳过经营积累的过程',
  ],
  strategic_spine: '以接手外婆亏本小旅店的外来者身份，把客人的怪癖逐条变成经营改造，用一年时间把这家店做成小镇自己人也舍不得它关门的地方。',
  premise: '[诱因] 外婆去世后留下一家只剩三位客人的海边小旅店和一笔一年期贷款 → [主角] 在大城市连砸三个项目的前产品经理林晚 → [当下欲望] 用一年时间把这家亏本旅店做成小镇人自己愿意来的地方 → [特有策略] 把每位客人的怪癖写成一条产品需求，靠改菜单、改房型一个月攒一批回头客 → [核心阻力] 小镇早已成型的熟人规矩：外来人做任何改动都得先过人情这一关 → [失败代价] 一年内还不上贷款就必须卖掉旅店，外婆的名字也会被从门牌上摘下来。',
  audience: '想在通勤或睡前读一段低冲突、有人情味的慢生活，不需要爽点刺激的读者',
}

INCEPTION_TEMPLATES.push(TEMPLATE_healing_daily)

// Deterministic id → preset lookup for the wizard and the brief compiler.
const TEMPLATE_BY_ID = {}
for (const tpl of INCEPTION_TEMPLATES) TEMPLATE_BY_ID[tpl.id] = tpl

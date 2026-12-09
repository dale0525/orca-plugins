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
  firstChapter: {
    title: '第一章 一九七四年的第一场秋雨',
    follow_goal: '让读者在主角睁眼确认重生的同一章里看见她开始盘算今冬的酱菜，急着看她怎么把上一世的亏一笔笔挣回来',
  },
}

INCEPTION_TEMPLATES.push(TEMPLATE_era_rich)

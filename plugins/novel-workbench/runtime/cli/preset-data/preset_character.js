/**
 * Preset pool for character entities.
 *
 * Four profile fields, four tag vocabularies. The words are the ones the
 * reference corpus actually repeats behind each field's own anchor nouns
 * (`node scripts/mine-character-tags.mjs --by-anchor` ranks them per anchor),
 * curated down to the generic ones and grouped by what they describe.
 *
 * The groups are the field's own axes, not an invented filing system:
 * 外貌特征 follows the anchors the corpus uses to introduce a face (身形, 面容,
 * 发肤, 衣着, 气度, 神态); 语言风格 keeps its six axes from the round that
 * introduced it; 性格标签 and 能力特长 group by what the word is about.
 *
 * A word may appear once in the whole family. Two fields claiming the same word
 * would make the same chip mean two things, so the validator rejects it.
 */

export const PRESET_CHARACTER = {
  family: 'character',
  label: '角色',
  fields: {
    appearance: [
      {
        group: '身形体态',
        items: [
          '高大', '修长', '魁梧', '矮小', '挺拔', '颀长', '娇小', '消瘦',
          '瘦削', '匀称', '单薄', '精瘦', '微胖', '臃肿', '清瘦', '年轻',
        ],
      },
      {
        group: '面容骨相',
        items: [
          '白皙', '端正', '苍白', '英俊', '堂堂', '清秀', '精致', '俊美',
          '俊朗', '姣好', '丑陋', '出众', '清癯', '普通',
        ],
      },
      {
        group: '发肤气色',
        items: [
          '花白', '乌黑', '雪白', '灰白', '微黑', '白净', '古铜', '红润',
          '白嫩', '凌乱', '披散', '稀疏', '蓬乱', '惨白', '憔悴', '银发',
        ],
      },
      {
        group: '衣着行头',
        items: [
          '朴素', '光鲜', '华贵', '雍容', '华丽', '干净', '整齐', '火辣',
          '暴露', '邋遢',
        ],
      },
      {
        group: '气度风仪',
        items: ['出尘', '威严', '凌厉', '从容', '飒爽', '端庄', '儒雅', '仙风道骨', '落拓'],
      },
      {
        group: '神态底色',
        items: ['冷峻', '疏离', '漠然', '深沉', '锐利', '慵懒', '苍凉', '敏锐', '和气', '局促', '精神'],
      },
      {
        // Urban and business fiction draws on wardrobe and bearing the older
        // pools never needed: a studio producer, a fund partner, an actor.
        group: '行当气质',
        items: ['清冷', '温润', '文气', '考究', '利落', '素净', '干练', '书卷气', '江湖气'],
      },
      {
        group: '衣着符号',
        items: ['眼镜', '短发', '马尾', '唐装', '冲锋衣', '工牌', '手串', '旧表', '素色套裙', '碎发', '西装'],
      },
    ],
    personality: [
      {
        group: '处世态度',
        items: [
          '谨慎', '低调', '沉稳', '稳重', '随和', '大方', '宽厚', '内敛',
          '严谨', '稳妥', '圆滑', '精明', '隐忍', '务实', '理性',
        ],
      },
      {
        group: '待人温度',
        items: [
          '温和', '温柔', '豪爽', '忠厚', '仗义', '宽和', '仁厚', '淳朴',
          '冷淡', '孤僻', '护短', '慷慨',
        ],
      },
      {
        group: '心性与锋芒',
        items: [
          '高傲', '自负', '骄傲', '强势', '强硬', '倔强', '执拗', '要强',
          '刚烈', '刚直', '耿直', '坚定', '清高', '好胜', '掌控欲',
        ],
      },
      {
        group: '手段与城府',
        items: [
          '多疑', '狡诈', '狡猾', '残暴', '凶残', '狠毒', '狠辣',
          '心狠手辣', '跋扈', '骄纵', '恶劣', '阴鸷', '利益至上', '谋定后动', '逢迎',
        ],
      },
      {
        group: '情绪与张力',
        items: [
          '暴躁', '火爆', '急躁', '跳脱', '活泼', '敏感', '腼腆', '泼辣',
          '鲁莽', '洒脱', '淡然', '爽朗', '直爽', '平和', '开朗', '嘴欠', '机灵',
        ],
      },
      {
        group: '内在矛盾',
        items: [
          '外冷内热', '嘴硬心软', '面善心狠', '喜怒无常', '阴晴不定',
          '恩怨分明', '说一不二', '独来独往', '沉默寡言', '谨小慎微',
          '表里不一', '口是心非',
        ],
      },
      {
        // The modern cast needs words the older pools never carried: a partner
        // who keeps his word, an heir who will not touch the family money.
        group: '品性与格局',
        items: ['守信', '坦诚', '谦逊', '克制', '独立', '自省', '深情', '知恩', '厚道', '坚忍', '敬业', '拎得清', '算得清'],
      },
      {
        group: '弱点与暗面',
        items: ['虚荣', '懦弱', '善妒', '短视', '世故', '伪善', '贪小', '胆怯'],
      },
    ],
    capabilities: [
      {
        group: '武技与身手',
        items: [
          '近战', '格斗', '刀法', '剑术', '骑射', '拳脚', '轻功', '暗器',
          '武艺', '搏杀', '防守', '隐匿',
        ],
      },
      {
        group: '奇术与异能',
        items: [
          '阵法', '幻术', '医术', '药理', '炼蛊', '用毒', '符箓', '术数',
          '诅咒', '推算', '封印', '驭兽',
        ],
      },
      {
        group: '心智与洞察',
        items: ['察言观色', '侦查', '推理', '记忆', '心算', '谋划', '布局', '读心', '反侦察'],
      },
      {
        group: '言辞与交际',
        items: ['交际', '谈判', '言辞', '游说', '说谎', '蛊惑人心', '安抚', '主持', '圆场', '讨价还价', '迎来送往'],
      },
      {
        group: '经营与组织',
        items: [
          '经营', '用兵', '组织管理', '情报搜集', '现金流管理', '产业判断',
          '风控架构', '合规运作', '排兵布阵', '撮合架构', '风控建模', '现金流推演', '小本经营', '账目算计',
        ],
      },
      {
        group: '技艺与手艺',
        items: ['厨艺', '音律', '书画', '机关', '锻造', '易容', '驯兽', '疗伤', '采药'],
      },
      {
        // The pools were built from wuxia and xianxia, so every modern
        // profession was missing. These five groups carry the urban cast:
        // an actor, a fund partner, a lawyer, an engineer, a photographer.
        group: '演艺与镜头',
        items: ['演技', '台词', '入戏', '镜头感', '控评', '包装', '制片', '剧本判断'],
      },
      {
        group: '商业与资本',
        items: [
          '投资判断', '资本运作', '条款设计', '财务分析', '尽职调查',
          '成本控制', '采购', '渠道销售', '发行渠道', '政策风向', '资本操盘', '跨境金融', '离岸运作', '政商博弈', '渠道风向',
        ],
      },
      {
        group: '法务与证据',
        items: ['合同审查', '证据固定', '诉讼', '调解', '合规'],
      },
      {
        group: '工程与制造',
        items: ['工程架构', '良率管理', '产线管理', '技术研发', '技术解构', '密码学'],
      },
      {
        group: '影像与野外',
        items: ['摄影', '野外生存'],
      },
      {
        group: '文字与表达',
        items: ['采访', '报道', '写作', '记录'],
      },
    ],
    speech_style: [
      {
        group: '语速与节奏',
        items: [
          '语速极快', '慢条斯理', '惜字如金', '滔滔不绝', '不疾不徐',
          '竹筒倒豆', '絮絮叨叨', '快人快语', '抢话头', '拖长音', '语速明快',
        ],
      },
      {
        group: '音量与语气',
        items: [
          '声如洪钟', '轻声细语', '语气平淡', '不温不火', '阴阳怪气',
          '理直气壮', '有气无力', '拿腔拿调', '压着嗓子', '虚张声势',
        ],
      },
      {
        group: '措辞习惯',
        items: [
          '咬文嚼字', '直来直去', '拐弯抹角', '爱打比方', '爱用行话',
          '满口官腔', '夹枪带棒', '掉书袋', '大白话', '不加修饰', '爱吐槽',
        ],
      },
      {
        group: '攻防与应答',
        items: [
          '步步紧逼', '咄咄逼人', '以退为进', '绵里藏针', '答非所问',
          '顺水推舟', '反将一军', '针锋相对', '装傻充愣', '避重就轻', '击中要害',
        ],
      },
      {
        group: '腔调与气质',
        items: [
          '冷嘲热讽', '嬉皮笑脸', '一本正经', '老气横秋', '油腔滑调',
          '字斟句酌', '不动声色', '话里藏针', '板着脸', '笑眯眯', '幽默随性', '语带机锋', '压迫感',
          '温文尔雅',
        ],
      },
      {
        group: '说话的分量',
        items: ['寡言', '话痨', '毒舌', '嘴甜', '硬气', '软糯', '斯文', '冷硬', '客气', '粗声粗气'],
      },
    ],
  },
}

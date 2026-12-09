---
schema: novel.chapter.v2
id: chapter_001
ordinal: 1
volume_id: vol_001
title: 序章
word_count: 500
summary: 示例甲在示例科技完成交接，拒绝背锅。
summary_status: reviewed
follow_goal: 展现决裂决心
story_events:
  entities_active:
    - char_demo_lead
    - char_demo_colleague
  locations_active:
    - loc_demo_hq
  state_changes:
    - id: state_refused_liability
      text: 示例甲拒绝签署责任转嫁书
  character_state_changes:
    char_demo_lead: 完成工作交接准备离职
    char_demo_colleague: 默许管理层推诿
  relationship_changes:
    - rel_id: rel_lu_jiang
      from: char_demo_lead
      to: char_demo_colleague
      change: 彻底决裂
  domain_state:
    office_risk: 高
  resources_changed:
    - 离职备份文档
  open_threads:
    - 微服务配置隐患
  continuity_updates:
    - 示例甲退还示例工牌
  foreshadowing:
    - thread_id: fs_arch_crash
      action: plant
      description: 留下架构隐患交接备忘
    - thread_id: fs_overdue_sample
      action: plant
      description: 留下职场备忘暗号
  plot_notes:
    - 交接日交锋
  context: 现代职场总部
---

# 序章

示例甲关上电脑屏幕。

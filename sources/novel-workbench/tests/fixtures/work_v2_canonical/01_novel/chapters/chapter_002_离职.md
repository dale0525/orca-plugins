---
schema: novel.chapter.v2
id: chapter_002
ordinal: 2
volume_id: vol_001
title: 离职
word_count: 600
summary: 示例甲离开示例科技，示例丁继续强推错误微服务配置。
summary_status: reviewed
follow_goal: 确认离职与隐患加深
story_events:
  entities_active:
    - char_demo_colleague
  locations_active:
    - loc_demo_hq
  state_changes:
    - id: state_errors_rising
      text: 系统报错频次提升
  character_state_changes:
    char_demo_colleague: 强行上线新架构
  relationship_changes: []
  domain_state:
    system_health: 降级
  resources_changed: []
  open_threads:
    - 生产事故预警
  continuity_updates: []
  foreshadowing:
    - thread_id: fs_arch_crash
      action: advance
      description: 错误微服务配置进入生产环境
  plot_notes:
    - 隐患推进
  context: 示例科技机房
---

# 离职

走出大厦，秋风拂面。

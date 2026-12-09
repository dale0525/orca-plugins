---
schema: novel.chapter.v2
id: chapter_002
ordinal: 2
volume_id: vol_001
title: 折剑
word_count: 320
summary: 剑身折断。
summary_status: reviewed
follow_goal: 断剑不可再用
story_events:
  entities_active:
    - char_a
  locations_active: []
  state_changes:
    - id: state_sword_broken
      text: 剑身折断
      subject: item_sword
    - id: state_unowned
      text: 没有指明对象的变化
    - id: state_ghost
      text: 指向一个没登记过的实体
      subject: item_ghost
  character_state_changes: {}
  relationship_changes: []
---

# 折剑

剑身在乱石间折断。

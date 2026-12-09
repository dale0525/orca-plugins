/**
 * Story Data V2 deterministic continuity linter.
 *
 * Checks continuity constraints against the V2 story index projection:
 *   - unrecognised foreshadowing.action is an error (never coerced);
 *   - thread_id without Canon definition is an error;
 *   - Canon thread with neither an event nor declared_not_planted is an error;
 *   - reverse lifecycle ordering is an error; forward jump (plant -> resolve) is legal;
 * - unknown presence judgements are reported as unknown, never folded into warning;
 *   - unavailable checks are reported with a reason via lintUnavailableChecks.
 *
 * 连续性备注（book.continuity_notes）刻意不在本文件校验：它的定义是写给执笔席位读的
 * 散文（story-bible.md「该写成什么样」），不是可解析的槽位串。任何按关键字匹配实体
 * 的检查都会把「备注里提到的人」误判成「被限制的人」，且真实备注里根本没有章号边界。
 * 该字段的消费方是派单（novel-event-dispatch §4），不是 linter。
 */

import { ENUMS } from "./story-schema.mjs"
import { findLifecycleRegressions } from "./story-validate.mjs"
import { projectStateSlots } from "./story-ledger.mjs"

export const LINT_CODES = {
  foreshadowing_action_invalid: "foreshadowing_action_invalid",
  foreshadowing_thread_unknown: "foreshadowing_thread_unknown",
  foreshadowing_unplanted_undeclared: "foreshadowing_unplanted_undeclared",
  foreshadowing_entities_missing: "foreshadowing_entities_missing",
  foreshadowing_regression: "foreshadowing_regression",
  payoff_before_plant: "payoff_before_plant",
  resurrected_entity: "resurrected_entity",
  thread_left_open: "thread_left_open",
  rule_violation_candidate: "rule_violation_candidate",
  spatiotemporal_unknown: "spatiotemporal_unknown",
  dangling_source_file: "dangling_source_file",
  state_slot_arithmetic_mismatch: "state_slot_arithmetic_mismatch",
}

const DEATH_MARKERS = ["死亡", "身亡", "阵亡", "陨落", "被灭", "消亡", "已死", "死去", "丧命", "毙命", "destroyed", "dead"]
const NEGATION_MARKERS = ["未", "没有", "不曾", "尚未", "否认", "不知", "没看见", "未见", "未曾"]

/** Actors listed before the "等不能看见" clause of a visibility rule. */
function visibilityRuleActors(rule) {
  const match = String(rule).match(/([\u4e00-\u9fff]{2,4}(?:、[\u4e00-\u9fff]{2,4})*)等(?:都)?不能(?:看见|看到|知晓|发现)/)
  if (!match) return []
  return match[1].split("、").map((name) => name.trim()).filter(Boolean)
}

/**
 * Report checks that cannot run due to missing optional canon data.
 * @param {object} index - story index projection.
 * @returns {Array<{code: string, reason: string}>} unavailable checks.
 */
export function lintUnavailableChecks(index) {
  const unavailable = []

  const hasRules = Boolean(
    (Array.isArray(index?.world?.rules) && index.world.rules.length > 0) ||
      (Array.isArray(index?.bible?.worldRules) && index.bible.worldRules.length > 0) ||
      (index?.bible_summary?.counts?.worldRules && index.bible_summary.counts.worldRules > 0) ||
      (index?.statistics?.world_rule_count && index.statistics.world_rule_count > 0),
  )
  if (!hasRules) {
    unavailable.push({
      code: LINT_CODES.rule_violation_candidate,
      reason: "未启用：本作品无世界规则（world.yaml）",
    })
  }

  return unavailable
}

/**
 * Run deterministic continuity lint checks on a V2 story index projection.
 * @param {object} index - story index projection.
 * @param {object} [options] - lint options.
 * @returns {{ findings: Array<object> }} findings.
 */
export function lintStory(index, options = {}) {
  const findings = []
  const rawChapters = Array.isArray(index?.chapters) ? index.chapters : []
  const rawEvents = Array.isArray(index?.events) ? index.events : []
  // Order chapters and events together by ledger reading order when available so cross-unit checks never invert causality.
  const orderMap = new Map()
  ;(index?.ledger?.prose_order || []).forEach((row, idx) => {
    if (row?.id) orderMap.set(row.id, idx)
    if (row?.path) orderMap.set(row.path, idx)
  })
  const rankOf = (doc, fallbackBucket) => {
    const candidates = [
      doc?.path,
      doc?.id,
      doc?.unit_id && doc?.ordinal != null
        ? `01_novel/events/${doc.unit_id}/${String(doc.ordinal).padStart(3, '0')}.md`
        : null,
    ].filter(Boolean)
    for (const key of candidates) {
      if (orderMap.has(key)) return orderMap.get(key)
    }
    return fallbackBucket
  }
  const chapters = [
    ...rawChapters.map((doc, idx) => ({ doc, bucket: 1e6 + idx, ord: Number(doc?.ordinal ?? idx) })),
    ...rawEvents.map((doc, idx) => ({ doc, bucket: 2e6 + idx, ord: Number(doc?.ordinal ?? idx) })),
  ]
    .sort((a, b) => {
      const ra = rankOf(a.doc, a.bucket)
      const rb = rankOf(b.doc, b.bucket)
      if (ra !== rb) return ra - rb
      const ua = String(a.doc?.unit_id || '')
      const ub = String(b.doc?.unit_id || '')
      if (ua !== ub) return ua.localeCompare(ub)
      return a.ord - b.ord
    })
    .map((entry) => entry.doc)
  const rawThreads = Array.isArray(index?.threads)
    ? index.threads
    : Object.values(index?.threads || index?.ledger?.threads || {})

  // Canon thread IDs
  const canonThreadIds = new Set()
  if (Array.isArray(index?.bible_summary?.foreshadowing)) {
    for (const item of index.bible_summary.foreshadowing) if (item.id) canonThreadIds.add(item.id)
  }
  if (Array.isArray(index?.foreshadowing)) {
    for (const item of index.foreshadowing) if (item.id) canonThreadIds.add(item.id)
  }
  if (Array.isArray(index?.bible?.foreshadowing)) {
    for (const item of index.bible.foreshadowing) if (item.id) canonThreadIds.add(item.id)
  }
  for (const t of rawThreads) {
    if (t && t.id && t.known !== false && t.registered !== false) {
      canonThreadIds.add(t.id)
    }
  }

  // 1. Chapter foreshadowing action and thread_id checks
  const validActions = new Set(ENUMS.foreshadowing_action)
  for (const chapter of chapters) {
    const ord = chapter.ordinal ?? chapter.id ?? 0
    const fsEvents = [
      ...(Array.isArray(chapter.story_events?.foreshadowing) ? chapter.story_events.foreshadowing : []),
      ...(Array.isArray(chapter.foreshadowingEvents) ? chapter.foreshadowingEvents : []),
      ...(Array.isArray(chapter.stateDelta?.foreshadowing_updates) ? chapter.stateDelta.foreshadowing_updates : []),
    ]

    for (const event of fsEvents) {
      const threadId = event?.thread_id ?? event?.foreshadowing_id
      const action = event?.action

      if (action && !validActions.has(action)) {
        findings.push({
          code: LINT_CODES.foreshadowing_action_invalid,
          severity: "error",
          chapters: [ord],
          threadId: threadId ?? null,
          message: `第 ${ord} 章伏笔动作「${action}」不在 5 阶枚举内（plant | advance | escalate | trigger | resolve）`,
          evidence: [
            {
              chapter: ord,
              field: "story_events.foreshadowing.action",
              value: String(action),
            },
          ],
        })
      }

      if (threadId && !canonThreadIds.has(threadId)) {
        findings.push({
          code: LINT_CODES.foreshadowing_thread_unknown,
          severity: "error",
          chapters: [ord],
          threadId,
          message: `第 ${ord} 章引用的伏笔 thread_id「${threadId}」未在 Canon 中定义`,
          evidence: [
            {
              chapter: ord,
              field: "story_events.foreshadowing.thread_id",
              value: String(threadId),
            },
          ],
        })
      }
    }
  }

  // 2. Canon thread with neither an event nor declared_not_planted is an error
  for (const thread of rawThreads) {
    if (!thread) continue
    const isCanon = thread.known !== false && thread.registered !== false
    const events = Array.isArray(thread.events) ? thread.events : []
    const hasEvent = events.length > 0 || (typeof thread.lastEventChapter === "number")
    const isDeclared = thread.declared_not_planted === true

    if (isCanon && !hasEvent && !isDeclared && canonThreadIds.has(thread.id)) {
      findings.push({
        code: LINT_CODES.foreshadowing_unplanted_undeclared,
        severity: "error",
        chapters: [],
        entityIds: [],
        threadId: thread.id,
        message: `Canon 伏笔「${thread.id}」既无推进事件，也未声明 declared_not_planted`,
        evidence: [
          {
            chapter: null,
            field: "declared_not_planted",
            value: "false",
          },
        ],
      })
    }
  }

  // 2b. A Canon thread that names no entity is not a foreshadowing. 「指向谁」is one of
  // the three questions a hook has to answer, and an empty `related_entity_ids` means
  // the record never answered it. The schema gate cannot see this: `required` rejects
  // a *missing* key, and both the form's quick-create and a hand-written
  // `related_entity_ids: []` supply the key with nothing in it. Only a Canon
  // definition is checked — an event for an unknown thread is already
  // `foreshadowing_thread_unknown`, and reporting it twice would bury the real fault.
  for (const thread of rawThreads) {
    if (!thread || !canonThreadIds.has(thread.id)) continue
    const entities = thread.related_entity_ids
    if (Array.isArray(entities) && entities.length === 0) {
      findings.push({
        code: LINT_CODES.foreshadowing_entities_missing,
        severity: "error",
        chapters: [],
        entityIds: [],
        threadId: thread.id,
        message: `Canon 伏笔「${thread.id}」未关联任何实体，答不出「指向谁」`,
        evidence: [
          {
            chapter: null,
            field: "related_entity_ids",
            value: "[]",
          },
        ],
      })
    }
  }

  // 3. Lifecycle regressions & payoff_before_plant
  for (const thread of rawThreads) {
    if (!thread) continue
    const threadId = thread.id
    const events = Array.isArray(thread.events) ? [...thread.events] : []

    // Convert legacy events if needed
    const normalizedEvents = events.map((e) => ({
      action: e.action === "add" ? "plant" : e.action,
      chapter_ordinal: e.chapter_ordinal ?? e.ordinal ?? 0,
      description: e.description ?? e.text ?? "",
    }))

    const regressions = findLifecycleRegressions(normalizedEvents)
    for (const reg of regressions) {
      if (reg.code === "foreshadowing_regression") {
        const ev = normalizedEvents[reg.index]
        const ch = ev?.chapter_ordinal ?? 0
        const isPayoffBeforePlant = reg.from === "none" && reg.to === "resolve"
        findings.push({
          code: isPayoffBeforePlant ? LINT_CODES.payoff_before_plant : LINT_CODES.foreshadowing_regression,
          severity: "error",
          chapters: ch ? [ch] : [],
          entityIds: [],
          threadId,
          message: isPayoffBeforePlant
            ? `伏笔「${threadId}」在第 ${ch} 章出现 resolve 回收，但此前无任何 plant 植入事件`
            : `伏笔「${threadId}」生命周期时序回退：从 ${reg.from} 退回/重复至 ${reg.to}`,
          evidence: [
            {
              chapter: ch,
              field: "action",
              value: String(ev?.action ?? ""),
            },
          ],
        })
      }
    }

    // Also check introducedChapter vs resolvedChapter if present
    const intro = thread.introducedChapter ?? thread.first_planted_ordinal
    const resolved = thread.resolvedChapter
    if (typeof intro === "number" && typeof resolved === "number" && resolved < intro) {
      findings.push({
        code: LINT_CODES.payoff_before_plant,
        severity: "error",
        chapters: [resolved, intro].sort((a, b) => a - b),
        entityIds: [],
        threadId,
        message: `伏笔「${threadId}」回收章（第 ${resolved} 章）早于埋设章（第 ${intro} 章）`,
        evidence: [
          {
            chapter: resolved,
            field: "resolved_chapter",
            value: String(resolved),
          },
          {
            chapter: intro,
            field: "introduced_chapter",
            value: String(intro),
          },
        ],
      })
    }
  }

  // 4. Resurrected entity check (covers both legacy character_state_changes and addressable state_changes)
  const deadEntities = new Map()
  for (let seq = 0; seq < chapters.length; seq += 1) {
    const chapter = chapters[seq]
    const ord = chapter.ordinal ?? chapter.id ?? 0
    const charChanges =
      chapter.story_events?.character_state_changes ||
      chapter.stateDelta?.character_state_changes

    if (charChanges && typeof charChanges === "object") {
      if (Array.isArray(charChanges)) {
        for (const item of charChanges) {
          const str = String(item)
          if (DEATH_MARKERS.some((m) => str.includes(m))) {
            for (const [id, entity] of Object.entries(index?.entities || {})) {
              if (entity?.name && (str.includes(entity.name) || str.includes(id))) {
                const info = { seq, chapter: ord, text: str, id }
                deadEntities.set(entity.name, info)
                deadEntities.set(id, info)
              }
            }
          }
        }
      } else {
        for (const [nodeId, desc] of Object.entries(charChanges)) {
          const str = String(desc)
          if (DEATH_MARKERS.some((m) => str.includes(m))) {
            const entity = index?.entities?.[nodeId]
            const name = entity?.name || nodeId
            const info = { seq, chapter: ord, text: `${nodeId}: ${str}`, id: nodeId }
            deadEntities.set(name, info)
            deadEntities.set(nodeId, info)
          }
        }
      }
    }

    for (const change of Array.isArray(chapter.story_events?.state_changes) ? chapter.story_events.state_changes : []) {
      const subject = typeof change?.subject === "string" ? change.subject : ""
      const str = typeof change?.text === "string" ? change.text : ""
      if (subject && str && DEATH_MARKERS.some((m) => str.includes(m))) {
        const entity = Array.isArray(index?.entities)
          ? index.entities.find((e) => e?.id === subject)
          : index?.entities?.[subject]
        const name = entity?.name || subject
        const info = { seq, chapter: ord, text: `${subject}: ${str}`, id: subject }
        deadEntities.set(name, info)
        deadEntities.set(subject, info)
      }
    }

    const activeList = [
      ...(Array.isArray(chapter.story_events?.entities_active) ? chapter.story_events.entities_active : []),
      ...(Array.isArray(chapter.stateDelta?.characters_active) ? chapter.stateDelta.characters_active : []),
    ]

    for (const active of activeList) {
      if (deadEntities.has(active)) {
        const deathInfo = deadEntities.get(active)
        if (deathInfo.seq < seq) {
          findings.push({
            code: LINT_CODES.resurrected_entity,
            severity: "error",
            chapters: [deathInfo.chapter, ord],
            entityIds: deathInfo.id ? [deathInfo.id] : [],
            message: `角色「${active}」在第 ${deathInfo.chapter} 章被标记消亡，但在第 ${ord} 章再次在场`,
            evidence: [
              {
                chapter: deathInfo.chapter,
                field: "character_state_changes",
                value: deathInfo.text,
              },
              {
                chapter: ord,
                field: "entities_active",
                value: active,
              },
            ],
          })
        }
      }
    }
  }

  // 5. thread_left_open
  let lastChapterWithOpenThreads = null
  for (const chapter of chapters) {
    const openThreads =
      chapter.story_events?.open_threads ||
      chapter.stateDelta?.open_threads
    if (Array.isArray(openThreads) && openThreads.length > 0) {
      lastChapterWithOpenThreads = chapter
    }
  }

  if (lastChapterWithOpenThreads) {
    const ord = lastChapterWithOpenThreads.ordinal ?? lastChapterWithOpenThreads.id ?? 0
    const openThreads =
      lastChapterWithOpenThreads.story_events?.open_threads ||
      lastChapterWithOpenThreads.stateDelta?.open_threads ||
      []
    for (const threadText of openThreads) {
      const text = typeof threadText === "string" ? threadText.trim() : String(threadText || "")
      if (!text) continue
      findings.push({
        code: LINT_CODES.thread_left_open,
        severity: "info",
        chapters: [ord],
        entityIds: [],
        message: `第 ${ord} 章未结线索在全书完结时仍未关闭: ${text}`,
        evidence: [
          {
            chapter: ord,
            field: "open_threads",
            value: text,
          },
        ],
      })
    }
  }

  // 6. rule_violation_candidate
  const worldRules = [
    ...(Array.isArray(index?.world?.rules) ? index.world.rules.map((r) => r.statement || "") : []),
    ...(Array.isArray(index?.bible?.worldRules) ? index.bible.worldRules : []),
    ...(Array.isArray(index?.bible_summary?.worldRules) ? index.bible_summary.worldRules : []),
  ]
  if (worldRules.length > 0) {
    for (const rule of worldRules) {
      const actors = visibilityRuleActors(rule)
      if (rule.includes("私有可见律") && actors.length > 0) {
        const escaped = actors.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        const secretLeakRegex = new RegExp(
          `(?:${escaped.join("|")}).*?(?:看见|看到|知晓|发现).*?(?:系统(?:提示|余额|台账|光幕)?|空间光幕|光幕|提示|余额|台账)`,
        )
        for (const ch of chapters) {
          const ord = ch.ordinal ?? ch.id ?? 0
          const plotChanges = [
            // `state_changes` is `{id, text}` pairs; the statement is what can leak
            // a secret, the id is only an address.
            ...(Array.isArray(ch.story_events?.state_changes)
              ? ch.story_events.state_changes.map((change) => change?.text)
              : []),
            ...(Array.isArray(ch.stateDelta?.plot_state_changes) ? ch.stateDelta.plot_state_changes : []),
          ]
          for (const change of plotChanges) {
            const sentences = String(change).split(/[；。！？\n]/).filter(Boolean)
            for (const sentence of sentences) {
              if (secretLeakRegex.test(sentence)) {
                const hasNegation = NEGATION_MARKERS.some((neg) => sentence.includes(neg))
                if (!hasNegation) {
                  findings.push({
                    code: LINT_CODES.rule_violation_candidate,
                    severity: "error",
                    chapters: [ord],
                    entityIds: [],
                    rule,
                    message: `第 ${ord} 章剧情与世界规则冲突: 其他人物察觉私有系统`,
                    evidence: [
                      {
                        chapter: ord,
                        field: "state_changes",
                        value: sentence,
                      },
                    ],
                  })
                }
              }
            }
          }
        }
      }
    }
  }

  // 7. Legacy dangling_source_file check if sourceFiles is present
  const workspaceRoot = options.workspaceRoot || process.cwd()
  const projectRel = index?.project_path || index?.projectPath || ""
  for (const chapter of chapters) {
    const sourceFiles = Array.isArray(chapter.sourceFiles) ? chapter.sourceFiles : []
    if (sourceFiles.length > 0) {
      findings.push({
        code: LINT_CODES.dangling_source_file,
        severity: "medium",
        chapters: [chapter.ordinal],
        entityIds: [],
        message: `第 ${chapter.ordinal} 章 source_files 引用了不存在的文件`,
        evidence: sourceFiles.map((file) => ({
          chapter: chapter.ordinal,
          field: "source_files",
          value: file,
        })),
      })
    }
  }

  // 8. State slot arithmetic check (`prev + delta === after`)
  const slotIssues = Array.isArray(index?.ledger?.diagnostics?.state_slot_issues)
    ? index.ledger.diagnostics.state_slot_issues
    : projectStateSlots(chapters).issues
  for (const issueEntry of slotIssues) {
    const ord = issueEntry.event_ordinal ?? issueEntry.chapter_ordinal ?? issueEntry.path ?? 0
    findings.push({
      code: LINT_CODES.state_slot_arithmetic_mismatch,
      severity: "error",
      chapters: [ord],
      entityIds: issueEntry.subject ? [issueEntry.subject] : [],
      message: `${issueEntry.subject}.${issueEntry.slot} 槽位算术不符：前值 ${issueEntry.prev} + (${issueEntry.delta}) 应为 ${issueEntry.expected}，实写 ${issueEntry.actual}`,
      evidence: [
        {
          chapter: ord,
          field: `story_events.state_changes.${issueEntry.slot}`,
          value: `prev=${issueEntry.prev}, delta=${issueEntry.delta}, after=${issueEntry.actual}`,
        },
      ],
    })
  }

  return { findings }
}

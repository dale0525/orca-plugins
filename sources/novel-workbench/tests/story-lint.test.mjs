import assert from "node:assert/strict"
import { resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { buildStoryIndex } from "../../../plugins/novel-workbench/runtime/core/src/story-index.mjs"
import { LINT_CODES, lintStory, lintUnavailableChecks } from "../../../plugins/novel-workbench/runtime/core/src/story-lint.mjs"

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), "../..")
const WORK_CANONICAL_REL = "tests/fixtures/work_v2_canonical"
const WORK_FLAT_REL = "tests/fixtures/work_v2_flat"

test("Work Canonical V2: lintStory runs on clean V2 fixture with 0 errors", async () => {
  const index = await buildStoryIndex({
    workspaceRoot: REPO_ROOT,
    projectPath: WORK_CANONICAL_REL,
  })

  const { findings } = lintStory(index, { workspaceRoot: REPO_ROOT })
  const errors = findings.filter((f) => f.severity === "error")
  assert.equal(errors.length, 0, `Clean canonical fixture must have 0 errors, got: ${JSON.stringify(errors)}`)
})

test("V2 Lint rule 1: invalid foreshadowing action is an error", () => {
  const mockIndex = {
    projectPath: "works/mock",
    threads: [{ id: "fs_test", registered: true }],
    bible_summary: { foreshadowing: [{ id: "fs_test" }] },
    chapters: [
      {
        ordinal: 1,
        story_events: {
          foreshadowing: [
            { thread_id: "fs_test", action: "custom_jump", description: "跳跃" },
          ],
        },
      },
    ],
  }

  const { findings } = lintStory(mockIndex)
  const actionErrors = findings.filter((f) => f.code === LINT_CODES.foreshadowing_action_invalid)
  assert.equal(actionErrors.length, 1)
  assert.equal(actionErrors[0].severity, "error")
  assert.equal(actionErrors[0].evidence[0].value, "custom_jump")
})

test("V2 Lint rule 2: thread_id without Canon definition is an error", () => {
  const mockIndex = {
    projectPath: "works/mock",
    threads: [],
    bible_summary: { foreshadowing: [] },
    chapters: [
      {
        ordinal: 1,
        story_events: {
          foreshadowing: [
            { thread_id: "fs_not_in_canon", action: "plant", description: "未声明线索" },
          ],
        },
      },
    ],
  }

  const { findings } = lintStory(mockIndex)
  const unknownErrors = findings.filter((f) => f.code === LINT_CODES.foreshadowing_thread_unknown)
  assert.equal(unknownErrors.length, 1)
  assert.equal(unknownErrors[0].severity, "error")
  assert.equal(unknownErrors[0].threadId, "fs_not_in_canon")
})

test("V2 Lint rule 3: Canon thread without events and declared_not_planted:false is an error", () => {
  const mockIndex = {
    projectPath: "works/mock",
    threads: [
      { id: "fs_unplanted", registered: true, declared_not_planted: false, events: [] },
    ],
    bible_summary: {
      foreshadowing: [{ id: "fs_unplanted", declared_not_planted: false }],
    },
    chapters: [],
  }

  const { findings } = lintStory(mockIndex)
  const unplantedErrors = findings.filter((f) => f.code === LINT_CODES.foreshadowing_unplanted_undeclared)
  assert.equal(unplantedErrors.length, 1)
  assert.equal(unplantedErrors[0].severity, "error")
  assert.equal(unplantedErrors[0].threadId, "fs_unplanted")
})

test("V2 Lint: a Canon thread that names no entity is an error", () => {
  // 「指向谁」is one of the three questions a hook must answer, and an empty
  // `related_entity_ids` means the record never answered it. The schema gate cannot
  // catch this: `required` rejects a *missing* key, while the form's quick-create and
  // a hand-written `related_entity_ids: []` both supply the key with nothing in it.
  const mockIndex = {
    projectPath: "works/mock",
    threads: [
      { id: "fs_no_entity", registered: true, related_entity_ids: [], events: [] },
      { id: "fs_has_entity", registered: true, related_entity_ids: ["char_a"], events: [] },
    ],
    bible_summary: { foreshadowing: [{ id: "fs_no_entity" }, { id: "fs_has_entity" }] },
    chapters: [],
  }

  const { findings } = lintStory(mockIndex)
  const missing = findings.filter((f) => f.code === LINT_CODES.foreshadowing_entities_missing)
  assert.equal(missing.length, 1, "only the thread with no entity is reported")
  assert.equal(missing[0].severity, "error")
  assert.equal(missing[0].threadId, "fs_no_entity")
})

test("V2 Lint rule 4: reverse lifecycle ordering is an error", () => {
  const mockIndex = {
    projectPath: "works/mock",
    threads: [
      {
        id: "fs_regressed",
        registered: true,
        events: [
          { ordinal: 1, action: "plant" },
          { ordinal: 3, action: "resolve" },
          { ordinal: 5, action: "advance" }, // advance after resolve is forbidden!
        ],
      },
    ],
    chapters: [],
  }

  const { findings } = lintStory(mockIndex)
  const regressions = findings.filter((f) => f.code === LINT_CODES.foreshadowing_regression)
  assert.equal(regressions.length, 1)
  assert.equal(regressions[0].severity, "error")
  assert.equal(regressions[0].threadId, "fs_regressed")
})

test("V2 Lint rule 5: forward jump (plant -> resolve) is legal and produces no error", () => {
  const mockIndex = {
    projectPath: "works/mock",
    threads: [
      {
        id: "fs_quick_payoff",
        registered: true,
        events: [
          { ordinal: 1, action: "plant" },
          { ordinal: 2, action: "resolve" }, // plant -> resolve jump is legal!
        ],
      },
    ],
    chapters: [],
  }

  const { findings } = lintStory(mockIndex)
  const regressions = findings.filter(
    (f) => f.code === LINT_CODES.foreshadowing_regression || f.code === LINT_CODES.payoff_before_plant,
  )
  assert.equal(regressions.length, 0, "Forward jump plant -> resolve must be legal")
})

test("lintUnavailableChecks: lists rule_violation_candidate when world rules are missing", async () => {
  const indexWithoutRules = {
    projectPath: "works/empty",
    world: { rules: [] },
    bible: { worldRules: [] },
    bible_summary: { counts: { worldRules: 0 } },
  }

  const unavailable = lintUnavailableChecks(indexWithoutRules)
  const byCode = new Map(unavailable.map((u) => [u.code, u.reason]))

  assert.ok(byCode.has(LINT_CODES.rule_violation_candidate))

  // Work Canonical V2 has world rules, so unavailable should be empty
  const indexCanonical = await buildStoryIndex({
    workspaceRoot: REPO_ROOT,
    projectPath: WORK_CANONICAL_REL,
  })
  const unavailableCanonical = lintUnavailableChecks(indexCanonical)
  assert.deepEqual(unavailableCanonical, [])
})

test("Lint rule: resurrected_entity detects dead entity appearing in active characters", () => {
  const mockIndex = {
    projectPath: "works/mock",
    entities: {
      char_villain: { id: "char_villain", name: "大反派" },
    },
    chapters: [
      {
        ordinal: 5,
        story_events: {
          character_state_changes: {
            char_villain: "经受重创，最终死亡。",
          },
        },
      },
      {
        ordinal: 12,
        story_events: {
          entities_active: ["大反派"],
        },
      },
    ],
    threads: [],
  }

  const { findings } = lintStory(mockIndex)
  const resurrectedFindings = findings.filter((f) => f.code === LINT_CODES.resurrected_entity)

  assert.equal(resurrectedFindings.length, 1)
  const finding = resurrectedFindings[0]
  assert.equal(finding.severity, "error")
  assert.deepEqual(finding.chapters, [5, 12])
  assert.equal(finding.evidence.length, 2)
})

test("Rule violation negation guard: respects negation disclaimer in chapter state_changes", () => {
  const positiveMockIndex = {
    projectPath: "works/mock",
    world: {
      rules: [
        { statement: "私有可见律：系统提示、系统余额... 示例乙、甲某等都不能看见系统字样、光幕" },
      ],
    },
    entities: {},
    chapters: [
      {
        ordinal: 15,
        story_events: {
          state_changes: [{ id: "state_leak_positive", text: "示例乙在屋内看见空间光幕上的系统余额，震惊不已。" }],
        },
      },
    ],
    threads: [],
  }

  const positiveRes = lintStory(positiveMockIndex)
  const positiveRuleFindings = positiveRes.findings.filter(
    (f) => f.code === LINT_CODES.rule_violation_candidate,
  )
  assert.equal(positiveRuleFindings.length, 1)
  assert.deepEqual(positiveRuleFindings[0].chapters, [15])

  // Negated statement must NOT fire
  const negatedMockIndex = {
    projectPath: "works/mock",
    world: {
      rules: [
        { statement: "私有可见律：系统提示、系统余额... 示例乙、甲某等都不能看见系统字样、光幕" },
      ],
    },
    entities: {},
    chapters: [
      {
        ordinal: 15,
        story_events: {
          state_changes: [{ id: "state_leak_negated", text: "示例乙在屋内未看见空间光幕上的系统余额。" }],
        },
      },
    ],
    threads: [],
  }

  const negatedRes = lintStory(negatedMockIndex)
  const negatedRuleFindings = negatedRes.findings.filter(
    (f) => f.code === LINT_CODES.rule_violation_candidate,
  )
  assert.equal(negatedRuleFindings.length, 0)
})

test("Every finding across test cases has non-empty evidence array", () => {
  const mockIndex = {
    projectPath: "works/mock",
    entities: { char_villain: { id: "char_villain", name: "大反派" } },
    chapters: [
      {
        ordinal: 5,
        story_events: {
          foreshadowing: [{ thread_id: "fs_test", action: "invalid_act" }],
          character_state_changes: { char_villain: "重创死亡" },
        },
      },
      {
        ordinal: 6,
        story_events: {
          entities_active: ["大反派"],
        },
      },
    ],
    threads: [{ id: "fs_test", registered: true }],
  }

  const { findings } = lintStory(mockIndex)
  assert.ok(findings.length > 0)
  for (const finding of findings) {
    assert.ok(Array.isArray(finding.evidence) && finding.evidence.length > 0)
    for (const ev of finding.evidence) {
      assert.ok("chapter" in ev)
      assert.ok("field" in ev)
      assert.ok("value" in ev)
      assert.ok(typeof ev.value === "string" && ev.value.length > 0)
    }
  }
})

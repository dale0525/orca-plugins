/**
 * Shared scaffold payload validation, execution, and error normalisation
 * (D7).
 *
 * The Host route (`POST /api/novel/scaffold`) and the Agent-facing CLI
 * (`scripts/scaffold-inception.mjs`) accept the same payload and must accept and
 * reject exactly the same inputs. Before this module existed the validation was
 * split across the route body guards and seven private `sanitize*` helpers, so a
 * second implementation for the CLI would have been a second truth — one that
 * would eventually disagree with the route about, for example,
 * `missing_protagonist`, which lives in the route body rather than in any
 * sanitizer.
 *
 * This module owns input validation, the `scaffoldWork` call, and execution-time
 * error normalisation. Each caller only maps the result onto its own vocabulary:
 * the route onto an HTTP status, the CLI onto an exit code.
 *
 * The containment check reuses `safeScaffoldPath` from `story-scaffold.mjs`
 * rather than taking an injected function. It is already exported, its own
 * documentation says it mirrors the Host guard, and there is exactly one
 * production implementation — dependency injection would add a parameter to
 * three call sites in exchange for no replaceability.
 */

import { safeScaffoldPath, scaffoldWork } from './story-scaffold.mjs'

/** Payload keys whose presence makes a call a "rich" call. */
export const RICH_FIELDS = [
  'book',
  'protagonist',
  'starterItem',
  'starterArt',
  'grandHook',
  'volumePlan',
  'firstChapter',
  'progression',
]

export function sanitizeBookPayload(book) {
  if (!book || typeof book !== 'object') return null
  const {
    title,
    subtitle,
    premise,
    genre,
    audience,
    strategic_spine,
    reader_promises,
    selling_points,
    continuity_notes,
    writing_constraints,
    taboo,
  } = book
  return {
    ...(title !== undefined ? { title: String(title) } : {}),
    ...(subtitle !== undefined ? { subtitle: String(subtitle) } : {}),
    ...(premise !== undefined ? { premise: String(premise) } : {}),
    ...(genre !== undefined ? { genre: String(genre) } : {}),
    ...(audience !== undefined ? { audience: String(audience) } : {}),
    ...(strategic_spine !== undefined ? { strategic_spine: String(strategic_spine) } : {}),
    ...(Array.isArray(reader_promises) ? { reader_promises: reader_promises.map(String) } : {}),
    ...(Array.isArray(selling_points) ? { selling_points: selling_points.map(String) } : {}),
    ...(Array.isArray(continuity_notes) ? { continuity_notes: continuity_notes.map(String) } : {}),
    writing_constraints: {
      taboo: Array.isArray(writing_constraints?.taboo)
        ? writing_constraints.taboo.map(String)
        : Array.isArray(taboo)
          ? taboo.map(String)
          : [],
    },
  }
}

/**
 * A profile field that the Schema accepts as one prose string or as a tag list.
 * Both shapes survive here rather than being flattened to whichever one this
 * function happens to expect.
 */
function sanitizeProfileField(value) {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(String)
  return ''
}

export function sanitizeProtagonistPayload(protagonist) {
  if (!protagonist || typeof protagonist !== 'object') return null
  const { id, name, role, aliases, profile } = protagonist
  return {
    ...(id !== undefined ? { id: String(id) } : {}),
    name: typeof name === 'string' ? name : '',
    role: typeof role === 'string' ? role : '',
    aliases: Array.isArray(aliases) ? aliases.map(String) : [],
    profile: {
      appearance: sanitizeProfileField(profile?.appearance),
      personality: Array.isArray(profile?.personality) ? profile.personality.map(String) : [],
      capabilities: Array.isArray(profile?.capabilities) ? profile.capabilities.map(String) : [],
      speech_style: sanitizeProfileField(profile?.speech_style),
    },
  }
}

export function sanitizeItemPayload(item) {
  if (!item || typeof item !== 'object') return null
  const { id, name, tier, category, initial_owner, capabilities, constraints, description, status, aliases } = item
  return {
    ...(id !== undefined ? { id: String(id) } : {}),
    name: typeof name === 'string' ? name : '',
    ...(tier !== undefined ? { tier: String(tier) } : {}),
    ...(category !== undefined ? { category: String(category) } : {}),
    ...(initial_owner !== undefined ? { initial_owner: initial_owner ? String(initial_owner) : null } : {}),
    capabilities: Array.isArray(capabilities) ? capabilities.map(String) : [],
    constraints: Array.isArray(constraints) ? constraints.map(String) : [],
    description: typeof description === 'string' ? description : '',
    ...(status !== undefined ? { status: String(status) } : {}),
    aliases: Array.isArray(aliases) ? aliases.map(String) : [],
  }
}

export function sanitizeArtPayload(art) {
  if (!art || typeof art !== 'object') return null
  const { id, name, tier, practitioners, stages, cost, counter, description, aliases } = art
  return {
    ...(id !== undefined ? { id: String(id) } : {}),
    name: typeof name === 'string' ? name : '',
    ...(tier !== undefined ? { tier: String(tier) } : {}),
    practitioners: Array.isArray(practitioners) ? practitioners.map(String) : [],
    stages: Array.isArray(stages)
      ? stages.map((s) => ({
          stage: Number.isInteger(s?.stage) ? s.stage : 1,
          name: typeof s?.name === 'string' ? s.name : '',
          unlocked_options: typeof s?.unlocked_options === 'string' ? s.unlocked_options : '',
        }))
      : [],
    cost: Array.isArray(cost) ? cost.map(String) : [],
    counter: Array.isArray(counter) ? counter.map(String) : [],
    description: typeof description === 'string' ? description : '',
    aliases: Array.isArray(aliases) ? aliases.map(String) : [],
  }
}

export function sanitizeGrandHookPayload(hook) {
  if (!hook) return null
  if (typeof hook === 'string') {
    return {
      title: hook,
      description: hook,
      priority: 'high',
      category: 'mystery',
      declared_not_planted: true,
    }
  }
  if (typeof hook !== 'object') return null
  const { id, title, description, priority, category, declared_not_planted, related_entity_ids, target } = hook
  return {
    ...(id !== undefined ? { id: String(id) } : {}),
    title: typeof title === 'string' ? title : '',
    description: typeof description === 'string' ? description : '',
    priority: typeof priority === 'string' ? priority : 'high',
    category: typeof category === 'string' ? category : 'mystery',
    declared_not_planted: declared_not_planted === false ? false : true,
    related_entity_ids: Array.isArray(related_entity_ids) ? related_entity_ids.map(String) : [],
    ...(target && typeof target === 'object'
      && (Number.isInteger(target.expected_before_chapter) || Number.isInteger(target.expected_before_volume))
      ? {
        target: {
          ...(Number.isInteger(target.expected_before_chapter) ? { expected_before_chapter: target.expected_before_chapter } : {}),
          ...(Number.isInteger(target.expected_before_volume) ? { expected_before_volume: target.expected_before_volume } : {}),
        },
      }
      : {}),
  }
}

export function sanitizeVolumePlanPayload(volumePlan) {
  if (volumePlan === undefined || volumePlan === null) return null
  if (!Array.isArray(volumePlan)) {
    const error = new Error('volumePlan 必须是数组')
    error.code = 'invalid_volume_plan'
    throw error
  }
  return volumePlan.map((v, i) => {
    if (!v || typeof v !== 'object') {
      const error = new Error('volumePlan 元素必须是对象')
      error.code = 'invalid_volume_plan'
      throw error
    }
    const idx = i + 1
    const { id, order, status, title, summary, narrative_goal, ending_hook, climax_payoff } = v
    let cleanClimax = null
    if (climax_payoff && typeof climax_payoff === 'object') {
      cleanClimax = {
        promise: typeof climax_payoff.promise === 'string' ? climax_payoff.promise : '',
        stakes: typeof climax_payoff.stakes === 'string' ? climax_payoff.stakes : '',
        target_chapter_range: Array.isArray(climax_payoff.target_chapter_range)
          ? climax_payoff.target_chapter_range.filter((n) => Number.isInteger(n))
          : [],
        status: typeof climax_payoff.status === 'string' ? climax_payoff.status : 'active',
      }
    }
    return {
      id: typeof id === 'string' && id ? id : `vol_part_${idx}`,
      order: Number.isInteger(order) ? order : idx,
      status: typeof status === 'string' ? status : (idx === 1 ? 'active' : 'planned'),
      title: typeof title === 'string' ? title : `第${idx}卷`,
      summary: typeof summary === 'string' ? summary : '',
      narrative_goal: typeof narrative_goal === 'string' ? narrative_goal : '',
      ending_hook: typeof ending_hook === 'string' ? ending_hook : '',
      climax_payoff: cleanClimax,
    }
  })
}

export function sanitizeFirstChapterPayload(fc) {
  if (!fc || typeof fc !== 'object') return null
  return {
    title: typeof fc.title === 'string' ? fc.title : undefined,
    follow_goal: typeof fc.follow_goal === 'string' ? fc.follow_goal : undefined,
  }
}

/** Map a thrown error onto the shared failure shape, preserving its exact code. */
function failure(error) {
  const code = error?.code ?? 'scaffold_failed'
  const alreadyExists = /already exists and is not empty/.test(String(error?.message ?? ''))
  return {
    ok: false,
    code: alreadyExists ? 'project_exists' : code,
    error: error?.message ?? '脚手架创建失败',
    ...(error?.issues ? { issues: error.issues } : {}),
  }
}

/**
 * Validate one scaffold payload and, when valid, create the project.
 *
 * This is the single entry point shared by the Host route and the CLI.
 * It never throws for a caller-reachable condition: every failure comes back as
 * `{ ok: false, code, error, issues? }`, so each caller maps one shape onto its
 * own status vocabulary instead of duplicating the mapping rules.
 *
 * @param {object} input - the raw payload, exactly as the route receives it.
 * @param {{workspaceRoot: string}} options - resolved workspace root.
 * @returns {{ok: true, report: object}|{ok: false, code: string, error: string, issues?: Array}} the outcome.
 */
export function runScaffold(input, options) {
  const { workspaceRoot } = options || {}
  const payload = input && typeof input === 'object' ? input : {}
  try {
    if (typeof workspaceRoot !== 'string' || workspaceRoot.length === 0) {
      const error = new Error('runScaffold: workspaceRoot is required')
      error.code = 'scaffold_failed'
      throw error
    }

    const slug = payload.slug
    if (typeof slug !== 'string' || !/^[^/\\]+$/.test(slug)) {
      const error = new Error('slug 必须是单个目录名')
      error.code = 'invalid_slug'
      throw error
    }

    const volumes = Number.isInteger(payload.volumes) ? payload.volumes : 0
    if (volumes < 0) {
      const error = new Error('volumes 必须是非负整数')
      error.code = 'invalid_volumes'
      throw error
    }

    // Containment. `safeScaffoldPath` throws a bare `Error('invalid path')` with
    // no `.code`, so a slug like `..` is reported as `scaffold_failed` — the
    // behaviour the route had before this extraction and the one the tests lock.
    safeScaffoldPath(workspaceRoot, `works/${slug}`)

    const isRichCall = RICH_FIELDS.some((key) => payload[key] !== undefined && payload[key] !== null)
    if (isRichCall && !payload.protagonist) {
      const error = new Error('富载荷创建必须提供主角设定')
      error.code = 'missing_protagonist'
      throw error
    }

    const volumePlan = sanitizeVolumePlanPayload(payload.volumePlan)
    const book = sanitizeBookPayload(payload.book)
    const protagonist = sanitizeProtagonistPayload(payload.protagonist)
    const starterItem = sanitizeItemPayload(payload.starterItem)
    const starterArt = sanitizeArtPayload(payload.starterArt)
    const grandHook = sanitizeGrandHookPayload(payload.grandHook)
    const firstChapter = sanitizeFirstChapterPayload(payload.firstChapter)
    const progression = Array.isArray(payload.progression) ? payload.progression : null

    const report = scaffoldWork({
      workspaceRoot,
      slug,
      title: typeof payload.title === 'string' ? payload.title : undefined,
      volumes,
      overwrite: payload.overwrite === true,
      book,
      protagonist,
      starterItem,
      starterArt,
      grandHook,
      volumePlan,
      firstChapter,
      progression,
    })
    return { ok: true, report }
  } catch (error) {
    return failure(error)
  }
}

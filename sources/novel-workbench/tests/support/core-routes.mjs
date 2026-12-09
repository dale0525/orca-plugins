/**
 * Mount the domain core's Node-style route handlers for tests.
 *
 * The workbench no longer ships a DSH Host plugin shell; the same handlers the
 * standalone server mounts are exercised directly here.
 */

import { CORE_ROUTE_PATHS, createNovelCore } from '../../../../plugins/novel-workbench/runtime/core/src/novel-http-core.mjs'

export const CATALOG_PATH = CORE_ROUTE_PATHS.catalog
export const CONTEXT_PATH = CORE_ROUTE_PATHS.context
export const SCAFFOLD_PATH = CORE_ROUTE_PATHS.scaffold
export const CHAPTERS_PATH = CORE_ROUTE_PATHS.chapters
export const MEDIA_PATH = CORE_ROUTE_PATHS.media
export const FILE_PATH = CORE_ROUTE_PATHS.file
export const JOBS_PATH = CORE_ROUTE_PATHS.jobs
export const CHAT_COMMAND_PATH = CORE_ROUTE_PATHS.chatCommand
export const RESULTS_PATH = CORE_ROUTE_PATHS.productionResult
export const VOICE_BINDINGS_PATH = CORE_ROUTE_PATHS.voiceBindings
export const STORY_INDEX_PATH = CORE_ROUTE_PATHS.storyIndex
export const STORY_LINT_PATH = CORE_ROUTE_PATHS.storyLint
export const UNIT_PROSE_PATH = CORE_ROUTE_PATHS.unitProse
export const CONTINUITY_COMMAND_PATH = CORE_ROUTE_PATHS.continuityCommand
export const STORY_SAVE_PATH = CORE_ROUTE_PATHS.storySave
export const STORY_REVIEW_PATH = CORE_ROUTE_PATHS.review
export const ZHUQUE_PATH = CORE_ROUTE_PATHS.zhuque
export const ACTIVE_PROJECT_PATH = CORE_ROUTE_PATHS.activeProject

/**
 * @param {object} [options] - forwarded to `createNovelCore`.
 * @returns {Map<string, Function>} route path to Node `(req, res)` handler.
 */
export function mountCoreRoutes(options = {}) {
  const core = createNovelCore(options)
  const routes = new Map()
  for (const [name, path] of Object.entries(CORE_ROUTE_PATHS)) {
    routes.set(path, core.handlers[name])
  }
  return routes
}

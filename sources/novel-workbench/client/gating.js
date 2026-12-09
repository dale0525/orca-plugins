// Novel Workbench workbench V2 — workspace gating.
//
// The workbench is only allowed to take over the shell when the current session
// belongs to the Novel Workbench workspace. Every other workspace must render exactly
// like the Orca shell, so this decision runs before any DOM or style side effect.

/**
 * Normalise a path for comparison: strip trailing separators, collapse repeats.
 * @param {unknown} value - candidate path.
 * @returns {string} normalised path, or '' when unusable.
 */
function normalizePath(value) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim().replace(/\/+$/, '')
  return trimmed
}

/**
 * Whether a session working directory lies inside the Novel Workbench workspace root.
 * Accepts the root itself and any descendant (sessions opened inside a work folder).
 * @param {unknown} cwd - session working directory.
 * @param {unknown} root - workspace root reported by the Host.
 * @returns {boolean} true when the session belongs to this workspace.
 */
function isWithinWorkspace(cwd, root) {
  const target = normalizePath(cwd)
  const base = normalizePath(root)
  if (target === '' || base === '') return false
  return target === base || target.startsWith(base + '/')
}

/**
 * Decide whether the workbench should take over the shell.
 * Pure: the caller performs the side effects only when `active` is true.
 * @param {{cwd: unknown, root: unknown, geometry: object|null, anchorsAvailable: boolean,
 *   yielded: boolean, worktableOpen: boolean}} input - decision inputs.
 * @returns {{active: boolean, reason: string}} decision plus a diagnosable reason.
 */
function decideActivation(input) {
  const state = input || {}
  if (state.anchorsAvailable !== true) return { active: false, reason: 'host-anchors-missing' }
  if (state.yielded === true) return { active: false, reason: 'center-claimed' }
  if (state.worktableOpen === false) return { active: false, reason: 'collapsed' }
  if (!isWithinWorkspace(state.cwd, state.root)) return { active: false, reason: 'other-workspace' }
  if (!state.geometry || state.geometry.engage !== true) return { active: false, reason: 'center-too-narrow' }
  return { active: true, reason: 'active' }
}

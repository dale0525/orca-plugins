export function createBufferState({ content, version, source = 'agent' }) {
  if (typeof content !== 'string' || typeof version !== 'string') {
    throw new TypeError('content and version are required strings')
  }
  return {
    content,
    version,
    baseContent: content,
    source,
    dirty: false,
    pendingAgent: null,
    recovery: null,
  }
}

export function markHumanEdit(state, content) {
  if (typeof content !== 'string') throw new TypeError('content must be a string')
  return {
    ...state,
    content,
    source: 'human',
    dirty: content !== state.baseContent,
  }
}

export function applyAgentSnapshot(state, snapshot) {
  if (typeof snapshot?.content !== 'string' || typeof snapshot?.version !== 'string') {
    throw new TypeError('agent snapshot must contain content and version strings')
  }
  if (state.source === 'human' && state.dirty) {
    return {
      ...state,
      pendingAgent: snapshot,
      recovery: state.recovery ?? snapshot,
    }
  }
  return {
    content: snapshot.content,
    version: snapshot.version,
    baseContent: snapshot.content,
    source: 'agent',
    dirty: false,
    pendingAgent: null,
    recovery: null,
  }
}

export function resolveConflict(state, remoteSnapshot) {
  if (typeof remoteSnapshot?.content !== 'string' || typeof remoteSnapshot?.version !== 'string') {
    throw new TypeError('remote snapshot must contain content and version strings')
  }
  return {
    ...state,
    recovery: remoteSnapshot,
    pendingAgent: remoteSnapshot,
  }
}

export function acceptRecovery(state) {
  if (state.recovery === null) return state
  return applyAgentSnapshot(
    { ...state, source: 'agent', dirty: false },
    state.recovery,
  )
}

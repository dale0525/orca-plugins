// One serialisation shared by the Bot diff and the MCP diff: two machines build the same object
// from different insertion orders, and a different key order is not a change.

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Key-order independent JSON, so `{ effort, model }` and `{ model, effort }` compare equal. Two
 * machines build the same options object from different insertion orders; that is not a change.
 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (isObject(value)) {
    const entries = Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    return `{${entries.join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

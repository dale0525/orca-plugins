
// Node card metrics, shared by the layout algorithm and the culling test.
const NODE_WIDTH = 320

const NODE_MIN_HEIGHT = 96


/**
 * The bounding box of a set of world-space rectangles.
 * @param {Array<{x: number, y: number, width: number, height: number}>} rects - boxes.
 * @returns {{x: number, y: number, width: number, height: number}|null} bounds, or null.
 */
function boundsOfRects(rects) {
  const list = Array.isArray(rects) ? rects : []
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const rect of list) {
    if (!rect) continue
    const x = Number(rect.x)
    const y = Number(rect.y)
    const width = Math.max(0, Number(rect.width) || 0)
    const height = Math.max(0, Number(rect.height) || 0)
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x + width > maxX) maxX = x + width
    if (y + height > maxY) maxY = y + height
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

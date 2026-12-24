// Zero-dependency QR Code encoder (byte mode, versions 1–10, ECC L/M) rendering a crisp inline
// SVG for the mobile board's plain-URL QR code. Pure and deterministic: no DOM, no npm packages.

export type QrEcc = 'L' | 'M'

export type QrRenderOptions = {
  ecc?: QrEcc
  moduleSize?: number
  quietZone?: number
  dark?: string
  light?: string
}

type BlockSpec = { ec: number; groups: [count: number, data: number][] }

// RS block structure per version (L/M only), from ISO/IEC 18004 table 9.
const QR_BLOCKS: Record<QrEcc, Record<number, BlockSpec>> = {
  L: {
    1: { ec: 7, groups: [[1, 19]] },
    2: { ec: 10, groups: [[1, 34]] },
    3: { ec: 15, groups: [[1, 55]] },
    4: { ec: 20, groups: [[1, 80]] },
    5: { ec: 26, groups: [[1, 108]] },
    6: { ec: 18, groups: [[2, 68]] },
    7: { ec: 20, groups: [[2, 78]] },
    8: { ec: 24, groups: [[2, 97]] },
    9: { ec: 30, groups: [[2, 116]] },
    10: { ec: 18, groups: [[2, 68], [2, 69]] },
  },
  M: {
    1: { ec: 10, groups: [[1, 16]] },
    2: { ec: 16, groups: [[1, 28]] },
    3: { ec: 26, groups: [[1, 44]] },
    4: { ec: 18, groups: [[2, 32]] },
    5: { ec: 24, groups: [[2, 43]] },
    6: { ec: 16, groups: [[4, 27]] },
    7: { ec: 18, groups: [[4, 31]] },
    8: { ec: 22, groups: [[2, 38], [2, 39]] },
    9: { ec: 22, groups: [[3, 36], [2, 37]] },
    10: { ec: 26, groups: [[4, 43], [1, 44]] },
  },
}

const ALIGNMENT_POSITIONS: Record<number, number[]> = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
}

const MAX_VERSION = 10

const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let value = 1
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = value
    GF_LOG[value] = i
    value <<= 1
    if (value & 0x100) value ^= 0x11d
  }
  for (let i = 255; i < 512; i += 1) GF_EXP[i] = GF_EXP[i - 255]!
}

function gfMul(left: number, right: number): number {
  if (left === 0 || right === 0) return 0
  return GF_EXP[GF_LOG[left]! + GF_LOG[right]!]!
}

function rsGenerator(degree: number): number[] {
  let poly = [1]
  for (let i = 0; i < degree; i += 1) {
    const next = new Array<number>(poly.length + 1).fill(0)
    for (let j = 0; j < poly.length; j += 1) {
      next[j] = (next[j] ?? 0) ^ poly[j]!
      next[j + 1] = (next[j + 1] ?? 0) ^ gfMul(poly[j]!, GF_EXP[i]!)
    }
    poly = next
  }
  return poly
}

function rsRemainder(data: readonly number[], degree: number): number[] {
  const generator = rsGenerator(degree)
  const rem = new Array<number>(degree).fill(0)
  for (const byte of data) {
    const factor = byte ^ rem[0]!
    rem.shift()
    rem.push(0)
    for (let i = 0; i < degree; i += 1) {
      rem[i] = (rem[i] ?? 0) ^ gfMul(generator[i + 1]!, factor)
    }
  }
  return rem
}

function totalDataCodewords(spec: BlockSpec): number {
  return spec.groups.reduce((sum, [count, data]) => sum + count * data, 0)
}

function dataBlockLengths(spec: BlockSpec): number[] {
  const lengths: number[] = []
  for (const [count, data] of spec.groups) {
    for (let i = 0; i < count; i += 1) lengths.push(data)
  }
  return lengths
}

function encodeDataBits(bytes: Uint8Array, version: number, dataCodewords: number): number[] {
  const capacity = dataCodewords * 8
  const bits: number[] = []
  const push = (value: number, length: number): void => {
    for (let i = length - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1)
  }
  push(0b0100, 4) // byte mode
  push(bytes.length, version <= 9 ? 8 : 16)
  for (const byte of bytes) push(byte, 8)
  if (bits.length > capacity) throw new Error('二维码内容过长，超出当前版本容量')
  const terminator = Math.min(4, capacity - bits.length)
  for (let i = 0; i < terminator; i += 1) bits.push(0)
  while (bits.length % 8 !== 0) bits.push(0)
  const codewords: number[] = []
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0
    for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bits[i + j]!
    codewords.push(byte)
  }
  const pads = [0xec, 0x11]
  let padIndex = 0
  while (codewords.length < dataCodewords) {
    codewords.push(pads[padIndex % 2]!)
    padIndex += 1
  }
  const out: number[] = []
  for (const byte of codewords) {
    for (let i = 7; i >= 0; i -= 1) out.push((byte >>> i) & 1)
  }
  return out
}

function interleaveCodewords(data: readonly number[], spec: BlockSpec): number[] {
  const lengths = dataBlockLengths(spec)
  const dataBlocks: number[][] = []
  const ecBlocks: number[][] = []
  let offset = 0
  for (const length of lengths) {
    const block = data.slice(offset, offset + length)
    offset += length
    dataBlocks.push(block)
    ecBlocks.push(rsRemainder(block, spec.ec))
  }
  const out: number[] = []
  const maxData = Math.max(...lengths)
  for (let i = 0; i < maxData; i += 1) {
    for (const block of dataBlocks) {
      if (i < block.length) out.push(block[i]!)
    }
  }
  for (let i = 0; i < spec.ec; i += 1) {
    for (const block of ecBlocks) out.push(block[i]!)
  }
  return out
}

function formatBits(ecc: QrEcc, mask: number): number {
  const eccBits = ecc === 'L' ? 1 : 0 // L=01, M=00 in the 2-bit ECC indicator
  const data = (eccBits << 3) | mask
  let rem = data
  for (let i = 0; i < 10; i += 1) rem = (rem << 1) ^ ((rem >>> 9) * 0x537)
  return ((data << 10) | rem) ^ 0x5412
}

function versionBits(version: number): number {
  let rem = version
  for (let i = 0; i < 12; i += 1) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25)
  return (version << 12) | rem
}

class QrMatrix {
  readonly size: number
  readonly modules: boolean[][]
  readonly isFunction: boolean[][]

  constructor(version: number) {
    this.size = 17 + 4 * version
    this.modules = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false))
    this.isFunction = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false))
  }

  setFunction(x: number, y: number, dark: boolean): void {
    if (x < 0 || y < 0 || x >= this.size || y >= this.size) return
    this.modules[y]![x] = dark
    this.isFunction[y]![x] = true
  }

  drawFinder(cx: number, cy: number): void {
    for (let dy = -4; dy <= 4; dy += 1) {
      for (let dx = -4; dx <= 4; dx += 1) {
        const dist = Math.max(Math.abs(dx), Math.abs(dy))
        this.setFunction(cx + dx, cy + dy, dist !== 2 && dist !== 4)
      }
    }
  }

  drawFunctionPatterns(version: number, ecc: QrEcc): void {
    const { size } = this
    // Timing patterns first; finder patterns overwrite their intersections.
    for (let i = 0; i < size; i += 1) {
      this.setFunction(6, i, i % 2 === 0)
      this.setFunction(i, 6, i % 2 === 0)
    }
    this.drawFinder(3, 3)
    this.drawFinder(size - 4, 3)
    this.drawFinder(3, size - 4)

    const centers = ALIGNMENT_POSITIONS[version] ?? []
    for (const cx of centers) {
      for (const cy of centers) {
        if (
          (cx === 6 && cy === 6) ||
          (cx === 6 && cy === size - 7) ||
          (cx === size - 7 && cy === 6)
        ) {
          continue
        }
        for (let dy = -2; dy <= 2; dy += 1) {
          for (let dx = -2; dx <= 2; dx += 1) {
            const dist = Math.max(Math.abs(dx), Math.abs(dy))
            this.setFunction(cx + dx, cy + dy, dist !== 1)
          }
        }
      }
    }

    this.drawFormatBits(ecc, 0)
    if (version >= 7) {
      const bits = versionBits(version)
      for (let i = 0; i < 18; i += 1) {
        const dark = ((bits >>> i) & 1) !== 0
        const a = size - 11 + (i % 3)
        const b = Math.floor(i / 3)
        this.setFunction(a, b, dark)
        this.setFunction(b, a, dark)
      }
    }
  }

  drawFormatBits(ecc: QrEcc, mask: number): void {
    const bits = formatBits(ecc, mask)
    const { size } = this
    const bit = (i: number): boolean => ((bits >>> i) & 1) !== 0
    for (let i = 0; i <= 5; i += 1) this.setFunction(8, i, bit(i))
    this.setFunction(8, 7, bit(6))
    this.setFunction(8, 8, bit(7))
    this.setFunction(7, 8, bit(8))
    for (let i = 9; i < 15; i += 1) this.setFunction(14 - i, 8, bit(i))
    for (let i = 0; i < 8; i += 1) this.setFunction(size - 1 - i, 8, bit(i))
    for (let i = 8; i < 15; i += 1) this.setFunction(8, size - 15 + i, bit(i))
    // Always-dark module.
    this.setFunction(8, size - 8, true)
  }

  drawCodewords(dataBits: readonly number[]): void {
    const { size } = this
    let index = 0
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5
      for (let vert = 0; vert < size; vert += 1) {
        for (let j = 0; j < 2; j += 1) {
          const x = right - j
          const upward = ((right + 1) & 2) === 0
          const y = upward ? size - 1 - vert : vert
          if (this.isFunction[y]![x]) continue
          if (index < dataBits.length) {
            this.modules[y]![x] = dataBits[index] === 1
            index += 1
          }
        }
      }
    }
  }

  applyMask(mask: number): void {
    const { size } = this
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        if (this.isFunction[y]![x]) continue
        let invert = false
        switch (mask) {
          case 0:
            invert = (x + y) % 2 === 0
            break
          case 1:
            invert = y % 2 === 0
            break
          case 2:
            invert = x % 3 === 0
            break
          case 3:
            invert = (x + y) % 3 === 0
            break
          case 4:
            invert = (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0
            break
          case 5:
            invert = ((x * y) % 2) + ((x * y) % 3) === 0
            break
          case 6:
            invert = (((x * y) % 2) + ((x * y) % 3)) % 2 === 0
            break
          default:
            invert = (((x + y) % 2) + ((x * y) % 3)) % 2 === 0
            break
        }
        if (invert) this.modules[y]![x] = !this.modules[y]![x]
      }
    }
  }

  cloneModules(): boolean[][] {
    return this.modules.map((row) => [...row])
  }

  penalty(): number {
    const { size, modules } = this
    let score = 0
    // Rule 1: runs of 5+ same-colour modules in a row or column.
    for (let y = 0; y < size; y += 1) {
      let run = 1
      for (let x = 1; x < size; x += 1) {
        if (modules[y]![x] === modules[y]![x - 1]) {
          run += 1
        } else {
          if (run >= 5) score += 3 + (run - 5)
          run = 1
        }
      }
      if (run >= 5) score += 3 + (run - 5)
    }
    for (let x = 0; x < size; x += 1) {
      let run = 1
      for (let y = 1; y < size; y += 1) {
        if (modules[y]![x] === modules[y - 1]![x]) {
          run += 1
        } else {
          if (run >= 5) score += 3 + (run - 5)
          run = 1
        }
      }
      if (run >= 5) score += 3 + (run - 5)
    }
    // Rule 2: 2x2 same-colour blocks.
    for (let y = 0; y < size - 1; y += 1) {
      for (let x = 0; x < size - 1; x += 1) {
        const color = modules[y]![x]
        if (
          color === modules[y]![x + 1] &&
          color === modules[y + 1]![x] &&
          color === modules[y + 1]![x + 1]
        ) {
          score += 3
        }
      }
    }
    // Rule 3: finder-like patterns 10111010000 / 00001011101.
    const patternA = [true, false, true, true, true, false, true, false, false, false, false]
    const patternB = [false, false, false, false, true, false, true, true, true, false, true]
    const matchesAt = (line: boolean[], start: number, pattern: boolean[]): boolean => {
      for (let i = 0; i < pattern.length; i += 1) {
        if (line[start + i] !== pattern[i]) return false
      }
      return true
    }
    for (let y = 0; y < size; y += 1) {
      const row = modules[y]!
      for (let x = 0; x <= size - 11; x += 1) {
        if (matchesAt(row, x, patternA) || matchesAt(row, x, patternB)) score += 40
      }
    }
    for (let x = 0; x < size; x += 1) {
      const column = modules.map((row) => row[x]!)
      for (let y = 0; y <= size - 11; y += 1) {
        if (matchesAt(column, y, patternA) || matchesAt(column, y, patternB)) score += 40
      }
    }
    // Rule 4: dark-module balance.
    let dark = 0
    for (const row of modules) {
      for (const cell of row) if (cell) dark += 1
    }
    const total = size * size
    const percent = (dark * 100) / total
    score += Math.floor(Math.abs(percent - 50) / 5) * 10
    return score
  }
}

function encodeQr(text: string, ecc: QrEcc): boolean[][] {
  if (typeof text !== 'string') throw new Error('二维码内容必须是字符串')
  if (text.length === 0) throw new Error('二维码内容不能为空')
  const bytes = new TextEncoder().encode(text)
  let version = 0
  let spec: BlockSpec | null = null
  for (let candidate = 1; candidate <= MAX_VERSION; candidate += 1) {
    const candidateSpec = QR_BLOCKS[ecc][candidate]
    if (!candidateSpec) continue
    const capacityBits = totalDataCodewords(candidateSpec) * 8
    const neededBits = 4 + (candidate <= 9 ? 8 : 16) + bytes.length * 8
    if (neededBits <= capacityBits) {
      version = candidate
      spec = candidateSpec
      break
    }
  }
  if (!spec || version === 0) {
    const maxVersion10 = QR_BLOCKS[ecc][MAX_VERSION]!
    const maxBytes = Math.floor((totalDataCodewords(maxVersion10) * 8 - 4 - 16) / 8)
    throw new Error(
      `二维码内容过长（${bytes.length} 字节），当前纠错等级 ${ecc} 最多支持 ${maxBytes} 字节（版本 10）`,
    )
  }
  const dataCodewords = totalDataCodewords(spec)
  const dataBits = encodeDataBits(bytes, version, dataCodewords)
  // Convert data bits into codewords before block interleaving.
  const dataCodewordBytes: number[] = []
  for (let i = 0; i < dataBits.length; i += 8) {
    let byte = 0
    for (let j = 0; j < 8; j += 1) byte = (byte << 1) | dataBits[i + j]!
    dataCodewordBytes.push(byte)
  }
  const codewords = interleaveCodewords(dataCodewordBytes, spec)
  const bits: number[] = []
  for (const byte of codewords) {
    for (let i = 7; i >= 0; i -= 1) bits.push((byte >>> i) & 1)
  }
  let best: { modules: boolean[][]; score: number } | null = null
  for (let mask = 0; mask < 8; mask += 1) {
    const matrix = new QrMatrix(version)
    matrix.drawFunctionPatterns(version, ecc)
    matrix.drawCodewords(bits)
    matrix.drawFormatBits(ecc, mask)
    matrix.applyMask(mask)
    const score = matrix.penalty()
    if (!best || score < best.score) best = { modules: matrix.cloneModules(), score }
  }
  return best!.modules
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/** Render `text` as a complete standalone `<svg>` QR code (byte mode, versions 1–10). */
export function renderQrSvg(text: string, options: QrRenderOptions = {}): string {
  const ecc: QrEcc = options.ecc ?? 'M'
  if (ecc !== 'L' && ecc !== 'M') throw new Error(`不支持的二维码纠错等级：${String(ecc)}`)
  const moduleSize = options.moduleSize ?? 4
  const quietZone = options.quietZone ?? 2
  const dark = options.dark ?? '#111827'
  const light = options.light ?? '#ffffff'
  if (typeof moduleSize !== 'number' || !Number.isFinite(moduleSize) || moduleSize <= 0) {
    throw new Error('二维码 moduleSize 必须是大于 0 的数字')
  }
  if (typeof quietZone !== 'number' || !Number.isInteger(quietZone) || quietZone < 0) {
    throw new Error('二维码 quietZone 必须是非负整数')
  }
  const modules = encodeQr(text, ecc)
  const size = modules.length
  const total = size + quietZone * 2
  const pixel = total * moduleSize
  const pathParts: string[] = []
  for (let y = 0; y < size; y += 1) {
    let x = 0
    while (x < size) {
      if (!modules[y]![x]) {
        x += 1
        continue
      }
      let run = 1
      while (x + run < size && modules[y]![x + run]) run += 1
      pathParts.push(`M${x + quietZone} ${y + quietZone}h${run}v1h-${run}z`)
      x += run
    }
  }
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${pixel}" height="${pixel}" shape-rendering="crispEdges" role="img" aria-label="二维码">`,
    `<rect width="${total}" height="${total}" fill="${escapeAttr(light)}"/>`,
    `<path d="${pathParts.join('')}" fill="${escapeAttr(dark)}"/>`,
    '</svg>',
  ].join('')
}

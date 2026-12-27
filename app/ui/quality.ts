const side = 96
const count = side * side
const clamp = (v: number) => Math.max(0, Math.min(1, v))

// 8×8 block means, compared against the global mean and both neighbours.
// The colour prefix keeps unrelated flat designs with the same layout apart.
function fingerprint(y: Float32Array, mean: number, colour: number[]) {
  const blocks = new Float32Array(64)
  const miniature = new Float32Array(256)
  for (let row = 0; row < side; row++) {
    for (let x = 0; x < side; x++) {
      blocks[Math.floor(row / 12) * 8 + Math.floor(x / 12)] += y[row * side + x] / 144
      miniature[Math.floor(row / 6) * 16 + Math.floor(x / 6)] += y[row * side + x]
    }
  }
  let hash = colour
    .map((v) =>
      Math.round(v / count)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')
  let bits = 0
  let word = 0
  function bit(set: boolean) {
    word = (word << 1) | Number(set)
    if (++bits === 4) {
      hash += word.toString(16)
      bits = word = 0
    }
  }
  for (let i = 0; i < blocks.length; i++) {
    bit(blocks[i] > mean)
    if (i % 8 !== 7) bit(blocks[i] > blocks[i + 1] + 2)
    if (i < 56) bit(blocks[i] > blocks[i + 8] + 2)
  }
  // Four bits per sample suffice for a second pass on shifted or cropped art.
  for (const value of miniature) hash += Math.round(value / (36 * 17)).toString(16)
  return hash
}

// Compare the overlapping 16×16 luminance maps after a small translation.
// Normalized correlation tolerates differences in exposure between editions.
function sameLayout(a: string, b: string) {
  const left = Array.from(a.slice(50), (digit) => parseInt(digit, 16))
  const right = Array.from(b.slice(50), (digit) => parseInt(digit, 16))
  for (const dy of [0, -1, 1]) {
    for (const dx of [0, -1, 1]) {
      let x = 0,
        y = 0,
        xx = 0,
        yy = 0,
        xy = 0
      const n = (16 - Math.abs(dx)) * (16 - Math.abs(dy))
      for (let row = Math.max(0, -dy); row < Math.min(16, 16 - dy); row++) {
        for (let col = Math.max(0, -dx); col < Math.min(16, 16 - dx); col++) {
          const u = left[row * 16 + col]
          const v = right[(row + dy) * 16 + col + dx]
          x += u
          y += v
          xx += u * u
          yy += v * v
          xy += u * v
        }
      }
      const varianceA = xx - (x * x) / n
      const varianceB = yy - (y * y) / n
      // Flat backgrounds alone are not enough evidence for a match.
      if (Math.min(varianceA, varianceB) < n * 1.5) continue
      if (xy - (x * y) / n > 0.89 * Math.sqrt(varianceA * varianceB)) return true
    }
  }
  return false
}

export function nearDuplicate(a: string, b: string): boolean {
  const valid = /^[a-f0-9]{50}(?:[a-f0-9]{256})?$/
  if (!valid.test(a) || !valid.test(b)) return false
  let colour = 0
  for (let i = 0; i < 6; i += 2) {
    colour += Math.abs(parseInt(a.slice(i, i + 2), 16) - parseInt(b.slice(i, i + 2), 16))
  }
  if (colour > 90) return false
  let distance = 0
  for (let i = 6; i < 50; i++) {
    let diff = parseInt(a[i], 16) ^ parseInt(b[i], 16)
    while (diff) {
      diff &= diff - 1
      if (++distance > 68) return false
    }
  }
  if (distance <= (colour < 45 ? 29 : 18)) return true
  return colour < 70 && a.length === 306 && b.length === 306 && sameLayout(a, b)
}

// Only flag near-continuous light/dark gutters with contrasting content on
// both sides. A broad white margin or a change of colour alone is insufficient.
function gutters(y: Float32Array, vertical: boolean) {
  const step = vertical ? 1 : side
  const stride = vertical ? side : 1
  let lines = 0
  let fullCentre = false
  for (const centre of [32, 48, 64]) {
    let best = 0
    for (let offset = centre - 3; offset <= centre + 3; offset++) {
      let light = 0
      let dark = 0
      let contrast = 0
      for (let i = 0; i < side; i++) {
        const index = offset * step + i * stride
        const v = y[index]
        if (v > 238) light++
        else if (v < 17) dark++
        if (Math.abs(y[index - step * 4] - v) > 44 && Math.abs(y[index + step * 4] - v) > 44) contrast++
      }
      if (Math.max(light, dark) >= 92) best = Math.max(best, contrast)
    }
    if (best >= 59) lines++
    if (centre === 48 && best >= 92) fullCentre = true
  }
  return { lines, fullCentre }
}

export function assessImage(
  width: number,
  height: number,
  pixels: Uint8ClampedArray,
  category: string,
): { quality: number; hash: string; reason?: string } {
  if (![width, height].every((n) => Number.isFinite(n) && n > 0) || pixels.length !== count * 4) {
    return { quality: 0, hash: '', reason: '无法读取图片尺寸或像素' }
  }
  const ratio = width / height
  const music = category === '音乐'
  const game = category === '游戏'
  const art = /艺术|绘画|油画|画作|水彩|美术|雕塑|版画|摄影|书法/.test(category)
  const book = category === '小说' || category === '漫画'
  const square = (music || game || art) && ratio >= 0.87
  const minimumHeight = square ? 300 : book ? 425 : 450
  if (width < 300 || height < minimumHeight) {
    return { quality: 0, hash: '', reason: '分辨率不足，至少需要 300 × ' + minimumHeight + ' 像素' }
  }
  if (ratio < (music ? 0.62 : 0.49) || ratio > (art ? 1.24 : music || game ? 1.13 : 0.91)) {
    return { quality: 0, hash: '', reason: '图片宽高比不适合作为封面' }
  }

  // Composite transparent pixels over white before measuring structure.
  const y = new Float32Array(count)
  const colour = [0, 0, 0]
  let sum = 0,
    squares = 0,
    white = 0,
    black = 0
  for (let i = 0; i < count; i++) {
    const p = i * 4
    const alpha = pixels[p + 3] / 255
    const fill = 255 * (1 - alpha)
    const r = pixels[p] * alpha + fill
    const g = pixels[p + 1] * alpha + fill
    const b = pixels[p + 2] * alpha + fill
    colour[0] += r
    colour[1] += g
    colour[2] += b
    const v = (54 * r + 183 * g + 19 * b) / 256
    y[i] = v
    sum += v
    squares += v * v
    if (v >= 249) white++
    if (v <= 6) black++
  }
  const mean = sum / count
  const spread = Math.sqrt(Math.max(0, squares / count - mean * mean))
  const hash = fingerprint(y, mean, colour)
  const reject = (reason: string) => ({ quality: 0, hash, reason })
  const clipped = Math.max(white, black) / count
  if (clipped > 0.998 || spread < 3) return reject('图片接近空白或纯色')

  // RMS of the discrete Laplacian on the fixed-size sample. Isolated crisp
  // lettering can carry a sparse book cover even if most of it is near black.
  let energy = 0,
    peak = 0
  for (let row = 1; row < side - 1; row++) {
    for (let x = 1; x < side - 1; x++) {
      const i = row * side + x
      const edge = 4 * y[i] - y[i - 1] - y[i + 1] - y[i - side] - y[i + side]
      energy += edge * edge
      peak = Math.max(peak, Math.abs(edge))
    }
  }
  const detail = Math.sqrt(energy) / (side - 2)
  if (clipped > 0.97 && detail < 11 && peak < 95) return reject(white > black ? '图片明显过曝' : '图片过暗')
  if (detail < 6 && peak < 75) return reject('图片模糊，缺少清晰细节')
  const rows = gutters(y, false)
  const columns = gutters(y, true)
  if (rows.lines + columns.lines >= 2 || (!art && !music && (rows.fullCentre || columns.fullCentre))) {
    return reject('存在明显分割线，可能是多图拼贴')
  }

  // Resolution gains taper off above approximately 900 × 1350. Do not let
  // texture alone outweigh aspect ratio or prefer a collage for its sharp edges.
  const resolution = clamp(Math.log2((width * height) / (300 * minimumHeight)) / 3.2)
  const target = music || (art && square) ? 1 : 0.704
  const mismatch = Math.abs(Math.log(ratio / target))
  const score =
    52 +
    24 * resolution +
    16 * clamp((detail - 5) / 35) +
    8 * clamp(spread / 42) -
    44 * mismatch -
    8 * clamp((clipped - 0.75) / 0.25)
  return { quality: Math.round(100 * clamp(score / 100)), hash }
}

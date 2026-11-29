// Upper-sky clouds for the towers screensaver: a pure, deterministic multi-octave 2D value-noise
// field in world columns, stretched wide, drifting right with two-layer parallax and slowly
// domain-warped over time so cloud banks billow, fray and reshape rather than sliding rigidly.
//
// Drawn only into empty (`null`) sky cells in the top ~46% of above-ground rows, with a smooth
// vertical feather envelope peaking around 11%-26% of `groundRow` and tapering to nothing at the
// top edge and well above street level. Pre-cached `{ char, rgb }` cells keep per-frame allocations
// at zero.

const SCALE_X = 26          // horizontal cloud bank wavelength in world columns
const SCALE_Y = 5.5         // vertical cloud bank thickness in rows
const DRIFT_MAIN = 0.95     // cols/sec rightward drift of the primary cloud layer
const DRIFT_WARP = 0.55     // cols/sec rightward drift of the secondary/warp layer (parallax)
const BOIL_RATE = 0.022     // rad/units per sec of slow internal morphing
const SKY_BAND_BOTTOM = 0.46 // fraction of groundRow where the cloud envelope reaches zero
const THRESHOLD = 0.385     // field cutoff so ~35%-50% of the upper sky band holds clouds

const DEBRIS_CHARS_CLOUD = [
  ['.', [38, 62, 88]],
  ['·', [48, 78, 110]],
  ['·', [58, 94, 130]],
  ['░', [68, 108, 148]],
  ['░', [92, 142, 190]],
  ['░', [114, 166, 212]],
  ['▒', [138, 188, 230]],
  ['▒', [164, 208, 242]],
  ['▒', [186, 222, 250]],
  ['▓', [208, 235, 255]],
]

/** Pre-cached `{ char, rgb }` cells from wispy outer fringe (0) to bright ice-blue core (9). */
export const CLOUD_PALETTE = Object.freeze(
  DEBRIS_CHARS_CLOUD.map(([char, rgb]) => Object.freeze({ char, rgb: Object.freeze(rgb) }))
)

const smoothstep = t => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t)

/** Deterministic 2D integer lattice hash in [0, 1). */
function hash2D (ix, iy, seed) {
  let h = (Math.imul(ix | 0, 374761393) + Math.imul(iy | 0, 668265263) + Math.imul(seed | 0, 1442695041)) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/** Smooth 2D value noise in [0, 1) with cubic smoothstep interpolation. */
function valueNoise2D (x, y, seed) {
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const sx = smoothstep(x - ix)
  const sy = smoothstep(y - iy)
  const n00 = hash2D(ix, iy, seed)
  const n10 = hash2D(ix + 1, iy, seed)
  const n01 = hash2D(ix, iy + 1, seed)
  const n11 = hash2D(ix + 1, iy + 1, seed)
  const nx0 = n00 + (n10 - n00) * sx
  const nx1 = n01 + (n11 - n01) * sx
  return nx0 + (nx1 - nx0) * sy
}

/** 4-octave fractal Brownian motion in [0, 1). */
function fbm (u, v, seed) {
  return (
    0.52 * valueNoise2D(u, v, seed) +
    0.26 * valueNoise2D(u * 2.03 + 13.7, v * 2.03 + 5.3, seed + 17) +
    0.14 * valueNoise2D(u * 4.07 + 29.1, v * 4.07 + 11.9, seed + 43) +
    0.08 * valueNoise2D(u * 8.15 + 53.4, v * 8.15 + 23.6, seed + 89)
  )
}

/**
 * Smooth bell/feather envelope across the upper sky:
 * 0 at row 0, peaking across ~11%..26% of `groundRow`, and tapering smoothly to 0 by `0.46 * groundRow`.
 */
function skyEnvelope (y, groundRow, altShift) {
  if (y <= 0 || groundRow < 6) return 0
  const yn = y / groundRow + altShift
  if (yn <= 0 || yn >= SKY_BAND_BOTTOM) return 0
  if (yn < 0.11) return smoothstep(yn / 0.11)
  if (yn <= 0.26) return 1
  return smoothstep((SKY_BAND_BOTTOM - yn) / (SKY_BAND_BOTTOM - 0.26))
}

/**
 * Evaluates a single sky position `(worldCol, y)` at world time `t`, returning a pre-cached
 * `{ char, rgb }` cloud cell or `null` for clear night sky.
 */
export function cloudCellAt (worldCol, y, groundRow, t = 0, cloudSeed = 0) {
  if (y <= 0 || groundRow < 6) return null
  const maxRow = Math.round(groundRow * SKY_BAND_BOTTOM)
  if (y > maxRow) return null

  const phase = t * BOIL_RATE
  const u1 = (worldCol - t * DRIFT_MAIN) / SCALE_X
  const v1 = y / SCALE_Y
  const u2 = (worldCol - t * DRIFT_WARP) / (SCALE_X * 0.78)
  const v2 = y / (SCALE_Y * 0.88)

  // Subtle horizontal altitude undulation so cloud bottoms/tops billow rather than aligning to one row
  const altUndulate = (valueNoise2D(u2 * 0.6 + 7.1, 1.7 + phase * 0.35, cloudSeed + 401) - 0.5) * 0.05
  const env = skyEnvelope(y, groundRow, altUndulate)
  if (env <= 0.02) return null

  const warpX = (valueNoise2D(u2 + Math.cos(phase) * 1.35, v2 + Math.sin(phase) * 1.35, cloudSeed + 101) - 0.5) * 0.9
  const warpY = (valueNoise2D(u2 - Math.sin(phase * 0.85) * 1.35 + 19.3, v2 + Math.cos(phase * 0.85) * 1.35 + 8.7, cloudSeed + 211) - 0.5) * 0.8

  const n1 = fbm(u1 + warpX, v1 + warpY, cloudSeed)
  const n2 = fbm(u2 * 1.15 - warpY * 0.55, v2 * 1.15 + phase * 0.95, cloudSeed + 307)
  const raw = n1 * 0.68 + n2 * 0.32

  // Stretch value-noise fBm contrast around 0.5 so banks have both clear gaps and dense cores
  const shaped = Math.max(0, Math.min(1, 0.52 + (raw - 0.5) * 2.75))
  const field = shaped * env
  if (field <= THRESHOLD) return null

  const density = Math.min(1, (field - THRESHOLD) / (1 - THRESHOLD))
  const idx = Math.min(CLOUD_PALETTE.length - 1, Math.floor(density * CLOUD_PALETTE.length))
  return CLOUD_PALETTE[idx]
}

/**
 * Fills pale-blue clouds into open (`null`) sky cells of `grid` in the upper sky band.
 */
export function applyClouds (grid, { col0, cols, rows, groundRow, t = 0, cloudSeed = 0 }) {
  if (groundRow < 6 || rows <= 0 || cols <= 0) return
  const maxRow = Math.min(rows - 1, Math.round(groundRow * SKY_BAND_BOTTOM))
  for (let y = 1; y <= maxRow; y++) {
    const rowOffset = y * cols
    for (let x = 0; x < cols; x++) {
      const idx = rowOffset + x
      if (grid[idx] !== null) continue
      const cell = cloudCellAt(col0 + x, y, groundRow, t, cloudSeed)
      if (cell !== null) grid[idx] = cell
    }
  }
}

// Turns a slice of the towers world into a grid of cells for one screen, cols * rows, row by row
// (matching what src/core/frame.mjs's gridToAnsi expects). A pure function of its input, like the
// slime-saver compositor: the world only knows which cells of a tower are destroyed; everything about
// how it *looks* — corner pillars, floor ledges, windows, a door, the raw unfinished course at the
// top, the roof (and, for a gun emplacement, its turret, muzzle flash and the shell or round it
// fires), a crater's rough rim, and the underground bunker (or its rot) — is decided here.

import { parseColor } from '../core/color.mjs'

const HEAD = 'o'
const BODY = 'A'
const CARRY = '◆' // a tiny block, carried above a builder's head while it places one
const PERSON_COLOR = '#e8d9b5'

const PILLAR = '║'      // corner column
const LEDGE = '─'       // the line between floors
const WINDOW_LIT = '▪'  // a lit window
const WALL_A = '▒'      // wall texture, two shades so courses of brick read as a texture, not a block
const WALL_B = '▓'
const RAW_COURSE = '░'  // the freshly placed, not yet "finished" top row: scaffolding
const DOOR = '∩'        // ground floor entrance
const PARAPET = '▀'     // the finished roof line
const ANTENNA = '┬'     // an aerial at the roof's centre, on an ordinary tower
const CANNON_CHARGE = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'] // a cannon's own roof marking, recharging toward its next shot
const MG_TURRET = '≡'     // a machine gun's
const CANNON_ACCENT = '#ff5a3c'
const CANNON_READY_ACCENT = '#ffe08a' // fully charged, about to fire
const MG_ACCENT = '#ffb23c'
const RUBBLE = '▄'        // a crater's rough rim
const RUBBLE_COLOR = '#3a2418'
const MUZZLE_FLASH = '✱'
const IMPACT_FLASH = '✳'
const CANNONBALL = '●'
const MG_ROUND = '•'
const INTERCEPTOR_ROUND = '✕'
const DRONE_CHAR = '✈'
const SPARK = '✺'
const CANNONBALL_COLOR = '#ff6a3c'
const MG_ROUND_COLOR = '#ffe08a'
const INTERCEPTOR_COLOR = '#ffffff'
const DRONE_COLOR = '#cfd8dc'
const SPARK_COLOR = '#ffe08a'

const SOIL_A = '.'
const SOIL_B = '`'
const SOIL_COLOR = '#4a3621'
const SHAFT_FLOOR = '='
const ROT_ALIVE = '▓'
const ROT_COLOR = '#5a6b3f'

const FLOOR_HEIGHT = 3 // rows per floor: a ledge, a row of windows, a row of plain wall

const toHex = n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')
/** Lightens (factor > 1) or darkens (factor < 1) a CSS colour; the colour unchanged if it cannot be parsed. */
const shade = (css, factor) => {
  const rgb = parseColor(css)
  return rgb ? `#${rgb.map(c => toHex(c * factor)).join('')}` : css
}

/** Whether a destroyed cell sits on the rough edge of its crater (next to still-standing material), rather than deep inside it. */
function isRim (site, dx, row) {
  const solid = (x, y) => x >= 0 && x < site.width && y >= 0 && y < site.height && !site.destroyed[x + y * site.width]
  return solid(dx - 1, row) || solid(dx + 1, row) || solid(dx, row - 1) || solid(dx, row + 1)
}

/** One cell of a tower's facade, `row` rows up from the ground. A crater (see world.mjs's carve) always wins: the roofline itself never moves. */
function towerCell (site, dim, lit, dx, row) {
  if (site.destroyed[dx + row * site.width]) return isRim(site, dx, row) ? { char: RUBBLE, color: RUBBLE_COLOR } : null

  const atTop = row === site.height - 1
  const finished = site.height >= site.target
  const edge = dx === 0 || dx === site.width - 1
  const mid = Math.floor(site.width / 2)

  if (finished && atTop) {
    if (site.category === 'cannon') {
      if (dx !== mid) return { char: PARAPET, color: CANNON_ACCENT }
      const charge = site.cooldownMax > 0 ? 1 - Math.min(1, Math.max(0, site.cooldown / site.cooldownMax)) : 1
      const ready = charge >= 1
      const level = Math.min(CANNON_CHARGE.length - 1, Math.floor(charge * CANNON_CHARGE.length))
      return { char: CANNON_CHARGE[level], color: ready ? CANNON_READY_ACCENT : CANNON_ACCENT }
    }
    if (site.category === 'mg') return { char: dx === mid ? MG_TURRET : PARAPET, color: MG_ACCENT }
    return dx === mid ? { char: ANTENNA, color: dim } : { char: PARAPET, color: site.color }
  }
  if (!finished && atTop) return { char: RAW_COURSE, color: dim } // scaffolding: the same raw texture everywhere, even at the edges
  if (edge) return { char: PILLAR, color: site.color }

  if (row === 0) {
    const doorHalf = Math.max(1, Math.min(2, Math.floor((site.width - 2) / 5)))
    if (Math.abs(dx - (site.width - 1) / 2) < doorHalf) return { char: DOOR, color: dim }
  }

  const rowInFloor = row % FLOOR_HEIGHT
  if (rowInFloor === 0) return { char: LEDGE, color: site.color }
  if (rowInFloor === 1) {
    const litWindow = (dx + site.windowPhase) % 3 === 0
    return litWindow ? { char: WINDOW_LIT, color: lit } : { char: WALL_A, color: dim }
  }
  return { char: (row + dx) % 2 === 0 ? WALL_B : WALL_A, color: dim }
}

/**
 * @param {object} options
 * @param {object[]} options.sites every tower, in world columns (see src/towers/world.mjs's freshSite for its shape)
 * @param {{x:number, state:string, site:({color:string}|null)}[]} options.builders every builder, in world columns
 * @param {object[]} [options.projectiles] every shell, round or interceptor shot in flight, in world columns/rows
 * @param {object[]} [options.drones] every retaliation drone in flight, in world columns/rows
 * @param {{x:number, y:number, until:number}[]} [options.sparks] brief mid-air flashes
 * @param {number} [options.t] the world's clock, in seconds, for timing flashes
 * @param {number} options.col0 where this screen starts in the world's columns
 * @param {number} options.cols this screen's width
 * @param {number} options.rows this screen's height
 * @param {number} [options.groundRow] the row that is ground level (default: the bottom row, i.e. no underground)
 * @returns {(object|null)[]} cols * rows cells; null is empty (the black background)
 */
export function composeScreen ({ sites, builders, projectiles = [], drones = [], sparks = [], t = 0, col0, cols, rows, groundRow = rows - 1 }) {
  const grid = new Array(cols * rows).fill(null)
  const set = (x, y, cell) => { if (x >= 0 && x < cols && y >= 0 && y < rows) grid[x + y * cols] = cell }

  for (let y = groundRow + 1; y < rows; y++) for (let x = 0; x < cols; x++) set(x, y, { char: (x + y) % 2 === 0 ? SOIL_A : SOIL_B, color: SOIL_COLOR })

  for (const site of sites) {
    const x0 = site.x0 - col0
    if (x0 + site.width <= 0 || x0 >= cols) continue
    const dim = shade(site.color, 0.55)
    const lit = shade(site.color, 1.6)
    const wallColor = dim

    if (site.rotting && site.rotGrid) {
      for (let ry = 0; ry < site.rotDepth; ry++) {
        for (let rx = 0; rx < site.rotWidth; rx++) {
          const x = x0 + rx; const y = groundRow + 1 + ry
          set(x, y, site.rotGrid[rx + ry * site.rotWidth] ? { char: ROT_ALIVE, color: ROT_COLOR } : { char: (x + y) % 2 === 0 ? SOIL_A : SOIL_B, color: SOIL_COLOR })
        }
      }
    } else if (site.bunkerDepth > 0) {
      for (let ry = 0; ry < site.bunkerDepth; ry++) {
        const y = groundRow + 1 + ry
        const floor = ry === site.bunkerDepth - 1
        for (let dx = 0; dx < site.width; dx++) {
          const x = x0 + dx
          if (dx === 0 || dx === site.width - 1) set(x, y, { char: PILLAR, color: wallColor })
          else if (floor) set(x, y, { char: SHAFT_FLOOR, color: wallColor })
          else set(x, y, null) // a hollow shaft, open to the dark
        }
      }
    }

    for (let dx = 0; dx < site.width; dx++) {
      const x = x0 + dx
      for (let row = 0; row < site.height; row++) set(x, groundRow - row, towerCell(site, dim, lit, dx, row))
    }

    if (t < site.muzzleFlashUntil) set(x0 + Math.floor(site.width / 2), groundRow - site.height, { char: MUZZLE_FLASH, color: '#fff4c2' })
    if (t < site.impactFlashUntil) set(x0 + site.impactDx, groundRow - site.impactRow, { char: IMPACT_FLASH, color: '#ffd37a' })
  }

  for (const b of builders) {
    const x = Math.round(b.x) - col0
    if (x < 0 || x >= cols) continue
    set(x, groundRow - 1, { char: HEAD, color: PERSON_COLOR })
    set(x, groundRow, { char: BODY, color: PERSON_COLOR })
    if (b.state === 'building' && b.site) set(x, groundRow - 2, { char: CARRY, color: b.site.color })
  }

  for (const p of projectiles) {
    const x = Math.round(p.x) - col0
    const y = groundRow - Math.round(p.y)
    if (x < 0 || x >= cols) continue
    const cell = p.kind === 'cannon' ? { char: CANNONBALL, color: CANNONBALL_COLOR }
      : p.kind === 'mg' ? { char: MG_ROUND, color: MG_ROUND_COLOR }
        : { char: INTERCEPTOR_ROUND, color: INTERCEPTOR_COLOR }
    set(x, y, cell)
  }

  for (const d of drones) {
    const x = Math.round(d.x) - col0
    const y = groundRow - Math.round(d.y)
    if (x >= 0 && x < cols) set(x, y, { char: DRONE_CHAR, color: DRONE_COLOR })
  }

  for (const s of sparks) {
    const x = Math.round(s.x) - col0
    const y = groundRow - Math.round(s.y)
    if (x >= 0 && x < cols) set(x, y, { char: SPARK, color: SPARK_COLOR })
  }

  return grid
}

// Turns a slice of the towers world into a grid of cells for one screen, cols * rows, row by row
// (matching what src/core/frame.mjs's gridToAnsi expects). A pure function of its input: the world
// tracks cells, projectiles, beams, drones, rubble and smoke; everything about how they look —
// facades, weapon turrets, glowing laser beams, ballistic debris, rising smoke and the evolving
// pale-blue cloud banks high in the sky — is decided here.

import { parseColor } from '../core/color.mjs'
import { applyClouds } from './clouds.mjs'

const HEAD = 'o'
const BODY = 'A'
const CARRY = '◆'
const PERSON_COLOR = '#e8d9b5'

const PILLAR = '║'
const LEDGE = '─'
const WINDOW_LIT = '▪'
const WALL_A = '▒'
const WALL_B = '▓'
const RAW_COURSE = '░'
const DOOR = '∩'
const PARAPET = '▀'
const ANTENNA = '┬'

const CANNON_CHARGE = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█']
const MG_TURRET = '≡'
const MORTAR_TURRET = '▲'
const LASER_TURRET = '◈'
const MISSILE_TURRET = '⇑'

const CANNON_ACCENT = '#ff5a3c'
const CANNON_READY_ACCENT = '#ffe08a'
const MG_ACCENT = '#ffb23c'
const MORTAR_ACCENT = '#ff5ebc'
const LASER_ACCENT = '#4df0ff'
const MISSILE_ACCENT = '#a6ff4d'

const RUBBLE = '▄'
const RUBBLE_COLOR = '#3a2418'
const MUZZLE_FLASH = '✱'
const IMPACT_FLASH = '✳'

const CANNONBALL = '●'
const MG_ROUND = '•'
const MORTAR_SHELL = '▲'
const BOMBLET_CHAR = '✦'
const MISSILE_CHAR = '◆'
const INTERCEPTOR_ROUND = '✕'
const DRONE_CHAR = '✈'
const SPARK = '✺'

const CANNONBALL_COLOR = '#ff6a3c'
const MG_ROUND_COLOR = '#ffe08a'
const MORTAR_SHELL_COLOR = '#ff5ebc'
const BOMBLET_COLOR = '#ff9e64'
const MISSILE_COLOR = '#ffd166'
const INTERCEPTOR_COLOR = '#ffffff'
const DRONE_COLOR = '#cfd8dc'
const SPARK_COLOR = '#ffe08a'

const SOIL_A = '.'
const SOIL_B = '`'
const SOIL_COLOR = '#4a3621'
const SHAFT_FLOOR = '='
const ROT_ALIVE = '▓'
const ROT_COLOR = '#5a6b3f'

const FLOOR_HEIGHT = 3

const toHex = n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')
const shade = (css, factor) => {
  const rgb = parseColor(css)
  return rgb ? `#${rgb.map(c => toHex(c * factor)).join('')}` : css
}

function isRim (site, dx, row) {
  const solid = (x, y) => x >= 0 && x < site.width && y >= 0 && y < site.height && !site.destroyed[x + y * site.width]
  return solid(dx - 1, row) || solid(dx + 1, row) || solid(dx, row - 1) || solid(dx, row + 1)
}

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
    if (site.category === 'mortar') return { char: dx === mid ? MORTAR_TURRET : PARAPET, color: MORTAR_ACCENT }
    if (site.category === 'laser') return { char: dx === mid ? LASER_TURRET : PARAPET, color: LASER_ACCENT }
    if (site.category === 'missile') return { char: dx === mid ? MISSILE_TURRET : PARAPET, color: MISSILE_ACCENT }
    return dx === mid ? { char: ANTENNA, color: dim } : { char: PARAPET, color: site.color }
  }
  if (!finished && atTop) return { char: RAW_COURSE, color: dim }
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

function beamLineChar (sdx, sdy, age) {
  const slope = Math.abs(sdx) > 0.001 ? sdy / sdx : 999
  if (Math.abs(slope) < 0.30) return age < 0.45 ? '━' : '─'
  if (Math.abs(slope) > 2.4) return '┼'
  return slope > 0 ? '╲' : '╱'
}

/**
 * @param {object} options
 * @param {object[]} options.sites
 * @param {{x:number, state:string, site:({color:string}|null)}[]} options.builders
 * @param {object[]} [options.projectiles]
 * @param {object[]} [options.beams]
 * @param {object[]} [options.drones]
 * @param {{x:number, y:number, until:number}[]} [options.sparks]
 * @param {object[]} [options.debris]
 * @param {object[]} [options.smoke]
 * @param {number} [options.t]
 * @param {number} [options.cloudSeed]
 * @param {number} options.col0
 * @param {number} options.cols
 * @param {number} options.rows
 * @param {number} [options.groundRow]
 * @returns {(object|null)[]}
 */
export function composeScreen ({
  sites,
  builders,
  projectiles = [],
  beams = [],
  drones = [],
  sparks = [],
  debris = [],
  smoke = [],
  t = 0,
  cloudSeed = 0,
  col0,
  cols,
  rows,
  groundRow = rows - 1,
}) {
  const grid = new Array(cols * rows).fill(null)
  const set = (x, y, cell) => { if (x >= 0 && x < cols && y >= 0 && y < rows) grid[x + y * cols] = cell }

  for (let y = groundRow + 1; y < rows; y++) {
    for (let x = 0; x < cols; x++) set(x, y, { char: (x + y) % 2 === 0 ? SOIL_A : SOIL_B, color: SOIL_COLOR })
  }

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
          else set(x, y, null)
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

  for (const s of smoke) {
    const x = Math.round(s.x) - col0
    const y = groundRow - Math.round(s.y)
    if (x < 0 || x >= cols || y < 0 || y > groundRow) continue
    const born = s.born ?? 0
    const dur = Math.max(0.01, (s.until ?? born + 1) - born)
    const age = Math.max(0, Math.min(1, (t - born) / dur))
    if (grid[x + y * cols] !== null && age >= 0.25) continue
    const cell = age < 0.5
      ? { char: '░', color: '#586069' }
      : age < 0.78
        ? { char: '·', color: '#444c56' }
        : { char: '·', color: '#2d333b' }
    set(x, y, cell)
  }

  for (const b of builders) {
    const x = Math.round(b.x) - col0
    if (x < 0 || x >= cols) continue
    set(x, groundRow - 1, { char: HEAD, color: PERSON_COLOR })
    set(x, groundRow, { char: BODY, color: PERSON_COLOR })
    if (b.state === 'building' && b.site) set(x, groundRow - 2, { char: CARRY, color: b.site.color })
  }

  for (const d of debris) {
    const x = Math.round(d.x) - col0
    const y = groundRow - Math.round(d.y)
    if (x < 0 || x >= cols || y < 0 || y > groundRow) continue
    const color = d.color === '#ff9f43' ? '#ff9f43' : shade(d.color || '#9fb4c7', 0.85)
    set(x, y, { char: d.char || '▪', color })
  }

  for (const beam of beams) {
    const born = beam.born ?? t
    const dur = Math.max(0.001, (beam.until ?? born + 0.35) - born)
    const age = Math.max(0, Math.min(1, (t - born) / dur))
    const r = 230 + (42 - 230) * age
    const g = 255 + (195 - 255) * age
    const b = 255 + (222 - 255) * age
    const beamColor = `#${toHex(r)}${toHex(g)}${toHex(b)}`
    const sx0 = beam.x0 - col0
    const sy0 = groundRow - beam.y0
    const sx1 = beam.x1 - col0
    const sy1 = groundRow - beam.y1
    const sdx = sx1 - sx0
    const sdy = sy1 - sy0
    const lineChar = beamLineChar(sdx, sdy, age)
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(sdx), Math.abs(sdy)) * 2))
    const bold = age < 0.4
    for (let i = 0; i <= steps; i++) {
      const k = i / steps
      const x = Math.round(sx0 + sdx * k)
      const y = Math.round(sy0 + sdy * k)
      const char = i === steps ? '┼' : lineChar
      set(x, y, { char, color: beamColor, bold })
    }
  }

  for (const p of projectiles) {
    const x = Math.round(p.x) - col0
    const y = groundRow - Math.round(p.y)
    if (x < 0 || x >= cols) continue
    const cell = p.kind === 'cannon' ? { char: CANNONBALL, color: CANNONBALL_COLOR }
      : p.kind === 'mg' ? { char: MG_ROUND, color: MG_ROUND_COLOR }
        : p.kind === 'mortar' ? { char: MORTAR_SHELL, color: MORTAR_SHELL_COLOR }
          : p.kind === 'bomblet' ? { char: BOMBLET_CHAR, color: BOMBLET_COLOR }
            : p.kind === 'missile' ? { char: MISSILE_CHAR, color: MISSILE_COLOR }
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

  // Pale-blue upper-sky clouds fill only open (`null`) sky cells, behind towers and projectiles
  applyClouds(grid, { col0, cols, rows, groundRow, t, cloudSeed })

  return grid
}

// The towers simulation. No edges, no play.core dishes, no aspect ratio to worry about: everything
// lives directly in columns and rows. Ground level sits 70% down the screen, so each tower starts in
// the top 70% and has an underground band below it to dig into. Nothing here worries about long-term
// balance or an "end state" — it is a small, chaotic civilization, not a fair one.
//
// Builders stack blocks to raise skinny spires and wider towers, lot by lot, across the screen. Every
// tower is a grid of cells (its width by its height): a hit carves a round crater, Worms-2D style, out
// of wherever it actually lands. Severing a row near the base collapses the whole structure in a cloud
// of rubble and smoke; severing higher up shears off the upper storeys while leaving the lower stump
// standing so crews can immediately rebuild from the break while patching craters below.
//
// Nearly half of all towers are armed emplacements across five weapon classes: rapid-burst machine
// guns, heavy arcing cannons, mid-air splitting cluster mortars, piercing rail lasers, and tall-hunter
// ballistic missiles. Hits can provoke retaliation drones, which armed targets try to shoot down with
// rapid interceptor bursts.

import { createRng } from '../core/rng.mjs'

export const SITE_WIDTH = [6, 16]         // tower width in columns: pencil spires (6-8), medium (9-12), wide (13-16)
const SITE_GAP = [1, 3]                   // columns of empty street between towers
const TARGET_HEIGHT = [0.28, 0.92]        // a civilian tower's final height, as a fraction of usable rows
const BUILD_SECONDS = [0.18, 0.34]        // time to place one block, from scratch
const WALK_COLS_PER_SEC = 10
const IDLE_COLS_PER_SEC = 2
const BUILDERS_PER_COL = 1 / 11
const MIN_BUILDERS = 5
const MAX_BUILDERS = 24
const RESET_PAUSE_SECONDS = 5             // how long a finished, undamaged skyline stands before it is rebuilt
const KICKSTART_HEIGHT = 4                // rows each kickstarted tower per screen starts at
const KICKSTART_PER_SCREEN = [2, 3]       // sites given a head start on every screen
const PALETTE = ['#9fb4c7', '#c9a66b', '#7d9d6b', '#b07d9e', '#6b8fb0', '#b0876b']

const GROUND_FRACTION = 0.7               // ground level sits this far down the screen; below is underground

// Weapon shares across all sites (~47% armed total, ~53% tall civilian targets)
const MG_SHARE = 0.14
const CANNON_SHARE = 0.11
const MORTAR_SHARE = 0.09
const LASER_SHARE = 0.06
const MISSILE_SHARE = 0.07

const MG_TARGET = [4, 11]
const CANNON_TARGET = [5, 12]
const MORTAR_TARGET = [4, 10]
const LASER_TARGET = [8, 16]
const MISSILE_TARGET = [5, 12]

const MG_COOLDOWN = [1.1, 2.2]            // seconds between 3-5 round bursts
const MG_BURST_DELAY = 0.08               // seconds between rounds inside a burst
const CANNON_COOLDOWN = [2.8, 5.0]
const MORTAR_COOLDOWN = [3.5, 6.0]
const LASER_COOLDOWN = [3.2, 5.5]
const MISSILE_COOLDOWN = [4.5, 7.5]
const INTERCEPT_COOLDOWN = [0.22, 0.45]   // rapid AA bursts when a drone is incoming

const MG_DAMAGE = [1, 3]
const CANNON_DAMAGE = [5, 8]
const MORTAR_DAMAGE = [3, 5]
const BOMBLET_DAMAGE = [3, 5]
const LASER_DAMAGE = [3, 4]
const MISSILE_DAMAGE = [6, 10]

const MG_SPEED = 95
const MG_JITTER = 1.5
const CANNON_SPEED = 15
const CANNON_ARC = [8, 14]
const MORTAR_SPEED = 16
const MORTAR_ARC = [12, 18]
const MORTAR_SPLIT_T = 0.52               // near apogee, splits into 4 cluster bomblets
const BOMBLET_COUNT = 4
const BOMBLET_SPREAD = 10
const LASER_BEAM_SECONDS = 0.35
const LASER_MAX_PIERCE = 2
const MISSILE_SPEED = 20
const MISSILE_ARC = [14, 22]

const MUZZLE_FLASH_SECONDS = 0.15
const IMPACT_FLASH_SECONDS = 0.25

const DRONE_SPAWN_CHANCE = 0.35           // of a projectile/laser hit: odds of launching a retaliation drone
const DRONE_SUCCESS_CHANCE = 0.5          // of a drone that reaches its target: odds it actually lands
const DRONE_SPEED = 18
const DRONE_DAMAGE = [3, 5]
const DRONE_EASE = 3
const DRONE_LIFT_FRACTION = 0.15
const DRONE_LIFT_HEIGHT = 3
const DRONE_WAVE_AMPLITUDE = 2.5
const DRONE_WAVE_CYCLES = 2.5
const INTERCEPT_HIT_CHANCE = 0.3
const INTERCEPTOR_SPEED = 32
const INTERCEPT_OVERSHOOT = [10, 30]
const STRAY_DAMAGE = [1, 3]

const DEBRIS_GRAVITY = 26
const MAX_DEBRIS = 250
const MAX_SMOKE = 180
const DEBRIS_CHARS = ['▪', '▫', '·', ',']

const REPAIR_DELAY = [5, 10]
const REPAIR_SECONDS = [20, 30]

const BUNKER_DELAY = [10, 30]
const DIG_SECONDS = [1, 2]
const ROT_STEP_SECONDS = [0.4, 0.6]

export class World {
  /** @param {{ rng?: import('../core/rng.mjs').Rng }} [options] */
  constructor ({ rng } = {}) {
    this.rng = rng ?? createRng(null)
    this.cols = 0
    this.rows = 0
    this.groundRow = 0
    this.screenBounds = null
    this.t = 0
    /** @type {object[]} towers; see freshSite for every field */
    this.sites = []
    /** @type {{x:number, site:(object|null), state:string, buildFor:number, dir:number}[]} */
    this.builders = []
    /** @type {object[]} shells, rounds, rockets, bomblets, missiles and interceptors in flight */
    this.projectiles = []
    /** @type {{x0:number, y0:number, x1:number, y1:number, born:number, until:number}[]} instantaneous piercing laser beams */
    this.beams = []
    /** @type {object[]} retaliation drones currently in flight */
    this.drones = []
    /** @type {{x:number, y:number, until:number}[]} brief mid-air flashes */
    this.sparks = []
    /** @type {{x:number, y:number, vx:number, vy:number, color:string, char:string, until:number}[]} ballistic rubble */
    this.debris = []
    /** @type {{x:number, y:number, vx:number, vy:number, born:number, until:number}[]} rising smoke puffs */
    this.smoke = []
    this.doneSeconds = 0
  }

  /**
   * Lays out a fresh skyline for a new (or resized) area. A resize always starts over.
   * @param {[number, number][]} [screenBounds] each connected screen's [col0, col1) within `cols`
   */
  setSpace (cols, rows, screenBounds) {
    this.screenBounds = screenBounds ?? null
    if (cols === this.cols && rows === this.rows) return
    this.cols = cols
    this.rows = rows
    this.groundRow = Math.min(rows - 2, Math.max(2, Math.round(rows * GROUND_FRACTION)))
    this.sites = this.layoutSites(cols)
    this.kickstart()
    const count = Math.max(MIN_BUILDERS, Math.min(MAX_BUILDERS, Math.round(cols * BUILDERS_PER_COL)))
    this.builders = Array.from({ length: count }, () => this.spawnBuilder(cols))
    this.projectiles = []
    this.beams = []
    this.drones = []
    this.sparks = []
    this.debris = []
    this.smoke = []
    this.doneSeconds = 0
  }

  /**
   * Gives 2-3 towers per screen (or the whole area when no screens are given) a head start so a wide
   * skyline immediately looks active from frame 1, with real facade under the top scaffolding course.
   */
  kickstart () {
    for (const [c0, c1] of this.screenBounds ?? [[0, this.cols]]) {
      const inScreen = this.sites.filter(s => s.x0 >= c0 && s.x0 < c1)
      const candidates = inScreen.filter(s => s.target > 1)
      const pool = candidates.length ? [...candidates] : [...inScreen]
      if (!pool.length) continue
      this.rng.shuffle(pool)
      const want = KICKSTART_PER_SCREEN[0] + this.rng.int(KICKSTART_PER_SCREEN[1] - KICKSTART_PER_SCREEN[0] + 1)
      const count = Math.min(pool.length, want)
      for (let i = 0; i < count; i++) {
        const site = pool[i]
        site.height = Math.min(KICKSTART_HEIGHT, Math.max(1, site.target - 1))
      }
    }
  }

  /** Picks a tower width in [6, 16] across skinny spires (6-8), medium (9-12) and wider (13-16) buckets. */
  pickSiteWidth () {
    const r = this.rng.random()
    if (r < 0.36) return 6 + this.rng.int(3)
    if (r < 0.70) return 9 + this.rng.int(4)
    return 13 + this.rng.int(4)
  }

  layoutSites (cols) {
    const sites = []
    let x = 0
    while (x < cols) {
      const width = Math.min(this.pickSiteWidth(), cols - x)
      if (width < SITE_WIDTH[0]) break
      sites.push(this.freshSite(x, width))
      x += width + SITE_GAP[0] + this.rng.int(SITE_GAP[1] - SITE_GAP[0] + 1)
    }
    return sites
  }

  pickCategory () {
    const r = this.rng.random()
    if (r < MG_SHARE) return 'mg'
    if (r < MG_SHARE + CANNON_SHARE) return 'cannon'
    if (r < MG_SHARE + CANNON_SHARE + MORTAR_SHARE) return 'mortar'
    if (r < MG_SHARE + CANNON_SHARE + MORTAR_SHARE + LASER_SHARE) return 'laser'
    if (r < MG_SHARE + CANNON_SHARE + MORTAR_SHARE + LASER_SHARE + MISSILE_SHARE) return 'missile'
    return 'normal'
  }

  freshSite (x0, width) {
    const usable = Math.max(1, this.groundRow - 1)
    const category = this.pickCategory()
    const targetRange = category === 'mg' ? MG_TARGET
      : category === 'cannon' ? CANNON_TARGET
        : category === 'mortar' ? MORTAR_TARGET
          : category === 'laser' ? LASER_TARGET
            : category === 'missile' ? MISSILE_TARGET
              : null
    const target = targetRange
      ? Math.min(usable, Math.round(this.rng.range(targetRange)))
      : Math.max(1, Math.round(this.rng.range(TARGET_HEIGHT) * usable))
    const cooldownRange = category === 'mg' ? MG_COOLDOWN
      : category === 'cannon' ? CANNON_COOLDOWN
        : category === 'mortar' ? MORTAR_COOLDOWN
          : category === 'laser' ? LASER_COOLDOWN
            : category === 'missile' ? MISSILE_COOLDOWN
              : null
    const cooldown = cooldownRange ? this.rng.range(cooldownRange) : 0
    return {
      x0,
      width,
      height: 0,
      target: Math.max(1, target),
      color: this.rng.pick(PALETTE),
      windowPhase: this.rng.int(2),
      category, // 'normal' | 'mg' | 'cannon' | 'mortar' | 'laser' | 'missile'
      cooldown,
      cooldownMax: cooldown || 1,
      burstLeft: 0,
      burstTarget: null,
      muzzleFlashUntil: 0,
      impactFlashUntil: 0,
      impactDx: 0,
      impactRow: 0,
      incomingDrone: null,
      destroyed: new Array(width * Math.max(1, target)).fill(false),
      damaged: false,
      repairDelayUntil: 0,
      repairQueue: null,
      repairRate: null,
      repairProgress: 0,
      builtAt: null,
      bunkerStartAt: null,
      bunkerTarget: null,
      bunkerDepth: 0,
      digFor: null,
      rotting: false,
      rotGrid: null,
      rotWidth: 0,
      rotDepth: 0,
      rotFor: null,
    }
  }

  spawnBuilder (cols) {
    return { x: this.rng.float(0, cols), site: null, state: 'idle', buildFor: 0, dir: this.rng.sign() }
  }

  standingSpot (site) {
    return Math.max(0, site.x0 - 1)
  }

  pickSite () {
    const open = this.sites.filter(s => s.height < s.target || (s.damaged && this.t >= s.repairDelayUntil))
    return open.length ? this.rng.pick(open) : null
  }

  step (dt) {
    this.t += dt
    for (const b of this.builders) this.stepBuilder(b, dt)
    this.stepWeapons(dt)
    this.stepProjectiles(dt)
    this.stepDrones(dt)
    this.stepDebris(dt)
    this.stepSmoke(dt)
    this.stepDigging(dt)
    this.stepRepairs(dt)
    this.stepRot(dt)
    this.beams = this.beams.filter(b => b.until > this.t)
    this.sparks = this.sparks.filter(s => s.until > this.t)
    this.stepCompletion(dt)
  }

  stepBuilder (b, dt) {
    if (b.site && b.site.height >= b.site.target && !b.site.damaged) { b.site = null; b.state = 'idle' }
    if (b.state === 'idle') {
      const site = this.pickSite()
      if (!site) { this.wander(b, dt); return }
      b.site = site
      b.state = 'walking'
    }
    if (b.state === 'walking') {
      const target = this.standingSpot(b.site)
      const step = WALK_COLS_PER_SEC * dt
      if (Math.abs(target - b.x) <= step) { b.x = target; b.state = 'building'; b.buildFor = this.rng.range(BUILD_SECONDS) } else b.x += Math.sign(target - b.x) * step
      return
    }
    if (b.state === 'building') {
      if (b.site.height >= b.site.target) return
      b.buildFor -= dt
      if (b.buildFor <= 0) {
        b.site.height = Math.min(b.site.target, b.site.height + 1)
        b.buildFor = this.rng.range(BUILD_SECONDS)
      }
    }
  }

  wander (b, dt) {
    b.x += b.dir * IDLE_COLS_PER_SEC * dt
    if (b.x <= 0 || b.x >= this.cols) { b.x = Math.max(0, Math.min(this.cols, b.x)); b.dir *= -1 }
  }

  // ---- weapons ----------------------------------------------------------------------------------

  stepWeapons (dt) {
    for (const site of this.sites) {
      if (site.category === 'normal' || site.height < site.target) {
        site.burstLeft = 0
        site.burstTarget = null
        continue
      }
      site.cooldown -= dt
      if (site.cooldown > 0) continue
      if (site.incomingDrone) {
        site.burstLeft = 0
        site.burstTarget = null
        this.fireInterceptor(site, site.incomingDrone)
        continue
      }
      const inBurst = site.category === 'mg' && (site.burstLeft ?? 0) > 0
      const target = (inBurst && site.burstTarget && site.burstTarget.height > 0)
        ? site.burstTarget
        : site.category === 'missile'
          ? this.pickTallTarget(site)
          : this.pickTarget(site)
      if (!target) {
        site.burstLeft = 0
        site.burstTarget = null
        site.cooldown = site.cooldownMax = 0.5
        continue
      }
      this.fire(site, target)
    }
  }

  pickTarget (source) {
    const candidates = this.sites.filter(s => s !== source && s.height > 0)
    return candidates.length ? this.rng.pick(candidates) : null
  }

  /** Weighted toward the tallest standing towers, for heavy missile strikes. */
  pickTallTarget (source) {
    const candidates = this.sites.filter(s => s !== source && s.height > 0)
    if (!candidates.length) return null
    let totalWeight = 0
    for (const s of candidates) totalWeight += s.height * s.height
    let pick = this.rng.float(0, totalWeight)
    for (const s of candidates) {
      pick -= s.height * s.height
      if (pick <= 0) return s
    }
    return candidates[candidates.length - 1]
  }

  /** Fires `source`'s weapon at `target`, and resets `source`'s cooldown (or advances its MG burst). */
  fire (source, target) {
    if (source.category === 'laser') return this.fireLaser(source, target)

    const fromX = source.x0 + source.width / 2
    const toX = target.x0 + target.width / 2
    const fromY = roofY(source)
    source.muzzleFlashUntil = this.t + MUZZLE_FLASH_SECONDS

    if (source.category === 'mg') {
      const toY = Math.max(0.2, roofY(target) + this.rng.float(-MG_JITTER, MG_JITTER))
      const duration = Math.max(0.12, Math.abs(toX - fromX) / MG_SPEED)
      this.projectiles.push({
        fromX, toX, fromY, toY, x: fromX, y: fromY, t: 0, duration,
        kind: 'mg', arc: 0, target, source,
      })
      if ((source.burstLeft ?? 0) > 0) {
        source.burstLeft--
        if (source.burstLeft > 0) {
          source.cooldown = source.cooldownMax = MG_BURST_DELAY
        } else {
          source.burstTarget = null
          source.cooldown = source.cooldownMax = this.rng.range(MG_COOLDOWN)
        }
      } else {
        source.burstLeft = 2 + this.rng.int(3) // 3-5 total rounds in this burst
        source.burstTarget = target
        source.cooldown = source.cooldownMax = MG_BURST_DELAY
      }
      return
    }

    if (source.category === 'mortar') {
      const toY = roofY(target)
      const duration = Math.max(0.25, Math.abs(toX - fromX) / MORTAR_SPEED)
      const arc = this.rng.range(MORTAR_ARC)
      this.projectiles.push({
        fromX, toX, fromY, toY, x: fromX, y: fromY, t: 0, duration,
        kind: 'mortar', arc, trailTimer: 0.08, target, source,
      })
      source.cooldown = source.cooldownMax = this.rng.range(MORTAR_COOLDOWN)
      return
    }

    if (source.category === 'missile') {
      const toY = roofY(target)
      const duration = Math.max(0.25, Math.abs(toX - fromX) / MISSILE_SPEED)
      const arc = this.rng.range(MISSILE_ARC)
      this.projectiles.push({
        fromX, toX, fromY, toY, x: fromX, y: fromY, t: 0, duration,
        kind: 'missile', arc, trailTimer: 0.04, target, source,
      })
      source.cooldown = source.cooldownMax = this.rng.range(MISSILE_COOLDOWN)
      return
    }

    // Default / 'cannon'
    const toY = roofY(target)
    const duration = Math.max(0.2, Math.abs(toX - fromX) / CANNON_SPEED)
    const arc = this.rng.range(CANNON_ARC)
    this.projectiles.push({
      fromX, toX, fromY, toY, x: fromX, y: fromY, t: 0, duration,
      kind: 'cannon', arc, trailTimer: 0.08, target, source,
    })
    source.cooldown = source.cooldownMax = this.rng.range(CANNON_COOLDOWN)
  }

  /** Instantaneous piercing beam: walks toward `target` (and beyond), piercing up to 2 standing towers. */
  fireLaser (source, target) {
    const x0 = source.x0 + source.width / 2
    const y0 = roofY(source)
    const aimX = target.x0 + target.width / 2
    const aimY = target.height > 2
      ? Math.max(0.5, Math.min(target.height - 0.5, target.height * this.rng.float(0.45, 0.85)))
      : roofY(target)
    const dx = aimX - x0
    const dy = aimY - y0
    const dist = Math.hypot(dx, dy) || 1
    const ux = dx / dist
    const uy = dy / dist
    const maxDist = dist + 45
    const maxY = Math.max(this.rows, this.groundRow + 10, 40)

    const hitSites = new Set()
    let endX = x0
    let endY = y0
    for (let s = 0.4; s <= maxDist; s += 0.4) {
      const bx = x0 + ux * s
      const by = y0 + uy * s
      if (bx < 0 || bx >= this.cols || by < 0 || by > maxY) {
        endX = Math.max(0, Math.min(Math.max(0, this.cols - 0.01), bx))
        endY = Math.max(0, by)
        break
      }
      endX = bx
      endY = by
      const hit = this.siteAt(bx, by, source)
      if (hit && !hitSites.has(hit.site)) {
        hitSites.add(hit.site)
        const amount = Math.max(1, Math.round(this.rng.range(LASER_DAMAGE)))
        this.bite(hit.site, hit.dx, hit.row, amount)
        this.sparks.push({ x: bx, y: by, until: this.t + 0.22 })
        if (this.rng.chance(DRONE_SPAWN_CHANCE)) this.spawnDrone(hit.site, source)
        if (hitSites.size >= LASER_MAX_PIERCE) break
      }
    }

    this.beams.push({ x0, y0, x1: endX, y1: endY, born: this.t, until: this.t + LASER_BEAM_SECONDS })
    source.muzzleFlashUntil = this.t + MUZZLE_FLASH_SECONDS
    source.cooldown = source.cooldownMax = this.rng.range(LASER_COOLDOWN)
  }

  /** Rapid AA interceptor shots from any armed tower with an `incomingDrone`. */
  fireInterceptor (source, drone) {
    const fromX = source.x0 + source.width / 2
    const fromY = roofY(source)
    const duration = Math.max(0.12, Math.abs(drone.x - fromX) / INTERCEPTOR_SPEED)
    this.projectiles.push({
      fromX, toX: drone.x, fromY, toY: drone.y, x: fromX, y: fromY, t: 0, duration,
      kind: 'interceptor', arc: 0, targetDrone: drone, source,
    })
    source.muzzleFlashUntil = this.t + MUZZLE_FLASH_SECONDS
    source.cooldown = source.cooldownMax = this.rng.range(INTERCEPT_COOLDOWN)
  }

  /**
   * The standing material whose cell currently contains (x, y) — other than `exclude` — if any.
   * @returns {{site:object, dx:number, row:number}|null}
   */
  siteAt (x, y, exclude) {
    for (const site of this.sites) {
      if (site === exclude || site.height <= 0) continue
      const dx = Math.floor(x - site.x0)
      const row = Math.floor(y)
      if (dx < 0 || dx >= site.width || row < 0 || row >= site.height) continue
      if (site.destroyed[dx + row * site.width]) continue
      return { site, dx, row }
    }
    return null
  }

  stepProjectiles (dt) {
    const resolved = []
    const spawned = []
    const splitMortars = new Set()

    for (const p of this.projectiles) {
      const prevT = p.t
      const rawNextT = Math.min(1, prevT + dt / p.duration)
      const willSplit = p.kind === 'mortar' && rawNextT >= MORTAR_SPLIT_T
      const nextT = willSplit ? Math.max(prevT, MORTAR_SPLIT_T) : rawNextT

      // Sub-step along the segment so fast tracers and diving bomblets never tunnel through thin spires
      const estDist = Math.hypot((p.toX - p.fromX) * (nextT - prevT), (p.toY - p.fromY) * (nextT - prevT)) + p.arc * 4 * (nextT - prevT)
      const steps = Math.max(1, Math.ceil(estDist / 0.75))
      let hit = null
      for (let i = 1; i <= steps; i++) {
        const t = prevT + (nextT - prevT) * (i / steps)
        p.t = t
        p.x = p.fromX + (p.toX - p.fromX) * t
        p.y = p.fromY + (p.toY - p.fromY) * t + p.arc * 4 * t * (1 - t)
        hit = this.siteAt(p.x, p.y, p.source)
        if (hit) break
      }

      if (!hit && (p.kind === 'cannon' || p.kind === 'mortar' || p.kind === 'missile')) {
        p.trailTimer = (p.trailTimer ?? 0) - dt
        if (p.trailTimer <= 0) {
          this.spawnSmoke(p.x, p.y, 1, [0.4, 0.85])
          if (p.kind === 'missile') this.sparks.push({ x: p.x, y: p.y, until: this.t + 0.14 })
          p.trailTimer = p.kind === 'missile' ? 0.05 : 0.09
        }
      }

      if (hit) {
        resolved.push([p, hit])
      } else if (willSplit) {
        splitMortars.add(p)
        spawned.push(...this.createMortarBomblets(p))
      } else if (p.t >= 1) {
        resolved.push([p, null])
      }
    }

    this.projectiles = this.projectiles.filter(p => !splitMortars.has(p) && !resolved.some(([rp]) => rp === p))
    if (spawned.length) this.projectiles.push(...spawned)
    for (const [p, hit] of resolved) this.resolveProjectile(p, hit)
  }

  /** Splits a cluster mortar rocket near apogee into 4 bomblets fanning across `targetX ± [0..10]`. */
  createMortarBomblets (p) {
    this.sparks.push({ x: p.x, y: p.y, until: this.t + 0.25 })
    this.sparks.push({ x: p.x - 1, y: p.y + 0.5, until: this.t + 0.18 })
    this.sparks.push({ x: p.x + 1, y: p.y + 0.5, until: this.t + 0.18 })
    this.spawnSmoke(p.x, p.y, 2, [0.45, 0.95])

    const bomblets = []
    for (let i = 0; i < BOMBLET_COUNT; i++) {
      const slot = ((i + 0.5) / BOMBLET_COUNT - 0.5) * 2 * (BOMBLET_SPREAD * 0.75)
      const offset = Math.max(-BOMBLET_SPREAD, Math.min(BOMBLET_SPREAD, slot + this.rng.float(-2.5, 2.5)))
      const bToX = p.toX + offset
      const bToY = 0
      const dist = Math.hypot(bToX - p.x, Math.max(1, p.y))
      const duration = Math.max(0.22, dist / this.rng.float(22, 28))
      bomblets.push({
        fromX: p.x, toX: bToX, fromY: p.y, toY: bToY, x: p.x, y: p.y,
        t: 0, duration, kind: 'bomblet', arc: this.rng.float(1.5, 3.5),
        target: p.target, source: p.source,
      })
    }
    return bomblets
  }

  resolveProjectile (p, hit) {
    if (p.kind === 'interceptor') return this.resolveInterceptor(p, hit)
    if (!hit) {
      if (p.kind === 'bomblet' || p.kind === 'missile' || p.kind === 'cannon') {
        this.sparks.push({ x: p.x, y: Math.max(0, p.y), until: this.t + 0.16 })
        this.spawnSmoke(p.x, Math.max(0, p.y), 1, [0.4, 0.8])
      }
      return
    }
    const damageRange = p.kind === 'cannon' ? CANNON_DAMAGE
      : p.kind === 'mortar' ? MORTAR_DAMAGE
        : p.kind === 'bomblet' ? BOMBLET_DAMAGE
          : p.kind === 'missile' ? MISSILE_DAMAGE
            : MG_DAMAGE
    const amount = Math.max(1, Math.round(this.rng.range(damageRange)))
    if (p.kind === 'missile') this.spawnShockwave(hit.site.x0 + hit.dx, hit.row, hit.site.color)
    this.bite(hit.site, hit.dx, hit.row, amount)
    if (p.source && this.rng.chance(DRONE_SPAWN_CHANCE)) this.spawnDrone(hit.site, p.source)
  }

  spawnShockwave (cx, cy, siteColor) {
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2
      this.sparks.push({ x: cx + Math.cos(a) * 2, y: Math.max(0, cy + Math.sin(a) * 1.5), until: this.t + 0.22 })
      this.sparks.push({ x: cx + Math.cos(a) * 4, y: Math.max(0, cy + Math.sin(a) * 2.5), until: this.t + 0.34 })
    }
    this.spawnDebris(cx, Math.max(0.5, cy), 10, siteColor)
    this.spawnSmoke(cx, Math.max(0.5, cy), 5, [0.8, 1.6])
  }

  resolveInterceptor (p, hit) {
    if (hit) { this.bite(hit.site, hit.dx, hit.row, Math.max(1, Math.round(this.rng.range(STRAY_DAMAGE)))); return }
    const drone = p.targetDrone
    if (this.rng.chance(INTERCEPT_HIT_CHANCE)) {
      this.drones = this.drones.filter(d => d !== drone)
      if (drone.target.incomingDrone === drone) drone.target.incomingDrone = null
      this.sparks.push({ x: drone.x, y: drone.y, until: this.t + 0.22 })
      this.spawnDebris(drone.x, drone.y, 4, '#cfd8dc')
      this.spawnSmoke(drone.x, drone.y, 2, [0.5, 1.0])
      return
    }
    const dir = Math.sign(p.toX - p.fromX) || 1
    const landX = p.toX + dir * this.rng.range(INTERCEPT_OVERSHOOT)
    if (landX < 0 || landX >= this.cols) return
    const victim = this.sites.find(s => landX >= s.x0 && landX < s.x0 + s.width && s.height > 0)
    if (victim) this.bite(victim, Math.min(victim.width - 1, Math.max(0, Math.floor(landX - victim.x0))), Math.max(0, victim.height - 1), Math.max(1, Math.round(this.rng.range(STRAY_DAMAGE))))
  }

  spawnDrone (hitSite, shooterSite) {
    if (!shooterSite || shooterSite.height <= 0 || shooterSite.incomingDrone) return
    const fromX = hitSite.x0 + hitSite.width / 2
    const toX = shooterSite.x0 + shooterSite.width / 2
    const fromY = roofY(hitSite); const toY = roofY(shooterSite)
    const duration = Math.max(0.3, Math.abs(toX - fromX) / DRONE_SPEED)
    const drone = { fromX, toX, fromY, toY, x: fromX, y: fromY, t: 0, duration, source: hitSite, target: shooterSite }
    this.drones.push(drone)
    shooterSite.incomingDrone = drone
  }

  stepDrones (dt) {
    const resolved = []
    for (const d of this.drones) {
      d.t = Math.min(1, d.t + dt / d.duration)
      const { x, y } = droneXY(d, d.t ** DRONE_EASE)
      d.x = x; d.y = y
      const hit = this.siteAt(d.x, d.y, d.source)
      if (hit || d.t >= 1) resolved.push([d, hit])
    }
    this.drones = this.drones.filter(d => !resolved.some(([rd]) => rd === d))
    for (const [d, hit] of resolved) this.resolveDrone(d, hit)
  }

  resolveDrone (drone, hit) {
    const { target } = drone
    if (target.incomingDrone === drone) target.incomingDrone = null
    if (hit && hit.site !== target) { this.bite(hit.site, hit.dx, hit.row, Math.max(1, Math.round(this.rng.range(DRONE_DAMAGE)))); return }
    const dx = hit ? hit.dx : Math.min(target.width - 1, Math.max(0, Math.floor(drone.x - target.x0)))
    if (this.rng.chance(DRONE_SUCCESS_CHANCE)) {
      const row = hit ? hit.row : Math.max(0, target.height - 1)
      this.bite(target, dx, row, Math.max(1, Math.round(this.rng.range(DRONE_DAMAGE))))
    } else {
      target.impactFlashUntil = this.t + IMPACT_FLASH_SECONDS
      target.impactDx = dx
      target.impactRow = Math.max(0, target.height + this.rng.sign() * (2 + this.rng.int(3)))
    }
  }

  // ---- destruction, partial shearing, debris & smoke -------------------------------------------

  spawnDebris (x, y, count, baseColor = '#9fb4c7') {
    for (let i = 0; i < count; i++) {
      const fiery = this.rng.chance(0.32)
      this.debris.push({
        x: x + this.rng.float(-0.8, 0.8),
        y: Math.max(0, y + this.rng.float(-0.5, 0.5)),
        vx: this.rng.float(-11, 11),
        vy: this.rng.float(2, 13),
        color: fiery ? '#ff9f43' : baseColor,
        char: this.rng.pick(DEBRIS_CHARS),
        until: this.t + this.rng.float(0.55, 1.35),
      })
    }
    if (this.debris.length > MAX_DEBRIS) this.debris.splice(0, this.debris.length - MAX_DEBRIS)
  }

  spawnSmoke (x, y, count, lifeRange = [0.7, 1.5]) {
    for (let i = 0; i < count; i++) {
      this.smoke.push({
        x: x + this.rng.float(-0.9, 0.9),
        y: Math.max(0, y + this.rng.float(-0.4, 0.6)),
        vx: this.rng.float(-0.6, 0.6),
        vy: this.rng.float(1.5, 3.0),
        born: this.t,
        until: this.t + this.rng.range(lifeRange),
      })
    }
    if (this.smoke.length > MAX_SMOKE) this.smoke.splice(0, this.smoke.length - MAX_SMOKE)
  }

  stepDebris (dt) {
    for (const d of this.debris) {
      d.x += d.vx * dt
      d.y += d.vy * dt
      d.vy -= DEBRIS_GRAVITY * dt
      if (d.y <= 0) {
        d.y = 0
        if (Math.abs(d.vy) > 4) {
          d.vy = -d.vy * 0.32
          d.vx *= 0.55
        } else {
          d.vy = 0
          d.vx = 0
        }
      }
    }
    this.debris = this.debris.filter(d => d.until > this.t && d.x >= -2 && d.x <= this.cols + 2)
  }

  stepSmoke (dt) {
    for (const s of this.smoke) {
      s.x += (s.vx ?? 0) * dt
      s.y += s.vy * dt
    }
    this.smoke = this.smoke.filter(s => s.until > this.t)
  }

  /**
   * Carves a round crater out of `site` centred on (dx, row). Checking severed rows from bottom
   * (`r = 0`) upward:
   * - If a base row (`r <= 2`) is severed clean across `site.width`, the entire tower collapses to 0.
   * - If a higher row (`r > 2`) is severed, the upper storeys `[r .. height - 1]` shear off into
   *   falling rubble and smoke while the lower stump (`height = r`) remains standing for rebuild & repair.
   */
  bite (site, dx, row, amount) {
    if (site.height <= 0) return
    const prevHeight = site.height
    this.carve(site, dx, row, amount)

    const hitX = site.x0 + dx + 0.5
    const hitY = Math.max(0.5, row + 0.5)
    this.spawnDebris(hitX, hitY, Math.min(12, 3 + amount), site.color)
    this.spawnSmoke(hitX, hitY, Math.min(5, 1 + Math.floor(amount / 2)))

    for (const b of this.builders) if (b.site === site) { b.site = null; b.state = 'idle' }

    site.impactFlashUntil = this.t + IMPACT_FLASH_SECONDS
    site.impactDx = dx
    site.impactRow = row

    for (let r = 0; r < prevHeight; r++) {
      let severed = true
      for (let c = 0; c < site.width; c++) {
        if (!site.destroyed[c + r * site.width]) { severed = false; break }
      }
      if (!severed) continue

      if (r <= 2) {
        this.collapse(site)
        return
      }

      // Upper-section shearing at row r > 2
      const shearedRows = prevHeight - r
      const debrisCount = Math.min(20, 4 + shearedRows * 2)
      for (let i = 0; i < debrisCount; i++) {
        this.spawnDebris(site.x0 + this.rng.float(0, site.width), this.rng.float(r, prevHeight), 1, site.color)
      }
      const smokeCount = Math.min(8, 2 + Math.ceil(shearedRows / 2))
      for (let i = 0; i < smokeCount; i++) {
        this.spawnSmoke(site.x0 + this.rng.float(0, site.width), this.rng.float(r, prevHeight), 1)
      }

      site.height = r
      site.burstLeft = 0
      site.burstTarget = null
      site.destroyed.fill(false, r * site.width)

      const queue = []
      for (let rr = 0; rr < r; rr++) {
        for (let c = 0; c < site.width; c++) if (site.destroyed[c + rr * site.width]) queue.push(c + rr * site.width)
      }
      site.damaged = queue.length > 0
      site.repairQueue = site.damaged ? queue : null
      site.repairDelayUntil = site.damaged ? this.t + this.rng.range(REPAIR_DELAY) : 0
      site.repairRate = null
      site.repairProgress = 0
      return
    }

    site.damaged = true
    site.repairDelayUntil = this.t + this.rng.range(REPAIR_DELAY)
    site.repairRate = null
    site.repairProgress = 0
    site.repairQueue = []
    for (let r = 0; r < site.height; r++) {
      for (let c = 0; c < site.width; c++) if (site.destroyed[c + r * site.width]) site.repairQueue.push(c + r * site.width)
    }
  }

  carve (site, cx, cy, radius) {
    const x0 = Math.max(0, Math.floor(cx - radius)); const x1 = Math.min(site.width - 1, Math.ceil(cx + radius))
    const y0 = Math.max(0, Math.floor(cy - radius)); const y1 = Math.min(site.height - 1, Math.ceil(cy + radius))
    const r2 = radius * radius
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx; const dy = y - cy
        if (dx * dx + dy * dy <= r2) site.destroyed[x + y * site.width] = true
      }
    }
  }

  /** Base severed clean through: full collapse to 0 with a rubble/smoke shower and bunker rot. */
  collapse (site) {
    const fallenHeight = site.height
    if (fallenHeight > 0) {
      const debrisCount = Math.min(24, 6 + Math.round(fallenHeight * 1.2))
      for (let i = 0; i < debrisCount; i++) {
        this.spawnDebris(site.x0 + this.rng.float(0, site.width), this.rng.float(0.5, Math.max(1, fallenHeight)), 1, site.color)
      }
      const smokeCount = Math.min(10, 3 + Math.floor(fallenHeight / 2))
      for (let i = 0; i < smokeCount; i++) {
        this.spawnSmoke(site.x0 + this.rng.float(0, site.width), this.rng.float(0, Math.max(1, fallenHeight * 0.7)), 1)
      }
    }
    site.height = 0
    site.burstLeft = 0
    site.burstTarget = null
    site.destroyed = new Array(site.width * Math.max(1, site.target)).fill(false)
    site.damaged = false
    site.repairDelayUntil = 0
    site.repairQueue = null
    site.repairRate = null
    site.repairProgress = 0
    site.builtAt = null
    site.bunkerStartAt = null
    site.bunkerTarget = null
    site.digFor = null
    if (site.bunkerDepth > 0 && !site.rotting) {
      site.rotting = true
      site.rotWidth = site.width
      site.rotDepth = site.bunkerDepth
      site.rotGrid = new Array(site.rotWidth * site.rotDepth).fill(true)
      site.bunkerDepth = 0
    }
  }

  stepRepairs (dt) {
    for (const site of this.sites) {
      if (!site.damaged) continue
      if (this.t < site.repairDelayUntil) continue
      if (!site.repairQueue || site.repairQueue.length === 0) { site.damaged = false; continue }
      if (site.repairRate == null) site.repairRate = site.repairQueue.length / this.rng.range(REPAIR_SECONDS)
      site.repairProgress += site.repairRate * dt
      while (site.repairProgress >= 1 && site.repairQueue.length) {
        site.destroyed[site.repairQueue.pop()] = false
        site.repairProgress -= 1
      }
      if (site.repairQueue.length === 0) { site.damaged = false; site.repairRate = null }
    }
  }

  // ---- the underground: bunkers and their rot --------------------------------------------------

  stepDigging (dt) {
    const maxDepth = Math.max(0, this.rows - 1 - this.groundRow)
    if (maxDepth <= 0) return
    for (const site of this.sites) {
      if (site.height < site.target || site.damaged || site.rotting) continue
      if (site.builtAt == null) { site.builtAt = this.t; continue }
      if (site.bunkerStartAt == null) site.bunkerStartAt = site.builtAt + this.rng.range(BUNKER_DELAY)
      if (this.t < site.bunkerStartAt) continue
      if (site.bunkerTarget == null) site.bunkerTarget = 1 + this.rng.int(maxDepth)
      if (site.bunkerDepth >= site.bunkerTarget) continue
      site.digFor = (site.digFor ?? this.rng.range(DIG_SECONDS)) - dt
      if (site.digFor <= 0) { site.bunkerDepth++; site.digFor = this.rng.range(DIG_SECONDS) }
    }
  }

  stepRot (dt) {
    for (const site of this.sites) {
      if (!site.rotting) continue
      site.rotFor = (site.rotFor ?? this.rng.range(ROT_STEP_SECONDS)) - dt
      if (site.rotFor > 0) continue
      site.rotGrid = erode(site.rotGrid, site.rotWidth, site.rotDepth)
      site.rotFor = this.rng.range(ROT_STEP_SECONDS)
      if (!site.rotGrid.some(Boolean)) { site.rotting = false; site.rotGrid = null; site.rotFor = null }
    }
  }

  stepCompletion (dt) {
    if (!this.sites.length || this.sites.some(s => s.height < s.target || s.damaged)) { this.doneSeconds = 0; return }
    this.doneSeconds += dt
    if (this.doneSeconds < RESET_PAUSE_SECONDS) return
    this.sites = this.layoutSites(this.cols)
    this.kickstart()
    for (const b of this.builders) { b.site = null; b.state = 'idle' }
    this.projectiles = []
    this.beams = []
    this.drones = []
    this.sparks = []
    this.debris = []
    this.smoke = []
    this.doneSeconds = 0
  }
}

function roofY (site) {
  return Math.max(0, site.height - 0.5)
}

function droneXY (d, s) {
  if (s <= DRONE_LIFT_FRACTION) {
    return { x: d.fromX, y: d.fromY + DRONE_LIFT_HEIGHT * (s / DRONE_LIFT_FRACTION) }
  }
  const k = (s - DRONE_LIFT_FRACTION) / (1 - DRONE_LIFT_FRACTION)
  const liftedY = d.fromY + DRONE_LIFT_HEIGHT
  const x = d.fromX + (d.toX - d.fromX) * k
  const y = liftedY + (d.toY - liftedY) * k + DRONE_WAVE_AMPLITUDE * Math.sin(k * DRONE_WAVE_CYCLES * 2 * Math.PI) * (1 - k)
  return { x, y }
}

function erode (grid, w, h) {
  const next = new Array(grid.length)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let n = 0
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue
          const nx = x + dx; const ny = y + dy
          if (nx >= 0 && nx < w && ny >= 0 && ny < h && grid[nx + ny * w]) n++
        }
      }
      next[x + y * w] = grid[x + y * w] && (n === 2 || n === 3)
    }
  }
  return next
}

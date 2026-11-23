// The towers simulation. No edges, no play.core dishes, no aspect ratio to worry about: everything
// lives directly in columns and rows. Ground level sits 70% down the screen, so each tower starts in
// the top 70% and has an underground band below it to dig into. Nothing here worries about long-term
// balance or an "end state" — it is a small, chaotic civilization, not a fair one.
//
// Builders stack blocks to raise towers, lot by lot, across the screen. Every tower is a grid of
// cells (its width by its height): a hit carves a round crater, Worms-2D style, out of wherever it
// actually lands, not off the top — the roofline stays put, and the building keeps standing around
// the hole, overhangs and all, until enough craters sever a row clean across and the whole thing comes
// down. Some towers are gun emplacements: a cannon (about 1 in 40) or a machine gun (about 1 in 10),
// each once finished picks another tower at random and opens fire. A shell, round, drone or
// interceptor cannot pass through standing material (finished or not, and craters let it straight
// through): whatever solid cell it reaches first is what it hits, intended target or not.
//
// A hit has a 1 in 4 chance of launching a drone from the roof of whoever was hit, back at whoever
// fired: the drone has a 50/50 chance of actually landing on target; meanwhile its target sees it
// coming and fires back at the drone alone (not at other towers) until it is destroyed or lands — each
// of those shots misses 70% of the time, and a miss keeps flying and can still hit whatever is in its
// path, unless it flies off screen.
//
// Getting hit starts a slow repair (a construction crew takes 5-10s to show up, then 20-30s to patch
// every crater open at the time; a fresh hit while that is under way burns the crew and the clock
// starts over) rather than the fast initial build. Knocked down entirely, a tower is simply unfinished
// again, like a brand new lot, and builders raise it from scratch at the normal pace.
//
// A while after a tower is finished, it starts digging a bunker straight down beneath itself. If the
// tower falls while its bunker has depth, the bunker rots: a Game-of-Life-style decay (survive with 2
// or 3 neighbours, never born) eats it from a solid block down to nothing within a few steps, leaving
// plain soil behind.
//
// When every tower in the skyline is finished and undamaged, it is torn down after a pause and a new
// one begins — though with weapons around, that may rarely happen.

import { createRng } from '../core/rng.mjs'

const SITE_WIDTH = [20, 32]        // a tower's width in columns — thick enough for a real Worms-style crater
const SITE_GAP = [1, 2]            // columns of empty street between towers
const TARGET_HEIGHT = [0.35, 0.95] // a tower's final height, as a fraction of the usable (above-ground) rows
const BUILD_SECONDS = [0.25, 0.45] // time to place one block, from scratch
const WALK_COLS_PER_SEC = 7
const IDLE_COLS_PER_SEC = 2
const BUILDERS_PER_COL = 1 / 16
const MIN_BUILDERS = 3
const MAX_BUILDERS = 12
const RESET_PAUSE_SECONDS = 5      // how long a finished, undamaged skyline stands before it is rebuilt
const KICKSTART_HEIGHT = 3         // rows the one kickstarted tower per screen starts at (see kickstart)
const PALETTE = ['#9fb4c7', '#c9a66b', '#7d9d6b', '#b07d9e', '#6b8fb0', '#b0876b']

const GROUND_FRACTION = 0.7 // ground level sits this far down the screen; the rest, below, is underground

const CANNON_CHANCE = 1 / 40       // of a fresh tower: about one in 40 is a cannon emplacement instead
const MG_CHANCE = 1 / 10           // ...and about one in 10 (of the rest) is a machine gun
const CANNON_TARGET = [5, 9]       // a cannon turret's own height, in rows
const MG_TARGET = [3, 6]
const CANNON_COOLDOWN = [4, 7]     // seconds between shots (also used for interceptor shots at a drone)
const MG_COOLDOWN = [0.3, 0.6]
const CANNON_DAMAGE = [4, 7]       // a cannon's crater radius, in cells: bigger than a machine gun round's, not building-sized
const MG_DAMAGE = [1, 2]           // a machine gun's: much smaller chunks, but it fires much faster and flies much faster too
const CANNON_SPEED = 10            // columns per second (the horizontal component of its lob): a slow, heavy shell
const MG_SPEED = 90                // a bullet: far faster than a cannonball, and flies flat (see arc, below)
const CANNON_ARC = 8               // how high a cannonball lobs, in rows, at the midpoint of its flight — always a true parabola (see fire/stepProjectiles)
const MUZZLE_FLASH_SECONDS = 0.15
const IMPACT_FLASH_SECONDS = 0.25

const DRONE_SPAWN_CHANCE = 1 / 4   // of a hit: the odds it launches a retaliation drone
const DRONE_SUCCESS_CHANCE = 0.5   // of a drone that reaches its target: the odds it actually lands
const DRONE_SPEED = 18
const DRONE_DAMAGE = [3, 5]
const DRONE_EASE = 3               // its progress along the flight accelerates as time^this: slow off the roof, fast closing in
const DRONE_LIFT_FRACTION = 0.15   // the first part of its (eased) progress is spent climbing straight up, not heading anywhere yet
const DRONE_LIFT_HEIGHT = 3        // rows gained during that climb
const DRONE_WAVE_AMPLITUDE = 2.5   // how far it weaves off its direct line while cruising
const DRONE_WAVE_CYCLES = 2.5      // how many full weaves it makes before straightening out, dead on target
const INTERCEPT_HIT_CHANCE = 0.3   // a target shooting at an incoming drone: 30% to hit it, 70% to miss
const INTERCEPTOR_SPEED = 30
const INTERCEPT_OVERSHOOT = [10, 30] // how much further a missed interceptor shot flies before it lands
const STRAY_DAMAGE = [1, 3]          // a stray or blocked shot's crater, if it happens to land on some tower

const REPAIR_DELAY = [5, 10]    // seconds after a hit before a construction crew shows up
const REPAIR_SECONDS = [20, 30] // total time for the crew to patch every crater open at the time

const BUNKER_DELAY = [10, 30]  // seconds after a tower is finished before it starts digging
const DIG_SECONDS = [1, 2]     // seconds per row of bunker dug
const ROT_STEP_SECONDS = [0.4, 0.6] // how often a fallen bunker's decay advances one generation

export class World {
  /** @param {{ rng?: import('../core/rng.mjs').Rng }} [options] */
  constructor ({ rng } = {}) {
    this.rng = rng ?? createRng(null)
    this.cols = 0
    this.rows = 0
    this.groundRow = 0 // set by setSpace: where the surface is, below which is underground
    this.screenBounds = null // set by setSpace: each screen's [col0, col1), so every screen kickstarts with a tower under way
    this.t = 0 // seconds since the start: only used to time flashes, cooldowns and delays
    /** @type {object[]} towers; see freshSite for every field */
    this.sites = []
    /** @type {{x:number, site:(object|null), state:string, buildFor:number, dir:number}[]} */
    this.builders = []
    /** @type {object[]} shells, rounds and interceptor shots currently in flight; see fire/fireInterceptor */
    this.projectiles = []
    /** @type {object[]} retaliation drones currently in flight; see spawnDrone */
    this.drones = []
    /** @type {{x:number, y:number, until:number}[]} brief mid-air flashes (a drone destroyed in flight) */
    this.sparks = []
    this.doneSeconds = 0
  }

  /**
   * Lays out a fresh skyline for a new (or resized) area. A resize always starts over.
   * @param {[number, number][]} [screenBounds] each connected screen's [col0, col1) within `cols`, so
   *   `kickstart` can give every screen a tower already under way, not a flat start; with none given,
   *   the whole area counts as a single screen.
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
    this.drones = []
    this.sparks = []
    this.doneSeconds = 0
  }

  /**
   * Gives one tower per screen (or, with no screens given, the whole area) a head start, visibly under
   * way from the very first frame. A single course would render as nothing but its own dim, sparse
   * scaffolding texture — easy to mistake for an empty lot — so this gives it a few: enough for at
   * least one solid, normally-textured row (a door or a window) under the scaffolding on top.
   */
  kickstart () {
    for (const [c0, c1] of this.screenBounds ?? [[0, this.cols]]) {
      const candidates = this.sites.filter(s => s.x0 >= c0 && s.x0 < c1)
      if (!candidates.length) continue
      const site = this.rng.pick(candidates)
      site.height = Math.min(KICKSTART_HEIGHT, Math.max(1, site.target - 1))
    }
  }

  layoutSites (cols) {
    const sites = []
    let x = 0
    while (x < cols) {
      const width = Math.min(SITE_WIDTH[0] + this.rng.int(SITE_WIDTH[1] - SITE_WIDTH[0] + 1), cols - x)
      if (width < SITE_WIDTH[0]) break // no room left for a full tower: leave it as street
      sites.push(this.freshSite(x, width))
      x += width + SITE_GAP[0] + this.rng.int(SITE_GAP[1] - SITE_GAP[0] + 1)
    }
    return sites
  }

  freshSite (x0, width) {
    const usable = Math.max(1, this.groundRow - 1) // leave the top row clear
    const category = this.rng.chance(CANNON_CHANCE) ? 'cannon' : this.rng.chance(MG_CHANCE) ? 'mg' : 'normal'
    const target = category === 'cannon' ? Math.min(usable, Math.round(this.rng.range(CANNON_TARGET)))
      : category === 'mg' ? Math.min(usable, Math.round(this.rng.range(MG_TARGET)))
        : Math.max(1, Math.round(this.rng.range(TARGET_HEIGHT) * usable))
    const cooldown = category === 'cannon' ? this.rng.range(CANNON_COOLDOWN) : category === 'mg' ? this.rng.range(MG_COOLDOWN) : 0
    return {
      x0,
      width,
      height: 0,
      target: Math.max(1, target),
      color: this.rng.pick(PALETTE),
      windowPhase: this.rng.int(2), // which columns/rows its windows light up on (purely cosmetic, see the compositor)
      category, // 'normal' | 'cannon' | 'mg'
      cooldown,
      cooldownMax: cooldown || 1, // (a weapon only) what cooldown was just reset to, so the compositor can show it recharging
      muzzleFlashUntil: 0,
      impactFlashUntil: 0,
      impactDx: 0,
      impactRow: 0,
      incomingDrone: null, // the drone this site is currently shooting at, if any
      destroyed: new Array(width * Math.max(1, target)).fill(false), // true = that cell has been blown away; see bite/carve
      damaged: false, // true while any crater is open (whether still waiting, or being repaired)
      repairDelayUntil: 0, // not repaired until this world time
      repairQueue: null, // (while damaged) cell indices still waiting for a crew
      repairRate: null, // (once repair starts) how many cells it patches per second
      repairProgress: 0,
      builtAt: null, // world time it first reached its target height (for the bunker delay)
      bunkerStartAt: null,
      bunkerTarget: null,
      bunkerDepth: 0,
      digFor: null,
      rotting: false, // its bunker is decaying after the tower fell
      rotGrid: null,
      rotWidth: 0,
      rotDepth: 0,
      rotFor: null,
    }
  }

  spawnBuilder (cols) {
    return { x: this.rng.float(0, cols), site: null, state: 'idle', buildFor: 0, dir: this.rng.sign() }
  }

  /** Where a builder stands to work a site: just to its left, in the street (or the edge, if there is no street there). */
  standingSpot (site) {
    return Math.max(0, site.x0 - 1)
  }

  /** A random tower that still needs blocks, or has a crater open past its repair delay waiting for a crew. */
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
    this.stepDigging(dt)
    this.stepRepairs(dt)
    this.stepRot(dt)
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
      if (b.site.height >= b.site.target) return // just here for show while the (automatic) repair finishes the patch
      b.buildFor -= dt
      if (b.buildFor <= 0) {
        b.site.height = Math.min(b.site.target, b.site.height + 1)
        b.buildFor = this.rng.range(BUILD_SECONDS)
      }
    }
  }

  /** With nothing left to build, a builder strolls back and forth, waiting for the next skyline. */
  wander (b, dt) {
    b.x += b.dir * IDLE_COLS_PER_SEC * dt
    if (b.x <= 0 || b.x >= this.cols) { b.x = Math.max(0, Math.min(this.cols, b.x)); b.dir *= -1 }
  }

  // ---- weapons ----------------------------------------------------------------------------------

  /** Every finished gun emplacement counts down to its next shot: at a drone if one is incoming, otherwise at a random tower. */
  stepWeapons (dt) {
    for (const site of this.sites) {
      if (site.category === 'normal' || site.height < site.target) continue // unbuilt or knocked down: it cannot fire
      site.cooldown -= dt
      if (site.cooldown > 0) continue
      if (site.incomingDrone) { this.fireInterceptor(site, site.incomingDrone); continue }
      const target = this.pickTarget(site)
      if (!target) { site.cooldown = site.cooldownMax = 0.5; continue } // nothing standing to aim at yet: try again shortly
      this.fire(site, target)
    }
  }

  /** A random tower other than `source` that is still standing. */
  pickTarget (source) {
    const candidates = this.sites.filter(s => s !== source && s.height > 0)
    return candidates.length ? this.rng.pick(candidates) : null
  }

  /** Launches a shell or round from `source`'s roof toward `target`, and resets `source`'s cooldown. */
  fire (source, target) {
    const cannon = source.category === 'cannon'
    const fromX = source.x0 + source.width / 2
    const toX = target.x0 + target.width / 2
    const fromY = roofY(source); const toY = roofY(target)
    const speed = cannon ? CANNON_SPEED : MG_SPEED
    const duration = Math.max(0.2, Math.abs(toX - fromX) / speed)
    this.projectiles.push({
      fromX, toX, fromY, toY, x: fromX, y: fromY, t: 0, duration,
      kind: cannon ? 'cannon' : 'mg', arc: cannon ? CANNON_ARC : 0, target, source,
    })
    source.muzzleFlashUntil = this.t + MUZZLE_FLASH_SECONDS
    source.cooldown = this.rng.range(cannon ? CANNON_COOLDOWN : MG_COOLDOWN)
    source.cooldownMax = source.cooldown
  }

  /** `source` shoots at an incoming `drone` instead of at another tower. */
  fireInterceptor (source, drone) {
    const fromX = source.x0 + source.width / 2
    const fromY = roofY(source)
    const duration = Math.max(0.15, Math.abs(drone.x - fromX) / INTERCEPTOR_SPEED)
    this.projectiles.push({
      fromX, toX: drone.x, fromY, toY: drone.y, x: fromX, y: fromY, t: 0, duration,
      kind: 'interceptor', arc: 0, targetDrone: drone, source,
    })
    source.muzzleFlashUntil = this.t + MUZZLE_FLASH_SECONDS
    source.cooldown = this.rng.range(source.category === 'cannon' ? CANNON_COOLDOWN : MG_COOLDOWN)
    source.cooldownMax = source.cooldown
  }

  /**
   * The standing material whose cell currently contains (x, y) — other than `exclude` — if any. A
   * crater is simply not there any more, so this looks straight through it.
   * @returns {{site:object, dx:number, row:number}|null}
   */
  siteAt (x, y, exclude) {
    for (const site of this.sites) {
      if (site === exclude || site.height <= 0) continue
      const dx = Math.floor(x - site.x0)
      const row = Math.floor(y)
      if (dx < 0 || dx >= site.width || row < 0 || row >= site.height) continue
      if (site.destroyed[dx + row * site.width]) continue // a crater: it flies straight through
      return { site, dx, row }
    }
    return null
  }

  /** Flies every shot along its lob (a cannonball arcs, everything else flies flat); whatever it reaches first, it hits. */
  stepProjectiles (dt) {
    const resolved = []
    for (const p of this.projectiles) {
      p.t = Math.min(1, p.t + dt / p.duration)
      p.x = p.fromX + (p.toX - p.fromX) * p.t
      p.y = p.fromY + (p.toY - p.fromY) * p.t + p.arc * 4 * p.t * (1 - p.t)
      const hit = this.siteAt(p.x, p.y, p.source)
      if (hit || p.t >= 1) resolved.push([p, hit])
    }
    this.projectiles = this.projectiles.filter(p => !resolved.some(([rp]) => rp === p))
    for (const [p, hit] of resolved) this.resolveProjectile(p, hit)
  }

  resolveProjectile (p, hit) {
    if (p.kind === 'interceptor') return this.resolveInterceptor(p, hit)
    if (!hit) return // reached the end of its path with nothing there any more: it simply misses
    const amount = Math.max(1, Math.round(this.rng.range(p.kind === 'cannon' ? CANNON_DAMAGE : MG_DAMAGE)))
    this.bite(hit.site, hit.dx, hit.row, amount)
    if (p.source && this.rng.chance(DRONE_SPAWN_CHANCE)) this.spawnDrone(hit.site, p.source)
  }

  /** Blocked by a building before it ever reached the drone: that building takes the hit. Otherwise, 30% to down the drone, 70% to miss and fly on. */
  resolveInterceptor (p, hit) {
    if (hit) { this.bite(hit.site, hit.dx, hit.row, Math.max(1, Math.round(this.rng.range(STRAY_DAMAGE)))); return }
    const drone = p.targetDrone
    if (this.rng.chance(INTERCEPT_HIT_CHANCE)) {
      this.drones = this.drones.filter(d => d !== drone)
      if (drone.target.incomingDrone === drone) drone.target.incomingDrone = null
      this.sparks.push({ x: drone.x, y: drone.y, until: this.t + 0.2 })
      return
    }
    const dir = Math.sign(p.toX - p.fromX) || 1
    const landX = p.toX + dir * this.rng.range(INTERCEPT_OVERSHOOT)
    if (landX < 0 || landX >= this.cols) return // flew off screen: no harm done
    const victim = this.sites.find(s => landX >= s.x0 && landX < s.x0 + s.width && s.height > 0)
    if (victim) this.bite(victim, Math.min(victim.width - 1, Math.max(0, Math.floor(landX - victim.x0))), Math.max(0, victim.height - 1), Math.max(1, Math.round(this.rng.range(STRAY_DAMAGE))))
  }

  /** A hit site has a 1 in 4 chance of sending a drone back at whoever fired. */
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

  /** Flies every drone along its own flight path (see droneXY); whatever it reaches first — its target, or something else in the way — it hits. */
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

  /** Crashes into whatever it hit first. Reaching its real target, it is 50/50 whether it actually lands, or explodes a few rows off, harmlessly. */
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

  /**
   * Carves a round crater out of a site centred on (dx, row) — Worms-2D style: material disappears
   * exactly where it was hit, not off the top, and the roofline does not move. A fresh hit always
   * resets the repair clock and rebuilds the whole repair queue — any crew already at work there burns
   * and has to start again. If a crater ever cuts a row clean across the full width, the tower falls.
   */
  bite (site, dx, row, amount) {
    if (site.height <= 0) return // nothing there to hit
    this.carve(site, dx, row, amount)

    site.damaged = true
    site.repairDelayUntil = this.t + this.rng.range(REPAIR_DELAY)
    site.repairRate = null // recomputed by stepRepairs, from the fresh queue
    site.repairProgress = 0
    site.repairQueue = []
    for (let r = 0; r < site.height; r++) {
      for (let c = 0; c < site.width; c++) if (site.destroyed[c + r * site.width]) site.repairQueue.push(c + r * site.width)
    }
    for (const b of this.builders) if (b.site === site) { b.site = null; b.state = 'idle' } // the crew burns

    site.impactFlashUntil = this.t + IMPACT_FLASH_SECONDS
    site.impactDx = dx
    site.impactRow = row

    for (let r = 0; r < site.height; r++) {
      let severed = true
      for (let c = 0; c < site.width; c++) if (!site.destroyed[c + r * site.width]) { severed = false; break }
      if (severed) { this.collapse(site); break }
    }
  }

  /** Marks every cell within `radius` of (cx, cy) as blown away, clamped to the site and its current height. */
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

  /** Severed clean through: the tower falls, every repair/bunker timer resets, and a standing bunker starts to rot. */
  collapse (site) {
    site.height = 0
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

  /** Once its repair delay has passed, a crew patches one cell of a bitten site's queue at a time, clearing the whole thing over a fixed total time. */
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

  /** A finished, intact, non-rotting tower starts digging a while after it is built, and keeps digging at its own pace. */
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

  /** A fallen bunker decays a generation at a time until nothing is left. */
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

  /** Once every tower stands undamaged at its target height, waits `RESET_PAUSE_SECONDS` then rebuilds the skyline. */
  stepCompletion (dt) {
    if (!this.sites.length || this.sites.some(s => s.height < s.target || s.damaged)) { this.doneSeconds = 0; return }
    this.doneSeconds += dt
    if (this.doneSeconds < RESET_PAUSE_SECONDS) return
    this.sites = this.layoutSites(this.cols)
    this.kickstart()
    for (const b of this.builders) { b.site = null; b.state = 'idle' }
    this.projectiles = []
    this.drones = []
    this.sparks = []
    this.doneSeconds = 0
  }
}

/** A tower's own roof, as a y-coordinate: its topmost row occupies [height - 1, height), so this aims at the middle of it, not the open-ended edge. */
function roofY (site) {
  return Math.max(0, site.height - 0.5)
}

/**
 * Where a drone is, `s` (0..1) of the way along its own flight: not a straight line. It climbs
 * straight up off the roof first, then weaves side to side on a decaying sine wave as it closes in,
 * straightening out to land exactly on target.
 */
function droneXY (d, s) {
  if (s <= DRONE_LIFT_FRACTION) {
    return { x: d.fromX, y: d.fromY + DRONE_LIFT_HEIGHT * (s / DRONE_LIFT_FRACTION) }
  }
  const k = (s - DRONE_LIFT_FRACTION) / (1 - DRONE_LIFT_FRACTION) // 0..1 across the cruise
  const liftedY = d.fromY + DRONE_LIFT_HEIGHT
  const x = d.fromX + (d.toX - d.fromX) * k
  const y = liftedY + (d.toY - liftedY) * k + DRONE_WAVE_AMPLITUDE * Math.sin(k * DRONE_WAVE_CYCLES * 2 * Math.PI) * (1 - k)
  return { x, y }
}

/** One step of Conway's rule with no births, only deaths: a solid shape erodes from a block down to nothing in a few generations. */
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

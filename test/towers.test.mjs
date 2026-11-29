import { test } from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { World } from '../src/towers/world.mjs'
import { composeScreen } from '../src/towers/compositor.mjs'
import { TowersScene } from '../src/saver/towers-scene.mjs'
import { createRng } from '../src/core/rng.mjs'
import { MSG, encode, LineDecoder } from '../src/saver/protocol.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const run = (world, seconds, dt = 1 / 30) => { for (let t = 0; t < seconds; t += dt) world.step(dt) }
const runUntil = (world, predicate, maxSeconds = 120, dt = 1 / 30) => {
  for (let t = 0; t < maxSeconds; t += dt) {
    world.step(dt)
    if (predicate(world)) return t
  }
  throw new Error('condition never became true')
}

// ---- world --------------------------------------------------------------------------------------

test('towers world: sites are laid out left to right, inside the area, with thin varied widths [6, 16] and 2-3 kickstarted', () => {
  const world = new World({ rng: createRng(1) })
  world.setSpace(300, 40)
  assert.ok(world.sites.length >= 15, `expected many thinner towers across 300 cols, got ${world.sites.length}`)
  for (const s of world.sites) {
    assert.ok(s.x0 >= 0 && s.x0 + s.width <= 300, 'inside the area')
    assert.ok(s.width >= 6 && s.width <= 16, `width ${s.width} in [6, 16]`)
    assert.ok(s.target > 0 && s.target < 40, 'a real target, below the top row')
    assert.ok(s.height === 0 || (s.height > 0 && s.height < s.target), 'nothing built yet, except kickstarted towers')
  }
  assert.ok(world.sites.some(s => s.width <= 8), 'includes skinny pencil spires (6-8)')
  assert.ok(world.sites.some(s => s.width >= 9 && s.width <= 12), 'includes medium towers (9-12)')
  assert.ok(world.sites.some(s => s.width >= 13), 'includes wider towers (13-16)')
  const startedCount = world.sites.filter(s => s.height > 0).length
  assert.ok(startedCount >= 2 && startedCount <= 3, `2-3 towers kickstart per screen, got ${startedCount}`)
})

test('towers world: every screen kickstarts with 2-3 towers already under way, not a flat start', () => {
  const world = new World({ rng: createRng(26) })
  world.setSpace(300, 30, [[0, 100], [100, 200], [200, 300]])
  for (const [c0, c1] of [[0, 100], [100, 200], [200, 300]]) {
    const inRange = world.sites.filter(s => s.x0 >= c0 && s.x0 < c1)
    const started = inRange.filter(s => s.height > 0)
    assert.ok(started.length >= 2 && started.length <= 3, `screen [${c0}, ${c1}) has 2-3 towers started, got ${started.length}`)
    for (const s of started) assert.ok(s.height < s.target, 'still visibly unfinished, not already complete')
  }
})

test('compositor: a kickstarted tower (more than one course up) shows real facade, not just its own dim scaffolding', () => {
  const world = new World({ rng: createRng(27) })
  world.setSpace(300, 30, [[0, 300]])
  const started = world.sites.find(s => s.height > 0)
  const grid = composeScreen({ sites: [started], builders: [], col0: 0, cols: 300, rows: 30, groundRow: world.groundRow })
  const groundRow = world.groundRow
  const groundCell = grid[started.x0 + 1 + groundRow * 300] // one column in from the edge, to dodge the corner pillar
  assert.notEqual(groundCell.char, '░', 'the ground floor is not just the dim raw-course texture')
  assert.notEqual(groundCell, null)
})

test('towers world: builders raise every site to its target height, then go idle', () => {
  const world = new World({ rng: createRng(2) })
  world.setSpace(120, 30)
  for (const s of world.sites) s.category = 'normal' // isolate plain construction from the weapons below
  runUntil(world, w => w.sites.every(s => s.height >= s.target))
  for (const s of world.sites) assert.equal(s.height, s.target)
})

test('towers world: once the skyline is finished, after a pause it is torn down and rebuilt', () => {
  const world = new World({ rng: createRng(3) })
  world.setSpace(100, 25)
  for (const s of world.sites) s.category = 'normal' // isolate the reset mechanic from the weapons below
  runUntil(world, w => w.sites.every(s => s.height >= s.target))
  run(world, 6) // past the reset pause
  assert.ok(world.sites.some(s => s.height < s.target), 'a new skyline is under construction')
})

test('towers world: a builder never strays outside the area, nor does a tower', () => {
  const world = new World({ rng: createRng(4) })
  world.setSpace(80, 20)
  run(world, 5)
  for (const b of world.builders) assert.ok(b.x >= 0 && b.x <= 80, `builder at ${b.x}`)
  for (const s of world.sites) assert.ok(s.x0 >= 0 && s.x0 + s.width <= 80)
})

test('towers world: setSpace on an unchanged size keeps the skyline as it is', () => {
  const world = new World({ rng: createRng(5) })
  world.setSpace(90, 22)
  run(world, 1)
  const before = world.sites.map(s => s.height)
  world.setSpace(90, 22)
  assert.deepEqual(world.sites.map(s => s.height), before)
})

// ---- weapons --------------------------------------------------------------------------------------

const makeSite = overrides => {
  const base = {
    x0: 0, width: 10, height: 0, target: 5, color: '#9fb4c7', windowPhase: 0,
    category: 'normal', cooldown: 0, cooldownMax: 1, burstLeft: 0, burstTarget: null,
    muzzleFlashUntil: 0, impactFlashUntil: 0, impactDx: 0, impactRow: 0,
    incomingDrone: null, damaged: false, repairDelayUntil: 0, repairQueue: null, repairRate: null, repairProgress: 0,
    builtAt: null, bunkerStartAt: null, bunkerTarget: null, bunkerDepth: 0, digFor: null,
    rotting: false, rotGrid: null, rotWidth: 0, rotDepth: 0, rotFor: null,
    ...overrides,
  }
  if (!('destroyed' in overrides)) base.destroyed = new Array(base.width * Math.max(1, base.target)).fill(false)
  return base
}

test('weapons: a finished cannon fires on another standing tower, carving a crater out of it', () => {
  const world = new World({ rng: createRng(10) })
  world.cols = 200; world.rows = 20
  const cannon = makeSite({ x0: 0, width: 10, height: 6, target: 6, category: 'cannon' })
  const target = makeSite({ x0: 60, width: 60, height: 10, target: 10 }) // wide enough that one cannon-sized crater can't sever it
  const decoy = makeSite({ x0: 200, width: 20, height: 0, target: 100 }) // both the above start already finished: keeps the skyline "incomplete" so a slow shell isn't wiped by the reset mid-flight
  world.sites = [cannon, target, decoy]
  world.builders = [] // nothing repairing, so the hit is easy to see

  run(world, 0.1) // its cooldown starts at 0: it fires almost immediately
  assert.equal(world.projectiles.length, 1, 'a projectile is launched')
  const p = world.projectiles[0]
  assert.equal(p.kind, 'cannon')
  assert.ok(cannon.muzzleFlashUntil > world.t, 'a muzzle flash at the moment it fires')
  cannon.cooldown = 999 // a slow cannonball can outlive its own cooldown; don't let it fire a second shot mid-test

  run(world, p.duration + 0.2) // let it fly and land
  assert.equal(world.projectiles.length, 0, 'the projectile is gone once it lands')
  assert.equal(target.height, 10, 'it still stands: a crater, not a shaved-off roofline')
  assert.ok(target.destroyed.some(Boolean), 'a crater was carved')
  assert.equal(target.damaged, true)
  assert.ok(target.impactFlashUntil > 0, 'an impact flash where it hit')
  assert.ok(target.impactRow >= 0 && target.impactRow < target.height, 'right where it actually hit, inside the structure')
})

test('weapons: enough craters sever a row clean across, and the tower falls back into the build queue', () => {
  const world = new World({ rng: createRng(11) })
  world.cols = 50; world.rows = 20
  const target = makeSite({ x0: 10, width: 8, height: 6, target: 10 })
  world.sites = [target]
  world.builders = []

  world.bite(target, 4, 3, 1) // a small crater: it still stands
  assert.equal(target.height, 6, 'still standing after a small crater')
  assert.ok(target.destroyed.some(Boolean))

  world.bite(target, 4, 3, 10) // deep enough to sever the row clean across
  assert.equal(target.height, 0, 'knocked all the way down')
  assert.equal(target.damaged, false)
  assert.equal(world.pickSite(), target, 'back in the build queue, like any unfinished tower')
})

test('weapons: a crater starts a slow repair — nothing happens until the delay passes, then it is fully patched', () => {
  const world = new World({ rng: createRng(15) })
  world.cols = 50; world.rows = 20
  const site = makeSite({ x0: 0, width: 12, height: 8, target: 8 })
  world.sites = [site]
  world.builders = []

  world.bite(site, 6, 4, 3)
  const openAfterHit = site.repairQueue.length
  assert.ok(openAfterHit > 0)
  run(world, 2) // well inside the 5-10s delay
  assert.equal(site.repairQueue.length, openAfterHit, 'nobody has started yet')

  run(world, 40) // past the delay and the 20-30s repair, comfortably
  assert.equal(site.damaged, false, 'fully patched')
  assert.ok(site.destroyed.every(c => !c), 'every crater is filled back in')
})

test('weapons: a fresh hit mid-repair burns the crew and the clock starts over', () => {
  const world = new World({ rng: createRng(16) })
  world.cols = 50; world.rows = 20
  const site = makeSite({ x0: 0, width: 12, height: 8, target: 8 })
  world.sites = [site]
  world.builders = []

  world.bite(site, 6, 4, 3)
  const openAfterHit = site.repairQueue.length
  run(world, 15) // comfortably past the first (5-10s) delay, into the repair
  const midRepairOpen = site.repairQueue.length
  assert.ok(midRepairOpen < openAfterHit, 'some progress was made')

  const crew = { x: world.standingSpot(site), site, state: 'building', buildFor: 1, dir: 1 }
  world.builders = [crew]
  world.bite(site, 2, 1, 3) // a fresh hit, elsewhere on the building, while a crew happens to be there
  assert.ok(site.repairQueue.length > midRepairOpen, 'the queue grows again: no repair progress survives a fresh hit')
  assert.ok(site.repairDelayUntil > world.t, 'the clock starts over')
  assert.equal(crew.site, null, 'the crew at the site burns and goes idle')
})

test('weapons: nothing passes through a building in its path — whatever is in the way takes the hit instead', () => {
  const world = new World({ rng: createRng(20) })
  world.cols = 200; world.rows = 20
  const shooter = makeSite({ x0: 0, width: 10, height: 6, target: 6, category: 'cannon' })
  const inTheWay = makeSite({ x0: 10, width: 80, height: 10, target: 10 }) // tall and wide (one cannon-sized crater can't sever it), right next to the shooter
  const farTarget = makeSite({ x0: 150, width: 10, height: 6, target: 6 })
  const decoy = makeSite({ x0: 180, width: 20, height: 0, target: 100 }) // all 3 above start already finished: keeps the skyline "incomplete" so the reset doesn't wipe the shot mid-flight
  world.sites = [shooter, inTheWay, farTarget, decoy]
  world.builders = []

  world.fire(shooter, farTarget) // aim it at the far target directly, bypassing random targeting
  const p = world.projectiles[0]
  shooter.cooldown = 999 // a slow cannonball can outlive its own cooldown; don't let it fire a second shot mid-test
  run(world, p.duration + 0.2)

  assert.equal(world.projectiles.length, 0)
  assert.ok(inTheWay.destroyed.some(Boolean), 'the building in the way took the hit')
  assert.ok(farTarget.destroyed.every(c => !c), 'the far target was never reached')
})

test('weapons: all 5 weapon categories spawn at expected shares (~47% armed total)', () => {
  const world = new World({ rng: createRng(14) })
  world.groundRow = 25
  const sites = Array.from({ length: 5000 }, (_, i) => world.freshSite(i * 12, 10))
  const share = cat => sites.filter(s => s.category === cat).length / sites.length
  const armed = 1 - share('normal')
  assert.ok(armed >= 0.45 && armed <= 0.52, `armed share: ${armed}`)
  assert.ok(Math.abs(share('mg') - 0.14) < 0.025, `mg share: ${share('mg')}`)
  assert.ok(Math.abs(share('cannon') - 0.11) < 0.025, `cannon share: ${share('cannon')}`)
  assert.ok(Math.abs(share('mortar') - 0.09) < 0.02, `mortar share: ${share('mortar')}`)
  assert.ok(Math.abs(share('laser') - 0.06) < 0.02, `laser share: ${share('laser')}`)
  assert.ok(Math.abs(share('missile') - 0.07) < 0.02, `missile share: ${share('missile')}`)
})

test('weapons: a machine gun fires a rapid 3-5 round burst before entering its burst cooldown', () => {
  const world = new World({ rng: createRng(31) })
  world.cols = 200; world.rows = 25
  const mg = makeSite({ x0: 0, width: 8, height: 6, target: 6, category: 'mg' })
  const target = makeSite({ x0: 140, width: 40, height: 12, target: 12 })
  const decoy = makeSite({ x0: 185, width: 10, height: 0, target: 50 })
  world.sites = [mg, target, decoy]
  world.builders = []

  let fired = 0
  for (let i = 0; i < 20; i++) {
    const before = world.projectiles.length
    world.step(0.03) // 20 * 0.03 = 0.60s: covers a full 3-5 round burst at 0.08s spacing, well under 1.1s cooldown
    if (world.projectiles.length > before) fired += world.projectiles.length - before
  }
  assert.ok(fired >= 3 && fired <= 5, `expected 3-5 rounds in one burst, got ${fired}`)
  assert.equal(mg.burstLeft, 0, 'burst finished')
  assert.ok(mg.cooldown >= 0.6, `entered full burst cooldown: ${mg.cooldown}`)
})

test('weapons: a mortar rocket splits near apogee (t >= 0.52) into 4 cluster bomblets fanning across targetX ± 10', () => {
  const world = new World({ rng: createRng(32) })
  world.cols = 200; world.rows = 30
  const mortar = makeSite({ x0: 0, width: 8, height: 6, target: 6, category: 'mortar' })
  const target = makeSite({ x0: 90, width: 30, height: 8, target: 8 })
  const decoy = makeSite({ x0: 180, width: 10, height: 0, target: 50 })
  world.sites = [mortar, target, decoy]
  world.builders = []

  world.fire(mortar, target)
  mortar.cooldown = 999
  assert.equal(world.projectiles.length, 1)
  const rocket = world.projectiles[0]
  assert.equal(rocket.kind, 'mortar')
  const aimX = rocket.toX

  runUntil(world, w => w.projectiles.some(p => p.kind === 'bomblet'), 5, 1 / 60)
  const bomblets = world.projectiles.filter(p => p.kind === 'bomblet')
  assert.equal(bomblets.length, 4, 'splits into 4 bomblets')
  assert.ok(world.sparks.length >= 1, 'spark burst at split apogee')
  for (const b of bomblets) {
    assert.ok(Math.abs(b.toX - aimX) <= 10.001, `bomblet toX ${b.toX} within ±10 of ${aimX}`)
  }

  run(world, 3)
  assert.ok(target.destroyed.some(Boolean), 'cluster bomblets rained down and carved craters')
})

test('weapons: a laser fires an instantaneous beam that pierces up to 2 standing towers and stops before a 3rd', () => {
  const world = new World({ rng: createRng(33) })
  world.cols = 200; world.rows = 30; world.groundRow = 21
  const laser = makeSite({ x0: 0, width: 8, height: 10, target: 10, category: 'laser' })
  const first = makeSite({ x0: 30, width: 14, height: 16, target: 16 })
  const second = makeSite({ x0: 60, width: 14, height: 16, target: 16 })
  const third = makeSite({ x0: 95, width: 14, height: 16, target: 16 })
  world.sites = [laser, first, second, third]
  world.builders = []

  world.fire(laser, third)
  assert.equal(world.beams.length, 1, 'an active beam was created')
  assert.ok(Math.abs((world.beams[0].until - world.beams[0].born) - 0.35) < 1e-6, '0.35s beam lifetime')
  assert.ok(first.destroyed.some(Boolean), 'pierced the 1st tower')
  assert.ok(second.destroyed.some(Boolean), 'pierced the 2nd tower')
  assert.ok(third.destroyed.every(c => !c), 'terminated after piercing 2 towers, sparing the 3rd')

  run(world, 0.45)
  assert.equal(world.beams.length, 0, 'beam expires after 0.35s')
})

test('weapons: a missile preferentially aims at tall towers and carves a massive crater with shockwave sparks', () => {
  const world = new World({ rng: createRng(34) })
  world.cols = 200; world.rows = 35; world.groundRow = 24
  const missile = makeSite({ x0: 0, width: 8, height: 8, target: 8, category: 'missile' })
  const shorty = makeSite({ x0: 40, width: 10, height: 2, target: 2 })
  const skyscraper = makeSite({ x0: 100, width: 36, height: 20, target: 20 })
  const decoy = makeSite({ x0: 180, width: 10, height: 0, target: 50 })
  world.sites = [missile, shorty, skyscraper, decoy]
  world.builders = []

  let pickedTall = 0
  for (let i = 0; i < 200; i++) if (world.pickTallTarget(missile) === skyscraper) pickedTall++
  assert.ok(pickedTall > 180, `missile strongly prefers tall towers: ${pickedTall}/200`)

  world.fire(missile, skyscraper)
  missile.cooldown = 999
  const warhead = world.projectiles[0]
  assert.equal(warhead.kind, 'missile')
  run(world, warhead.duration + 0.2)
  const destroyedCells = skyscraper.destroyed.filter(Boolean).length
  assert.ok(destroyedCells >= 40, `devastating mega-crater carved (${destroyedCells} cells)`)
  assert.ok(world.sparks.length > 0 || world.debris.length > 0, 'shockwave sparks and debris spawned')
})

test('destruction: upper-row severing (r > 2) shears only the top section while base severing (r <= 2) collapses to 0', () => {
  const world = new World({ rng: createRng(35) })
  world.cols = 100; world.rows = 30; world.groundRow = 21
  const spire = makeSite({ x0: 10, width: 7, height: 12, target: 12 })
  world.sites = [spire]
  world.builders = [world.spawnBuilder(100)]

  // Small lower nick at row 1 (not severed), then a clean sever across row 7 (r > 2)
  world.bite(spire, 1, 1, 1)
  world.bite(spire, 3, 7, 4) // radius 4 across width 7 severs rows 4..10 while keeping rows 0..2 standing
  assert.ok(spire.height > 2 && spire.height <= 7, `sheared to stump height ${spire.height}, not collapsed to 0`)
  assert.ok(spire.destroyed.slice(spire.height * spire.width).every(c => !c), 'destroyed flags above sheared height cleared')
  assert.equal(spire.damaged, true, 'lower craters remain queued for repair')
  assert.ok(world.debris.length > 0 && world.smoke.length > 0, 'shearing spawns falling debris and rising smoke')
  assert.equal(world.pickSite(), spire, 'builders can immediately rebuild the sheared upper storeys')

  // Step debris & smoke: debris falls under gravity toward y=0, smoke rises
  const smokeY0 = world.smoke[0].y
  run(world, 0.3)
  if (world.smoke.length) assert.ok(world.smoke[0].y > smokeY0, 'smoke drifts upward')

  // Now sever at the base (r <= 2): full collapse to 0
  world.bite(spire, 3, 1, 5)
  assert.equal(spire.height, 0, 'base sever collapses the entire tower to 0')
  assert.equal(spire.damaged, false)
})

test('weapons: a cannon lobs in an arc; a machine gun flies flat', () => {
  const cannonWorld = new World({ rng: createRng(12) })
  cannonWorld.cols = 100; cannonWorld.rows = 20
  cannonWorld.sites = [makeSite({ x0: 0, width: 10, height: 6, target: 6, category: 'cannon' }), makeSite({ x0: 60, width: 10, height: 2, target: 2 })]
  cannonWorld.builders = []
  run(cannonWorld, 0.05)
  const ball = cannonWorld.projectiles[0]
  run(cannonWorld, ball.duration / 2 - 0.05) // roughly the midpoint of its flight
  const linearMid = (ball.fromY + ball.toY) / 2
  assert.ok(ball.y > linearMid + 1, `arcs upward at the midpoint: y=${ball.y}, linear=${linearMid}`)

  const mgWorld = new World({ rng: createRng(13) })
  mgWorld.cols = 100; mgWorld.rows = 20
  mgWorld.sites = [makeSite({ x0: 0, width: 10, height: 6, target: 6, category: 'mg' }), makeSite({ x0: 60, width: 10, height: 2, target: 2 })]
  mgWorld.builders = []
  run(mgWorld, 0.05)
  const bullet = mgWorld.projectiles[0]
  run(mgWorld, bullet.duration / 2 - 0.05)
  assert.ok(Math.abs(bullet.y - (bullet.fromY + bullet.toY) / 2) < 0.2, 'no arc for a machine-gun round')
})

// ---- drones and interceptors -----------------------------------------------------------------------

test('drones: a hit has a 35% chance to launch a retaliation drone at whoever fired', () => {
  const world = new World({ rng: createRng(17) })
  world.cols = 100; world.rows = 20
  const shooter = makeSite({ x0: 0, width: 10, height: 6, target: 6, category: 'cannon' })
  const victim = makeSite({ x0: 60, width: 10, height: 6, target: 6 })
  world.sites = [shooter, victim]
  world.builders = []

  let spawned = 0
  const n = 2000
  for (let i = 0; i < n; i++) {
    victim.destroyed.fill(false); victim.damaged = false
    shooter.incomingDrone = null
    world.drones = []
    world.resolveProjectile({ kind: 'mg', source: shooter, target: victim }, { site: victim, dx: 5, row: 3 })
    if (world.drones.length) spawned++
  }
  const share = spawned / n
  assert.ok(Math.abs(share - 0.35) < 0.035, `drone spawn share: ${share}`)
})

test('drones: reaching its real target, a drone is 50/50 to actually land; otherwise it explodes a few rows off, harmlessly', () => {
  const world = new World({ rng: createRng(18) })
  world.cols = 100; world.rows = 20
  const shooter = makeSite({ x0: 0, width: 20, height: 6, target: 6 }) // wide enough that a drone-sized bite, centred, can never sever it
  world.sites = [shooter]
  world.builders = []

  let hits = 0
  const n = 2000
  for (let i = 0; i < n; i++) {
    shooter.destroyed.fill(false); shooter.damaged = false
    const drone = { fromX: 50, toX: 10, fromY: 2, toY: 5, x: 10, y: 5, t: 1, duration: 1, source: {}, target: shooter }
    shooter.incomingDrone = drone
    world.resolveDrone(drone, { site: shooter, dx: 10, row: 5 }) // it reached its real target
    if (shooter.destroyed.some(Boolean)) hits++
    shooter.incomingDrone = null
  }
  const share = hits / n
  assert.ok(Math.abs(share - 0.5) < 0.03, `drone success share: ${share}`)
})

test('drones: a drone climbs straight up off the roof first, then weaves in on an accelerating curve, landing exactly on target', () => {
  const world = new World({ rng: createRng(25) })
  const target = makeSite({ x0: 90, width: 20, height: 100, target: 100 })
  world.sites = [] // nothing to collide with: track the raw flight path, uninterrupted
  world.builders = []
  const drone = { fromX: 0, toX: 100, fromY: 5, toY: 5, x: 0, y: 5, t: 0, duration: 1, source: null, target }
  world.drones = [drone]

  const at = t => { drone.t = t; world.stepDrones(0); return { x: drone.x, y: drone.y } } // dt=0: just recompute (x, y) at this t

  const early = at(0.05)
  assert.equal(early.x, 0, 'no horizontal movement yet')
  assert.ok(early.y > 5, 'already climbing straight up')

  const pastLiftoff = at(0.6)
  assert.ok(pastLiftoff.x > 0, 'now heading toward the target')

  const midStep = at(0.6).x - at(0.5).x // an equal step mid-flight...
  const closeStep = at(0.999).x - at(0.95).x // ...covers much less ground than the same-sized step right before impact
  assert.ok(closeStep > midStep * 2, `accelerates closing in: late step ${closeStep.toFixed(2)} vs mid step ${midStep.toFixed(2)}`)

  const strayed = [0.3, 0.5, 0.7, 0.85].map(t => at(t).y).some(y => Math.abs(y - 5) > 1)
  assert.ok(strayed, 'strays off the direct line while cruising (the climb and the weave), not a straight glide')

  const landed = at(1) // last: this resolves and removes the drone
  assert.ok(Math.abs(landed.x - 100) < 1e-9 && Math.abs(landed.y - 5) < 1e-9, 'lands exactly on target, straightened out')
})

test('drones: crashing into something else on the way hits that building, not its real target', () => {
  const world = new World({ rng: createRng(19) })
  world.cols = 100; world.rows = 20
  const shooter = makeSite({ x0: 0, width: 10, height: 6, target: 6 })
  const inTheWay = makeSite({ x0: 30, width: 10, height: 6, target: 6 })
  world.sites = [shooter, inTheWay]
  world.builders = []
  const drone = { fromX: 5, toX: 35, fromY: 6, toY: 6, x: 32, y: 4, t: 0.9, duration: 2, source: { x0: 90, width: 10 }, target: shooter }
  shooter.incomingDrone = drone

  world.resolveDrone(drone, { site: inTheWay, dx: 2, row: 4 })
  assert.ok(inTheWay.destroyed.some(Boolean), 'it crashed into the building in its way')
  assert.ok(shooter.destroyed.every(c => !c), 'the real target was never reached')
  assert.equal(shooter.incomingDrone, null, 'the target stops watching for it either way')
})

test('interceptors: a site with an incoming drone shoots only at the drone, not at other towers', () => {
  const world = new World({ rng: createRng(21) })
  world.cols = 100; world.rows = 20
  const defender = makeSite({ x0: 60, width: 10, height: 6, target: 6, category: 'mg' })
  const bystander = makeSite({ x0: 0, width: 10, height: 6, target: 6 })
  world.sites = [bystander, defender]
  world.builders = []
  const drone = { fromX: 5, toX: 65, fromY: 6, toY: 6, x: 40, y: 6, t: 0.5, duration: 2, source: bystander, target: defender }
  world.drones = [drone]
  defender.incomingDrone = drone

  run(world, 0.1) // its cooldown starts at 0: it fires almost immediately
  const shot = world.projectiles.find(p => p.kind === 'interceptor')
  assert.ok(shot, 'an interceptor shot was fired')
  assert.equal(shot.targetDrone, drone)
})

test('interceptors: 30% to down the drone outright; otherwise it misses and the shot flies on, landing somewhere unless it flies off screen', () => {
  const world = new World({ rng: createRng(22) })
  world.cols = 200; world.rows = 20
  const defender = makeSite({ x0: 100, width: 10, height: 6, target: 6 })
  world.sites = [defender]
  world.builders = []

  let destroyed = 0
  const n = 1500
  for (let i = 0; i < n; i++) {
    const drone = { fromX: 0, toX: 105, fromY: 6, toY: 6, x: 90, y: 6, t: 0.9, duration: 2, source: {}, target: defender }
    world.drones = [drone]
    defender.incomingDrone = drone
    const shot = { fromX: 105, toX: 90, fromY: 6, toY: 6, x: 90, y: 6, t: 1, duration: 1, kind: 'interceptor', targetDrone: drone, source: defender }
    world.resolveInterceptor(shot, null)
    if (!world.drones.includes(drone)) destroyed++
  }
  const share = destroyed / n
  assert.ok(Math.abs(share - 0.3) < 0.03, `interceptor hit share: ${share}`)
})

// ---- the underground: bunkers and their rot ----------------------------------------------------

test('bunkers: a finished, intact tower starts digging a while after it is built, and keeps digging at its own pace', () => {
  const world = new World({ rng: createRng(23) })
  world.cols = 50; world.rows = 20
  world.groundRow = 14 // room underground: rows - 1 - groundRow = 5
  const site = makeSite({ x0: 0, width: 10, height: 6, target: 6 })
  const decoy = makeSite({ x0: 20, width: 10, height: 0, target: 100 }) // keeps the skyline "incomplete" so it is never torn down mid-test
  world.sites = [site, decoy]
  world.builders = []

  run(world, 5) // not yet: still inside the 10-30s delay
  assert.equal(site.bunkerDepth, 0)

  run(world, 30) // comfortably past the delay
  assert.ok(site.bunkerDepth > 0, 'it has started digging')
})

test('bunkers: if the tower falls while its bunker has depth, the bunker rots away to nothing within a few generations', () => {
  const world = new World({ rng: createRng(24) })
  world.cols = 50; world.rows = 20
  world.groundRow = 14
  const site = makeSite({ x0: 0, width: 10, height: 6, target: 6, bunkerDepth: 4 })
  world.sites = [site]
  world.builders = []

  world.bite(site, 5, 3, 10) // enough to knock it down entirely
  assert.equal(site.height, 0)
  assert.equal(site.rotting, true)
  assert.equal(site.bunkerDepth, 0, 'no longer an active bunker: it is decaying remains now')
  assert.ok(site.rotGrid.every(Boolean), 'starts fully solid')

  run(world, 5) // "rots rapidly": a handful of generations is plenty
  assert.equal(site.rotting, false, 'eroded away to nothing')
  assert.equal(site.rotGrid, null)
})

// ---- compositor -----------------------------------------------------------------------------------

test('compositor: a tower is a facade — pillars at the edges, a door, lit windows, floor ledges and wall texture', () => {
  const site = { x0: 2, width: 12, height: 4, target: 8, color: '#4080c0', windowPhase: 0, destroyed: new Array(12 * 4).fill(false) }
  const grid = composeScreen({ sites: [site], builders: [], col0: 0, cols: 20, rows: 8 })
  const g = (worldX, y) => grid[worldX + y * 20] // col0 is 0, so the world column is the grid column
  const groundRow = 7

  assert.equal(g(2, groundRow).char, '║', 'a pillar at the left edge') // dx=0, h=0
  assert.equal(g(2, groundRow).color, '#4080c0')
  assert.equal(g(13, groundRow - 3).char, '░', 'the raw, freshly placed top course, even at an edge') // dx=11 (edge), h=3 (top, unfinished)

  assert.equal(g(7, groundRow).char, '∩', 'a door at the ground floor') // dx=5
  assert.equal(g(3, groundRow).char, '─', 'a floor ledge elsewhere on the ground floor') // dx=1

  assert.equal(g(5, groundRow - 1).char, '▪', 'a lit window') // dx=3, h=1
  assert.equal(g(3, groundRow - 1).char, '▒', 'plain wall beside it') // dx=1, h=1

  assert.equal(g(2, groundRow - 4), null, 'nothing above the built height yet')
  assert.equal(g(0, groundRow), null, 'nothing before the tower starts')
})

test('compositor: a finished tower gets a roof, with an aerial at its centre', () => {
  const site = { x0: 0, width: 5, height: 3, target: 3, color: '#4080c0', windowPhase: 0, destroyed: new Array(5 * 3).fill(false) }
  const grid = composeScreen({ sites: [site], builders: [], col0: 0, cols: 5, rows: 3 })
  assert.equal(grid[2 + 0 * 5].char, '┬', 'the aerial, at the centre column') // dx=2 (mid), row=2 (top, finished)
  assert.equal(grid[0 + 0 * 5].char, '▀', 'a flat roofline elsewhere') // dx=0, row=2
})

test('compositor: a cannon turret shows a recharge animation — a bar that climbs as its cooldown counts down, and flips colour when ready', () => {
  const site = { x0: 0, width: 5, height: 3, target: 3, color: '#4080c0', windowPhase: 0, category: 'cannon', cooldown: 6, cooldownMax: 6, destroyed: new Array(5 * 3).fill(false) }
  const freshlyFired = composeScreen({ sites: [site], builders: [], col0: 0, cols: 5, rows: 3 })
  assert.equal(freshlyFired[2 + 0 * 5].char, '▁', 'just fired: the bar is empty')
  assert.equal(freshlyFired[2 + 0 * 5].color, '#ff5a3c')

  site.cooldown = 0 // fully recharged
  const ready = composeScreen({ sites: [site], builders: [], col0: 0, cols: 5, rows: 3 })
  assert.equal(ready[2 + 0 * 5].char, '█', 'ready to fire: the bar is full')
  assert.equal(ready[2 + 0 * 5].color, '#ffe08a', 'and flips to the "ready" colour')

  site.cooldown = 3 // halfway
  const half = composeScreen({ sites: [site], builders: [], col0: 0, cols: 5, rows: 3 })
  assert.equal(half[2 + 0 * 5].char, '▅', 'about halfway charged')
  assert.equal(half[2 + 0 * 5].color, '#ff5a3c', 'not ready yet: still the recharging colour')
})

test('compositor: a crater shows a rough rim where it meets standing material, and is hollow at its centre — the roofline never moves', () => {
  const width = 10; const height = 6
  const destroyed = new Array(width * height).fill(false)
  // a 3x3 crater centred on (4, 3)
  for (const [dx, row] of [[3, 2], [3, 3], [3, 4], [4, 2], [4, 3], [4, 4], [5, 2], [5, 3], [5, 4]]) destroyed[dx + row * width] = true
  const site = { x0: 0, width, height, target: height, color: '#4080c0', windowPhase: 0, destroyed }
  const grid = composeScreen({ sites: [site], builders: [], col0: 0, cols: 10, rows: 8 })
  const groundRow = 7
  const at = (dx, row) => grid[dx + (groundRow - row) * 10]

  assert.equal(at(3, 3).char, '▄', 'a rim cell, where the crater meets standing material')
  assert.equal(at(3, 3).color, '#3a2418')
  assert.equal(at(4, 3), null, 'deep inside the crater: hollow')
  assert.equal(at(1, 2).char, '▒', 'untouched wall, away from the crater')
  assert.equal(at(0, height - 1).char, '▀', 'the roofline stands unmoved, right over the crater below it')
})

test('compositor: the impact flash sits exactly where it hit, not at some fixed midpoint', () => {
  const site = { x0: 0, width: 10, height: 6, target: 6, color: '#4080c0', windowPhase: 0, destroyed: new Array(60).fill(false), impactFlashUntil: 5, impactDx: 2, impactRow: 4 }
  const grid = composeScreen({ sites: [site], builders: [], col0: 0, cols: 10, rows: 8, t: 1 })
  const groundRow = 7
  assert.equal(grid[2 + (groundRow - 4) * 10].char, '✳')
})

test('compositor: a builder is a little 2-char figure, and carries a block while placing one', () => {
  const idle = composeScreen({ sites: [], builders: [{ x: 4, state: 'idle', site: null }], col0: 0, cols: 10, rows: 6 })
  assert.equal(idle[4 + 4 * 10].char, 'o')
  assert.equal(idle[4 + 5 * 10].char, 'A')
  assert.equal(idle[4 + 3 * 10], null, 'no carried block while idle')

  const building = composeScreen({ sites: [], builders: [{ x: 4, state: 'building', site: { color: '#112233' } }], col0: 0, cols: 10, rows: 6 })
  assert.equal(building[4 + 3 * 10].char, '◆')
  assert.equal(building[4 + 3 * 10].color, '#112233')
})

test('compositor: a screen slices the world at its own columns (col0)', () => {
  const grid = composeScreen({ sites: [{ x0: 8, width: 4, height: 1, target: 1, color: '#fff', windowPhase: 0, destroyed: new Array(4).fill(false) }], builders: [], col0: 10, cols: 10, rows: 4 })
  assert.equal(grid[0 + 3 * 10].char, '┬', 'world column 10 (this finished tower\'s aerial) is this screen\'s column 0')
  assert.ok(grid.some(c => c))
})

test('compositor: underground soil below ground level, and a hollow bunker shaft under a tower', () => {
  const site = { x0: 2, width: 6, height: 4, target: 4, color: '#4080c0', windowPhase: 0, bunkerDepth: 2, destroyed: new Array(6 * 4).fill(false) }
  const grid = composeScreen({ sites: [site], builders: [], col0: 0, cols: 10, rows: 10, groundRow: 6 })
  assert.equal(grid[0 + 8 * 10].color, '#4a3621', 'plain soil where there is no tower')
  assert.equal(grid[2 + 7 * 10].char, '║', 'the bunker\'s side wall, under the tower\'s left edge')
  assert.equal(grid[4 + 7 * 10], null, 'the shaft is otherwise hollow, open to the dark')
})

test('compositor: a rotting bunker shows its decaying cells, reverting to soil once dead', () => {
  const site = { x0: 0, width: 2, height: 0, target: 4, color: '#4080c0', windowPhase: 0, rotting: true, rotWidth: 2, rotDepth: 1, rotGrid: [true, false] }
  const grid = composeScreen({ sites: [site], builders: [], col0: 0, cols: 5, rows: 10, groundRow: 6 })
  assert.equal(grid[0 + 7 * 5].char, '▓', 'still alive here')
  assert.equal(grid[1 + 7 * 5].color, '#4a3621', 'already dead: back to soil')
})

test('compositor: a drone, an interceptor round and a spark are drawn at their own world positions', () => {
  const grid = composeScreen({
    sites: [],
    builders: [],
    projectiles: [{ x: 3, y: 1, kind: 'interceptor' }],
    drones: [{ x: 5, y: 2 }],
    sparks: [{ x: 7, y: 0 }],
    col0: 0, cols: 10, rows: 6, groundRow: 5,
  })
  assert.equal(grid[3 + 4 * 10].char, '✕')
  assert.equal(grid[5 + 3 * 10].char, '✈')
  assert.equal(grid[7 + 5 * 10].char, '✺')
})

test('compositor: all 5 weapon classes draw distinct rooftop turrets, projectiles, beams, debris and smoke', () => {
  const mkRoof = (x0, category) => ({
    x0, width: 6, height: 4, target: 4, color: '#4080c0', windowPhase: 0,
    category, cooldown: 0, cooldownMax: 1, destroyed: new Array(24).fill(false),
  })
  const sites = [
    mkRoof(0, 'mg'),
    mkRoof(7, 'mortar'),
    mkRoof(14, 'laser'),
    mkRoof(21, 'missile'),
  ]
  const grid = composeScreen({
    sites,
    builders: [],
    projectiles: [
      { x: 30, y: 3, kind: 'mortar' },
      { x: 32, y: 3, kind: 'bomblet' },
      { x: 34, y: 3, kind: 'missile' },
    ],
    beams: [{ x0: 36, y0: 4, x1: 44, y1: 4, born: 1, until: 1.35 }],
    debris: [{ x: 46, y: 2, char: '▫', color: '#ff9f43' }],
    smoke: [{ x: 48, y: 2, vy: 2, born: 1, until: 2 }],
    t: 1,
    col0: 0, cols: 52, rows: 12, groundRow: 10,
  })
  const at = (x, row) => grid[x + (10 - row) * 52]
  assert.equal(at(3, 3).char, '≡', 'mg turret')
  assert.equal(at(10, 3).char, '▲', 'mortar turret')
  assert.equal(at(17, 3).char, '◈', 'laser turret')
  assert.equal(at(24, 3).char, '⇑', 'missile turret')
  assert.equal(at(30, 3).char, '▲', 'mortar rocket')
  assert.equal(at(32, 3).char, '✦', 'cluster bomblet')
  assert.equal(at(34, 3).char, '◆', 'missile warhead')
  assert.equal(at(40, 4).char, '━', 'fresh horizontal laser beam')
  assert.equal(at(40, 4).color, '#e6ffff', 'beam starts cyan-white')
  assert.equal(at(44, 4).char, '┼', 'beam endpoint flare')
  assert.equal(at(46, 2).char, '▫', 'debris particle')
  assert.equal(at(48, 2).char, '░', 'fresh smoke puff')
})

test('clouds: pale-blue fuzzy clouds float in the upper sky, never overwrite towers or ground, drift and evolve over time', () => {
  const cols = 160; const rows = 40; const groundRow = 28
  // Build a tall skyscraper piercing into the upper cloud band, with a hollow crater inside it
  const width = 10; const height = 25
  const destroyed = new Array(width * height).fill(false)
  // 5x5 crater high up around row 22 (screen y = 28 - 22 = 6, right in the peak cloud band!)
  for (let r = 20; r <= 24; r++) for (let dx = 2; dx <= 6; dx++) destroyed[dx + r * width] = true
  const tall = { x0: 40, width, height, target: height, color: '#c9a66b', windowPhase: 0, destroyed }

  const grid0 = composeScreen({ sites: [tall], builders: [], col0: 0, cols, rows, groundRow, t: 0, cloudSeed: 7 })
  const maxCloudRow = Math.round(groundRow * 0.46)

  // 1. Upper sky contains pale-blue cloud cells (b > g >= r, so rgb[2] > rgb[0]) and open night sky (null)
  let cloudCells = 0
  for (let y = 1; y <= maxCloudRow; y++) {
    for (let x = 0; x < cols; x++) {
      const c = grid0[x + y * cols]
      if (c && c.rgb) {
        cloudCells++
        assert.ok(c.rgb[2] > c.rgb[1] && c.rgb[1] >= c.rgb[0] && c.rgb[2] > c.rgb[0], `pale blue rgb: ${c.rgb}`)
      }
    }
  }
  assert.ok(cloudCells > 200, `upper sky has substantial clouds (${cloudCells} cells)`)
  assert.ok(cloudCells < cols * maxCloudRow * 0.65, 'leaves dark open night sky between cloud banks')

  // 2. No clouds at row 0, below maxCloudRow, at groundRow, or underground
  for (let x = 0; x < cols; x++) assert.equal(grid0[x], null, 'feathered to empty at top row 0')
  for (let y = maxCloudRow + 1; y <= groundRow; y++) {
    for (let x = 0; x < 35; x++) assert.equal(grid0[x + y * cols], null, `no clouds in lower sky row ${y}`)
  }
  for (let y = groundRow + 1; y < rows; y++) {
    for (let x = 0; x < cols; x++) assert.equal(grid0[x + y * cols].color, '#4a3621', 'underground stays soil')
  }

  // 3. Clouds never overwrite intact tower pillars/roof
  const roofY = groundRow - (height - 1)
  assert.equal(grid0[40 + roofY * cols].char, '▀', 'intact skyscraper roof is never overwritten by clouds')
  assert.equal(grid0[40 + 6 * cols].char, '║', 'intact skyscraper pillar in the cloud band is never overwritten')

  // 4. Multi-monitor col0 seam continuity: slicing at col0=80 matches cols 80..159 of the full render
  const rightSlice = composeScreen({ sites: [tall], builders: [], col0: 80, cols: 80, rows, groundRow, t: 0, cloudSeed: 7 })
  for (let y = 0; y <= maxCloudRow; y++) {
    for (let x = 0; x < 80; x++) assert.deepEqual(rightSlice[x + y * 80], grid0[(80 + x) + y * cols])
  }

  // 5. Horizontal drift over a few seconds
  const grid5 = composeScreen({ sites: [], builders: [], col0: 0, cols, rows, groundRow, t: 6, cloudSeed: 7 })
  const grid0Sky = composeScreen({ sites: [], builders: [], col0: 0, cols, rows, groundRow, t: 0, cloudSeed: 7 })
  let driftDiffs = 0
  for (let y = 1; y <= maxCloudRow; y++) {
    for (let x = 0; x < cols; x++) if (grid0Sky[x + y * cols] !== grid5[x + y * cols]) driftDiffs++
  }
  assert.ok(driftDiffs > 150, `clouds visibly drift across columns over 6s (${driftDiffs} cells changed)`)

  // 6. Shape evolution (morphing/boiling): even after shifting col0 by DRIFT_MAIN * 40s (38 cols), cloud shapes have morphed
  const coMoving = composeScreen({ sites: [], builders: [], col0: 38, cols, rows, groundRow, t: 40, cloudSeed: 7 })
  let morphDiffs = 0
  for (let y = 1; y <= maxCloudRow; y++) {
    for (let x = 0; x < cols; x++) if (grid0Sky[x + y * cols] !== coMoving[x + y * cols]) morphDiffs++
  }
  assert.ok(morphDiffs > 120, `clouds evolve in shape over 40s rather than sliding rigidly (${morphDiffs} co-moving diffs)`)
})

// ---- scene --------------------------------------------------------------------------------------

test('towers scene: one frame per screen, each sliced at the right columns', () => {
  const scene = new TowersScene({ seed: 6 })
  const screens = [{ x: 0, name: 'A', cols: 40, rows: 20, aspect: 0 }, { x: 100, name: 'B', cols: 40, rows: 20, aspect: 0 }]
  const out = scene.tick(0, 1 / 30, screens)
  assert.equal(out.length, 2)
  for (const { frame } of out) {
    assert.ok(frame.startsWith('\x1b[H'))
    assert.equal(frame.split('\r\n').length, 20)
  }
  assert.deepEqual(scene.tick(0, 1 / 30, []), [])
})

test('towers scene: with the same seed, two scenes play out the same', () => {
  const screens = [{ x: 0, name: 'A', cols: 60, rows: 20, aspect: 0 }]
  const a = new TowersScene({ seed: 9 })
  const b = new TowersScene({ seed: 9 })
  for (let i = 0; i < 50; i++) { a.tick(i * 33, 1 / 30, screens); b.tick(i * 33, 1 / 30, screens) }
  assert.deepEqual(a.world.sites.map(s => s.height), b.world.sites.map(s => s.height))
})

// ---- end to end: the real scene process over the real socket --------------------------------------

function fakeClient (socketPath, hello) {
  return new Promise((resolve, reject) => {
    const client = { frames: [], stopped: false, socket: null }
    const decoder = new LineDecoder()
    const socket = net.connect(socketPath, () => { socket.write(encode({ t: MSG.HELLO, ...hello })); resolve(client) })
    socket.setEncoding('utf8')
    socket.on('data', chunk => {
      for (const m of decoder.push(chunk)) {
        if (m.t === MSG.FRAME) client.frames.push(m.d)
        if (m.t === MSG.STOP) client.stopped = true
      }
    })
    socket.on('error', reject)
    client.socket = socket
  })
}

async function connectWhenReady (socketPath, hello) {
  for (let i = 0; i < 50; i++) {
    try { return await fakeClient(socketPath, hello) } catch { await sleep(100) }
  }
  throw new Error('the scene never opened its socket')
}

test('towers-saver-scene: a real process serves frames to every screen, then stops on request', { timeout: 15000 }, async () => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'towers-e2e-'))
  const scene = spawn(process.execPath, [join(ROOT, 'bin', 'towers-saver-scene'), '--expect', '2'], {
    env: { ...process.env, XDG_RUNTIME_DIR: runtimeDir, TOWERS_SAVER_SEED: '7' },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  let stderr = ''
  scene.stderr.on('data', d => { stderr += d })
  const exited = new Promise(resolve => scene.on('exit', (code, signal) => resolve({ code, signal })))

  try {
    const socketPath = join(runtimeDir, 'towers-saver.sock')
    const left = await connectWhenReady(socketPath, { x: 0, name: 'LEFT', cols: 60, rows: 30 })
    const right = await connectWhenReady(socketPath, { x: 2560, name: 'RIGHT', cols: 60, rows: 30 })
    await sleep(1000)

    for (const [name, client] of [['left', left], ['right', right]]) {
      assert.ok(client.frames.length >= 10, `${name}: ${client.frames.length} frames in 1 s`)
      const frame = client.frames.at(-1)
      assert.ok(frame.startsWith('\x1b[H'), `${name}: a frame starts by homing the cursor`)
      assert.equal(frame.split('\r\n').length, 30, `${name}: one line per row`)
    }
    assert.ok([...left.frames, ...right.frames].join('').includes('o'), 'a builder (drawn as "o") is on screen')

    left.socket.write(encode({ t: MSG.QUIT }))
    const { code } = await Promise.race([exited, sleep(5000).then(() => ({ code: 'timeout' }))])
    assert.equal(code, 0, `the scene exits cleanly (stderr: ${stderr})`)
    await sleep(100)
    assert.equal(right.stopped, true, 'the other window was told to stop')
  } finally {
    scene.kill('SIGKILL')
  }
})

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

test('weapons: category is assigned with roughly the requested odds (1 in 40 cannon, 1 in 10 machine gun)', () => {
  const world = new World({ rng: createRng(14) })
  world.groundRow = 25
  const sites = Array.from({ length: 4000 }, (_, i) => world.freshSite(i * 12, 10))
  const share = cat => sites.filter(s => s.category === cat).length / sites.length
  assert.ok(Math.abs(share('cannon') - 1 / 40) < 0.02, `cannon share: ${share('cannon')}`)
  assert.ok(Math.abs(share('mg') - 1 / 10) < 0.03, `mg share: ${share('mg')}`)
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

test('drones: a hit has a 1 in 4 chance to launch a retaliation drone at whoever fired', () => {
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
  assert.ok(Math.abs(share - 0.25) < 0.03, `drone spawn share: ${share}`)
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

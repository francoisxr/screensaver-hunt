// The towers scene: one tick of the towers screensaver. Owns the World (the simulation) and composes
// each screen's slice into a frame. No play.core dishes, no sockets or threads here (those live in
// towers-scene-main.mjs), which keeps it easy to test, mirroring src/saver/scene.mjs.

import { World } from '../towers/world.mjs'
import { createRng } from '../core/rng.mjs'
import { gridToAnsi } from '../core/frame.mjs'
import { composeScreen } from '../towers/compositor.mjs'
import { arrangeScreens } from './screens.mjs'

const DEFAULTS = Object.freeze({ color: '#ffffff', backgroundColor: '#000000' })

export class TowersScene {
  /** @param {{ seed?: (number|null), log?: (message: string) => void }} [options] */
  constructor ({ seed = null, log = () => {} } = {}) {
    this.log = log
    this.cloudSeed = seed !== null && seed !== undefined ? Number(seed) : Math.floor(Math.random() * 0x100000)
    this.world = new World({ rng: createRng(seed) })
  }

  /**
   * @param {number} timeMs milliseconds since the scene started
   * @param {number} dt seconds since the last tick
   * @param {import('./screens.mjs').Screen[]} allScreens every connected window
   * @returns {{ screen: import('./screens.mjs').Screen, frame: string }[]}
   */
  tick (timeMs, dt, allScreens) {
    const { screens, totalCols, rows } = arrangeScreens(allScreens)
    if (screens.length === 0) return []
    this.world.setSpace(totalCols, rows, screens.map(s => [s.col0, s.col0 + s.cols]))
    this.world.step(dt)
    return screens.map(screen => ({ screen, frame: this.drawScreen(screen) }))
  }

  drawScreen (screen) {
    const grid = composeScreen({
      sites: this.world.sites,
      builders: this.world.builders,
      projectiles: this.world.projectiles,
      beams: this.world.beams,
      drones: this.world.drones,
      sparks: this.world.sparks,
      debris: this.world.debris,
      smoke: this.world.smoke,
      t: this.world.t,
      cloudSeed: this.cloudSeed,
      col0: screen.col0,
      cols: screen.cols,
      rows: screen.rows,
      groundRow: this.world.groundRow,
    })
    return gridToAnsi(grid, screen.cols, screen.rows, DEFAULTS)
  }

  /** A one-line summary for the debug log. */
  describe () {
    const { sites, builders, projectiles, beams, drones } = this.world
    const guns = sites.filter(s => s.category !== 'normal').length
    const damaged = sites.filter(s => s.damaged).length
    return `sites=${sites.length} done=${sites.filter(s => s.height >= s.target && !s.damaged).length} damaged=${damaged} builders=${builders.length} guns=${guns} shots=${projectiles.length} beams=${beams.length} drones=${drones.length}`
  }
}

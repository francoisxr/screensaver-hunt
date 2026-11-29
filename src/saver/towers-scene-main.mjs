// The towers screensaver's scene process (started by `towers-saver`): runs the simulation and sends
// each monitor window its slice. Mirrors src/saver/scene-main.mjs, without the play.core plumbing
// (no program file, no worker threads, no dish registry: towers draws straight into the grid).
//
//   towers-saver-scene [--expect N]
//
// It waits for N display windows to say hello (or a few seconds), then runs until a client asks to
// stop, the last window goes away, or it is killed.

import { createLogger, describeError, runtimePaths } from '../core/runtime.mjs'
import { ScreenHub } from './screen-hub.mjs'
import { TowersScene } from './towers-scene.mjs'

const SAVER_NAME = 'towers-saver'
const USAGE = 'usage: towers-saver-scene [--expect N]'
const STOP_GRACE_MS = 200       // clients get this long to leave their screens before we exit
const NO_CLIENT_GRACE_MS = 4000 // after the wait for windows, give up if nobody came
const WAIT_FOR_SCREENS_MS = 3000
const STATS_EVERY_MS = 5000
const FPS = 30
const MAX_DT = 0.1 // a long stall (suspend, debugger) never advances the simulation by more than this

function parseArguments (argv) {
  let expect = 1
  for (let i = 0; i < argv.length; i++) if (argv[i] === '--expect') expect = Number(argv[++i])
  if (!Number.isFinite(expect)) throw new Error(USAGE)
  return { expect }
}

export async function main (argv = process.argv.slice(2)) {
  const { expect } = parseArguments(argv)
  const paths = runtimePaths(process.env, SAVER_NAME)
  const log = createLogger('', process.env, SAVER_NAME)
  const seed = process.env.TOWERS_SAVER_SEED !== undefined ? Number(process.env.TOWERS_SAVER_SEED) : null

  const hub = new ScreenHub({ socketPath: paths.socket, log })
  const scene = new TowersScene({ seed, log })

  let started = false
  const shutdown = () => { hub.close(); process.exit(0) }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, shutdown)
  hub.on('quit', () => { hub.stopAll(); setTimeout(shutdown, STOP_GRACE_MS) })
  hub.on('empty', () => { if (started) shutdown() })

  hub.listen()
  const waitStart = performance.now()
  const waiter = setInterval(() => {
    if (hub.readyCount >= expect || performance.now() - waitStart > WAIT_FOR_SCREENS_MS) {
      clearInterval(waiter)
      started = true
      run(hub, scene, log)
    }
  }, 50)
  setTimeout(() => { if (!started && hub.clients.size === 0) shutdown() }, WAIT_FOR_SCREENS_MS + NO_CLIENT_GRACE_MS)
}

/** The frame loop. */
function run (hub, scene, log) {
  const t0 = performance.now()
  let previous = t0
  let lastStats = 0
  let frames = 0
  setInterval(() => {
    const now = performance.now()
    const dt = Math.min(MAX_DT, (now - previous) / 1000)
    previous = now
    frames++
    try {
      for (const { screen, frame } of scene.tick(now - t0, dt, [...hub.clients])) hub.sendFrame(screen, frame)
    } catch (e) {
      log('tick error: ' + describeError(e))
    }
    if (now - lastStats > STATS_EVERY_MS) {
      log(`t=${((now - t0) / 1000).toFixed(0)}s ${(frames / ((now - lastStats) / 1000)).toFixed(0)}fps ${scene.describe()}`)
      lastStats = now
      frames = 0
    }
  }, 1000 / FPS)
}

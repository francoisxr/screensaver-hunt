# Architecture

slime-saver is a small pipeline: a **simulation** moves hunters around; every hunter is shown by a running
copy of a play.core program (a **dish**); a **compositor** turns the world into characters for each monitor;
**display clients** print them. The layers are kept apart so each can be tested, and reused, on its own.

```
 ┌───────────────────────── scene process (bin/slime-saver-scene) ─────────────────────────┐
 │                                                                                          │
 │  World (physics)  ──hunters, cookies, links──►  Scene.tick()  ──frames──►  ScreenHub     │ ◄── unix socket ──► display client
 │       ▲                                              │                                   │                     (one per monitor
 │       │                                              ▼                                   │                      window, prints
 │   Rng (seeded)                          DishRegistry ⇄ WorkerPool ⇄ worker threads        │                      the frame)
 │                                              (hunter ↔ dish)      (ProgramInstance ×N)   │
 └──────────────────────────────────────────────────────────────────────────────────────────┘
```

## Processes and threads

| Where | What | Code |
|---|---|---|
| `slime-saver` (bash) | opens one foot window per monitor (through Hyprland, so each opens on its own monitor) and starts the scene | `bin/slime-saver`, `bin/slime-saver-window` |
| scene process | owns the world, composes frames, talks to clients | `src/saver/scene-main.mjs` |
| worker threads (4 by default) | run the dishes: many `ProgramInstance`s of the play.core program | `src/saver/worker.mjs` |
| display clients (one per window) | report the window's size, print frames, stop on a key or lost focus | `src/saver/client.mjs` |

Everything the scene sends a client is one string of terminal escape codes per frame. Clients are
deliberately dumb, so the heavy work happens once, however many monitors there are.

## One frame

`Scene.tick` (`src/saver/scene.mjs`), 30 times a second:

1. `arrangeScreens` puts the connected windows side by side (`src/saver/screens.mjs`).
2. `World.step(dt)` advances the simulation (below).
3. `CookieAnimator.update` advances the cookies' fear and shiver (view state, not physics).
4. `DishRegistry.sync` keeps one dish per hunter and eases each dish's window size; `dispatch` gives every
   idle worker its dishes' newest jobs. A slow worker just updates its dishes less often.
5. For every screen: `composeScreen` builds a grid of cells; `gridToAnsi` turns it into one string.
6. `ScreenHub.sendFrame` sends it.

## The physics (`src/physics/`)

`World` (`world.mjs`) holds the state and calls the behaviours in a fixed order each step; each behaviour is
a module that changes the hunters:

| Module | Behaviour |
|---|---|
| `forces.mjs` | repulsion between hunters, screen corners, walls, random drift, sick jolts, integration |
| `hunting.mjs` | who hunts which cookie; the aim → pounce → chase steering |
| `stalking.mjs` | hunters hunting each other: who stalks whom (the bigger one its closest neighbour), the fleeing of the hunted one, the catch |
| `population.mjs` | keeps the number of hunters near the starting number: arrivals from outside the screens, departures through an edge |
| `collisions.mjs` | bouncing, and one roll of the dice for merging per new touch |
| `merging.mjs`, `splitting.mjs` | starting and finishing a merge or a split |
| `animations.mjs` | the animation of both, and how every hunter is drawn (offset, size, fade, fray) |
| `cookies.mjs` | eating, spoiling, spawning |
| `kicks.mjs` | the shuffled turns for the random shoves |
| `hunter.mjs`, `layout.mjs` | the hunter data, the starting placement, the screen corners |

The world wraps around (`physics.wrap`): positions are kept in `[0, w) x [0, h)`, and every distance between two things goes through `World.dx` / `dy` / `distance`, which take the short way round. The compositor draws a hunter, a cookie or a neck at up to nine places (where it is and one area width or height away on each side), so something sitting across an edge shows on both sides.

Units: 1 unit is the height of a terminal row; mass 1 is the base hunter and its area; radius = `r0 * sqrt(mass)`.

The world knows nothing about drawing. A merge or split changes how a hunter is *drawn* (its offset
`ox, oy`, `drawMass`, `alpha`, `fuzz`) while its physical state moves on; `world.links` lists groups joined by
a slime neck. The sizes during an animation are solved geometrically (`src/core/geometry.mjs`) so the drawn
area slides smoothly instead of swelling.

**Determinism.** Everything random goes through an injected `Rng` (`src/core/rng.mjs`); with a seed
(`runtime.seed` or `SLIME_SAVER_SEED`) a run is exactly repeatable. This is what the tests rely on.

## The renderer (`src/render/`)

`composeScreen` (`compositor.mjs`) is a pure function: hunters, links, cookies, each dish's latest picture and
the look settings in; a grid of cells out. Layers, bottom to top: background, hunters (biggest first), necks, cookies.

Hunters are not discs: `body.mjs` gives each one a random skeleton (a U, S, K, C, Y, Z, L, T, worm or starfish)
of thick line segments blended into one smooth body of the same area as a disc. The compositor asks every screen
cell near a hunter whether it is inside the body, and if so shows the dish picture at the matching place (squeezed
a little so that the whole body falls inside the round dish). The skeleton writhes and spins slowly, and a new
hunter grows into its shape. This is only how a hunter is *drawn*: the physics still treats it as a disc.

The background (`background.mjs`) is a slow sinsin_wave in neon green over the combined area of all screens. A second family of stripes, rays from a horizon after `time_frames`, beats against the wave and makes a moire of dark fringes. Its vanishing point starts at a random place and wanders slowly (`Background.wander`), turning back before the edges. On it
runs a Game of Life (`life.mjs`) of little flies: live cells, and their fading trails, light up the dark grass. The life
watches itself: a repeated board hash or a near-empty board triggers a small push (patches, sometimes a glider),
so it never stalls. The scene stirs it with a burst of flies wherever a merge or split happens
(`Scene.stirBackground`).
A hunter is drawn by looking each screen cell up in its dish picture through a warp: its body (`body.mjs`), the ripple
(`wobble.mjs`), the lunge stretch, the dissolve, the frayed edge. Cookies are `cookie-shape.mjs` (which
characters), `cookie-style.mjs` (which colours) and `cookie-animator.mjs` (the shiver).

## The play.core runtime (`src/play/`)

Independent of the screensaver (it powers `bin/play-term` too):

- `module-hooks.mjs`: makes the programs' `/src/modules/...` imports resolve in a play.core checkout.
- `program-host.mjs`: loads a program file (and reloads it after an edit).
- `instance.mjs`: one running copy: boot, then `pre`, `main` per cell, `post` each frame, with its own data and
  size; `clone()` makes an independent copy that continues from the same state (`clone.mjs` is a deep copy that
  keeps class prototypes). A split piece starts as a clone of its parent, which is why a split looks like one
  texture dividing.

## Config (`src/config/`)

`defaults.mjs` is the single, documented list of settings. `index.mjs` merges the user's JSON file and a few
environment variables over it, reporting mistakes as warnings.

## Platform (`src/platform/`)

The only Hyprland-specific code: is our window focused, and how big is a character cell (measured from the
window's pixel size so the dishes come out round). A platform is a two-method object; other desktops get the
null platform (stop on a key press only). `bin/slime-saver` is the other Hyprland-specific part.

## Tests (`test/`)

`npm test` runs everything with Node's built-in runner: unit tests for each layer, the physics invariants
(exact mass accounting, staying in bounds, determinism), the compositor on synthetic input, and end-to-end
tests that start the real scene process with real worker threads and fake display clients over the real socket.

When this code was refactored from a single-file prototype, the old and new physics were run side by side with
the same seed and had to agree bit for bit (8 seeds, 10 simulated minutes each), and the old and new
compositors had to produce identical terminal output (480 screens). (Three bugs the new tests found in the old
code were fixed after that comparison: dropped kicks, cookies frozen when far from every hunter, and split pieces
released outside the area near a wall.) That is the method to reuse when you
change something that should not change behaviour: make both sides deterministic, then diff.

## Towers

A second screensaver, chosen with `screensaver-select` (see the README). It reuses the generic saver
plumbing unchanged — `screen-hub.mjs`, `protocol.mjs`, `screens.mjs`, `client.mjs`, the Hyprland platform
— but has its own, much simpler simulation: no play.core dishes, no worker threads, no aspect ratio.

| Where | What | Code |
|---|---|---|
| `bin/towers-saver`, `bin/towers-saver-window` | the launcher (mirrors `slime-saver`) | |
| `src/saver/towers-scene-main.mjs` | the scene process: just a `ScreenHub` and a `TowersScene`, ticked on a timer (mirrors `scene-main.mjs`, without the program file or worker pool) | |
| `src/towers/world.mjs` | the simulation: ground level sits 70% down the screen (the rest is underground). Tower sites (a column range, 20-32 columns wide, and a `destroyed` cell grid as wide as the tower and as tall as its target height) and builders that walk to one and place blocks on it until it is done; once every site is done and undamaged, a pause, then a fresh skyline. `setSpace` takes each screen's column range and kickstarts one tower per screen a few courses up (`KICKSTART_HEIGHT`) — enough for at least one solid, normally-textured row, not just its own dim scaffolding, which a single course alone would render as — so every monitor visibly shows something already under way from the first frame, not a flat start. About 1 in 40 sites is a cannon, 1 in 10 a machine gun: once built, each fires a shell/round at a random other tower — a cannon's a slow, heavy lob on a true parabola (`fire`'s `arc` term), a machine gun's round is much faster and flat, and a cannon's crater is a bit bigger than a machine gun round's. A cannon's roof shows its own recharge: a climbing bar (`cooldown`/`cooldownMax`, rendered by the compositor) that fills as its cooldown counts down and flips colour once it is ready to fire. Nothing passes through standing material, so whatever cell is actually in the path takes the hit, intended target or not. A hit carves a round crater — Worms-2D style — out of wherever it actually lands, not off the top: the roofline never moves, and the tower keeps standing, overhangs and all, until a crater cuts some row clean across the full width, at which point it falls and is simply unfinished again. A hit has a 1-in-4 chance of launching a drone back at whoever fired, and a drone does not fly straight: it climbs straight up off the roof first (`droneXY`'s liftoff phase), then cruises in on a decaying sine weave, its progress along the flight easing in (`t ** DRONE_EASE`) so it accelerates the whole way, fastest right before impact, straightening out to land exactly on target — 50/50 to actually land; its target shoots back at the drone alone, missing 70% of the time, and a miss can still hit whatever else is in its way. A hit starts a slow, delayed repair (5-10s before a crew shows up, 20-30s to patch every crater open at the time; a fresh hit mid-repair burns the crew and rebuilds the whole repair queue). A finished, intact tower starts digging a bunker under itself 10-30s later; if it falls with a bunker underway, the bunker rots away in a few Game-of-Life-style generations, leaving soil | |
| `src/towers/compositor.mjs` | a pure function, like `render/compositor.mjs`: sites, builders, projectiles, drones and sparks in, a grid of cells out. The world only knows which cells of a tower are destroyed; this is what turns that into a facade — corner pillars, floor ledges, a door, lit and dark windows, the raw unfinished course at the top, a roof (or a gun turret) with an aerial once it is done, a crater's rough rim (hollow and bare at its centre), and the underground soil, bunker shaft or rotting remains below ground | |

## Where to change things

- **A new cookie colour scheme**: add it to `look.cookies.themes` in your config.
- **A new behaviour of the hunters**: a new module in `src/physics/`, called from `World.step`; add its settings
  to `defaults.mjs` and a test.
- **A different look for the dishes**: `src/render/compositor.mjs` (everything is a pure function of its input).
- **Another desktop**: implement the platform interface in `src/platform/` and a launcher in `bin/`.
- **Another program as the dish**: `slime-saver path/to/program.js`. Hunters are sized assuming the program
  draws its dish at about 91% of its window height (`src/render/dish.mjs`); change that constant for a
  program that fills its window differently, and `look.neckTexture` to match its characters.

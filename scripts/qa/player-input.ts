// Dedicated ego-lite tab, local Vite dev match, default sensitivity:
// window.trial = (await import('/scripts/qa/player-input.ts')).play(60)
// trial.report() returns current counters. trial.stop() releases keys and mouse.
// Only DOM events are sent. If a slow frame skips a tick, log the gap instead
// of simulating extra ticks or injecting commands into the match loop.
import type { GameSimulation } from '../../src/core/GameSimulation'
import { STEP } from '../../src/config/balance'
import { PlayerPolicy } from './player-policy'

interface Debug {
  game?: GameSimulation
  stats(): { state: string; seed: number; ready: boolean }
}

// A recording can make one display frame span two simulation steps. For
// a matched take, let a post-step observer poll exactly once per step.
// Both modes send the same DOM events and only read the running game.
export function play(seconds = 300, sampleAfterStep = false) {
  const debug = (window as Window & { __debug?: Debug }).__debug
  const game = debug?.game
  const canvas = document.querySelector('#world')
  const info = debug?.stats()
  if (!debug || !game || !canvas || !info?.ready || info.state !== 'playing' ||
      !['localhost', '127.0.0.1'].includes(location.hostname) || !(seconds > 0))
    throw Error('Expected an active local dev match and positive duration')
  const pilot = new PlayerPolicy(info.seed)
  const start = game.tick
  const initial = game.history.shots + game.history.slashes
  const initialHits = game.history.hits
  const down = new Set<string>()
  const fire = (target: EventTarget, type: string, fields: object) =>
    target.dispatchEvent(Object.assign(new Event(type), fields))
  let x = 0, y = 0, drag = false, held = false, running = true
  let last = start - 1, skipped = 0, idleFrames = 0

  function keys(f: number, r: number) {
    for (const [code, value] of Object.entries({ KeyW: f, KeyS: -f, KeyD: r, KeyA: -r })) {
      if ((value > 0) === down.has(code)) continue
      if (value > 0) down.add(code)
      else down.delete(code)
      fire(window, value > 0 ? 'keydown' : 'keyup', { code })
    }
  }

  function release() {
    keys(0, 0)
    if (held) fire(window, 'mouseup', { button: 0 })
    if (drag) fire(window, 'mouseup', { button: 2 })
    drag = held = false
  }
  const snapshot = () => ({
    running, seed: info.seed, role: game.history.role, skipped,
    seconds: (game.tick - start) * STEP,
    attacks: game.history.shots + game.history.slashes - initial,
    hits: game.history.hits - initialHits,
    lostContact: pilot.breaks, modes: { ...pilot.counts },
  })
  let final: ReturnType<typeof snapshot> | undefined
  const stop = () => {
    if (!running) return
    running = false
    release()
    final = snapshot()
  }
  const frame = () => {
    if (!running) return
    if (debug.game !== game || game.done || (game.tick - start) * STEP >= seconds ||
        (idleFrames > 8 && debug.stats().state !== 'playing')) return stop()
    if (game.tick === last) {
      idleFrames++
    } else {
      idleFrames = 0
      skipped += Math.max(0, game.tick - last - 1)
      last = game.tick
      const input = pilot.read(game)
      if (!input) release()
      else {
        if (document.pointerLockElement === canvas) drag = false
        else if (!drag) {
          fire(canvas, 'mousedown', { button: 2, clientX: x, clientY: y })
          drag = true
        }
        keys(input.f, input.r)
        x += input.dx
        y += input.dy
        fire(document, 'mousemove', { clientX: x, clientY: y, movementX: input.dx, movementY: input.dy })
        if (held !== input.held) {
          held = input.held
          fire(held ? canvas : window, held ? 'mousedown' : 'mouseup', { button: 0 })
        }
      }
    }
    if(!sampleAfterStep)requestAnimationFrame(frame)
  }
  frame()
  return { stop, sample:frame, report: () => final ?? snapshot() }
}

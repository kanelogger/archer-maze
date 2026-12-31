import { GRAVITY, JUMP_GRAVITY, MUZZLE_OFFSET, STEP } from '../config/balance'
import { waveDelay, waveDuration, waveFraction } from '../core/BellWave'
import type { GameSimulation } from '../core/GameSimulation'
import { clamp } from '../core/math'
import type { Actor, Command, Vec3 } from '../core/types'
import { visible } from './pathfinding'

export interface JumpSight {
  seen: number
  tick: number
  y: number
  vy?: number
}

/** Only call on a currently visible airborne target. Estimate vertical
 * speed from two measured heights. The simulation velocity, jump command
 * and intended landing point are deliberately not inputs. */
export function observeJump(sight: JumpSight | undefined, y: number, tick: number) {
  if (!sight) return { seen: tick, tick, y }
  if (tick - sight.tick >= 6) {
    const dt = (tick - sight.tick) * STEP
    sight.vy = clamp((y - sight.y) / dt - .5 * JUMP_GRAVITY * (dt - STEP), -11, 11)
    sight.tick = tick
    sight.y = y
  }
  return sight
}

export function jumpLead(sight: JumpSight, tick: number, y: number, scale: number, range: number, speed: number) {
  if (sight.vy === undefined) return 0
  const travel = clamp((range - MUZZLE_OFFSET * scale) / speed, 0, .48)
  const vy = sight.vy - (tick - sight.tick) * STEP * JUMP_GRAVITY
  const height = Math.max(0, y + vy * travel - .5 * JUMP_GRAVITY * travel * (travel + STEP))
  // Leave a late jump effective. Ease into an imperfect correction only
  // after the hunter has watched the arc for a fifth of a second.
  return height * .8 * clamp((tick - sight.seen - 12) / 5, 0, 1)
}

/** Trace only the hunter's proposed arrow through a visible, approaching
 * front. The short horizon does not inspect future actors or shots. */
export function blockedByRing(
  game: GameSimulation, bot: Actor, cmd: Pick<Command, 'pitch' | 'yaw'>,
  from: Vec3, travel: number, speed: number,
) {
  const { chimes, maze } = game
  for (let i = 0; i < chimes.centres.length; i++) {
    const age = (game.tick - chimes.last[i]) * STEP
    if (age < waveDelay + .17 || age >= waveDelay + waveDuration) continue
    const p = chimes.centres[i]
    if (!visible(maze, bot, p) || Math.cos(Math.atan2(p.x - bot.x, p.z - bot.z) - bot.yaw) < .32) continue
    const steps = Math.floor(Math.min(.43, travel) / STEP)
    const h = speed * Math.cos(cmd.pitch)
    const vx = Math.sin(cmd.yaw) * h, vz = Math.cos(cmd.yaw) * h, vy = speed * Math.sin(cmd.pitch)
    let a = from
    for (let k = 1; k <= steps; k++) {
      const t = k * STEP
      const b = { x: from.x + vx * t, y: from.y + vy * t - .5 * GRAVITY * t * t, z: from.z + vz * t }
      if (Number.isFinite(waveFraction(p, a, b, age + (k - 1) * STEP))) return true
      a = b
    }
  }
  return false
}

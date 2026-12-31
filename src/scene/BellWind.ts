import { STEP } from '../config/balance'
import { waveDelay, waveDuration, waveHeight, waveRadius } from '../core/BellWave'
import { hasLineOfSight } from '../core/collision'
import type { GameSimulation } from '../core/GameSimulation'
import { clamp, distanceSq } from '../core/math'
import type { Vec2 } from '../core/types'

export interface BellWind extends Vec2 {
  elapsed: number
}

/** A brief pressure change along the same expanding ellipsoid that
 * intercepts arrows. Cloth extends a little past the actor's centre. */
export function bellWind(game: GameSimulation, actor: Vec2, time: number): BellWind | undefined {
  const { chimes, maze } = game
  for (let i = 0; i < chimes.centres.length; i++) {
    const elapsed = time - chimes.last[i] * STEP - waveDelay
    if (elapsed < 0 || elapsed > waveDuration + .246) continue
    const centre = chimes.centres[i]
    if (distanceSq(centre, actor) > (waveRadius + 1.55) ** 2 || !hasLineOfSight(maze, centre, actor)) continue
    return { x: centre.x, z: centre.z, elapsed }
  }
}

const smooth = (value: number) => {
  const x = clamp(value, 0, 1)
  return x * x * (3 - 2 * x)
}

/** Positive pressure, then a smaller reverse flow through the loose fold.
 * Each sleeve or ribbon segment samples its own height at presentation time. */
export function bellPressure(wave: BellWind, at: Vec2, y: number) {
  if (y > waveHeight) return 0
  const radius = Math.sqrt(distanceSq(wave, at) + (y * waveRadius / waveHeight) ** 2)
  if (radius >= waveRadius) return 0
  const age = wave.elapsed - radius * waveDuration / waveRadius
  if (age <= 0 || age >= .246) return 0
  const push = smooth(age / .031) * (1 - smooth((age - .047) / .085))
  const returnFlow = smooth((age - .082) / .075) * (1 - smooth((age - .155) / .091))
  return (push - .24 * returnFlow) * smooth((waveRadius - radius) / .43)
}

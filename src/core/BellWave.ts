import { STEP } from '../config/balance'
import { chimeFlight } from './Courtyard'
import type { Vec2, Vec3 } from './types'

// A short-lived shell, not an invulnerability volume. Fire after the
// expanding front has passed, jump above its crown, or fight with a blade.
// Its entire footprint fits the guaranteed 13.5 m open square.
export const waveRadius = 6.1
export const waveHeight = 2.46
export const waveDuration = .84
export const waveDelay = chimeFlight
const rate = waveRadius / waveDuration
const aspect = waveRadius / waveHeight

export function pulseRadius(age: number) {
  const elapsed = age - waveDelay
  if (elapsed < 0 || elapsed > waveDuration) return 0
  return elapsed * rate
}

/** Continuous time of first contact within one ballistic chord. The front
 * grows even as the arrow crosses it. Both roots matter: a slow shot can
 * be caught from behind and a fast shot can cross twice within a tick. */
export function waveFraction(origin: Vec2, from: Vec3, to: Vec3, endAge: number) {
  const t = endAge - STEP - waveDelay
  if (t > waveDuration || t < -STEP) return Infinity
  const start = Math.max(0, -t/STEP)
  const end = Math.min(1, (waveDuration-t)/STEP)
  const x = from.x-origin.x, y = from.y*aspect, z = from.z-origin.z
  const dx = to.x-from.x, dy = (to.y-from.y)*aspect, dz = to.z-from.z
  const r = t*rate, dr = STEP*rate
  // |offset + u*travel|² = (r + u*dr)², for u in [start,end].
  const a = dx*dx + dy*dy + dz*dz - dr*dr
  const b = x*dx + y*dy + z*dz - r*dr
  const c = x*x + y*y + z*z - r*r
  const valid = (u: number) => u >= start-1e-8 && u <= end+1e-8 ? Math.max(0, Math.min(1,u)) : Infinity
  if (Math.abs(a) < 1e-11) {
    if (Math.abs(b) < 1e-11) return Math.abs(c) < 1e-10 ? start : Infinity
    return valid(-c/(2*b))
  }
  const d = b*b - a*c
  if (d < -1e-11) return Infinity
  const root = Math.sqrt(Math.max(0,d))
  return Math.min(valid((-b-root)/a), valid((-b+root)/a))
}

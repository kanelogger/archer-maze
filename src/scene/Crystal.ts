import { CRYSTALS, DROP_DELAY } from '../config/balance'
import { clamp } from '../core/math'
import { chimeFlight, gongHeight } from '../core/Courtyard'
import { crystalHeight } from '../core/Resonance'
import type { Crystal, Orb } from '../core/types'

export function crystalColor(value: number) {
  return value >= 25 ? 0xffba31 : value >= 10 ? 0xda71ff : value >= 5 ? 0x4be298 : 0x1bcfff
}

// Only the glass itself fades when it passes the camera. Its world-space
// bounce and illumination must stay in sync even on the last disappearing frame.
export function crystalPose(c: Crystal, t: number) {
  const phase = t * 2.4 + c.id
  const f = clamp(c.age / (c.chime ? chimeFlight : DROP_DELAY), 0, 1)
  // A newly defeated archer may release a whole pile on the same tick.
  // Separate the arcs before the stones open up to their collectible size.
  const height = .94 + .24 * Math.sin(c.id * 2.4) + (c.value >= 5 ? .14 : 0)
  const jump = c.chime ? (1-f)*(gongHeight-.68+4.9*chimeFlight**2*f) : c.natural ? 0 : 4 * f * (1 - f) * height
  const grow = c.natural && !c.chime ? 1 : .18 + .82 * f * f * (3 - 2 * f)
  const fade = c.natural ? 1 : clamp(CRYSTALS.ttl - c.age, 0, 1)
  const scale = grow * fade * (c.value >= 25 ? 1.8 : c.value >= 10 ? 1.55 : c.value >= 5 ? 1.3 : 1)
  const lift=c.pull?Math.min(.31,Math.max(0,t-c.pull.started)*1.95):0
  const y = crystalHeight(c,t) + jump + (scale - 1) * 0.36 + lift
  return { x: c.x, y, z: c.z, phase, scale, color: crystalColor(c.value) }
}

export function orbPose(o: Orb, t: number) {
  const phase = t * 2.65 + o.id
  return { x: o.x, y: 1.02 + Math.sin(phase) * 0.082, z: o.z, phase }
}

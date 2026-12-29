import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { ASSASSIN_RANGE, RADIUS } from '../config/balance'
import { sweep } from '../core/collision'
import { clamp } from '../core/math'
import { cutEnd, cutStart, strokeFraction } from '../core/slashTiming'
import type { GameEvent, Maze } from '../core/types'

export { contactDelay } from '../core/slashTiming'

/** One live strike, sampled from the actual steel after wrist IK and
 * wall avoidance. The arc is parameterised by cut progress, never by
 * rendered frame count, so render duplicates cannot rewind the edge. */
export class BladePath {
  private readonly points = new Float32Array(48 * 7)
  private count = 0

  begin() {
    this.count = 0
  }

  record(progress: number, tip: Vector3, guard: Vector3) {
    const p = this.points
    let i = this.count * 7
    if (i && p[i - 7] >= 1) return
    if (i && (progress <= p[i - 7] || i === p.length)) i -= 7
    else this.count++
    p[i] = progress
    tip.toArray(p, i + 1)
    guard.toArray(p, i + 4)
  }

  sample(progress: number, tip: Vector3, guard: Vector3) {
    if (!this.count) return false
    const p = this.points
    let i = 0
    while (i + 7 < this.count * 7 && progress > p[i + 7]) i += 7
    const end = Math.min(i + 7, (this.count - 1) * 7)
    const t = clamp((progress - p[i]) / Math.max(1e-6, p[end] - p[i]), 0, 1)
    const mix = (k: number) => p[i + k] + (p[end + k] - p[i + k]) * t
    tip.set(mix(1), mix(2), mix(3))
    guard.set(mix(4), mix(5), mix(6))
    return true
  }
}

// A miss shows the full sweep. On a hit, concentrate the bright edge on
// the angular interval actually struck. Don't paint past a close victim
// onto a second character standing outside the damage radius.
export function strokeContacts(slash: GameEvent, yaw: number, events: readonly GameEvent[]) {
  let first = 1, last = 0, reach = 0
  for (const hit of events) {
    if (hit.type !== 'hurt' || hit.source !== slash.actor) continue
    const u = strokeFraction(slash, yaw, slash.side ?? 1, hit)
    first = Math.min(first, u)
    last = Math.max(last, u)
    const surface = hit.hit ?? hit
    reach = Math.max(reach, Math.hypot(surface.x - slash.x, surface.z - slash.z))
  }
  const radius = ASSASSIN_RANGE - RADIUS
  if (last < first) return { first: 0, last: 1, radius }
  return { first, last, radius: clamp(reach + .04, .96, radius) }
}

export function contactLight(t: number, first: number, last: number) {
  return 1 - ramp(Math.max(first - t, t - last), .04, .215)
}

const rest = { wind: 0, cut: 0, arc: 0, lift: 0, brace: 0, recover: 0, recoil: 0, glow: 0 }
function ramp(t: number, from: number, to: number) {
  const u = clamp((t - from) / (to - from), 0, 1)
  return u * u * (3 - 2 * u)
}

// Both hands and the tip of the trail use this clock. Each phase overlaps
// the next so entering the cut never drops a fully wound wrist in one frame.
export function bladeStroke(t: number, resistance = 0, contact = 0.058) {
  if (t < 0 || t >= 0.22) return rest
  const cut = ramp(t, cutStart, cutEnd)
  const wind = ramp(t, 0, 0.027) * (1 - cut)
  const arc = cut * (1 - ramp(t, 0.118, 0.22))
  const lift = Math.sin(Math.PI * cut)
  const brace = ramp(t, 0, 0.074) * (1 - ramp(t, 0.118, 0.215))
  // Fold the wrist under the outward path on the way back to guard.
  const recover = ramp(t, 0.118, 0.163) * (1 - ramp(t, 0.163, 0.22))
  // Recoil starts at the first swept target, even on a grazing contact.
  const age = t - contact
  const recoil = resistance * ramp(age, 0, 0.026) * (1 - ramp(age, 0.027, 0.089))
  const glow = 0.24 * brace + 0.76 * lift + 0.36 * recoil
  return { wind, cut, arc, lift, brace, recover, recoil, glow }
}

// A rigid blade can rotate up when the wrist approaches a wall, but it
// cannot shorten. Probe past the tip and ease into the constrained pose.
export function guardBlade(maze: Maze, hand: Vector3, dir: Vector3, length: number) {
  const hit = sweep(maze, hand, hand.add(dir.scale(length * 1.28)), [], -1, 0.065)
  if (!hit) return dir
  const reach = Math.hypot(hit.point.x - hand.x, hit.point.y - hand.y, hit.point.z - hand.z) / length
  const horizontal = reach < 0.72 ? reach : 1 - (1.28 - reach) ** 2 / 1.12
  const x = dir.x * horizontal
  const z = dir.z * horizontal
  return new Vector3(x, Math.sqrt(Math.max(0, 1 - x * x - z * z)), z)
}

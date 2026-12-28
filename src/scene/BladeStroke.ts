import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { ASSASSIN_ARC, ASSASSIN_RANGE, RADIUS } from '../config/balance'
import { sweep } from '../core/collision'
import { clamp } from '../core/math'
import type { GameEvent, Maze, Vec2 } from '../core/types'

const cutStart = 0.025
const cutEnd = 0.113

function strokeFraction(origin: Vec2, yaw: number, side: number, target: Vec2) {
  const x = target.x - origin.x
  const z = target.z - origin.z
  const lateral = x * Math.cos(yaw) - z * Math.sin(yaw)
  const forward = x * Math.sin(yaw) + z * Math.cos(yaw)
  const angle = Math.atan2(lateral, forward)
  return clamp(0.5 - side * angle / ASSASSIN_ARC, 0, 1)
}

// Invert smoothstep so a right-to-left stroke reaches each contact in
// angular order. Damage and HUD confirmation are still immediate.
export function contactDelay(origin: Vec2, yaw: number, side: number, target: Vec2) {
  const progress = strokeFraction(origin, yaw, side, target)
  const u = 0.5 - Math.sin(Math.asin(1 - 2 * progress) / 3)
  return cutStart + u * (cutEnd - cutStart)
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

const rest = { wind: 0, cut: 0, arc: 0, lift: 0, brace: 0, recoil: 0, glow: 0 }
function ramp(t: number, from: number, to: number) {
  const u = clamp((t - from) / (to - from), 0, 1)
  return u * u * (3 - 2 * u)
}

// Both hands and the tip of the trail use this clock. Each phase overlaps
// the next so entering the cut never drops a fully wound wrist in one frame.
export function bladeStroke(t: number, resistance = 0) {
  if (t < 0 || t >= 0.22) return rest
  const cut = ramp(t, cutStart, cutEnd)
  const wind = ramp(t, 0, 0.027) * (1 - cut)
  const arc = cut * (1 - ramp(t, 0.118, 0.22))
  const lift = Math.sin(Math.PI * cut)
  const brace = ramp(t, 0, 0.074) * (1 - ramp(t, 0.118, 0.215))
  const recoil = resistance * ramp(t, 0.058, 0.084) * (1 - ramp(t, 0.085, 0.147))
  const glow = 0.24 * brace + 0.76 * lift + 0.36 * recoil
  return { wind, cut, arc, lift, brace, recoil, glow }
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

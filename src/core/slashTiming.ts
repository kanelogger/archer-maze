import { ASSASSIN_ARC } from '../config/balance'
import { clamp } from './math'
import type { Vec2 } from './types'

export const cutStart = 0.025
export const cutEnd = 0.113

export function strokeFraction(origin: Vec2, yaw: number, side: number, target: Vec2) {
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
  return cutTime(strokeFraction(origin, yaw, side, target))
}

export function cutTime(progress: number) {
  const u = 0.5 - Math.sin(Math.asin(1 - 2 * progress) / 3)
  return cutStart + u * (cutEnd - cutStart)
}

import type { Rng, Vec2 } from './types'

// Babylon left handed: +Y up, yaw 0 faces +Z, positive yaw turns right.
export function forward(yaw: number): Vec2 {
  return { x: Math.sin(yaw), z: Math.cos(yaw) }
}

export function clamp(value: number, low: number, high: number) {
  return Math.max(low, Math.min(high, value))
}

export function distanceSq(a: Vec2, b: Vec2) {
  const dx = b.x - a.x, dz = b.z - a.z
  return dx * dx + dz * dz
}

export function distance(a: Vec2, b: Vec2) {
  return Math.sqrt(distanceSq(a, b))
}

// Mulberry32. Each subsystem owns its stream, seeded by the match.
export function rng(seed: number): Rng {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let h = Math.imul(seed ^ (seed >>> 15), seed | 1)
    h ^= h + Math.imul(h ^ (h >>> 7), h | 61)
    return ((h ^ (h >>> 14)) >>> 0) / 4294967296
  }
}

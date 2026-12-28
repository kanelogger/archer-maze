import { ASSASSIN_SPEEDS, HEIGHT, LEVELS, RADIUS, SPEEDS } from '../config/balance'
import type { Actor, Role } from './types'

export function statsFor(xp: number, role: Role = 'archer') {
  let level = 1
  while (level < LEVELS.length && xp >= LEVELS[level]) level++
  if (role === 'assassin') {
    return { xp, level, scale: 1, radius: RADIUS, height: HEIGHT, speed: ASSASSIN_SPEEDS[level - 1] }
  }
  const scale = 1 + (level - 1) / 10
  return { xp, level, scale, radius: RADIUS * scale, height: HEIGHT * scale, speed: SPEEDS[level - 1] }
}

export function compareRank(a: Actor, b: Actor): number {
  return b.xp - a.xp || b.kills - a.kills || a.deaths - b.deaths || a.scoreTime - b.scoreTime
}

export function dropValue(xp: number): number {
  return Math.floor((xp - LEVELS[0]) / 2) + 1
}

/** Keep the small shards first so deterministic replays scatter them in the same order. */
export function splitDrop(total: number): number[] {
  if (total <= 25) return Array(total).fill(1)
  const small = 15 + total % 5
  const values: number[] = Array(small).fill(1)
  let rest = total - small
  for (const denomination of [25, 10, 5]) {
    while (rest >= denomination && values.length < small + 5) {
      values.push(denomination)
      rest -= denomination
    }
  }
  // Any value beyond the sixth large shard is folded into that last shard.
  if (rest > 0) values.push(rest)
  return values
}

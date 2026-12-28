import { describe, expect, it } from 'vitest'
import { HEIGHT, RADIUS } from '../config/balance'
import { dropValue, splitDrop, statsFor } from '../core/progression'

describe('death drops', () => {
  it.each([
    [10, 1],
    [11, 1],
    [20, 6],
    [58, 25],
    [59, 25],
    [60, 26],
  ])('%i XP drops %i XP', (xp, total) => {
    expect(dropValue(xp)).toBe(total)
  })

  it('uses singles up to 25, then large denominations, capped at six large shards', () => {
    expect(splitDrop(25)).toEqual(Array(25).fill(1))
    expect(splitDrop(58)).toEqual([...Array(18).fill(1), 25, 10, 5])
    expect(splitDrop(2000)).toEqual([...Array(15).fill(1), 25, 25, 25, 25, 25, 1860])
    for (let total = 1; total <= 2000; total++) {
      const shards = splitDrop(total)
      expect(shards.length).toBeLessThanOrEqual(25)
      expect(shards.reduce((a, b) => a + b, 0)).toBe(total)
    }
  })
})

it.each([
  [10, 1, 1, 7.2],
  [19, 1, 1, 7.2],
  [20, 2, 1.1, 6.98],
  [35, 3, 1.2, 6.77],
  [55, 4, 1.3, 6.55],
  [80, 5, 1.4, 6.34],
  [110, 6, 1.5, 6.12],
  [999, 6, 1.5, 6.12],
])('maps %i XP to level %i, scale %d and speed %d', (xp, level, scale, speed) => {
  const stats = statsFor(xp)
  expect(stats).toMatchObject({ xp, level, scale, speed })
  expect(stats.radius).toBeCloseTo(0.42 * scale)
  expect(stats.height).toBeCloseTo(1.84 * scale)
})

it.each([
  [10, 1, 9.36],
  [19, 1, 9.36],
  [20, 2, 9.64],
  [35, 3, 9.92],
  [55, 4, 10.2],
  [80, 5, 10.48],
  [110, 6, 10.76],
  [999, 6, 10.76],
])('maps assassin %i XP to level %i, constant size and speed %d', (xp, level, speed) => {
  const stats = statsFor(xp, 'assassin')
  expect(stats).toMatchObject({ xp, level, scale: 1, radius: RADIUS, height: HEIGHT, speed })
})

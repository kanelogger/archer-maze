import { expect, it } from 'vitest'
import { CELL, SIZE } from '../config/balance'
import { pineRidges } from '../scene/Treeline'

it('keeps both parallax layers beyond the maze and inside the far plane with a single 16-bit mesh', () => {
  const { positions, indices, shades } = pineRidges()
  const center = SIZE * CELL / 2
  let near = 0, far = 0, minRadius = Infinity, maxRadius = 0
  for (let i = 0; i < positions.length; i += 3) {
    const radius = Math.hypot(positions[i] - center, positions[i+2] - center)
    minRadius = Math.min(minRadius, radius)
    maxRadius = Math.max(maxRadius, radius)
    if (radius < 102) near++
    if (radius > 115) far++
  }
  expect(minRadius).toBeGreaterThan(center * Math.SQRT2)
  expect(maxRadius + center * Math.SQRT2).toBeLessThan(220)
  expect(Math.min(near, far)).toBeGreaterThan(1000)
  expect(shades.length * 3).toBe(positions.length)
  expect(shades.length).toBeLessThan(65536)
  expect(indices.every(i => i >= 0 && i < shades.length)).toBe(true)
  expect(indices.length % 3).toBe(0)
})

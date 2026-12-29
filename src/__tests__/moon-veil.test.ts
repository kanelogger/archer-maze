import { expect, it } from 'vitest'
import { CELL, SIZE } from '../config/balance'
import { weatherAt } from '../core/Weather'
import { moonDirection } from '../scene/Sky'
import { cloudSize, MoonVeil, transmission } from '../scene/MoonVeil'

it('projects the sky onto world probes and uses the same adjacent sample at a quarter-second boundary', () => {
  const moon = moonDirection(.31)
  const mask = new MoonVeil(moon)
  expect(mask.update(6)).toBe(true)
  const probe = (x: number, z: number) => {
    const t = (320 - 1.5) / moon.y
    const step = CELL * SIZE / cloudSize
    const cloudX = step * (x + .5) + moon.x * t
    const cloudZ = step * (z + .5) + moon.z * t
    return Math.round(255 * transmission(cloudX, cloudZ, 6, weatherAt(6).rain))
  }
  const start = mask.data.slice()
  const n = 4 * (7 * cloudSize + 11)
  expect(mask.data[n]).toBe(probe(11, 7))
  expect(mask.update(6.125)).toBe(false)
  expect(mask.mix).toBeCloseTo(.5)
  expect(mask.data).toEqual(start)
  expect(mask.update(6.25)).toBe(true)
  expect(mask.data[n]).toBe(start[n + 1])
  expect(mask.mix).toBe(0)
})

it('matches direct and sequential seeks without a camera-dependent shadow or stale weather', () => {
  const lunar = moonDirection(0)
  const run = new MoonVeil(lunar), seek = new MoonVeil(lunar)
  for (let i = 0; i <= 12; i++) run.update(15 + .25 * i)
  seek.update(175)
  seek.update(18)
  expect(run.data).toEqual(seek.data)
  const rain = run.data.filter((_, i) => i % 4 === 0)
  seek.update(80)
  const dry = seek.data.filter((_, i) => i % 4 === 0)
  expect(Math.max(...rain) - Math.min(...rain)).toBeGreaterThan(1)
  expect(dry.reduce((s, v) => s + v, 0)).toBeGreaterThan(rain.reduce((s, v) => s + v, 0))
  expect(Math.min(...rain)).toBeGreaterThan(80)
})

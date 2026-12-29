import { CELL, SIZE } from '../config/balance'
import { clamp } from '../core/math'
import type { Vec3 } from '../core/types'
import { weatherAt } from '../core/Weather'

// Match the two cloud layers in Sky.ts at the centre of the lunar disk.
// Sample across the courtyard, not at the camera. The indirect sky and
// local fixtures retain their distinct colour in a passing cloud shadow.
export const cloudSize = 18
const pixels = cloudSize * cloudSize
const fract = (x: number) => x - Math.floor(x)
function hash(i: number, j: number) {
  const x = fract(i * .1031), y = fract(j * .103), z = fract(i * .0973)
  const d = x * (y + 33.33) + y * (z + 33.33) + z * (x + 33.33)
  return fract((x + y + 2 * d) * (z + d))
}
const ease = (t: number) => t * t * (3 - 2 * t)
const smooth = (a: number, b: number, x: number) => ease(clamp((x - a) / (b - a), 0, 1))
function vapor(x: number, y: number) {
  const i = Math.floor(x), j = Math.floor(y)
  const u = ease(x - i), v = ease(y - j)
  return (hash(i, j) * (1 - u) + hash(i + 1, j) * u) * (1 - v)
    + (hash(i, j + 1) * (1 - u) + hash(i + 1, j + 1) * u) * v
}

export function transmission(x: number, z: number, time: number, rain: number) {
  const u = (x - 5 * time) * .005, v = (z - 1.8 * time) * .008
  const density = .56 * vapor(u, v) + .29 * vapor(2.5 * u, 2.5 * v) + .15 * vapor(6.5 * u, 6.5 * v)
  const strand = vapor(2.4 * (u - .37 * v) + 1.82 * density, 9.4 * (.42 * u + v) + 3.16 * density)
  const veil = smooth(.48, .82, .36 * density + .64 * strand)
  const a = .0028 * x - .032 * time, b = .0049 * z + .004 * time
  const cell = vapor(a + .56 * density, b + .56 * density)
  const layer = .56 * cell + .29 * vapor(2.58 * a + density, 2.58 * b + cell)
    + .15 * vapor(6.71 * a + cell, 6.71 * b + density)
  const shelf = smooth(.61 - rain * .34, .84 - rain * .27, layer)
  return (1 - .08 * smooth(.4, .82, density)) * (1 - .17 * veil) * (1 - (.16 + .29 * rain) * shelf)
}

/** Two consecutive quarter-seconds fit in one small bilinear lookup.
 * At a seek recalculate both samples. No previous camera or frame history. */
export class MoonVeil {
  readonly data = new Uint8Array(pixels * 4)
  mix = 0
  private frame = -2
  constructor(private readonly moon: Vec3) {}

  update(seconds: number) {
    const index = Math.floor(seconds * 4)
    this.mix = seconds * 4 - index
    if (index === this.frame) return false
    const t = index * .25
    const continuous = index === this.frame + 1
    const segment = CELL * SIZE / cloudSize
    const horizon = (320 - 1.5) / this.moon.y
    const low = weatherAt(t).rain, high = weatherAt(t + .25).rain
    for (let i = 0; i < pixels; i++) {
      const x = (i % cloudSize + .5) * segment + this.moon.x * horizon
      const z = (Math.floor(i / cloudSize) + .5) * segment + this.moon.z * horizon
      this.data[4 * i] = continuous
        ? this.data[4 * i + 1]
        : Math.round(255 * transmission(x, z, t, low))
      this.data[4 * i + 1] = Math.round(255 * transmission(x, z, t + .25, high))
      this.data[4 * i + 3] = 255
    }
    this.frame = index
    return true
  }
}

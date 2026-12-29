import { CELL, SIZE } from '../config/balance'
import { clamp } from './math'

// The acoustic and optical surfaces share one survey of the courtyard.
// Each sample describes a shallow depression, not a baked puddle. Changing
// the water level fills deeper joints first and leaves high stones exposed.
export const samplesPerTile = 8
export const fieldSize = SIZE * samplesPerTile
export const sampleStep = CELL / samplesPerTile

function noise(x: number, z: number) {
  let n = Math.imul(x, 0x2c1b3c6d) ^ Math.imul(z, 0x297a2d39)
  n = Math.imul(n ^ n >>> 16, 0x7feb352d)
  n = Math.imul(n ^ n >>> 15, 0x846ca68b)
  return ((n ^ n >>> 16) >>> 0) / 4294967296
}

const ease = (u: number) => u * u * (3 - 2 * u)
const lerp = (a: number, b: number, u: number) => a + (b - a) * u
function swell(x: number, z: number) {
  const i = Math.floor(x), j = Math.floor(z)
  const u = ease(x - i), v = ease(z - j)
  return lerp(lerp(noise(i, j), noise(i + 1, j), u), lerp(noise(i, j + 1), noise(i + 1, j + 1), u), v)
}

let bed: Uint8Array | undefined

/** The alpha channel of the scene's static irradiance map. */
export function stoneBed() {
  if (bed) return bed
  bed = new Uint8Array(fieldSize * fieldSize)
  for (let j = 0; j < fieldSize; j++) {
    for (let i = 0; i < fieldSize; i++) {
      // A long settlement line under several slabs, smaller pits and
      // broken shoulders. Neither line follows the maze's square grid.
      const x = (i * .89 + j * .46) * sampleStep
      const z = (j * .89 - i * .46) * sampleStep
      const basin = swell(.247 * x + .84, .38 * z + 3.71)
      const chip = swell(.73 * z + 2.44, .87 * x + 5.12)
      bed[j * fieldSize + i] = Math.round(255 * (.6 * basin + .27 * chip + .13 * noise(j, i)))
    }
  }
  return bed
}

/** Normalised standing water at a boot or arrow. Sample at texel centres,
 * exactly like the bilinear texture in the paving shader. The smallest
 * variation on top of this is the individual stone's optical roughness. */
export function wetnessAt(x: number, z: number, wet: number) {
  const u = clamp(x / sampleStep - .5, 0, fieldSize - 1)
  const v = clamp(z / sampleStep - .5, 0, fieldSize - 1)
  const i = Math.min(fieldSize - 2, Math.floor(u)), j = Math.min(fieldSize - 2, Math.floor(v))
  const h = stoneBed()
  const a = j * fieldSize + i, b = a + fieldSize
  const depth = lerp(lerp(h[a], h[a + 1], u - i), lerp(h[b], h[b + 1], u - i), v - j) / 255
  return ease(clamp((depth + .32 * wet - .55) / .32, 0, 1)) * ease(clamp(wet / .4, 0, 1))
}

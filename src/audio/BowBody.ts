// Paired hunters carry heavier limbs, the three roamers have different
// bindings, and the two scouts carry lighter, brighter bows. Only the sound
// changes. Each archer keeps the same body response across draw lengths.
//            limb Hz, tip Hz, decay seconds, brightness
export const bowBodies = [
  [149, 576, 0.26, 0.19],
  [199, 879, 0.18, 0.34],
  [253, 718, 0.34, 0.46],
  [277, 1391, 0.16, 0.56],
  [326, 1169, 0.23, 0.72],
  [361, 1531, 0.119, 0.92],
  [409, 1813, 0.204, 0.8],
] as const

// Equalise the energy of the entire contact without exceeding the original
// peak. Repeat after mixing the recorded string, since the phases can add.
export function matchRelease(reference: Float32Array, result: Float32Array) {
  let energy = 0,
    peak = 0,
    output = 0,
    maximum = 0
  for (let i = 0; i < result.length; i++) {
    energy += reference[i] * reference[i]
    peak = Math.max(peak, Math.abs(reference[i]))
    output += result[i] * result[i]
    maximum = Math.max(maximum, Math.abs(result[i]))
  }
  if (!maximum) return
  const gain = Math.min(Math.sqrt(energy / output), peak / maximum)
  for (let i = 0; i < result.length; i++) result[i] *= gain
}

/** Excite two damped resonators with the existing release transient.
 * Filter only the synthetic body, leaving the real string attack dry.
 * Run once when creating the buffer bank, never in a combat tick. */
export function resonate(
  source: Float32Array,
  rate: number,
  [limb, tip, decay, edge]: (typeof bowBodies)[number],
  out: Float32Array,
) {
  const low = Math.exp(-6 / (decay * rate))
  const high = Math.exp(-16 / (decay * rate))
  const a = 2 * low * Math.cos((2 * Math.PI * limb) / rate)
  const b = 2 * high * Math.cos((2 * Math.PI * tip) / rate)
  const split = 1 - Math.exp((-2 * Math.PI * 1200) / rate)
  let body = 0,
    lastBody = 0,
    rim = 0,
    lastRim = 0,
    wood = 0
  for (let i = 0; i < source.length; i++) {
    const sample = source[i]
    const impulse = sample - (i < 2 ? 0 : source[i - 2])
    const nextBody = (1 - low) * impulse + a * body - low * low * lastBody
    const nextRim = (1 - high) * impulse + b * rim - high * high * lastRim
    lastBody = body
    body = nextBody
    lastRim = rim
    rim = nextRim
    wood += split * (sample - wood)
    const scrape = wood * (1 - edge) + 1.4 * edge * (sample - wood)
    const response = (9 - 6 * edge) * body + (1.8 + 7 * edge) * rim
    const fade = Math.min(1, (source.length - i - 1) / (rate * 0.025))
    out[i] = (0.28 * sample + 0.74 * scrape + response) * fade
  }
  matchRelease(source, out)
}

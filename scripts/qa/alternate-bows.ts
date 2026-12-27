// Controlled alternative for the release-sweep experiment. It is never bundled in the game.
import { bowBodies, matchRelease } from '../../src/audio/BowBody'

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
  // Put the contrast in the vibrating limbs, with a heavier fundamental
  // on the darker bows and more tip energy on the lighter ones.
  const bodyGain = 24 * (1 - edge) ** 2
  const rimGain = 1 + 24 * edge ** 2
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
    const scrape = wood * (1 - edge) + 1.6 * edge * (sample - wood)
    const response = bodyGain * body + rimGain * rim
    const fade = Math.min(1, (source.length - i - 1) / (rate * 0.025))
    out[i] = (0.22 * sample + 0.74 * scrape + response) * fade
  }
  // The string's broadband contact arrives first. Excite the resonators
  // immediately but let their response emerge behind the common snap.
  // Match power on both sides of the blend so darker limbs cannot swallow
  // the attack. The recorded string is still mixed dry afterwards.
  matchRelease(source, out)
  const contact = rate * 0.005
  const rise = rate * 0.012
  for (let i = 0; i < contact + rise && i < source.length; i++) {
    const t = Math.max(0, (i - contact) / rise)
    const bodyMix = t * t * (3 - 2 * t)
    out[i] = 0.9 * source[i] * (1 - bodyMix) + out[i] * bodyMix
  }
  matchRelease(source, out)
}

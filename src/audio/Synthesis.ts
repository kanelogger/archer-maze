import { MAX_CHARGE } from '../config/balance'
import { clamp, rng } from '../core/math'
import { bowBodies, resonate } from './BowBody'

type Layer = [
  texture: 'tone' | 'noise',
  fromHz: number,
  toHz: number,
  peak: number,
  duration: number,
  delay?: number,
  attack?: number,
]

// Frequencies are material resonances, in Hz. Short overlapping envelopes separate
// the woody knock, string release, shaft hiss and tail of a shot, for example.
const effects = {
  shot: [
    ['noise', 4230, 2610, 0.39, 0.048, 0, 0.001],
    ['tone', 153, 83, 0.24, 0.16],
    ['noise', 740, 590, 0.32, 0.16],
    ['tone', 233, 218, 0.148, 0.39, 0.003],
    ['tone', 494, 439, 0.081, 0.23, 0.005],
    ['tone', 732, 690, 0.033, 0.31, 0.019],
    ['noise', 3420, 1690, 0.125, 0.31, 0.025, 0.028],
    ['noise', 1560, 470, 0.34, 0.32, 0.01, 0.029],
  ],
  draw: [
    ['noise', 420, 1290, 0.09, MAX_CHARGE, 0, 0.51],
    ['tone', 104, 142, 0.019, MAX_CHARGE, 0, 0.59],
    ['noise', 960, 330, 0.086, 0.13, 0.1],
    ['tone', 195, 171, 0.032, 0.16, 0.112],
    ['noise', 1100, 480, 0.066, 0.09, 0.22],
    ['tone', 264, 248, 0.03, 0.104, 0.232],
    ['noise', 710, 331, 0.08, 0.12, 0.49],
    ['noise', 710, 492, 0.05, 0.17, 0.67],
    ['tone', 1120, 1330, 0.071, 0.11, MAX_CHARGE - 0.022],
  ],
  whizz: [
    ['noise', 3000, 510, 0.38, 0.24, 0, 0.034],
    ['tone', 1740, 610, 0.027, 0.17, 0.006, 0.02],
  ],
  stone: [
    ['noise', 3300, 950, 0.35, 0.09],
    ['tone', 465, 170, 0.24, 0.1],
    ['tone', 2130, 2090, 0.075, 0.18, 0.009],
    ['noise', 4900, 2410, 0.14, 0.1, 0.05],
    ['noise', 2180, 1480, 0.16, 0.075, 0.12],
    ['noise', 2600, 1470, 0.09, 0.064, 0.149],
  ],
  floor: [
    ['noise', 640, 300, 0.5, 0.18],
    ['tone', 190, 92, 0.24, 0.12],
    ['noise', 2600, 760, 0.17, 0.17, 0.024],
  ],
  step: [
    ['tone', 101, 64, 0.035, 0.12],
    ['noise', 416, 171, 0.26, 0.17, 0, 0.01],
    ['noise', 2870, 1230, 0.087, 0.11, 0.008],
    ['noise', 1010, 420, 0.13, 0.16, 0.045],
    ['noise', 1670, 820, 0.11, 0.127, 0.026],
    ['noise', 2230, 2060, 0.038, 0.07, 0.092],
  ],
  shield: [
    ['tone', 610, 540, 0.19, 0.32],
    ['tone', 1860, 1810, 0.081, 0.19],
    ['noise', 4700, 820, 0.39, 0.13],
  ],
  hurt: [
    ['tone', 159, 53, 0.37, 0.25],
    ['noise', 1410, 260, 0.58, 0.26],
    ['noise', 395, 110, 0.59, 0.33],
  ],
  confirm: [
    ['tone', 1360, 740, 0.11, 0.13],
    ['noise', 3240, 2460, 0.22, 0.073],
  ],
  kill: [
    ['tone', 222, 50, 0.31, 0.69],
    ['noise', 2200, 100, 0.46, 0.76, 0, 0.05],
    ['noise', 4100, 3200, 0.12, 0.22, 0.13],
    ['tone', 1690, 1410, 0.055, 0.3, 0.148],
  ],
  respawn: [
    ['noise', 460, 3190, 0.24, 0.68, 0, 0.28],
    ['tone', 310, 830, 0.074, 0.46, 0.06, 0.21],
  ],
  xp: [
    ['noise', 4480, 2710, 0.105, 0.058, 0, 0.002],
    ['tone', 1435, 1412, 0.076, 0.224],
    ['tone', 3275, 3210, 0.028, 0.097, 0.002],
    ['tone', 2113, 2075, 0.036, 0.28, 0.024],
  ],
  level: [
    ['tone', 380, 1580, 0.18, 0.48, 0.03, 0.13],
    ['noise', 1000, 5300, 0.19, 0.44, 0, 0.14],
  ],
  heal: [
    ['tone', 460, 1070, 0.16, 0.34],
    ['noise', 620, 3000, 0.13, 0.28],
  ],
  leopard: [
    ['tone', 380, 930, 0.17, 0.16, 0, 0.1],
    ['tone', 810, 280, 0.23, 0.45, 0.13, 0.07],
  ],
  claw: [
    ['noise', 4800, 460, 0.39, 0.32, 0, 0.04],
    ['noise', 2500, 330, 0.25, 0.28, 0.064, 0.04],
  ],
  ui: [
    ['tone', 780, 610, 0.11, 0.09],
    ['noise', 1700, 600, 0.1, 0.05],
  ],
  win: [
    ['noise', 330, 3600, 0.34, 0.9, 0, 0.15],
    ['tone', 420, 1580, 0.14, 0.85, 0, 0.22],
  ],
  lose: [
    ['noise', 540, 110, 0.34, 0.9, 0, 0.15],
    ['tone', 420, 80, 0.14, 0.85, 0, 0.22],
  ],
  cricket: [
    ['noise', 3600, 3900, 0.069, 0.12, 0, 0.025],
    ['tone', 3420, 3360, 0.029, 0.057, 0.046, 0.011],
    ['tone', 3480, 3340, 0.03, 0.061, 0.164, 0.011],
    ['noise', 3550, 3840, 0.064, 0.12, 0.152, 0.026],
  ],
  leaves: [
    ['noise', 1540, 960, 0.037, 0.82, 0, 0.26],
    ['noise', 3730, 1750, 0.036, 0.33, 0.124, 0.059],
    ['noise', 4720, 2160, 0.032, 0.2, 0.31, 0.047],
    ['noise', 5110, 1590, 0.024, 0.32, 0.48, 0.07],
  ],
  // Alternate heel, grit, damp leather and a sliding sole. The first impact
  // stays close to contact; the softer scuffs follow the weight transfer.
  grit: [
    ['noise', 320, 186, 0.24, 0.14, 0, 0.008],
    ['noise', 2280, 1760, 0.092, 0.094, 0.012],
    ['noise', 3160, 1920, 0.075, 0.077, 0.042],
    ['noise', 1700, 1280, 0.125, 0.083, 0.071],
    ['noise', 3510, 2430, 0.053, 0.067, 0.096],
  ],
  tread: [
    ['noise', 890, 430, 0.17, 0.145, 0, 0.011],
    ['noise', 230, 168, 0.24, 0.16, 0.012, 0.014],
    ['noise', 2350, 1380, 0.097, 0.137, 0.046, 0.022],
    ['noise', 1250, 1060, 0.096, 0.113, 0.068, 0.026],
  ],
  scuff: [
    ['noise', 660, 290, 0.2, 0.13, 0, 0.014],
    ['noise', 1900, 1730, 0.115, 0.185, 0.023, 0.047],
    ['noise', 4100, 1730, 0.051, 0.146, 0.053, 0.03],
    ['noise', 760, 540, 0.059, 0.12, 0.11, 0.014],
  ],
  // Smaller contacts have less ringing mass. A pile of crystals scatters
  // multiple brittle edges over time without consuming extra spatial voices.
  splinter: [
    ['noise', 5070, 3900, 0.12, 0.033, 0, 0.001],
    ['tone', 2421, 2395, 0.078, 0.119],
    ['noise', 2100, 3940, 0.077, 0.064, 0.025],
  ],
  shimmer: [
    ['noise', 1200, 3900, 0.078, 0.173, 0, 0.024],
    ['tone', 1575, 1519, 0.061, 0.206, 0.007, 0.015],
    ['tone', 3771, 3830, 0.031, 0.095, 0.032],
  ],
  cluster: [
    ['noise', 3600, 1810, 0.19, 0.117],
    ['tone', 947, 936, 0.087, 0.4],
    ['tone', 2431, 2383, 0.062, 0.159, 0.012],
    ['noise', 5340, 2890, 0.083, 0.086, 0.058],
    ['tone', 3298, 3220, 0.032, 0.178, 0.106],
    ['noise', 2740, 1980, 0.079, 0.062, 0.147],
  ],
  // Raising a ward, deflecting a strike and losing the last plate are
  // distinguishable even at identical pitch and playback level.
  ward: [
    ['noise', 706, 3610, 0.185, 0.46, 0, 0.11],
    ['tone', 824, 867, 0.12, 0.49, 0.048, 0.051],
    ['tone', 1852, 1840, 0.043, 0.238, 0.071],
  ],
  deflect: [
    // A glancing hit excites the same plate as the first block. Keep its
    // lower modes audible under the scrape as the shaft slides off the rim.
    ['noise', 4230, 1580, 0.165, 0.027, 0, 0.0008],
    ['tone', 315, 227, 0.075, 0.067, 0, 0.001],
    ['tone', 607, 576, 0.075, 0.313, 0.001, 0.002],
    ['tone', 929, 925, 0.038, 0.148, 0.001, 0.001],
    ['tone', 1857, 1842, 0.047, 0.16, 0.002, 0.001],
    ['noise', 1190, 4380, 0.158, 0.119, 0.003, 0.018],
    ['noise', 3720, 1640, 0.135, 0.117, 0.019, 0.027],
    ['tone', 2417, 1970, 0.047, 0.159, 0.027, 0.019],
  ],
  fracture: [
    ['noise', 4250, 870, 0.37, 0.124],
    ['tone', 435, 235, 0.25, 0.252],
    ['noise', 1680, 430, 0.38, 0.23, 0.024],
    ['tone', 2514, 2173, 0.106, 0.22, 0.053],
    ['noise', 4850, 2820, 0.139, 0.084, 0.129],
    ['tone', 3335, 3322, 0.058, 0.155, 0.172],
    ['noise', 3060, 1230, 0.091, 0.091, 0.231],
  ],
  chip: [
    ['noise', 2200, 4660, 0.25, 0.065],
    ['tone', 2770, 1970, 0.08, 0.193, 0.009],
    ['noise', 4680, 1830, 0.25, 0.072, 0.083],
    ['noise', 3760, 2740, 0.135, 0.057, 0.119],
  ],
  mortar: [
    ['noise', 718, 226, 0.37, 0.189],
    ['noise', 2240, 860, 0.19, 0.276, 0.023, 0.056],
    ['noise', 730, 310, 0.22, 0.186, 0.067],
  ],
  brush: [
    ['noise', 2312, 690, 0.36, 0.148],
    ['noise', 468, 243, 0.39, 0.212, 0.014],
    ['noise', 1593, 509, 0.17, 0.254, 0.031, 0.032],
  ],
  // Crisp dual-dagger slash: tight air slice followed by a brisk wind shear
  // and a subtle high steel edge so it reads as a blade cut, not a bowstring.
  slash: [
    ['noise', 4620, 980, 0.44, 0.145, 0, 0.008],
    ['noise', 2480, 560, 0.31, 0.175, 0.01, 0.012],
    ['tone', 2960, 2640, 0.048, 0.115, 0.003, 0.003],
    ['tone', 4420, 4120, 0.028, 0.088, 0.006, 0.002],
    ['noise', 1540, 410, 0.18, 0.155, 0.032, 0.014],
  ],
  // Sharp dagger impact accent: faster metallic entry transient and steel
  // edge bite atop a tighter low thump to distinguish melee hits from arrows.
  cleave: [
    ['noise', 4480, 1180, 0.49, 0.078, 0, 0.0015],
    ['tone', 2160, 1510, 0.092, 0.115, 0.001, 0.0015],
    ['tone', 3460, 2740, 0.046, 0.082, 0.002, 0.001],
    ['tone', 184, 59, 0.34, 0.175, 0, 0.002],
    ['noise', 940, 215, 0.42, 0.195, 0.004, 0.003],
  ],
} satisfies Record<string, Layer[]>
export type Cue = keyof typeof effects
export const cues = Object.keys(effects) as Cue[]

// Compile the layered one-shots into reusable mono PCM once per AudioContext.
// An impact with four layers costs a single source node when it is triggered.
export function synthesize(cue: Cue, rate: number) {
  const layers: Layer[] = effects[cue]
  const seconds = Math.max(...layers.map(([, , , , duration, delay = 0]) => duration + delay))
  const samples = new Float32Array(Math.ceil(rate * seconds))
  const random = rng(65537 + cues.indexOf(cue))
  for (const [kind, from, to, peak, duration, delay = 0, attack = 0.004] of layers) {
    const start = Math.floor(delay * rate)
    const n = Math.floor(duration * rate)
    const ratio = (to / from) ** (1 / n)
    const decay = Math.exp(-6 / (n - attack * rate))
    let hz = from,
      phase = 0,
      low = 0,
      band = 0,
      amount = 1
    for (let i = 0; i < n; i++, hz *= ratio) {
      let value: number
      if (kind === 'tone') {
        phase += (2 * Math.PI * hz) / rate
        value = Math.sin(phase)
      } else {
        // State variable bandpass. Keep its feedback stable even at low sample rates.
        const f = 2 * Math.sin(Math.PI * Math.min(0.16, hz / rate))
        low += f * band
        band += f * (2 * random() - 1 - low - band)
        value = band
      }
      if (i >= attack * rate) amount *= decay
      samples[start + i] += value * peak * amount * Math.min(1, i / (attack * rate), (n - i - 1) / 16)
    }
  }
  return samples
}

// Keep the first wall returns symmetric. Delaying one side of a room-wide
// return creates a comb filter that pulls centred resonances to one ear.
// Only the late diffuse field spreads out, after the localisation cues.
export function reflections(samples: Float32Array, rate: number, channel: number) {
  const common = rng(1049)
  const side = rng(5013 + channel)
  let diffuse = 0
  for (let i = Math.round(0.023 * rate); i < samples.length; i++) {
    const spread = clamp((i / rate - 0.042) / 0.086, 0, 1)
    const noise = Math.sqrt(1 - spread) * (common() * 2 - 1) + Math.sqrt(spread) * (side() * 2 - 1)
    diffuse += 0.4 * (noise - diffuse)
    samples[i] = diffuse * 0.029 * Math.exp((-14 * i) / rate) * Math.sqrt(48000 / rate)
  }
  for (const [time, energy] of [
    [0.013, 0.36],
    [0.029, -0.24],
    [0.047, 0.16],
    [0.081, 0.082],
  ]) {
    samples[Math.round(time * rate)] += energy
  }
}

function wind(samples: Float32Array, rate: number, channel: number) {
  const random = rng(909 + channel)
  const body = rng(1148)
  let air = 0,
    slow = 0,
    gust = 0,
    low = 0,
    swell = 0
  for (let i = 0; i < samples.length; i++) {
    const noise = random() * 2 - 1
    air += Math.min(1, 2030 / rate) * (noise - air)
    slow += Math.min(1, 430 / rate) * (air - slow)
    // The long wavelengths of the breeze arrive almost together at both
    // ears. A shared low band avoids an arbitrary lateral pull in quiet gaps.
    // Keep the higher air and nearby leaf rustle independently spatialised.
    gust += Math.min(1, 395 / rate) * (2 * body() - 1 - gust)
    low += Math.min(1, 925 / rate) * (gust - low)
    swell += Math.min(1, 31 / rate) * (noise - swell)
    const seam = Math.min(1, i / 320, (samples.length - i - 1) / 320)
    samples[i] = ((air - slow) * (0.067 + swell * 0.5) + low * 0.174) * seam
  }
}

function stereo(rate: number, duration: number, fill: typeof reflections) {
  return [0, 1].map((channel) => {
    const samples = new Float32Array(Math.ceil(rate * duration))
    fill(samples, rate, channel)
    return samples
  })
}

const windDuration = 3.9
const impulseDuration = 0.49

/** CPU data only. The worker and immediate-start path run the exact same DSP. */
export function synthesizeBank(rate: number) {
  const mono = {} as Record<Cue, Float32Array>
  for (const cue of cues) mono[cue] = synthesize(cue, rate)
  const bows = bowBodies.map((body) => {
    const samples = new Float32Array(mono.shot.length)
    resonate(mono.shot, rate, body, samples)
    return samples
  })
  return {
    rate,
    mono,
    bows,
    wind: stereo(rate, windDuration, wind),
    impulse: stereo(rate, impulseDuration, reflections),
  }
}

export type SampleBank = ReturnType<typeof synthesizeBank>

// A stale or incomplete worker message must not reach a device buffer.
export function acceptsBank(bank: SampleBank, rate: number) {
  if (bank?.rate !== rate || !cues.every((cue) => bank.mono?.[cue]?.length > 0)) return false
  const complete = (tracks: Float32Array[], count: number, length: number) =>
    Array.isArray(tracks) && tracks.length === count && tracks.every((track) => track?.length === length)
  return (
    complete(bank.bows, bowBodies.length, bank.mono.shot.length) &&
    complete(bank.wind, 2, Math.ceil(rate * windDuration)) &&
    complete(bank.impulse, 2, Math.ceil(rate * impulseDuration))
  )
}

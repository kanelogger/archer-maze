import { clamp } from './math'

// Seconds on the match clock. A front passes down the valley in two
// showers, then breaks apart. Solo, LAN, replays and the sky all sample
// the same continuous field. There are no timers to restart after pause.
export const lightning = [
  { time: 18.6, yaw: -0.67, range: 446, strength: 0.74 },
  { time: 37.9, yaw: 1.11, range: 838, strength: 0.42 },
  { time: 128.1, yaw: -2.36, range: 1220, strength: 0.33 },
  { time: 149.2, yaw: 0.35, range: 632, strength: 0.65 },
  { time: 164.7, yaw: 2.74, range: 285, strength: 0.92 },
  { time: 203.3, yaw: -1.34, range: 1430, strength: 0.28 },
] as const

function smooth(t: number, from: number, to: number) {
  const s = clamp((t - from) / (to - from), 0, 1)
  return s * s * (3 - 2 * s)
}

const squall = (t: number, start: number, crest: number, fall: number, end: number) =>
  smooth(t, start, crest) * (1 - smooth(t, fall, end))

function windForce(t: number) {
  // Superposed eddies of three different sizes, always down-valley.
  return 0.5 + 0.23 * Math.sin(0.58 * t) + 0.17 * Math.sin(1.83 * t + 1.2) + 0.1 * Math.cos(0.126 * t)
}

/** Horizontal velocity (m/s) shared by rain, foliage, flags and birds. */
export function windAt(seconds: number) {
  const yaw = 1.68 + 0.43 * Math.sin(seconds * 0.163) + 0.16 * Math.sin(seconds * 0.72)
  const speed = 0.56 + 2.92 * windForce(seconds)
  return { x: Math.sin(yaw) * speed, z: Math.cos(yaw) * speed }
}

export function weatherAt(t: number) {
  const passing = squall(t, -6, 21, 27, 55)
  const storm = squall(t, 104, 145, 173, 215)
  const rain = (0.86 * passing + storm) * (0.82 + 0.18 * windForce(t - 2.2))
  // Water collects slowly, outlasts rainfall and drains into the gutters.
  const wet = 0.54 + 0.32 * squall(t, 5, 37, 52, 113) + 0.46 * squall(t, 114, 171, 210, 293)
  let flash = 0
  for (const bolt of lightning) {
    const age = t - bolt.time
    if (age >= 0 && age < 1.4) {
      // One soft rise per discharge. Avoid full-field flashes and strobes.
      flash = bolt.strength * smooth(age, 0, 0.063) * Math.exp(-Math.max(0, age - 0.063) * 5.6)
      break
    }
  }
  return { rain, wet, flash, gust: windForce(t), moon: 1 - 0.36 * rain - 0.08 * (1 - Math.cos(0.067 * t)) * 0.5 }
}

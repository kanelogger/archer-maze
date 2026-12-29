import { describe, expect, it } from 'vitest'
import { GameSimulation } from '../core/GameSimulation'
import { lightning, weatherAt, windAt } from '../core/Weather'
import { Exertion, thunderAt } from '../audio/FieldRecordings'
import { MATCH_TIME, STEP } from '../config/balance'

describe('weather on the simulation clock', () => {
  it('keeps all controls continuous, with moisture remaining after rain', () => {
    let previous = weatherAt(0)
    for (let i = 0; i <= MATCH_TIME / STEP; i++) {
      const now = weatherAt(i * STEP)
      const wind = windAt(i * STEP)
      if (Object.values(now).some(v => v < 0 || v > 1 || !Number.isFinite(v))) throw Error('weather out of range')
      if (Math.abs(now.rain - previous.rain) > .02) throw Error('discontinuous shower')
      if (Math.hypot(wind.x, wind.z) > 3.5 || wind.x < 0) throw Error('wind escaped valley')
      previous = now
    }
    expect(weatherAt(35).rain).toBeGreaterThan(.4)
    expect(weatherAt(56).rain).toBe(0)
    expect(weatherAt(56).wet).toBeGreaterThan(weatherAt(0).wet)
    expect(weatherAt(290).wet).toBeLessThan(weatherAt(200).wet)
    expect(weatherAt(160)).toEqual(weatherAt(160))
  })
  it('pairs each lightning strike with just one arrival, delayed by distance', () => {
    const peals = []
    for (let i = 0; i <= MATCH_TIME / STEP; i++) {
      const strike = thunderAt(i)
      if (strike) {
        peals.push(strike)
        expect(Math.abs(i * STEP - strike.time - strike.range / 343)).toBeLessThanOrEqual(STEP / 2)
        expect(weatherAt(strike.time + .062).flash).toBeCloseTo(strike.strength, 2)
        expect(weatherAt(i * STEP).flash).toBeLessThan(.02)
      }
    }
    expect(peals).toEqual(lightning)
  })
})

it('a sprint builds effort, a drawn bow holds the breath, death clears it', () => {
  const p = new GameSimulation(42).actors[0]
  const body = new Exertion()
  const samples = (t: number, end: number) => {
    const sounds = []
    for (let i = t / STEP; i < end / STEP; i++) {
      const s = body.step(p, i * STEP)
      if (s) sounds.push(s)
    }
    return sounds.filter(s => s.sample.startsWith('breathe'))
  }
  const calm = samples(0, 10)
  p.vz = 8
  const run = samples(10, 20)
  expect(run.length).toBeGreaterThan(calm.length)
  expect(run.at(-1)!.gain).toBeGreaterThan(calm.at(-1)!.gain * 4)
  p.charging = true
  p.charge = .64
  expect(samples(20, 25)).toHaveLength(0)
  p.charging = false
  expect(samples(25, 26)).toHaveLength(1)
  p.hp = 0
  expect(samples(26, 30)).toHaveLength(0)
})

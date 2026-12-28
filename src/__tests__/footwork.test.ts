import { expect, it } from 'vitest'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { createActor } from '../core/combat'
import { statsFor } from '../core/progression'
import { Footwork, MAX_STRIDE_SCALE, hinge, reachable, strideSpeed } from '../scene/Footwork'
import { ASSASSIN_SPEEDS, BOOST, LEVELS, SPEEDS, STEP } from '../config/balance'

it.each([10, 110])('plants the foot at a world position on forward, reverse and side steps (%s XP)', (xp) => {
  for (const [dx, dz] of [
    [1, 0],
    [-1, 0],
    [0, -1],
    [0, 1],
  ]) {
    const a = Object.assign(createActor(0, 'a', { x: 9, z: 9 }, 0), statsFor(xp))
    const walk = new Footwork(a)
    let locked = 0,
      flight = 0
    for (let i = 0; i < 240; ++i) {
      const last = walk.boots.map((b) => (b.grounded ? b.ankle.clone() : null))
      a.vx = a.speed * dx
      a.vz = a.speed * dz
      a.x += a.vx * STEP
      a.z += a.vz * STEP
      walk.update(a.scale, 0)
      walk.boots.forEach((b, j) => {
        if (b.ankle.y > 0.29 * a.scale) flight++
        if (last[j] && b.grounded) {
          expect(Vector3.Distance(b.ankle, last[j]!)).toBeLessThan(0.0001)
          locked++
        }
      })
    }
    expect(locked).toBeGreaterThan(60)
    expect(flight).toBeGreaterThan(10)
  }
})

it('scales assassin stride cadence against SPEEDS[0] with an upper clamp', () => {
  const archerLv1 = Object.assign(createActor(0, 'ar', { x: 9, z: 9 }, 0, 'archer'), statsFor(LEVELS[0], 'archer'))
  archerLv1.vz = archerLv1.speed
  expect(strideSpeed(archerLv1)).toBeCloseTo(1, 5)

  const assassinLv1 = Object.assign(
    createActor(1, 'as1', { x: 9, z: 9 }, 0, 'assassin'),
    statsFor(LEVELS[0], 'assassin'),
  )
  assassinLv1.vz = ASSASSIN_SPEEDS[0]
  const s1 = strideSpeed(assassinLv1)
  expect(s1).toBeCloseTo(ASSASSIN_SPEEDS[0] / SPEEDS[0], 5)

  const assassinLv6 = Object.assign(
    createActor(2, 'as6', { x: 9, z: 9 }, 0, 'assassin'),
    statsFor(LEVELS[5], 'assassin'),
  )
  assassinLv6.vz = ASSASSIN_SPEEDS[5]
  const s6 = strideSpeed(assassinLv6)
  expect(s6).toBeGreaterThan(s1)
  expect(s6).toBeCloseTo(ASSASSIN_SPEEDS[5] / SPEEDS[0], 5)

  const buffed = { ...assassinLv6, vz: ASSASSIN_SPEEDS[5] * BOOST }
  const sBuff = strideSpeed(buffed)
  expect(sBuff).toBeGreaterThan(s6)
  expect(sBuff).toBeCloseTo((ASSASSIN_SPEEDS[5] * BOOST) / SPEEDS[0], 5)

  const overCap = { ...assassinLv6, vz: SPEEDS[0] * 3 }
  expect(strideSpeed(overCap)).toBe(MAX_STRIDE_SCALE)

  // Verify phase advances faster as assassin levels up and buffs.
  const w1 = new Footwork(archerLv1)
  const w2 = new Footwork(assassinLv6)
  const w3 = new Footwork(buffed)
  expect(w2.phase).toBeGreaterThan(w1.phase)
  expect(w3.phase).toBeGreaterThan(w2.phase)

  // Verify planted feet stay world-locked at assassin Lv6 sprint speed.
  let locked = 0
  for (let i = 0; i < 120; i++) {
    const last = w2.boots.map((b) => (b.grounded ? b.ankle.clone() : null))
    assassinLv6.z += assassinLv6.vz * STEP
    w2.update(assassinLv6.scale, 0)
    w2.boots.forEach((b, j) => {
      if (last[j] && b.grounded) {
        expect(Vector3.Distance(b.ankle, last[j]!)).toBeLessThan(0.0001)
        locked++
      }
    })
  }
  expect(locked).toBeGreaterThan(30)
})

it('keeps the upper arm and forearm lengths across the draw range', () => {
  const shoulder = new Vector3(0.2, 1.3, 0)
  for (let n = 0; n < 100; n++) {
    const target = new Vector3(0.34, 1 + n / 160, n / 100)
    const wrist = reachable(shoulder, target, 0.667)
    const elbow = hinge(shoulder, wrist, Vector3.Right(), 0.328, 0.342)
    expect(Vector3.Distance(shoulder, elbow)).toBeCloseTo(0.328, 5)
    expect(Vector3.Distance(elbow, wrist)).toBeCloseTo(0.342, 5)
  }
})

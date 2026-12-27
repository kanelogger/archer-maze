import { expect, it } from 'vitest'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { createActor } from '../core/combat'
import { statsFor } from '../core/progression'
import { Footwork, hinge, reachable } from '../scene/Footwork'
import { STEP } from '../config/balance'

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

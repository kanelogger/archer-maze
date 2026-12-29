import { expect, it } from 'vitest'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { createActor } from '../core/combat'
import { statsFor } from '../core/progression'
import { Footwork, MAX_STRIDE_SCALE, hinge, reachable, strideSpeed } from '../scene/Footwork'
import { Balance } from '../scene/Balance'
import { ASSASSIN_SPEEDS, BOOST, CELL, LEVELS, SIZE, SPEEDS, STEP } from '../config/balance'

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

it('bounds sprint cadence, boot lift and turn displacement through reversals and abrupt stops', () => {
  const a = createActor(0, 'runner', { x: 17, z: 17 }, 0, 'assassin')
  const walk = new Footwork(a)
  const sprint = ASSASSIN_SPEEDS[5] * BOOST
  for (let tick = 0; tick < 240; tick++) {
    const phase = walk.phase
    const last = walk.boots.map((boot) => boot.ankle.clone())
    if (tick >= 60) a.yaw = tick % 28 < 14 ? 0 : Math.PI
    a.vz = tick > 120 && tick % 28 >= 14 ? 0 : sprint * Math.cos(a.yaw)
    a.z += a.vz * STEP
    walk.update(1, 0)
    expect(walk.phaseAt(0.5)).toBeCloseTo((phase + walk.phase) / 2)
    if (tick === 59) {
      expect(walk.phase / Math.PI).toBeGreaterThan(5)
      expect(walk.phase / Math.PI).toBeLessThan(6)
    }
    walk.boots.forEach((boot, i) => {
      expect(Vector3.Distance(last[i], boot.ankle)).toBeLessThan(0.41)
      expect(Math.abs(boot.ankle.y - last[i].y)).toBeLessThan(0.08)
      expect(Math.abs(boot.heading(1) - boot.heading(0))).toBeLessThan(0.61)
      if (boot.grounded) expect(boot.ankle.y).toBeCloseTo(0.103, 2)
    })
  }
})

it('lets a sprinting actor slide beside stone without putting a boot toe through the wall', () => {
  const a = createActor(0, 'runner', { x: 17, z: 17 }, 0, 'assassin')
  const walls = new Uint8Array(SIZE * SIZE)
  for (let z = 0; z < SIZE; z++) walls[z * SIZE + 4] = 1
  a.x = CELL * 4 - a.radius
  const walk = new Footwork(a, { walls, open: [], plazas: [] })
  a.vz = a.speed
  for (let frame = 0; frame < 120; frame++) {
    a.yaw += 0.11
    a.z += a.vz * STEP
    walk.update(1, 0)
    for (const foot of walk.boots) expect(foot.ankle.x + 0.19).toBeLessThan(CELL * 4)
  }
})

it.each([-1, 1])('turns around the supporting leg without skating (direction %i)', direction => {
  const a = createActor(0, 'turn', { x: 12, z: 12 }, 0)
  const walk = new Footwork(a)
  const steps: number[] = []
  let lift = 0, travel = 0
  for (let tick = 0; tick < 100; tick++) {
    const before = walk.boots.map(boot => ({ locked: boot.grounded, ankle: boot.ankle.clone() }))
    if (tick < 60) a.yaw += direction * 2 * Math.PI / 60
    walk.update(1, 0)
    expect(walk.boots.some(b => b.grounded)).toBe(true)
    for (const [index, boot] of walk.boots.entries()) {
      const distance = Vector3.Distance(boot.ankle, before[index].ankle)
      travel += distance
      if (before[index].locked && boot.grounded) expect(distance).toBeLessThan(1e-7)
      lift = Math.max(lift, boot.ankle.y)
      if (boot.landed) {
        expect(boot.grounded && boot.pivoted).toBe(true)
        expect(boot.ankle.y).toBeCloseTo(0.103, 5)
        expect(steps.at(-1)).not.toBe(boot.side)
        steps.push(boot.side)
      }
    }
  }
  expect(steps[0]).toBe(direction)
  expect(steps.length).toBeGreaterThan(4)
  expect(travel).toBeGreaterThan(1)
  expect(lift).toBeGreaterThan(0.16)
  expect(walk.boots.every(b => b.grounded && !b.landed)).toBe(true)
})

it('does not mark a stationary aim adjustment, death, respawn or teleport as a step', () => {
  const a = createActor(0, 'still', { x: 12, z: 12 }, 0)
  const walk = new Footwork(a)
  for (let tick = 0; tick < 120; tick++) {
    a.yaw = 0.19 * Math.sin(tick / 16)
    a.hp = tick >= 40 && tick < 52 ? 0 : 5
    if (tick === 52 || tick === 80) a.z += 25
    walk.update(a.scale, 0)
    for (const boot of walk.boots) {
      expect(boot.landed).toBe(false)
      expect(boot.grounded).toBe(!!a.hp)
    }
  }
})

it('emits exactly one matching splash per cadence contact under steady motion', () => {
  for (const role of ['archer', 'assassin'] as const) for (const xp of [10, 110]) {
    for (const lateral of [false, true]) {
      const a = Object.assign(createActor(0, 'runner', { x: 12, z: 12 }, 0, role), statsFor(xp, role))
      const walk = new Footwork(a)
      const speed = a.speed * (xp === 110 ? BOOST : 1)
      if (lateral) a.vx = speed
      else a.vz = speed
      for (let i = 0; i < 180; i++) {
        const phase = Math.cos(walk.phase)
        a.x += a.vx * STEP
        a.z += a.vz * STEP
        walk.update(a.scale, 0)
        const contact = phase * Math.cos(walk.phase) <= 0
        const soles = walk.boots.filter(b => b.landed)
        expect(soles.length).toBe(Number(contact))
        if (contact) {
          expect(soles[0].side).toBe(Math.sign(phase))
          expect(soles[0].pivoted).toBe(false)
        }
      }
    }
  }
})

it('carries momentum through reversal and relaxes without altering the actor or aim', () => {
  const a = createActor(0, 'runner', { x: 12, z: 12 }, 0)
  const walk = new Footwork(a)
  const balance = new Balance()
  const step = () => {
    a.z += a.vz * STEP
    walk.update(a.scale, 0)
    balance.update(a, walk)
  }
  a.vz = a.speed
  for (let i = 0; i < 30; i++) step()
  a.vz = -a.speed
  for (let i = 0; i < 3; i++) step()
  const state = { ...a }
  const now = { ...balance.sample(1) }
  const before = { ...balance.sample(0) }
  expect(balance.sample(0.5).z).toBeCloseTo((now.z + before.z) / 2)
  expect(now.z).toBeGreaterThan(0.75)
  expect(now.dip).toBeGreaterThan(0.7)
  expect(a).toEqual(state)
  for (let i = 0; i < 60; i++) step()
  expect(balance.sample(1).dip).toBeLessThan(0.001)
  expect(balance.sample(1).z).toBeCloseTo(0, 3)
})

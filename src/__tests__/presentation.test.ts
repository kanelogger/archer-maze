import { it, expect } from 'vitest'
import { advanceTimers, createActor, die, respawn } from '../core/combat'
import { PROTECTION, STEP } from '../config/balance'
import { Presentation } from '../scene/Presentation'
it('smooths half ticks without changing a release ray or the authoritative positions', () => {
  const a = createActor(0, 'A', { x: 10, z: 4 }, 0)
  const b = createActor(1, 'B', { x: 9, z: 4 }, -0.02)
  const track = new Presentation([a, b])
  track.save()
  a.yaw = 0.32
  b.yaw = 2 * Math.PI + 0.04
  a.x += 0.12
  b.z -= 0.08
  const [player, bot] = track.sample(0.5)
  expect(player.yaw).toBe(0.32)
  expect(bot.yaw).toBeCloseTo(0.01)
  expect(player.x).toBeCloseTo(10.06)
  expect(bot.z).toBeCloseTo(3.96)
  expect(a.x).toBe(10.12)
  expect(b.z).toBe(3.92)
})
it('never flies across a wall on respawn or after a teleport', () => {
  const a = createActor(0, 'A', { x: 18, z: 3 }, 0)
  const track = new Presentation([a])
  a.hp = 0
  track.save()
  Object.assign(a, { x: 32, hp: 5 })
  expect(track.sample(0)[0].x).toBe(32)
  track.save()
  a.x = 43
  expect(track.sample(0.75)[0].x).toBe(43)
})

it('keeps the exact countdowns when joining mid-draw and on the first fractional step after a respawn', () => {
  const actor = createActor(0, 'A', { x: 12, z: 3 }, 0)
  Object.assign(actor, { charging: true, charge: .45, speedTime: 7.5, armorTime: 2.25, armor: 2 })
  const track = new Presentation([actor])
  expect(track.actors[0]).toEqual(actor)
  expect(track.actors[0]).not.toBe(actor)
  track.save()
  die(actor, 8.1)
  expect(track.sample(.25)[0]).toEqual(actor)
  track.save()
  respawn(actor, { x: 17, z: 4 }, .21)
  expect(track.sample(.8)[0].invulnerable).toBe(PROTECTION)
  track.save()
  advanceTimers(actor)
  const expected = { ...actor }
  for (const alpha of [0, .44, 1]) {
    expect(track.sample(alpha)[0]).toEqual(expected)
    expect(actor).toEqual(expected)
  }
  expect(actor.invulnerable).toBeCloseTo(PROTECTION - STEP, 10)
})

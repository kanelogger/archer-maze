import { describe, expect, it } from 'vitest'
import { ASSASSIN_COOLDOWN, BASE_HP, COOLDOWN, GROWTH_HP, HEIGHT, MAX_CHARGE, RADIUS, STEP } from '../config/balance'
import {
  advanceTimers,
  applyPower,
  attackDamage,
  createActor,
  damage,
  die,
  isFullCharge,
  moveSpeed,
  respawn,
  updateBow,
  updateMelee,
} from '../core/combat'

const origin = { x: 0, z: 0 }
const draw = { yaw: 0, pitch: 0, move: origin, draw: true, release: false }
const tap = { ...draw, release: true }
const player = () => createActor(0, 'test', origin, 0)

describe('power orbs', () => {
  it('converts full-health healing and duplicate claw, speed or armor without refreshing them', () => {
    const a = player()
    expect(applyPower(a, 'leopard')).toBe(2)
    expect(applyPower(a, 'heal')).toBe(2)
    const buffs = ['claw', 'speed', 'armor'] as const
    expect(applyPower(a, 'growth')).toBe(0)
    for (const k of buffs) expect(applyPower(a, k)).toBe(0)
    expect(a).toMatchObject({
      hp: 6,
      maxHp: 6,
      claw: true,
      growth: 1,
      armor: 3,
      armorTime: 10,
      speedTime: 10,
    })
    expect(moveSpeed(a)).toBeCloseTo(7.2 * 1.3)
    damage(a, 2)
    for (let i = 0; i < 300; i++) advanceTimers(a)
    for (const k of buffs) expect(applyPower(a, k)).toBe(2)
    expect(a.hp).toBe(6)
    expect(a.armor).toBe(1)
    expect(a.armorTime).toBeCloseTo(5)
    expect(a.speedTime).toBeCloseTo(5)
    for (let i = 0; i < 300; i++) advanceTimers(a)
    expect(a).toMatchObject({ armor: 0, armorTime: 0, speedTime: 0, growth: 1, claw: true })
    expect(moveSpeed(a)).toBe(7.2)
    expect(applyPower(a, 'armor')).toBe(0)
    expect(applyPower(a, 'speed')).toBe(0)
  })

  it('absorbs before HP, ends armor immediately after a break, and carries overflow', () => {
    const a = player()
    applyPower(a, 'armor')
    expect(damage(a, 2)).toBe(2)
    expect(a.armor).toBe(1)
    expect(a.hp).toBe(5)
    expect(damage(a, 2)).toBe(2)
    expect(a).toMatchObject({ armor: 0, armorTime: 0, hp: 4 })
    expect(applyPower(a, 'armor')).toBe(0)
    damage(a, 3)
    expect(a).toMatchObject({ armor: 0, armorTime: 0, hp: 4 })
  })

  it('stacks growth at full health without a cap or XP conversion', () => {
    const a = player()
    expect(a.growth).toBe(0)
    const stacks = 1024
    for (let i = 0; i < stacks; i++) expect(applyPower(a, 'growth')).toBe(0)
    const maxHp = BASE_HP + stacks * GROWTH_HP
    expect(a).toMatchObject({ growth: stacks, hp: maxHp, maxHp })
  })

  it('preserves missing health on each growth pickup and heals to the new maximum', () => {
    const a = player()
    damage(a, 4)
    expect(applyPower(a, 'growth')).toBe(0)
    expect(a).toMatchObject({ growth: 1, hp: 2, maxHp: 6 })
    expect(applyPower(a, 'growth')).toBe(0)
    expect(a).toMatchObject({ growth: 2, hp: 3, maxHp: 7 })
    expect(applyPower(a, 'heal')).toBe(0)
    expect(a.hp).toBe(6)
    expect(applyPower(a, 'heal')).toBe(0)
    expect(a.hp).toBe(7)
    damage(a, 5)
    expect(applyPower(a, 'leopard')).toBe(0)
    expect(a.hp).toBe(7)
    expect(applyPower(a, 'leopard')).toBe(2)
  })
})

describe('life cycle and shooting', () => {
  it('drops all active effects and resets stats at death, without resetting kills', () => {
    const a = player()
    a.kills = 3
    a.xp = 91
    for (const k of ['growth', 'claw', 'armor', 'speed', 'growth'] as const) applyPower(a, k)
    expect(a.growth).toBe(2)
    updateBow(a, draw)
    die(a, 10)
    expect(a).toMatchObject({
      hp: 0,
      maxHp: 5,
      xp: 10,
      level: 1,
      scale: 1,
      armor: 0,
      armorTime: 0,
      speedTime: 0,
      growth: 0,
      claw: false,
      charging: false,
      charge: 0,
      respawn: 2,
      kills: 3,
      deaths: 1,
    })
    respawn(a, { x: 6, z: 8 }, 2)
    expect(a).toMatchObject({ hp: 5, maxHp: 5, growth: 0, invulnerable: 3, kills: 3, deaths: 1, x: 6, z: 8, yaw: 2 })
    expect(damage(a, 2)).toBe(0)
    for (let i = 0; i < 180; i++) advanceTimers(a)
    expect(damage(a, 2)).toBe(2)
  })

  it('keeps protection while drawing, releases only once, and rejects input during cooldown', () => {
    const a = player()
    respawn(a, origin, 0)
    for (let i = 0; i < 100; i++) {
      expect(updateBow(a, draw)).toBeNull()
      advanceTimers(a)
    }
    expect(a.invulnerable).toBeGreaterThan(0)
    expect(a.charge).toBe(MAX_CHARGE)
    expect(moveSpeed(a)).toBeCloseTo(7.2 * 0.72)
    expect(updateBow(a, { ...tap, draw: false })).toBe(MAX_CHARGE)
    expect(a.invulnerable).toBe(0)
    expect(a.charging).toBe(false)
    for (let i = 0; i < COOLDOWN / STEP; i++) {
      expect(updateBow(a, draw)).toBeNull()
      expect(a.charging).toBe(false)
      advanceTimers(a)
    }
    expect(updateBow(a, tap)).toBe(0)
  })
})

describe('assassin combat primitives', () => {
  it('computes attack damage for archer and assassin with and without claw', () => {
    const archer = createActor(0, 'archer', origin, 0, 'archer')
    const assassin = createActor(1, 'assassin', origin, 0, 'assassin')
    expect(attackDamage(archer)).toBe(1)
    expect(attackDamage(assassin)).toBe(2)
    applyPower(archer, 'claw')
    applyPower(assassin, 'claw')
    expect(attackDamage(archer)).toBe(2)
    expect(attackDamage(assassin)).toBe(3)
  })

  it('adds full-charge bonus only at MAX_CHARGE for archers and ignores charge for assassins', () => {
    const archer = createActor(0, 'archer', origin, 0, 'archer')
    const assassin = createActor(1, 'assassin', origin, 0, 'assassin')
    expect(isFullCharge(0)).toBe(false)
    expect(isFullCharge(MAX_CHARGE - STEP)).toBe(false)
    expect(isFullCharge(MAX_CHARGE)).toBe(true)
    expect(attackDamage(archer, 0)).toBe(1)
    expect(attackDamage(archer, MAX_CHARGE - STEP)).toBe(1)
    expect(attackDamage(archer, MAX_CHARGE)).toBe(2)
    applyPower(archer, 'claw')
    expect(attackDamage(archer, 0)).toBe(2)
    expect(attackDamage(archer, MAX_CHARGE - STEP)).toBe(2)
    expect(attackDamage(archer, MAX_CHARGE)).toBe(3)
    expect(attackDamage(assassin, MAX_CHARGE)).toBe(2)
    applyPower(assassin, 'claw')
    expect(attackDamage(assassin, MAX_CHARGE)).toBe(3)
  })

  it('triggers melee only on pressed or held, clears protection, never slows, and never fires on release', () => {
    const a = createActor(0, 'assassin', origin, 0, 'assassin')
    respawn(a, origin, 0)
    expect(a.invulnerable).toBe(3)
    expect(updateMelee(a, { ...draw, draw: false, release: true, pressed: false, held: false })).toBe(false)
    expect(a.invulnerable).toBe(3)
    expect(updateMelee(a, { ...draw, draw: false, release: false, pressed: true, held: false })).toBe(true)
    expect(a.cooldown).toBe(ASSASSIN_COOLDOWN)
    expect(a.invulnerable).toBe(0)
    expect(moveSpeed(a)).toBe(9.36)
    for (let i = 0; i < Math.round(ASSASSIN_COOLDOWN / STEP) - 1; i++) {
      advanceTimers(a)
      expect(updateMelee(a, { ...draw, pressed: true, held: true })).toBe(false)
    }
    advanceTimers(a)
    expect(a.cooldown).toBe(0)
    expect(updateMelee(a, { ...draw, pressed: false, held: true })).toBe(true)
  })

  it('preserves assassin role, size and speed across death and respawn', () => {
    const a = createActor(0, 'assassin', origin, 0, 'assassin')
    die(a, 12)
    expect(a).toMatchObject({ role: 'assassin', hp: 0, level: 1, scale: 1, radius: RADIUS, height: HEIGHT, speed: 9.36 })
    respawn(a, { x: 4, z: 4 }, 1)
    expect(a).toMatchObject({ role: 'assassin', hp: 5, level: 1, scale: 1, radius: RADIUS, height: HEIGHT, speed: 9.36 })
  })
})

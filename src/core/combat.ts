import {
  ARMOR, BASE_HP, BOOST, BUFF_TIME, CONVERSION_XP, COOLDOWN, DRAW_SPEED, GROWTH_HP, HEAL,
  LEVELS, MAX_CHARGE, PROTECTION, RESPAWN, STEP,
} from '../config/balance'
import { statsFor } from './progression'
import type { Actor, Command, Power, Vec2 } from './types'

function cleanState() {
  return {
    ...statsFor(LEVELS[0]), vx: 0, vz: 0, hp: BASE_HP, maxHp: BASE_HP,
    armor: 0, armorTime: 0, speedTime: 0, growth: 0, claw: false,
    invulnerable: 0, respawn: 0, charging: false, charge: 0, cooldown: 0,
  }
}

export function createActor(id: number, name: string, pos: Vec2, yaw: number): Actor {
  return {
    id, name, ...pos, yaw, pitch: -0.06, kills: 0, deaths: 0, scoreTime: 0,
    ...cleanState(),
  }
}

export function die(actor: Actor, time: number): void {
  Object.assign(actor, cleanState())
  actor.hp = 0
  actor.respawn = RESPAWN
  actor.deaths++
  actor.scoreTime = time
}

export function respawn(actor: Actor, pos: Vec2, yaw: number): void {
  Object.assign(actor, cleanState(), pos)
  actor.yaw = yaw
  actor.pitch = -0.06
  actor.invulnerable = PROTECTION
}

// Round residual sub-nanoseconds to zero so a 15-tick cooldown never lasts 16 ticks.
function countdown(time: number): number {
  return time <= STEP + 1e-9 ? 0 : time - STEP
}

export function advanceTimers(actor: Actor): void {
  actor.respawn = countdown(actor.respawn)
  actor.invulnerable = countdown(actor.invulnerable)
  actor.cooldown = countdown(actor.cooldown)
  actor.speedTime = countdown(actor.speedTime)
  actor.armorTime = countdown(actor.armorTime)
  if (!actor.armorTime) actor.armor = 0
}

/** Non-stacking duplicates and healing at full health convert to XP. */
export function applyPower(actor: Actor, kind: Power): number {
  switch (kind) {
    case 'claw':
      if (actor.claw) return CONVERSION_XP
      actor.claw = true
      break
    case 'growth':
      actor.growth++
      actor.maxHp += GROWTH_HP
      actor.hp += GROWTH_HP
      break
    case 'speed':
      if (actor.speedTime) return CONVERSION_XP
      actor.speedTime = BUFF_TIME
      break
    case 'armor':
      if (actor.armorTime) return CONVERSION_XP
      actor.armor = ARMOR
      actor.armorTime = BUFF_TIME
      break
    case 'heal':
    case 'leopard':
      if (actor.hp >= actor.maxHp) return CONVERSION_XP
      actor.hp = kind === 'heal' ? Math.min(actor.maxHp, actor.hp + HEAL) : actor.maxHp
      break
    default:
      kind satisfies never
  }
  return 0
}

export function damage(actor: Actor, amount: number): number {
  if (actor.invulnerable || actor.hp <= 0) return 0
  const absorbed = Math.min(actor.armor, amount)
  actor.armor -= absorbed
  if (!actor.armor) actor.armorTime = 0
  const dealt = Math.min(actor.hp, amount - absorbed)
  actor.hp -= dealt
  return absorbed + dealt
}

export function moveSpeed(actor: Actor): number {
  return actor.speed * (actor.speedTime ? BOOST : 1) * (actor.charging ? DRAW_SPEED : 1)
}

export function cancelDraw(actor: Actor): void {
  actor.charging = false
  actor.charge = 0
}

/** Returns the release charge in seconds, including 0 for a tap, or null for no shot. */
export function updateBow(actor: Actor, input: Command): number | null {
  if (input.cancel) cancelDraw(actor)
  if (input.cancel || actor.cooldown || actor.hp <= 0) return null
  if (input.draw) actor.charging = true
  if (!actor.charging) return null
  if (!input.release) {
    actor.charge = Math.min(MAX_CHARGE, actor.charge + STEP)
    return null
  }
  const charge = actor.charge
  cancelDraw(actor)
  actor.cooldown = COOLDOWN
  actor.invulnerable = 0
  return charge
}

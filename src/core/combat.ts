import {
  ARMOR, ASSASSIN_ARC, ASSASSIN_CLOSE_ARC, ASSASSIN_CLOSE_PADDING, ASSASSIN_COOLDOWN,
  ASSASSIN_DAMAGE, ASSASSIN_RANGE, BASE_HP, BOOST, BUFF_TIME, CLAW_BONUS, CONVERSION_XP,
  COOLDOWN, DRAW_SPEED, FULL_CHARGE_BONUS, GROWTH_HP, HEAL, LEVELS, MAX_CHARGE, PROTECTION, RADIUS, RESPAWN, STEP,
} from '../config/balance'
import { hasLineOfSight } from './collision'
import { forward } from './math'
import { statsFor } from './progression'
import type { Actor, Command, Maze, Power, Role, Vec2 } from './types'

function cleanState(role: Role) {
  return {
    ...statsFor(LEVELS[0], role), y: 0, vx: 0, vy: 0, vz: 0, hp: BASE_HP, maxHp: BASE_HP,
    armor: 0, armorTime: 0, speedTime: 0, growth: 0, claw: false,
    invulnerable: 0, respawn: 0, charging: false, charge: 0, cooldown: 0,
    stepCooldown: 0, stepYaw: 0, stepDelay: 0, stagger: 0, staggerYaw: 0, parry: 0,
  }
}

export function createActor(id: number, name: string, pos: Vec2, yaw: number, role: Role = 'archer'): Actor {
  return {
    id, name, role, ...pos, yaw, pitch: -0.06, kills: 0, deaths: 0, scoreTime: 0,
    ...cleanState(role),
  }
}

export function die(actor: Actor, time: number): void {
  Object.assign(actor, cleanState(actor.role))
  actor.hp = 0
  actor.respawn = RESPAWN
  actor.deaths++
  actor.scoreTime = time
}

export function respawn(actor: Actor, pos: Vec2, yaw: number): void {
  Object.assign(actor, cleanState(actor.role), pos)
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
  if (actor.stepCooldown) actor.stepCooldown = countdown(actor.stepCooldown)
  if (actor.stagger) actor.stagger = countdown(actor.stagger)
  if (actor.parry) actor.parry = countdown(actor.parry)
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

export function isFullCharge(charge: number): boolean {
  return charge >= MAX_CHARGE - 1e-8
}

export function attackDamage(actor: Actor, charge = 0): number {
  const base = actor.role === 'assassin' ? ASSASSIN_DAMAGE : 1 + (isFullCharge(charge) ? FULL_CHARGE_BONUS : 0)
  return base + (actor.claw ? CLAW_BONUS : 0)
}

export function updateMelee(actor: Actor, input: Command): boolean {
  if (input.cancel || actor.cooldown || actor.hp <= 0) return false
  if (!input.pressed && !input.held) return false
  actor.cooldown = ASSASSIN_COOLDOWN
  actor.invulnerable = 0
  return true
}

const STANDARD_COS = Math.cos(ASSASSIN_ARC / 2)
const CLOSE_COS = Math.cos(ASSASSIN_CLOSE_ARC / 2)

export function meleeTargets(maze: Maze, attacker: Actor, actors: Actor[]): Actor[] {
  const dir = forward(attacker.yaw)
  const hits: Actor[] = []
  for (const victim of actors) {
    if (victim.id === attacker.id || victim.hp <= 0 || victim.invulnerable > 0) continue
    if (victim.y >= attacker.y + attacker.height || attacker.y >= victim.y + victim.height) continue
    const dx = victim.x - attacker.x
    const dz = victim.z - attacker.z
    const d = Math.hypot(dx, dz)
    if (d - (victim.radius - RADIUS) > ASSASSIN_RANGE + 1e-9) continue
    if (d > 1e-9) {
      const cos = (dx * dir.x + dz * dir.z) / d
      const close = d <= attacker.radius + victim.radius + ASSASSIN_CLOSE_PADDING + 1e-9
      const minCos = close ? CLOSE_COS : STANDARD_COS
      if (cos < minCos - 1e-12) continue
    }
    if (!hasLineOfSight(maze, attacker, victim)) continue
    hits.push(victim)
  }
  return hits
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

import type { Power } from '../core/types'

export const SIZE = 19,
  CELL = 4.5,
  WALL_HEIGHT = 3.8,
  JUMP_HEIGHT = 2.2,
  JUMP_GRAVITY = 24
export const STEP = 1 / 60,
  MATCH_TIME = 300,
  VISION = 22
export const RADIUS = 0.42,
  HEIGHT = 1.84,
  MUZZLE_HEIGHT = 1.32,
  MUZZLE_OFFSET = 0.4
export const GRAVITY = 9.8,
  MAX_CHARGE = 0.65,
  COOLDOWN = 0.25,
  ARROW_RADIUS = 0.16,
  DRAW_SPEED = 0.72
export const MAX_APEX = 3.5,
  MAX_PITCH = (12 * Math.PI) / 180,
  TAP_SPEED = 8,
  FULL_SPEED = 48
export const AIM_RANGE = 120,
  SPAWN_DISTANCE = 18,
  ARROW_TTL = 3,
  ARROW_CAP = 128
export const BASE_HP = 5,
  CLAW_DAMAGE = 2,
  CLAW_BONUS = 1,
  FULL_CHARGE_BONUS = 1,
  GROWTH_HP = 1,
  CONVERSION_XP = 2,
  ARMOR = 3,
  HEAL = 3,
  BOOST = 1.3,
  BUFF_TIME = 10
export const RESPAWN = 2,
  PROTECTION = 3,
  DROP_DELAY = 0.35,
  MAGNET = 2.25
export const LEVELS = [10, 20, 35, 55, 80, 110]
export const SPEEDS = [7.2, 6.98, 6.77, 6.55, 6.34, 6.12]
export const ASSASSIN_SPEEDS = [9.36, 9.64, 9.92, 10.2, 10.48, 10.76]
export const ASSASSIN_DAMAGE = 2,
  ASSASSIN_COOLDOWN = 0.25,
  ASSASSIN_RANGE = 3.6,
  ASSASSIN_ARC = Math.PI / 2,
  ASSASSIN_CLOSE_ARC = (150 * Math.PI) / 180,
  ASSASSIN_CLOSE_PADDING = 0.35
// Calibrated against the ten full matches in simulation.test.ts.
export const CRYSTALS = { initial: 45, cap: 60, interval: 1.7, batch: 3, ttl: 45, speed: 14 }
// The weighted pool and each scheduled supply have independent limits.
export const ORBS = { initial: 9, cap: 12, min: 5, max: 7, batch: 2 }
export const SCHEDULED_ORBS = {
  heal: { cap: 8, interval: 30 },
  leopard: { cap: 2, interval: 60 },
  armor: { cap: 4, interval: 30 },
  speed: { cap: 4, interval: 30 },
} satisfies Partial<Record<Power, { cap: number; interval: number }>>
export type ScheduledPower = keyof typeof SCHEDULED_ORBS
export function isScheduled(kind: Power): kind is ScheduledPower {
  return Object.hasOwn(SCHEDULED_ORBS, kind)
}

export function isHealing(kind: Power) {
  return kind === 'heal' || kind === 'leopard'
}

type PowerConfig = {
  [K in Power]: { name: string; color: string } & (K extends ScheduledPower ? { weight?: never } : { weight: number })
}
export const POWERS = {
  claw: { name: '锐利之爪', weight: 0.2, color: '#ff5f52' },
  growth: { name: '野蛮生长', weight: 0.1, color: '#aceb55' },
  armor: { name: '翡翠之铠', color: '#41ffac' },
  speed: { name: '轻灵祝福', color: '#96beff' },
  heal: { name: '芝士血包', color: '#ff92b8' },
  leopard: { name: '芝士雪豹', color: '#ffcf48' },
} satisfies PowerConfig
export const POWER_KINDS = Object.keys(POWERS) as Power[]
export const SCHEDULED_KINDS = Object.keys(SCHEDULED_ORBS) as ScheduledPower[]
export const WEIGHTED_KINDS = POWER_KINDS.filter(kind => !isScheduled(kind))
export const POWER_WEIGHT_TOTAL = WEIGHTED_KINDS.reduce((sum, kind) => sum + POWERS[kind].weight, 0)
export const ORB_CAP = SCHEDULED_KINDS.reduce((sum, kind) => sum + SCHEDULED_ORBS[kind].cap, ORBS.cap)

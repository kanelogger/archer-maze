import type { Power } from '../core/types'

export const SIZE = 19,
  CELL = 4.5,
  WALL_HEIGHT = 3.8
export const STEP = 1 / 60,
  MATCH_TIME = 300,
  VISION = 22
export const RADIUS = 0.42,
  HEIGHT = 1.84,
  MUZZLE_HEIGHT = 1.32,
  MUZZLE_OFFSET = 0.4
export const GRAVITY = 9.8,
  MAX_CHARGE = 0.9,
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
// Calibrated against the ten full matches in simulation.test.ts.
export const CRYSTALS = { initial: 45, cap: 60, interval: 1.7, batch: 3, ttl: 45, speed: 14 }
export const ORBS = { cap: 6, min: 10, max: 12 }
export const POWERS: Record<Power, { name: string; weight: number; color: string }> = {
  claw: { name: '锐利之爪', weight: 0.2, color: '#ff5f52' },
  growth: { name: '野蛮生长', weight: 0.1, color: '#aceb55' },
  armor: { name: '翡翠之铠', weight: 0.2, color: '#41ffac' },
  speed: { name: '轻灵祝福', weight: 0.18, color: '#96beff' },
  heal: { name: '芝士血包', weight: 0.24, color: '#ff92b8' },
  leopard: { name: '芝士雪豹', weight: 0.08, color: '#ffcf48' },
}

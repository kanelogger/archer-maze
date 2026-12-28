import { expect, it } from 'vitest'
import {
  WEIGHTED_KINDS, BUFF_TIME, CONVERSION_XP, SCHEDULED_KINDS, SCHEDULED_ORBS,
  ORBS, POWER_KINDS, POWERS,
} from '../config/balance'
import { advanceTimers, applyPower, createActor, damage, die } from '../core/combat'
import { activePower, powerGuide, powerSummary, powerText } from '../ui/PowerGuide'
import { paths } from '../ui/icons'

it('lists every pickup once with the same name, color and glyph used in the match', () => {
  const guide = powerGuide(), summary = powerSummary()
  expect(guide).toContain(`+${CONVERSION_XP} XP`)
  for (const kind of POWER_KINDS) {
    const { name, color } = POWERS[kind]
    expect(guide.split(name)).toHaveLength(2)
    expect(guide).toContain(color)
    expect(guide).toContain(paths[kind])
    expect(summary).toContain(name)
    expect(powerText(kind)).toContain(name)
  }
})

it('distinguishes life-long buff chances from timed buff durations and refill schedules', () => {
  const guide = powerGuide()
  const total = WEIGHTED_KINDS.reduce((sum, kind) => sum + POWERS[kind].weight, 0)
  expect(guide).toContain(`常驻增益开局 <b>${ORBS.initial}</b> 颗，上限 <b>${ORBS.cap}</b> 颗`)
  expect(guide.match(/出现率/g)).toHaveLength(WEIGHTED_KINDS.length)
  for (const kind of WEIGHTED_KINDS) {
    const { name, weight } = POWERS[kind]
    expect(weight).toBeGreaterThan(0)
    expect(guide).toContain(`${name}</b><small>出现率 ${Math.round(weight / total * 1000) / 10}%`)
  }
  expect(guide).toContain('限时增益和治疗球开局铺满')
  expect(guide).toContain(`限时增益 · 生效 ${BUFF_TIME} 秒`)
  expect(guide).toContain('全图随机补齐')
  expect(guide).toContain('升级回满生命')
  for (const kind of SCHEDULED_KINDS) {
    const { interval, cap } = SCHEDULED_ORBS[kind]
    expect(guide).toContain(`${POWERS[kind].name}</b><small>每 ${interval} 秒补足 ${cap} 颗</small>`)
  }
})

it('reads the paused player without refreshing buffs and clears broken or lost effects', () => {
  const a = createActor(0, 'player', { x: 0, z: 0 }, 0)
  for (const kind of POWER_KINDS) applyPower(a, kind)
  applyPower(a, 'growth')
  applyPower(a, 'growth')
  for (let tick = 0; tick < 70; tick++) advanceTimers(a)
  const remaining = a.speedTime
  const shown = powerGuide(a)
  expect(shown.match(/已持有/g)).toHaveLength(1)
  expect(shown).toContain('可无限叠加')
  expect(shown).toContain('已叠加 3 层 · 生命上限 8')
  expect(activePower('growth', a)).toBe(true)
  expect(shown.match(new RegExp(`剩余 ${BUFF_TIME - 1} 秒`, 'g'))).toHaveLength(2)
  expect(a.speedTime).toBe(remaining)
  damage(a, a.armor)
  expect(activePower('armor', a)).toBeFalsy()
  expect(powerGuide(a).match(/剩余/g)).toHaveLength(1)
  die(a, 2)
  expect(powerGuide(a)).toEqual(powerGuide())
})

it('describes claw as a unified +1 attack damage bonus for both roles', () => {
  const guide = powerGuide()
  expect(guide).toContain('攻击伤害 +1')
  expect(guide).toContain('弓箭手 1→2')
  expect(guide).toContain('刺客 2→3')
  expect(powerText('claw')).toContain('攻击伤害 +1')
  expect(powerSummary()).toContain('攻击伤害 +1')
})

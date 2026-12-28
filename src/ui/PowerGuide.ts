import {
  ARMOR, ASSASSIN_DAMAGE, BOOST, BUFF_TIME, CLAW_BONUS, CONVERSION_XP, FULL_CHARGE_BONUS, GROWTH_HP, HEAL,
  SCHEDULED_ORBS, isScheduled, ORBS, POWER_KINDS, POWER_WEIGHT_TOTAL, POWERS,
} from '../config/balance'
import type { Actor, Power } from '../core/types'
import { icon } from './icons'
import './power-guide.css'

const groups = {
  life: '常驻增益 · 持续至阵亡',
  timed: `限时增益 · 生效 ${BUFF_TIME} 秒`,
  instant: '即时治疗',
}
type Entry = { effect: string; notice: string } & (
  | { group: 'life'; active: (player: Actor) => boolean }
  | { group: 'timed'; active: (player: Actor) => number }
  | { group: 'instant' }
)

const speed = Math.round((BOOST - 1) * 100)
const entries: Record<Power, Entry> = {
  claw: {
    group: 'life', active: p => p.claw,
    effect: `攻击伤害 +${CLAW_BONUS}（弓箭手 1→${1 + CLAW_BONUS} / 满蓄 ${1 + FULL_CHARGE_BONUS}→${1 + FULL_CHARGE_BONUS + CLAW_BONUS}，刺客 ${ASSASSIN_DAMAGE}→${ASSASSIN_DAMAGE + CLAW_BONUS}）`,
    notice: `攻击伤害 +${CLAW_BONUS}`,
  },
  growth: {
    group: 'life', active: p => p.growth > 0,
    effect: `生命与上限各 +${GROWTH_HP}，可无限叠加`, notice: `生命上限 +${GROWTH_HP}`,
  },
  armor: {
    group: 'timed', active: p => p.armorTime,
    effect: `获得 ${ARMOR} 点护甲，破甲后失效`, notice: `护甲 +${ARMOR}`,
  },
  speed: {
    group: 'timed', active: p => p.speedTime,
    effect: `移动速度提高 ${speed}%`, notice: `移速 +${speed}%`,
  },
  heal: {
    group: 'instant',
    effect: `最多回复 ${HEAL} 点生命`, notice: '恢复生命',
  },
  leopard: {
    group: 'instant',
    effect: '立即回满生命', notice: '一口回满！',
  },
}

export function powerSummary() {
  return POWER_KINDS.map(kind => {
    const { name, color } = POWERS[kind]
    const { effect } = entries[kind]
    return `<div style="color:${color}">${icon(kind)}<div><b>${name}</b><small>${effect}</small></div></div>`
  }).join('')
}

export function powerText(kind: Power) {
  return POWERS[kind].name + ' · ' + entries[kind].notice
}

export function activePower(kind: Power, player: Actor) {
  const entry = entries[kind]
  return entry.group !== 'instant' && entry.active(player)
}

function supplyLabel(kind: Power) {
  if (isScheduled(kind)) {
    const { interval, cap } = SCHEDULED_ORBS[kind]
    return `每 ${interval} 秒补足 ${cap} 颗`
  }
  const chance = Math.round(POWERS[kind].weight / POWER_WEIGHT_TOTAL * 1000) / 10
  return `出现率 ${chance}%`
}

function entryMarkup(kind: Power, player?: Actor) {
  const { name, color } = POWERS[kind]
  const active = player && activePower(kind, player)
  let status = ''
  if (kind === 'growth' && player?.growth) status = `已叠加 ${player.growth} 层 · 生命上限 ${player.maxHp}`
  else if (active === true) status = '已持有'
  else if (active) status = `剩余 ${Math.ceil(active)} 秒`
  return `<div class="power-entry" style="--tint:${color}">
    <span class="orb">${icon(kind)}</span>
    <div><b>${name}</b><small>${supplyLabel(kind)}</small>
    <p>${entries[kind].effect}</p>${status ? `<strong>${status}</strong>` : ''}</div>
  </div>`
}

export function powerGuide(player?: Actor) {
  const sections = Object.entries(groups).map(([group, label]) => {
    const items = POWER_KINDS.filter(k => entries[k].group === group)
    return `<section><h3>${label}</h3>
      <div class="power-grid">${items.map(k => entryMarkup(k, player)).join('')}</div>
      </section>`
  })
  return `<h2 id="guide-title">增益图鉴</h2>
    <button class="close" data-action="close" aria-label="关闭图鉴">${icon('close')}</button>
    <p class="supply">常驻增益开局 <b>${ORBS.initial}</b> 颗，上限 <b>${ORBS.cap}</b> 颗。<span>每 <b>${ORBS.min}–${ORBS.max}</b> 秒最多补充 <b>${ORBS.batch}</b> 颗。</span></p>
    ${sections.join('')}
    <p class="supply-rule">限时增益和治疗球开局铺满，按对局时间在全图随机补齐。未捡的留在原地。</p>
    <p class="conversion">不同增益可同时生效。升级回满生命，阵亡清空增益。<br>除生长外，重复拾取生效中的增益或满血拾取治疗球，改为获得 <b>+${CONVERSION_XP} XP</b>。</p>`
}

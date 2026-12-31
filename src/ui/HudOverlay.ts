import { ARMOR, ASSASSIN_COOLDOWN, BUFF_TIME, LEVELS, MATCH_TIME, MAX_CHARGE, POWER_KINDS, POWERS, STEP, VISION } from '../config/balance'
import { hasLineOfSight } from '../core/collision'
import { clamp, distance, forward } from '../core/math'
import { attackDamage, isFullCharge, meleeTargets } from '../core/combat'
import type { GameSimulation } from '../core/GameSimulation'
import { bellCooldown } from '../core/Courtyard'
import { crossingRadius } from '../core/Drills'
import { stepCooldown, stepReady } from '../core/Footing'
import type { Actor, Aim, GameEvent, Orb, Role, Vec2, Vec3 } from '../core/types'
import { icon } from './icons'
import { activePower, powerText } from './PowerGuide'
import { MinimapRenderer } from './MinimapRenderer'
import { media } from '../media'
import './hud.css'

type Project = (p: Vec3) => { x: number; y: number } | null
type Peal = { plaza: number; own: boolean; intercepted: number; arrows: Set<number> }
type Notice = { text: string; color: string; until: number; peal?: Peal }
type Rect = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>
type Anchor = { id: number; x: number; y: number; range: number }
type Placement = Rect & { font: number; pin: number; stem: number; tilt: number; through?: boolean }
type SightLabel = { id: number; svgWidth: number; flashing: boolean }

// At handoff the red orb is 90° to the left, outside the camera frustum.
// Track that specific orb, then the actual handoff point. This is only a
// bearing. A player walking back has not necessarily completed the drill.
export class CrossingGuide {
  private readonly start: Vec2
  private readonly claw?: number
  private right = false

  constructor(player: Vec2, orbs: readonly Orb[]) {
    this.start = { x: player.x, z: player.z }
    this.claw = orbs.filter(o => o.kind === 'claw')
      .sort((a, b) => distance(a, player) - distance(b, player))[0]?.id
  }

  bearing(p: Pick<Actor, 'hp' | 'claw' | 'x' | 'z' | 'yaw'>, orbs: readonly Orb[]) {
    if (!p.hp) return
    const at = p.claw ? this.start : orbs.find(o => o.id === this.claw)
    if (!at) return
    const range = distance(p, at)
    if (range < (p.claw ? crossingRadius : .01)) return
    const { x, z } = forward(p.yaw)
    const dx = at.x - p.x, dz = at.z - p.z
    const lateral = dx * z - dz * x
    // Avoid jumping between edges when the target is right ahead or behind.
    if (Math.abs(lateral) > .13 * range) this.right = lateral > 0
    const angle = Math.round(Math.atan2(lateral, dx * x + dz * z) * 180 / Math.PI)
    return { angle, range, right: this.right }
  }
}

// Work in multiples of the warning's own height. Keep the last clear slot
// while drawing so small movements do not pull the text across the target.
const hintSlots = [
  [0, 2.6],
  [4.2, 2.1],
  [-4.2, 2.1],
  [0, 5],
  [5.2, 5],
  [-5.2, 5],
  [0, -3.5],
  [0, 8],
]

export function rangeWarning(player: Actor, aim: Aim, drill?: string) {
  if (player.role !== 'archer' || !player.charging || !aim.outOfRange || aim.blocked) return ''
  return drill === 'lantern' && !isFullCharge(player.charge) ? '继续蓄力' : '射程不足'
}

export function rangeHint(
  width: number,
  height: number,
  box: { width: number; height: number },
  avoid: Rect[],
  previous = -1,
) {
  let best = Infinity
  let choice
  for (let i = 0; i < hintSlots.length; i++) {
    const [u, v] = hintSlots[i],
      x = Math.round(u * box.height),
      y = Math.round(v * box.height)
    const left = width / 2 + x - box.width / 2,
      top = height / 2 + y - box.height / 2
    const right = left + box.width,
      bottom = top + box.height
    if (left < 4 || top < 4 || right > width - 4 || bottom > height - 4) continue
    let cost = i === previous ? -1 : i * 0.01
    for (const other of avoid) {
      const w = Math.min(right, other.right + 5) - Math.max(left, other.left - 5)
      const h = Math.min(bottom, other.bottom + 5) - Math.max(top, other.top - 5)
      if (w > 0 && h > 0) cost += w * h
    }
    if (cost < best) {
      best = cost
      choice = { x, y, index: i, left, right, top, bottom }
    }
  }
  return choice
}

function touches(board: Rect, bodies: Rect[], margin: number) {
  return bodies.some(
    (r) =>
      r.right > board.left - margin &&
      r.left < board.right + margin &&
      r.bottom > board.top - margin &&
      r.top < board.bottom + margin,
  )
}

/** Soften the background immediately, even during a brief crossing. */
export function clearStandingsUntil(board: Rect | undefined, bodies: Rect[], time: number, until: number) {
  if (!board || board.right <= board.left) return 0
  return touches(board, bodies, time < until ? 16 : 3) ? time + 0.24 : until
}

/** Two fixed locations keep the eight rows readable without chasing a moving
 * head. Only move after a sustained overlap. Yield the lower slot immediately
 * if a second actor enters it, then wait before trying again. */
export class StandingsDock {
  compact = false
  private low = false
  private since?: number
  private clearUntil = 0
  private retryAt = 0

  get active() {
    return this.clearUntil > 0
  }

  place(home: Rect | undefined, floor: number, bodies: Rect[], obstacles: Rect[], time: number) {
    if (!home || home.right <= home.left || home.bottom <= home.top) {
      this.low = false
      this.since = undefined
      this.compact = false
      this.clearUntil = this.retryAt = 0
      return
    }
    const until = clearStandingsUntil(home, bodies, time, this.clearUntil)
    this.clearUntil = until > time ? until : 0
    const drop = Math.floor(floor - home.bottom)
    const lower = { ...home, top: home.top + drop, bottom: home.bottom + drop }
    const margin = this.low ? 2 : 8
    const room =
      drop >= (home.bottom - home.top) / 3 &&
      !touches(lower, bodies, margin) &&
      !touches(lower, obstacles, margin)
    if (!room || !this.active) {
      if (this.low && !room) this.retryAt = time + 0.32
      this.low = false
      this.since = undefined
    } else if (!this.low) {
      if (time < this.retryAt || !touches(home, bodies, 0)) this.since = undefined
      else {
        this.since ??= time
        this.low = time - this.since >= 0.08
      }
    }
    // When neither eight-row slot is safe, leave just the player's
    // place in the radar footer. Keep the grid dimensions for the next
    // frame so hiding the rows cannot cause a layout oscillation.
    this.compact = home.bottom > floor || (this.active && !this.low && (!room || this.compact))
    return { bounds: this.low ? lower : home, drop: this.low ? drop : 0, clear: this.active && !this.low }
  }
}

// A low aim can move the name anchor above the screen even though
// the eyes are still visible between the timer and the minimap.
export function nearHead(actor: Actor, project: Project, height: number): Rect | undefined {
  const at = (fraction: number) => project({ x: actor.x, y: actor.y + actor.height * fraction, z: actor.z })
  const eyes = at(.89)
  if (!eyes || eyes.y > height * .57) return
  const neck = at(.75)
  const radius = clamp(neck ? Math.abs(eyes.y - neck.y) * .73 : height * .054, 9, height * .15)
  return { left: eyes.x - radius, right: eyes.x + radius, top: eyes.y - radius, bottom: eyes.y + radius }
}

export function clippedOpponent(actor: Actor, project: Project, width: number, height: number): Rect | undefined {
  const at = (y: number) => project({ x: actor.x, y: actor.y + actor.height * y, z: actor.z })
  const chest = at(.7), waist = at(.39)
  const visible = chest ?? waist
  if (!visible || visible.x < width * .62) return
  const w = chest && waist ? Math.max(12, Math.abs(chest.y - waist.y) * .86) : height * .13
  return {
    left: visible.x - w, right: visible.x + w,
    top: Math.max(0, visible.y - w * (chest ? 1.5 : 2.5)),
    bottom: at(0)?.y ?? height,
  }
}

// Use separate boxes for hood and shoulders so that labels can still sit
// beside the hood. The rig omits this silhouette when its arm fully retracts.
export function playerSilhouette(player: Actor, project: Project, arm: number, height: number): Rect[] {
  if (!player.hp || arm < 0.45 * player.scale) return []
  const at = (h: number) => project({ x: player.x, y: player.y + h * player.scale, z: player.z })
  const hood = at(1.9),
    chest = at(1.34),
    neck = at(1.55) ?? chest ?? hood
  if (!neck) return []
  const span =
    hood && chest
      ? Math.hypot(chest.x - hood.x, chest.y - hood.y) / 0.56
      : (height * 0.8 * player.scale) / arm
  const unit = clamp(span, height * 0.17, height * 0.57)
  const top = hood?.y ?? neck.y - unit * 0.4
  return [
    { left: neck.x - unit * 0.25, right: neck.x + unit * 0.25, top: top - 3, bottom: neck.y + unit * 0.22 },
    {
      left: neck.x - unit * 0.46,
      right: neck.x + unit * 0.39,
      top: top + unit * 0.23,
      bottom: neck.y + unit * 0.65,
    },
  ]
}

// A displaced nameplate only gets a short leader. Stop it before the first
// label, body or HUD obstacle, leaving the arrowhead as the direction cue.
function leader(a: Anchor, plate: Placement, occupied: Rect[]) {
  const x = plate.left + plate.pin,
    y = plate.bottom
  const dx = a.x - x,
    dy = a.y - y,
    length = Math.hypot(dx, dy)
  if (length < 11) return
  plate.tilt = Math.round((Math.atan2(-dx, dy) * 180) / Math.PI)
  const limit = Math.min(length - 5, plate.font * 2.35)
  const ux = dx / length,
    uy = dy / length
  for (let d = 4; d <= limit; d += 2) {
    const u = x + ux * d,
      v = y + uy * d
    if (
      occupied.some(
        (r) => r !== plate && u >= r.left - 3 && u <= r.right + 3 && v >= r.top - 3 && v <= r.bottom + 3,
      )
    )
      break
    plate.stem = d - 4
  }
  if (plate.stem < 8) {
    plate.stem = 0
    return
  }
  const end = x + ux * plate.stem
  occupied.push({ left: Math.min(x, end), right: Math.max(x, end), top: y, bottom: y + uy * plate.stem })
}

/** A very close pursuer can fill the view even with their own head off
 * screen. Only redirect a plate already visible through both LOS checks.
 * The optical zero supplies a point on the sightline in world coordinates. */
export function crossingTarget(
  game: Pick<GameSimulation, 'actors' | 'maze'>,
  visible: Anchor[],
  aim: Aim,
  project: Project,
  arm: number,
  height: number,
  previous?: number,
) {
  const player = game.actors[0]
  if (!player.hp || arm <= player.radius || aim.blocked) return
  const hit = aim.target
  const target = visible.find(({ id, range }) => {
    const a = game.actors[id]
    if (!a.hp || range >= VISION) return false
    const y = a.y + clamp(hit.y - a.y, a.radius, a.height - a.radius)
    return (hit.x - a.x) ** 2 + (hit.z - a.z) ** 2 + (hit.y - y) ** 2 <= a.radius ** 2 + 1e-6
  })
  if (!target) return
  const dir = forward(player.yaw)
  const ahead = (hit.x - player.x) * dir.x + (hit.z - player.z) * dir.z
  if (ahead <= player.radius) return
  const tracking = previous === target.id
  for (const a of game.actors) {
    if (!a.hp || !a.id || a.id === target.id) continue
    const behind = (player.x - a.x) * dir.x + (player.z - a.z) * dir.z
    if (behind <= a.radius + player.radius || behind >= arm) continue
    const side = Math.abs((a.x - hit.x) * dir.z - (a.z - hit.z) * dir.x)
    if (side > a.radius * (tracking ? 0.88 : 0.68)) continue
    const y = hit.y - (ahead + behind) * Math.tan(player.pitch)
    if (y < a.y || y > a.y + a.height || !hasLineOfSight(game.maze, player, a)) continue
    const axis = project({ x: a.x, y, z: a.z })
    const edge = project({ x: a.x, y: y - a.radius * 0.5, z: a.z })
    if (axis && edge && Math.abs(edge.y - axis.y) > height * (tracking ? 0.058 : 0.073)) return target.id
  }
}

// Keep the existing label and arrowhead, but attach them to the small
// sight window instead of the foreground shoulder. Try the right (away
// from the local archer) first. Leave crowded layouts alone if neither fits.
function pointToSight(
  plate: Placement,
  width: number,
  height: number,
  margin: number,
  occupied: Rect[],
  sight: SightLabel,
) {
  const cx = width / 2,
    cy = height / 2
  const w = plate.right - plate.left,
    h = plate.bottom - plate.top
  const bottom = Math.round(cy - margin)
  const top = bottom - h
  // The 60-unit viewBox contains the charged ring (24 + half a 2.5 stroke)
  // or the hit cross, which briefly scales to 1.92. Reserve the pointer too.
  const rim = ((sight.flashing ? 39 : 25.25) * sight.svgWidth) / 60
  const arrow = plate.font * 0.24
  for (const side of [1, -1]) {
    const left = Math.round(cx + side * margin * 3 - (side < 0 ? w : 0))
    const right = left + w
    if (left < 6 || right > width - 6 || top < 6) continue
    const pin = side > 0 ? 7 : w - 7
    const dx = left + pin - cx,
      dy = cy - bottom
    const length = Math.hypot(dx, dy)
    const stem = Math.floor(length - rim - 7 - arrow)
    if (stem < 8) continue
    const tilt = Math.round((Math.atan2(dx, dy) * 180) / Math.PI)
    const tipX = left + pin - (stem + arrow) * Math.sin((tilt * Math.PI) / 180)
    const line = {
      left: Math.min(left + pin, tipX),
      right: Math.max(left + pin, tipX),
      top: bottom,
      bottom: cy,
    }
    if (touches({ left, right, top, bottom }, occupied, 4) || touches(line, occupied, 3)) continue
    Object.assign(plate, { left, right, top, bottom, pin, stem, tilt, through: true })
    return
  }
}

/** Place the nearest archers first, keeping the crosshair and other heads clear.
 *  Work entirely in screen coordinates, without measuring individual DOM tags. */
export function layoutPlates(
  anchors: Anchor[],
  width: number,
  height: number,
  panels: Rect[] = [],
  through?: SightLabel,
) {
  const placed = new Map<number, Placement>()
  const base = clamp(Math.min(width / 100, height / 60), 12, 17)
  const margin = base * 3
  const centre = {
    left: width / 2 - margin,
    right: width / 2 + margin,
    top: height / 2 - margin,
    bottom: height / 2 + margin * 1.4,
  }
  const occupied: Rect[] = [...panels, centre]
  let targetHead: Rect | undefined
  const visible = anchors.filter((a) => a.x >= 0 && a.x <= width && a.y >= 0 && a.y <= height)
  for (const a of visible) {
    const radius = clamp((height * 0.26) / (3 + a.range), 12, 80)
    const head = { left: a.x - radius, right: a.x + radius, top: a.y + 1, bottom: a.y + radius * 5 }
    occupied.push(head)
    if (a.id === through?.id) targetHead = head
  }
  // Quantize priority by metre so small distance changes do not swap rows.
  visible.sort((a, b) => Math.floor(a.range) - Math.floor(b.range) || a.id - b.id)
  for (const a of visible) {
    const font = Math.max(11, Math.round(base * clamp(1.09 - a.range * 0.018, 0.72, 1)))
    const w = Math.ceil(font * 6.25),
      h = Math.ceil(font * 2.35)
    if (width < w + 12) continue
    let best: Placement | undefined
    let penalty = Infinity
    occupied.sort((a, b) => b.top - a.top)
    for (const offset of [0, -0.28, 0.28, -0.56, 0.56, -0.98, 0.98]) {
      const left = clamp(Math.round(a.x + (offset - 0.5) * w), 6, width - w - 6)
      const right = left + w
      let bottom = Math.floor(a.y) - 5
      // All obstacles below this one have already been cleared. Raising
      // the candidate can therefore only encounter the remaining boxes.
      for (const r of occupied) {
        if (left >= r.right + 5 || right <= r.left - 5 || bottom <= r.top - 4 || bottom - h >= r.bottom + 4)
          continue
        bottom = Math.floor(r.top) - 4
      }
      const cost = a.y - bottom + Math.abs(a.x - left - w / 2) * 0.85 + (Math.abs(offset) > 0.6 ? h : 0)
      if (bottom < h + 6 || a.y - bottom > h * 6 || cost >= penalty) continue
      best = {
        left,
        right,
        top: bottom - h,
        bottom,
        font,
        pin: Math.round(clamp(a.x - left, 6, w - 6)),
        stem: 0,
        tilt: 0,
      }
      penalty = cost
      if (!offset && cost < 7) break
    }
    if (best) {
      occupied.push(best)
      placed.set(a.id, best)
    }
  }
  for (const a of visible) {
    const plate = placed.get(a.id)
    if (plate) leader(a, plate, occupied)
  }
  const target = through && placed.get(through.id)
  if (target && through) {
    const obstacles = occupied.filter((r) => r !== centre && r !== targetHead && r !== target)
    pointToSight(target, width, height, margin, obstacles, through)
  }
  return placed
}

function formatTime(seconds: number) {
  const left = Math.max(0, Math.ceil(seconds))
  return Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0')
}

export function healthMarkup(hp: number, maxHp: number, width: number) {
  const heart = (filled: boolean) => `<i class="${filled ? 'filled' : ''}">${icon('heart')}</i>`
  // Keep the row clear of the centred clock even as growth stacks accumulate.
  if (maxHp > (width < 800 ? 6 : 8)) return `${heart(hp > 0)}<b>${hp} / ${maxHp}</b>`
  return Array.from({ length: maxHp }, (_, i) => heart(i < hp)).join('')
}

export function stepReadout(remaining: number, ready: boolean) {
  const value = clamp(remaining, 0, stepCooldown)
  const seconds = value ? (Math.max(1, Math.ceil(value * 10 - 1e-9)) / 10).toFixed(1) : ''
  return {
    fill: 1 - value / stepCooldown,
    seconds,
    label: 'Q 闪步' + (ready ? '就绪' : seconds ? '冷却 ' + seconds + ' 秒' : '暂不可用'),
  }
}

const bellSites = ['钟楼', '双塔', '星仪']
const breakNoticeTime = 1.35

/** One line per sounding plaza. Only the ringer and the arrow's owner
 * get contact feedback. Preserve the reticle and kill confirmation channel. */
export function bellNotice(queue: Notice[], event: GameEvent, time: number) {
  const plaza = event.plaza
  if (plaza === undefined || !bellSites[plaza]) return
  const site = bellSites[plaza]
  const index = queue.findIndex(n => n.peal?.plaza === plaza && n.until > time)
  if (event.type === 'chime') {
    if (index >= 0) return
    queue.push({
      text: site + '鸣钟' + (event.value ? ' · 广场水晶 ×' + event.value : ''),
      color: 'var(--gold)', until: time + 2.3,
      peal: { plaza, own: false, intercepted: 0, arrows: new Set() },
    })
    return
  }
  if (event.type !== 'shatter' || (event.actor !== 0 && event.source !== 0)) return
  const peal = queue[index]?.peal ?? { plaza, own: false, intercepted: 0, arrows: new Set<number>() }
  const id = event.flight?.id
  if (id !== undefined) {
    if (peal.arrows.has(id)) return
    peal.arrows.add(id)
  }
  if (event.actor === 0) peal.own = true
  else peal.intercepted++
  const blocked = peal.intercepted > 1 ? '震断来箭 ×' + peal.intercepted : '震断来箭'
  const action = peal.intercepted ? blocked + (peal.own ? ' · 你的箭也断了' : '') : '你的箭被钟声震断'
  if (index >= 0) queue.splice(index, 1)
  queue.push({ text: site + ' · ' + action, color: peal.own ? '#ffdab0' : 'var(--mint)', until: time + breakNoticeTime, peal })
}

/** Offer a timing hint once the archer has seen the consequence. Only
 * count time actually spent on screen, allowing a fight to interrupt it. */
export class BellLesson {
  private readyAt = Infinity
  private last?: number
  private remaining = 3.2

  broken(time: number) {
    this.readyAt = time + breakNoticeTime
    this.last = undefined
  }

  read(p: Actor, time: number, busy: boolean) {
    if (this.remaining <= 0 || time < this.readyAt || time > this.readyAt + 18) return ''
    if (busy || !p.hp || p.role !== 'archer' || p.charging || p.cooldown || p.invulnerable) {
      this.last = undefined
      return ''
    }
    this.remaining -= clamp(time - (this.last ?? time), 0, .12)
    this.last = time
    return this.remaining > 0 ? '等钟波散开，或跳到最高点再放箭' : ''
  }
}

/** The browser can deny pointer lock. Keep the fallback visible until
 * the player has actually turned, ignoring automatic respawn headings. */
export class DragHint {
  private life = -1
  private yaw = 0
  private pitch = 0
  private since = 0
  until = Infinity

  visible(player: Actor, fallback: boolean, time: number, mapOpen = false) {
    if (!fallback) {
      this.life = -1
      this.until = Infinity
      return false
    }
    if (!player.hp) return false
    // The map is also a way to rediscover steering. Releasing M must
    // neither restart the lesson nor keep a banner over the next fight.
    if (time >= this.until) return mapOpen
    if (this.life !== player.deaths) {
      this.life = player.deaths
      this.yaw = player.yaw
      this.pitch = player.pitch
      this.since = time
    }
    if (this.until === Infinity) {
      const yaw = player.yaw - this.yaw
      if (Math.hypot(Math.atan2(Math.sin(yaw), Math.cos(yaw)), player.pitch - this.pitch) > .1)
        this.until = Math.max(this.since + 3.8, time + 1.25)
    }
    return true
  }
}

export function buffMarkup(p: Actor) {
  return POWER_KINDS.map((kind) => {
    const value = activePower(kind, p)
    if (!value) return ''
    const image = kind === 'armor' ? icon(kind).repeat(p.armor) : icon(kind)
    let label = ''
    if (kind === 'growth') label = `<b>×${p.growth}</b>`
    else if (typeof value === 'number') label = `<b>${Math.ceil(value)}s</b><i class="${kind}-time"></i>`
    return `<div class="glass" style="color:${POWERS[kind].color}">${image}${label}</div>`
  }).join('')
}

export function levelNoticeText(level: number, role: Role) {
  return `升级！ Lv.${level} · 生命回满${role === 'assassin' ? ' · 移速提升' : ''}`
}

export function combatTip(p: Actor, time: number, landedHit: boolean) {
  if (!p.hp) return ''
  if (p.charging && p.role === 'archer') {
    if (isFullCharge(p.charge))
      return `<b>${p.claw ? '满蓄＋锐爪' : '满蓄'} · ${attackDamage(p, p.charge)} ♥ 伤害</b>松开发射`
    return landedHit ? '' : '准星变金后松开左键 · Shift 收弓'
  }
  if (p.invulnerable) return '先找掩体，攻击会解除保护'
  if (p.deaths || p.hp < p.maxHp || p.kills) return ''
  if (time < 3.5) return `<img src="${media('/crystal.svg')}" alt="">收集水晶，倒计时结束时经验最高者胜`
  if (time >= 10 || landedHit) return ''
  return p.role === 'assassin' ? '靠近对手，准星变金时按住左键连砍' : '按住左键蓄力，准星变金后松开'
}

export function killMarkup(killer: Actor, victim: Actor, chain = 1, clutch = false) {
  const accolade = chain > 1 ? `${chain} 连杀` : clutch ? '残血反击' : ''
  const weapon = icon(killer.role === 'assassin' ? 'dagger' : 'arrow')
  const name = (a: Actor) => (!a.id ? '<strong>你</strong>' : a.name)
  return {
    finisher: `<div class="finisher">${weapon}${accolade ? `<b>${accolade}</b>` : ''}击败 ${victim.name}</div>`,
    feed: name(killer) + weapon + name(victim),
  }
}

// XP ties are broken by kills, deaths and time. Use the actual order.
export function finishGap(player: Actor, ranks: Actor[]) {
  const leading = ranks[0] === player
  const gap = Math.abs(player.xp - ranks[leading ? 1 : 0].xp)
  if (!gap) return leading ? '同分居首' : '与榜首同分'
  return leading ? `领先 ${gap}` : `差 ${gap}`
}

const noTargets: readonly Actor[] = []

export function meleeHighlights(game: Pick<GameSimulation, 'maze' | 'actors'>, player: Actor) {
  return player.role === 'assassin' && player.hp > 0 ? meleeTargets(game.maze, player, game.actors) : noTargets
}

const impactLifetime = .72
const arcLimit = 3
type Bearing = { angle: number; at: number }

// A second hit must not erase the direction of a flanking shot. Merge
// adjacent 50° sectors in world coordinates, including across ±π.
export function markBearing(hits: Bearing[], angle: number, at: number) {
  for (let i = hits.length - 1; i >= 0; i--) {
    if (at - hits[i].at >= impactLifetime || Math.cos(hits[i].angle - angle) > .64) hits.splice(i, 1)
  }
  hits.unshift({ angle, at })
  if (hits.length > arcLimit) hits.pop()
}

const panel = `
  <svg class="hud-paint" aria-hidden="true"><defs>
    <linearGradient id="hp-red" x2="35%" y2="100%">
      <stop stop-color="#ff8066"/><stop offset="1" stop-color="#bf2532"/>
    </linearGradient>
  </defs></svg>
  <div class="damage-edge"></div>
  <div class="nameplates"></div>
  <section class="vitals">
    <div class="health-line">
      <div class="role-mark" aria-hidden="true"></div>
      <div class="hearts" role="img"></div>
    </div>
    <div class="goal-tip glass"></div>
    <div class="buffs"></div>
    <div class="feed"></div>
  </section>
  <section class="score">
    <div class="clock">${icon('timer')}<b></b></div>
    <div class="level"><strong></strong><em></em><span></span></div>
    <div class="xp-track"><i></i></div>
  </section>
  <aside class="intel">
    <div class="radar">
      <canvas aria-label="全局迷宫地图，北朝上。青色箭头是你，金色皇冠是榜首"></canvas>
      <div class="map-key">
        <b>↑ N</b><span>${icon('crown')}<em></em></span><kbd>M</kbd>
      </div>
    </div>
    <div class="standings">
      <div class="board-title"><strong>实时排名</strong><span>等级</span><span>XP</span></div>
      <div class="ranks"></div>
    </div>
  </aside>
  <div class="step-meter" role="img" aria-label="闪步">
    <div class="step-disc" aria-hidden="true">
      <svg viewBox="0 0 48 48">
        <circle class="step-track" cx="24" cy="24" r="19.5"/>
        <circle class="step-fill" cx="24" cy="24" r="19.5" pathLength="1" transform="rotate(-90 24 24)"/>
        <path class="step-ticks" d="M24 .7V6M.7 24H6M42 24H47.3M8.25 8.25 10.3 10.3M39.75 8.25 37.7 10.3M8.25 39.75 10.3 37.7M39.75 39.75 37.7 37.7"/>
        <path class="step-icon" d="M8.8 24.6 25.6 21.4 23.4 16.2 38.6 20.9 27.1 31.5 26.7 25.2 14.1 27.3Z
          M10.3 18.9 19.1 19.4 22.8 21.2 13.7 22.4Z M10.9 29.6 23.2 27.6 18.1 31.8 8.9 32.2Z"/>
      </svg>
      <em></em>
    </div>
    <kbd>Q</kbd>
  </div>
  ${'<div class="damage-arc" hidden><svg viewBox="-50 -50 100 100"><path d="M-19 -39 Q0 -50 19 -39 Q0 -44 -19 -39"/></svg></div>'.repeat(arcLimit)}
  <div class="crosshair">
    <svg viewBox="-30 -30 60 60">
      <circle class="charge" r="24" pathLength="1" transform="rotate(-90)"/>
      <g class="melee-arc">
        <path pathLength="1" d="M-17 -9A19 19 0 0 1 17 -9"/>
        <path pathLength="1" d="M17 9A19 19 0 0 1 -17 9"/>
      </g>
      <g class="ticks"><path d="M0 -19V-12 M0 19V12 M-19 0H-12 M19 0H12"/></g>
      <circle class="point" r="2.4"/>
      <path class="obstacle" d="M-4 -4L4 4M4 -4L-4 4"/>
      <path class="hit" d="M-13 -13L-6 -6M13 13L6 6M-13 13L-6 6M13 -13L6 -6"/>
    </svg>
    <span>射程不足</span>
  </div>
  <div class="notices"><span class="verdict"></span><span class="pickups"></span><span class="gains"></span></div>
  <div class="life-status"></div>
  <div class="fallback">${icon('drag')}按住右键拖动转向</div>`

export class HudOverlay {
  private readonly root = document.querySelector<HTMLElement>('#hud')!
  // A normal retake also has a practice ribbon. Only guided drills
  // replace the match clock, rankings and hints with one timed objective.
  private readonly drill = this.root.dataset.drill
  private readonly course?: CrossingGuide
  private courseEdge?: 'left' | 'right'
  private readonly practiceRibbon = document.querySelector<HTMLElement>('#practice .practice-ribbon')
  private readonly map: MinimapRenderer
  private readonly tags: HTMLElement[]
  private readonly rows: HTMLElement[]
  private readonly notices: Notice[] = []
  private readonly feed: { message: string; until: number }[] = []
  private readonly cache = new Map<string, string>()
  private readonly nodes = new Map<string, HTMLElement>()
  private panels: Rect[] = []
  private panelKey = ''
  private hintSize = { width: 0, height: 0 }
  private lastHint = -1
  private through?: number
  private sightWidth = 0
  private tipBounds?: Rect
  private timerBounds?: Rect
  private radarBounds?: Rect
  private clearTipUntil = 0
  private clearClockUntil = 0
  private clearRadarUntil = 0
  private standingsBounds?: Rect
  private standingsFloor = 0
  private readonly dock = new StandingsDock()
  private lastFrame = ''
  private hpKey = ''
  private scoreXP = -1
  private lastShot = -1
  private lastKill = -Infinity
  private readonly hits: Bearing[] = []
  private readonly arcs: HTMLElement[]
  private unclaimedConversion = 0
  private withinReach: readonly Actor[] = noTargets
  private xp = 0
  private xpUntil = 0
  private defeatedBy = ''
  private verdict = ''
  private verdictUntil = 0
  private readonly bellLesson = new BellLesson()
  private readonly dragHint = new DragHint()
  private bellHints = 0
  private lastBellHint = -60
  private bellText = ''
  private compact = false
  private lastStepCooldown = -1

  constructor(private readonly game: GameSimulation) {
    if (this.drill === 'crossing') this.course = new CrossingGuide(game.actors[0], game.orbs)
    this.root.innerHTML = panel + (this.course ? `
      <div class="course" hidden>
        <svg class="needle" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 1 21 21 12 16 3 21Z"/><path d="M12 5 12 14 6 18Z"/>
        </svg>
        <b></b><em></em>
      </div>` : '')
    this.arcs = Array.from(this.root.querySelectorAll<HTMLElement>('.damage-arc'))
    this.root.hidden = false
    this.html('.role-mark', icon(game.actors[0].role === 'archer' ? 'recurve' : 'paired'))
    this.map = new MinimapRenderer(this.root.querySelector('canvas')!, game)
    const plates = this.node('.nameplates')
    const ranks = this.node('.ranks')
    this.rows = this.drill ? [] : game.actors.map((_, i) => {
      const row = document.createElement('div')
      row.className = 'rank'
      row.innerHTML = `<b>${i === 0 ? icon('crown') : i + 1}</b><span></span><small></small><strong></strong>`
      ranks.append(row)
      return row
    })
    this.tags = game.actors.map(() => {
      const tag = document.createElement('div')
      tag.className = 'enemy'
      tag.innerHTML = `<div>${icon('crown')}<b></b><small></small></div><i></i><i></i><em></em>`
      tag.hidden = true
      plates.append(tag)
      return tag
    })
  }

  private node(selector: string) {
    const cached = this.nodes.get(selector)
    if (cached) return cached
    const node = this.root.querySelector<HTMLElement>(selector)!
    this.nodes.set(selector, node)
    return node
  }

  private html(selector: string, markup: string) {
    if (this.cache.get(selector) === markup) return
    this.cache.set(selector, markup)
    this.node(selector).innerHTML = markup
  }

  event(e: GameEvent) {
    this.lastFrame = ''
    const { time, actors } = this.game
    if(e.type==='deflect' && e.actor===0){
      this.verdict = '<div class="break">'+icon('dagger')+'弹反</div>'
      this.verdictUntil=time+.71
    }
    if(e.returned && e.type==='hurt' && e.source===0 && !e.lethal) {
      this.verdict = '<div class="break">'+icon('arrow')+'回箭命中</div>'
      this.verdictUntil=time+.8
    }
    if (e.type === 'chime' || (e.type === 'shatter' && actors[0].hp)) {
      bellNotice(this.notices, e, time)
      if (e.type === 'shatter' && !e.actor) this.bellLesson.broken(time)
    }
    if (e.type === 'hurt') {
      if (e.source === 0) this.lastShot = time
      if(e.charged && !e.lethal && (e.armorLost??0)<(e.value??1)
        && (e.actor===0 || e.source===0) && !e.armorBroken && time-this.lastKill>.5){
        const msg=!e.actor?'被击退':'破势'
        this.verdict='<div class="break">'+icon('arrow')+msg+'</div>'
        this.verdictUntil=time+.61
      }
      if (e.armorBroken && (e.actor === 0 || e.source === 0) && time - this.lastKill > 0.5) {
        const text = !e.actor ? '护甲破碎' : '破甲 · ' + actors[e.actor].name
        this.verdict = `<div class="break">${icon('armor')}${text}</div>`
        this.verdictUntil = time + 0.86
      }
      if (e.actor === 0 && e.source !== undefined) {
        const attacker = actors[e.source]
        // The shooter may already have moved around a corner or respawned.
        const angle = e.incoming
          ? Math.atan2(-e.incoming.x, -e.incoming.z)
          : Math.atan2(attacker.x - e.x, attacker.z - e.z)
        markBearing(this.hits, angle, time)
      }
    }
    if (e.type === 'kill' && e.source !== undefined) {
      const killer = actors[e.source],
        victim = actors[e.actor]
      const { chain, clutch } = this.game.history
      const { finisher, feed } = killMarkup(killer, victim, chain, clutch)
      if (!killer.id) {
        this.lastKill = time
        this.verdict = finisher
        this.verdictUntil = time + 1.15
      }
      if (!victim.id) {
        this.hits.length = 0
        this.defeatedBy = killer.name
        this.xpUntil = 0
        this.verdictUntil = 0
        this.notices.length = 0
      }
      if (!this.drill) {
        this.feed.push({ message: feed, until: time + 3 })
        if (this.feed.length > 3) this.feed.shift()
      }
    }
    if (e.actor !== 0) return
    if (e.type === 'power' && e.power) {
      this.unclaimedConversion = e.value ?? 0
      const text = e.value ? POWERS[e.power].name + ' · 折算 +' + e.value + ' XP' : powerText(e.power)
      this.notices.push({ text, color: POWERS[e.power].color, until: time + 1.75 })
    } else if (e.type === 'xp') {
      // The simulation emits a second XP event after a duplicate pickup.
      if (this.unclaimedConversion) {
        this.unclaimedConversion = 0
        return
      }
      this.xp = (this.xpUntil > time ? this.xp : 0) + (e.value ?? 1)
      if (e.crystal?.pull && !e.crystal.pull.id && time>this.verdictUntil) {
        this.verdict='<div class="break">'+icon('arrow')+'引晶</div>'
        this.verdictUntil=time+.7
      }
      this.xpUntil = time + 0.85
    } else if (e.type === 'level') {
      this.notices.push({
        text: levelNoticeText(e.value!, actors[0].role),
        color: 'var(--gold)',
        until: time + 1.75,
      })
    } else if (e.type === 'respawn') this.defeatedBy = ''
  }

  private plateTip(player: Actor, aim: Aim, project: Project) {
    const { chimes, time, tick, actors } = this.game
    const busy = !player.hp || player.charging || !!player.cooldown || !!this.hits.length ||
      actors.some(a => a.id && a.hp && distance(player, a) < 8 && hasLineOfSight(this.game.maze, player, a))
    const timing = this.bellLesson.read(player, time, busy)
    if (busy || timing) return timing
    for(const g of chimes.plates){
      const d=distance(player,g)
      if(d>13 || !hasLineOfSight(this.game.maze,player,g)) continue
      const pos=project(g)
      if(!pos || Math.abs(pos.x-innerWidth*.5)>.255*innerWidth || Math.abs(pos.y-innerHeight*.5)>.33*innerHeight)continue
      if(!chimes.available(g.plaza,tick)){
        if(distance(aim.target,g)<.55 && Math.abs(aim.target.y-g.y)<.53)
          return '铜盘恢复中 · '+Math.ceil(bellCooldown-(tick-chimes.last[g.plaza])*STEP)+' 秒'
        continue
      }
      if(time-this.lastBellHint>20 && this.bellHints<2){
        this.lastBellHint=time
        this.bellHints++
        if (this.bellHints === 1)
          this.bellText = player.role === 'archer' ? '射中旗帜下的铜盘，去广场中央抢水晶' : '靠近铜盘挥刀，去广场中央抢水晶'
        else this.bellText = '敲响铜锣，水晶落地时的钟波能震断来箭'
      }
      if(time-this.lastBellHint<3.6)return this.bellText
    }
    return ''
  }

  private route(player: Actor, hide: boolean) {
    const at = !hide && this.course?.bearing(player, this.game.orbs)
    const marker = this.node('.course')
    if (marker.hidden === !!at) marker.hidden = !at
    this.courseEdge = at ? (at.right ? 'right' : 'left') : undefined
    if (!at) return
    marker.classList.toggle('right', at.right)
    marker.classList.toggle('home', player.claw)
    const arrow = this.node('.course .needle')
    const turn = `rotate(${at.angle}deg)`
    if (arrow.style.transform !== turn) arrow.style.transform = turn
    this.html('.course b', player.claw ? '起点' : icon('claw') + '红球')
    this.html('.course em', at.range.toFixed(1) + ' m')
  }

  render(aim: Aim, fallback: boolean, project: Project, arm = 3.15, expanded = false) {
    const compact=document.body.classList.contains('focus-play') && !expanded
    const frame = [this.game.tick, innerWidth, innerHeight, fallback, expanded,compact].join()
    if (frame === this.lastFrame) return
    this.compact=compact
    this.lastFrame = frame
    const player = this.game.actors[0]
    const ranks = this.game.rankings()
    const leader = ranks[0]
    this.node('.intel').classList.toggle('expanded', expanded)
    this.map.render(leader, expanded, !compact)
    if (this.course) this.route(player, expanded || compact)
    if (!this.drill) {
      this.html(
        '.map-key em',
        !leader.hp ? '榜首阵亡' : leader === player ? '你的位置已公开' : '榜首 · ' + leader.name,
      )
      this.score(player, ranks)
    }
    this.vitals(player)
    this.reticle(player, aim)
    this.messages(player)
    const intro = this.node('.goal-tip')
    const tip = this.drill || compact ? '' : (this.game.time > 3.5 && !expanded && this.plateTip(player, aim, project)) ||
      combatTip(player, this.game.time, this.game.history.hits > 0)
    if (intro.hidden === !!tip) intro.hidden = !tip
    this.html('.goal-tip', tip)
    const hint = this.node('.fallback')
    const showDrag = !this.drill && this.dragHint.visible(player, fallback, this.game.time, expanded)
    if (hint.hidden === showDrag) hint.hidden = !showDrag
    if (showDrag) hint.classList.toggle('fading', !expanded && this.game.time > this.dragHint.until - .32)
    for (let i = 0; !compact && !expanded && i < this.rows.length; i++) {
      const a = ranks[i],
        row = this.rows[i]
      const key = a.id + '/' + a.xp
      if (row.dataset.score === key) continue
      row.dataset.score = key
      row.classList.toggle('own', !a.id)
      row.children[1].textContent = a.name
      row.children[2].textContent = 'Lv.' + a.level
      row.children[3].textContent = String(a.xp)
    }
    this.plates(player, ranks, project, showDrag, arm, aim)
  }

  private plates(player: Actor, ranks: Actor[], project: Project, fallback: boolean, arm: number, aim: Aim) {
    const points: Anchor[] = []
    const short = this.node('.crosshair').classList.contains('short')
    const warning = this.node('.crosshair span')
    if (!short || this.lastHint < 0) {
      this.lastHint = -1
      if (warning.style.transform) warning.style.transform = ''
    }
    const bodies: Rect[] = []
    const lowerBodies: Rect[] = []
    const heads: Rect[] = []
    for (const actor of ranks) {
      if (!actor.id || !actor.hp || !hasLineOfSight(this.game.maze, player, actor)) continue
      const p = project({ x: actor.x, y: actor.y + actor.height + 0.13 * actor.scale, z: actor.z })
      const range = distance(player, actor)
      if (range < 5 * actor.scale && player.hp) {
        const head = nearHead(actor, project, innerHeight)
        if (head) heads.push(head)
      }
      if (!p) {
        // In a point-blank fight the name anchor can leave the screen
        // before the chest and bow. Clear the view without adding a tag.
        if (range < 5 * actor.scale) {
          const exposed = clippedOpponent(actor, project, innerWidth, innerHeight)
          if (exposed) bodies.push(exposed)
        }
        continue
      }
      points.push({ ...p, range, id: actor.id })
      if (short || p.x > innerWidth * 0.62) {
        const waist = project({ x: actor.x, y: actor.y + actor.height * 0.39, z: actor.z })
        const span = waist ? Math.abs(waist.y - p.y) : innerHeight * 0.35
        const w = Math.max(9, span * 0.38)
        const body = { left: p.x - w, right: p.x + w, top: p.y, bottom: p.y + span }
        bodies.push(body)
        if (p.x + w > innerWidth * 0.65) {
          // A clear waist is insufficient for docking. Include the legs,
          // allowing for lateral perspective between the head and boots.
          const boot = project({ x: actor.x, y: actor.y, z: actor.z })
          if (range < 4 * actor.scale) body.bottom = boot?.y ?? innerHeight
          lowerBodies.push({
            left: Math.min(p.x, boot?.x ?? p.x) - w,
            right: Math.max(p.x, boot?.x ?? p.x) + w,
            top: p.y,
            bottom: boot?.y ?? innerHeight,
          })
        }
      }
    }
    if (!points.length) {
      this.through = undefined
      for (const tag of this.tags) if (!tag.hidden) tag.hidden = true
    }
    // Read the panel bounds only when their contents or the viewport resize.
    // Countdown digits use tabular numerals, so they never invalidate the layout.
    const key = [
      innerWidth,
      innerHeight,
      this.node('.intel').classList.contains('expanded'),
      this.compact,
      this.courseEdge,
      short,
      player.maxHp,
      this.cache.get('.goal-tip'),
      player.claw,
      player.growth,
      player.armor,
      !!player.speedTime,
      !!player.invulnerable,
      player.hp,
      this.feed.length,
      fallback,
      this.cache.get('.verdict'),
      this.cache.get('.pickups'),
      this.cache.get('.gains'),
    ].join()
    if (key !== this.panelKey) {
      this.panelKey = key
      this.sightWidth = 0
      const ribbon = this.practiceRibbon?.getBoundingClientRect()
      if (ribbon?.height) {
        // A four-second rehearsal has an additional clock. Keep both
        // contact feedback and projected names clear of it on short screens.
        const notices = this.node('.notices')
        const bottom = Math.ceil(ribbon.bottom + 6) + 'px'
        if (notices.style.getPropertyValue('--after-ribbon') !== bottom)
          notices.style.setProperty('--after-ribbon', bottom)
      }
      this.tipBounds = this.node('.goal-tip').getBoundingClientRect()
      this.timerBounds = this.node('.score').getBoundingClientRect()
      this.radarBounds = this.node('.radar').getBoundingClientRect()
      const meter = this.node('.step-meter').getBoundingClientRect()
      this.panels = ['.vitals', '.notices', '.life-status', '.fallback']
        .map((s) => this.node(s).getBoundingClientRect())
        .filter((r) => r.width && r.height)
      this.panels.push(meter)
      if (this.courseEdge) this.panels.push(this.node('.course').getBoundingClientRect())
      if (ribbon?.height) this.panels.push(ribbon)
      if (short) this.hintSize = warning.getBoundingClientRect()
      // A CSS translation does not move the grid. Derive the natural row
      // from its parent, even when resizing while the board is already low.
      const { top, bottom, left, right } = this.node('.intel').getBoundingClientRect()
      const height = this.node('.standings').getBoundingClientRect().height
      this.panels.push(this.timerBounds, { top, bottom: bottom - height, left, right })
      this.standingsBounds = height ? { top: bottom - height, bottom, left, right } : undefined
      this.standingsFloor = meter.top - 10
    } else if (!points.length && !this.dock.active && !this.dock.compact && !bodies.length && !heads.length &&
        !this.clearTipUntil && !this.clearClockUntil && !this.clearRadarUntil) {
      return
    }
    const now = this.game.time
    const fullMap = this.node('.intel').classList.contains('expanded')
    const tipUntil = clearStandingsUntil(this.tipBounds, heads, now, this.clearTipUntil)
    const clockUntil = clearStandingsUntil(this.timerBounds, heads, now, this.clearClockUntil)
    const radarUntil = fullMap ? 0 : clearStandingsUntil(this.radarBounds, heads, now, this.clearRadarUntil)
    this.clearTipUntil = tipUntil > now ? tipUntil : 0
    this.clearClockUntil = clockUntil > now ? clockUntil : 0
    this.clearRadarUntil = radarUntil > now ? radarUntil : 0
    this.node('.goal-tip').classList.toggle('yielding', !!this.clearTipUntil)
    this.node('.score').classList.toggle('yielding', !!this.clearClockUntil)
    this.node('.radar').classList.toggle('yielding', !!this.clearRadarUntil)
    const occupied = this.panels.concat(playerSilhouette(player, project, arm, innerHeight))
    const placement = this.dock.place(
      this.standingsBounds,
      this.standingsFloor,
      bodies,
      occupied.concat(lowerBodies),
      this.game.time,
    )
    const board = this.node('.standings')
    const drop = placement?.drop ? placement.drop + 'px' : ''
    if (board.style.getPropertyValue('--drop') !== drop) board.style.setProperty('--drop', drop)
    board.classList.toggle('clear', !!placement?.clear)
    board.classList.toggle('compact', this.dock.compact)
    this.html('.map-key b', this.dock.compact ? '第' + (ranks.indexOf(player) + 1) + '名' : '↑ N')
    if (!points.length) return
    if (placement && !this.dock.compact) occupied.push(placement.bounds)
    if (short) {
      const slot = rangeHint(innerWidth, innerHeight, this.hintSize, occupied.concat(bodies), this.lastHint)
      if (slot) {
        occupied.push(slot)
        this.lastHint = slot.index
        const transform = `translate(calc(-50% + ${slot.x}px),calc(-50% + ${slot.y}px))`
        if (warning.style.transform !== transform) warning.style.transform = transform
      }
    }
    this.through = crossingTarget(this.game, points, aim, project, arm, innerHeight, this.through)
    let sight: SightLabel | undefined
    if (this.through !== undefined) {
      this.sightWidth ||= this.node('.crosshair svg').getBoundingClientRect().width
      const classes = this.node('.crosshair').classList
      sight = {
        id: this.through,
        svgWidth: this.sightWidth,
        flashing: classes.contains('confirmed') || classes.contains('kill'),
      }
    }
    const positions = layoutPlates(points, innerWidth, innerHeight, occupied, sight)
    for (const a of ranks) {
      if (!a.id) continue
      const tag = this.tags[a.id],
        pos = positions.get(a.id)
      if (tag.hidden === !!pos) tag.hidden = !pos
      if (!pos) continue
      tag.classList.toggle('through', !!pos.through)
      tag.classList.toggle('in-reach', this.withinReach.includes(a))
      const transform = `translate3d(${pos.left}px, ${pos.top}px, 0px)`
      if (tag.style.transform !== transform) tag.style.transform = transform
      if (tag.style.fontSize !== pos.font + 'px') tag.style.fontSize = pos.font + 'px'
      if (tag.style.getPropertyValue('--pin') !== pos.pin + 'px')
        tag.style.setProperty('--pin', pos.pin + 'px')
      if (tag.style.getPropertyValue('--stem') !== pos.stem + 'px')
        tag.style.setProperty('--stem', pos.stem + 'px')
      if (tag.style.getPropertyValue('--tilt') !== pos.tilt + 'deg')
        tag.style.setProperty('--tilt', pos.tilt + 'deg')
      const status = [a.hp, a.maxHp, a.armor, a.level, a === ranks[0], !!a.invulnerable].join()
      if (tag.dataset.status === status) continue
      tag.dataset.status = status
      tag.querySelector('b')!.textContent = a.name
      tag.querySelector('small')!.textContent = 'Lv.' + a.level
      tag.style.setProperty('--hp', String(a.hp / a.maxHp))
      tag.style.setProperty('--segment', 100 / a.maxHp + '%')
      // The smallest nameplate is 69 px wide. Avoid sub-pixel health divisions.
      tag.classList.toggle('continuous', a.maxHp > 12)
      tag.style.setProperty('--armor', String(a.armor / ARMOR))
      tag.classList.toggle('leader', a === ranks[0])
      tag.classList.toggle('armored', !!a.armor)
      tag.classList.toggle('protected', !!a.invulnerable)
    }
  }

  private updateStep(p: Actor) {
    const meter = this.node('.step-meter')
    const remaining = p.stepCooldown ?? 0
    const ready = stepReady(p)
    if (remaining === this.lastStepCooldown && ready === meter.classList.contains('ready')) return
    this.lastStepCooldown = remaining
    // Round up to the next tenth without adding time for floating-point residue.
    const { fill, seconds, label } = stepReadout(remaining, ready)
    meter.classList.toggle('ready', ready)
    meter.classList.toggle('cooling', remaining > 0)
    meter.style.setProperty('--step', String(fill))
    this.html('.step-meter em', seconds)
    if (meter.ariaLabel !== label) meter.ariaLabel = label
  }

  private vitals(p: Actor) {
    this.updateStep(p)
    const key = [
      innerWidth,
      p.hp,
      p.maxHp,
      p.claw,
      p.growth,
      p.armor,
      Math.ceil(p.armorTime),
      Math.ceil(p.speedTime),
    ].join()
    if (key !== this.hpKey) {
      this.hpKey = key
      this.html('.hearts', healthMarkup(p.hp, p.maxHp, innerWidth))
      this.node('.hearts').ariaLabel = `生命 ${p.hp} / ${p.maxHp}`
      this.nodes.delete('.armor-time')
      this.nodes.delete('.speed-time')
      this.html('.buffs', buffMarkup(p))
    }
    if (p.armorTime) this.node('.armor-time').style.transform = `scaleX(${p.armorTime / BUFF_TIME})`
    if (p.speedTime) this.node('.speed-time').style.transform = `scaleX(${p.speedTime / BUFF_TIME})`
  }

  private score(p: Actor, ranks: Actor[]) {
    const time = MATCH_TIME - this.game.time
    this.html('.clock b', formatTime(time))
    this.node('.clock').classList.toggle('urgent', time <= 30)
    this.html('.level em', time <= 30 ? finishGap(p, ranks) : '')
    if (this.scoreXP === p.xp) return
    this.scoreXP = p.xp
    this.html('.level strong', 'Lv.' + p.level)
    this.html('.level span', p.xp + ' XP')
    const base = LEVELS[p.level - 1],
      next = LEVELS[p.level]
    this.node('.xp-track i').style.transform = `scaleX(${next ? (p.xp - base) / (next - base) : 1})`
  }

  private reticle(p: Actor, aim: Aim) {
    const { time } = this.game
    const isAssassin = p.role === 'assassin'
    this.withinReach = meleeHighlights(this.game, p)
    const charge = isAssassin ? 0 : Math.min(1, p.charge / MAX_CHARGE)
    const sight = this.node('.crosshair')
    if (sight.hidden === !!p.hp) sight.hidden = !p.hp
    if (sight.style.getPropertyValue('--charge') !== String(charge))
      sight.style.setProperty('--charge', String(charge))
    sight.classList.toggle('assassin', isAssassin)
    sight.classList.toggle('target', this.withinReach.length > 0)
    if (isAssassin) {
      const recovery = String(clamp(p.cooldown / ASSASSIN_COOLDOWN, 0, 1))
      if (sight.style.getPropertyValue('--recovery') !== recovery)
        sight.style.setProperty('--recovery', recovery)
    }
    sight.classList.toggle('full', !isAssassin && charge >= 1 - 1e-8)
    sight.classList.toggle('blocked', !isAssassin && aim.blocked)
    sight.classList.toggle('recall', !isAssassin && !!aim.shard && !aim.blocked && !aim.outOfRange)
    const warning = rangeWarning(p, aim, this.drill)
    sight.classList.toggle('short', !!warning)
    if (this.drill === 'lantern') this.html('.crosshair span', warning || '射程不足')
    sight.classList.toggle('confirmed', time - this.lastShot < 0.2)
    sight.classList.toggle('kill', time - this.lastKill < 0.42)
    while (this.hits.length && time - this.hits[this.hits.length - 1].at >= impactLifetime) this.hits.pop()
    const strength = this.hits.length ? 1 - (time - this.hits[0].at) / impactLifetime : 0
    const edge = this.node('.damage-edge')
    if (edge.style.opacity !== String(strength)) {
      edge.style.opacity = String(strength)
      this.node('.hearts').classList.toggle('flinch', strength > 0.68)
    }
    for (let i = 0; i < this.arcs.length; i++) {
      const arc = this.arcs[i], hit = this.hits[i]
      if (arc.hidden === !!hit) arc.hidden = !hit
      if (!hit) continue
      arc.style.opacity = String((1 - (time - hit.at) / impactLifetime) * (i ? .78 : 1))
      arc.style.transform = `translate(-50%,-50%) rotate(${hit.angle - p.yaw}rad)`
    }
  }

  private messages(p: Actor) {
    const { time } = this.game
    while (this.feed.length && this.feed[0].until <= time) this.feed.shift()
    // Bell, power and level notices have different lifetimes. A newer
    // contact can expire before the older item at the head of the queue.
    for (let i = this.notices.length - 1; i >= 0; i--) {
      if (this.notices[i].until <= time) this.notices.splice(i, 1)
    }
    this.html('.feed', this.feed.map((f) => `<div>${f.message}</div>`).join(''))
    // Separate channels let a cluster of XP pickups animate once per update
    // without replaying the kill or power banners. Never show more than three.
    const verdict = p.hp && time < this.verdictUntil ? this.verdict : ''
    const xp = !this.drill && p.hp && time < this.xpUntil ? `<div>+${this.xp} XP</div>` : ''
    const items = this.notices.slice(verdict && xp ? -1 : -2)
    this.html('.verdict', verdict)
    this.html('.pickups', items.map((n) => `<div style="color:${n.color}">${n.text}</div>`).join(''))
    this.html('.gains', xp)
    const status =
      p.hp <= 0
        ? `<strong>被 ${this.defeatedBy} 击败</strong>${p.respawn.toFixed(1)} 秒后重生`
        : p.invulnerable
          ? icon('armor') + '重生保护 ' + p.invulnerable.toFixed(1) + 's'
          : ''
    this.html('.life-status', status)
  }

  dispose() {
    this.root.hidden = true
    this.root.replaceChildren()
  }
}

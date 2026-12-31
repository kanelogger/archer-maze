import { CELL, POWER_KINDS, POWERS, SIZE, VISION } from '../config/balance'
import { FogOfWar } from '../core/fogOfWar'
import { STEP } from '../config/balance'
import { bellCooldown } from '../core/Courtyard'
import { pulseRadius, waveDelay } from '../core/BellWave'
import type { GameSimulation } from '../core/GameSimulation'
import type { Actor, Orb, Power, Vec2 } from '../core/types'
import { center } from '../core/maze'
import { paths } from './icons'

const WORLD = CELL * SIZE
const BUFFER_SIZE = 32 * SIZE
const TURN = Math.PI * 2
const ON_TARGET = { x: 0, z: 0 }
// Local metres, positive Y points north on this canvas. These match the
// standards and silhouettes above each plaza, in maze.plazas order.
const plazas = [
  {
    color: '#ff8870',
    // Connected rays keep the sun distinct from the red enemy dots even
    // when the whole badge fits in about twelve CSS pixels.
    compact: `M0 3.27 L.76 1.85 2.34 2.34 1.85 .76 3.27 0 1.85 -.76 2.34 -2.34 .76 -1.85
              0 -3.27 -.76 -1.85 -2.34 -2.34 -1.85 -.76 -3.27 0 -1.85 .76 -2.34 2.34 -.76 1.85Z
              M.89 0 A.89 .89 0 1 0 -.89 0 A.89 .89 0 1 0 .89 0Z`,
    lines:
      'M.97 0a.97 .97 0 1 1-1.94 0a.97 .97 0 1 1 1.94 0M0 1.56V2.24M0-1.56V-2.24M1.56 0H2.24M-1.56 0H-2.24M1.13 1.13l.42 .42M-1.13 1.13l-.42 .42M1.13-1.13l.42-.42M-1.13-1.13l-.42-.42',
  },
  {
    color: '#58e4ab',
    compact: 'M0 -2.61V-.93L2.25 .68V2.02 M.91 -.28V2.31 M0 -.93L-2.25 .68V2.02 M-.91 -.28V2.31',
    compactStroke: 0.94,
    lines:
      'M0-1.96V-1L1.6 .4 1.79 1.57M1.6 .4 .86 1.16V1.96M.8-.3 .75 .18M0-1-1.6 .4-1.79 1.57M-1.6 .4-.86 1.16V1.96M-.8-.3-.75 .18',
  },
  {
    color: '#c4a5ff',
    compact: `M-1.32 2.89 C3.91 2.89 3.91 -2.89 -1.32 -2.89 C1.02 -1.75 1.02 1.75 -1.32 2.89Z
              M-1.67 1.4 L-1.22 .43 .01 0 -1.22 -.43 -1.67 -1.4 -2.12 -.43 -3.09 0 -2.12 .43Z`,
    solid:
      'M-.52 2.15C2.83 2.05 2.83-2.05-.52-2.15C1.04-1.06 1.04 1.06-.52 2.15ZM-1.1 1.12-.83 .33 .01 .06-.83-.2-1.1-1-1.35-.2-2.14 .06-1.35 .33Z',
  },
]
// Solid silhouettes remain legible on a 5–9 px badge. The large
// map uses the detailed line work from the guide.
const smallIcons: Record<Power, string> = {
  claw: 'M6 1H12L6 22H0ZM16 1H23L16 22H10Z',
  armor: 'M2 2H22V12L19 18L12 23L5 18L2 12Z',
  growth: 'M9 23V15Q1 15 1 4Q10 4 12 10Q12 1 23 1Q23 14 15 15V23Z',
  speed: 'M11 1H22L15 9H23L6 24L10 15H1Z',
  heal: 'M8 1H16V8H23V16H16V23H8V16H1V8H8Z',
  leopard: 'M1 1L9 5H15L23 1V15L17 22H7L1 15ZM6 10H10V14H6ZM14 10H18V14H14Z',
}

const supplySlots = [4.6, 5.9].flatMap(radius =>
  Array.from({ length: 8 }, (_, i) => ({
    x: radius * Math.sin((i + 1) * TURN / 8),
    z: radius * Math.cos((i + 1) * TURN / 8),
  })),
)

const SLOTS = [10, 14, 18].flatMap((radius) =>
  Array.from({ length: 16 }, (_, i) => ({
    x: radius * Math.sin((i * TURN) / 16),
    z: radius * Math.cos((i * TURN) / 16),
  })),
)

/** Offsets use icon-space units, so the same bearing survives a change of
 * map zoom. The caller supplies only enemies already visible to the player. */
export function crownOffset(
  leader: Vec2,
  player: Vec2,
  visible: Vec2[],
  scale: number,
  previous = ON_TARGET,
  hold = false,
) {
  const rim = 4.55 * scale
  function clearance(slot: Vec2, buffer = 0) {
    const x = leader.x + slot.x * scale,
      z = leader.z + slot.z * scale
    const edge = Math.min(x, WORLD - x, z, WORLD - z) - rim
    if (edge < 0) return -Infinity
    // Retain the original 7 m threshold in open lanes. An offset badge
    // needs room for the whole arrow, including the outer stroke.
    const playerGap = slot === ON_TARGET ? 7 * scale : rim + 4.9 * scale
    let gap = Math.min(edge, Math.hypot(player.x - x, player.z - z) - playerGap - buffer)
    for (const other of visible) {
      gap = Math.min(gap, Math.hypot(other.x - x, other.z - z) - rim - 2.1 - buffer)
    }
    return gap
  }
  // Keep the current bearing until obstructed. Require extra breathing
  // room before centring again, to prevent flapping at the threshold.
  const displaced = previous.x !== 0 || previous.z !== 0
  const centreClear = clearance(ON_TARGET, displaced ? 1.1 * scale : 0) >= 0
  if (centreClear && !hold) return ON_TARGET
  if (displaced && clearance(previous) >= 0) return previous
  if (centreClear) return ON_TARGET

  let best = ON_TARGET,
    bestScore = -Infinity
  for (const slot of SLOTS) {
    const gap = clearance(slot)
    if (gap === -Infinity) continue
    const travel = Math.hypot(slot.x - previous.x, slot.z - previous.z)
    const x = leader.x + slot.x * scale,
      z = leader.z + slot.z * scale
    const edgePenalty = Math.max(0, rim + 3 - Math.min(x, WORLD - x, z, WORLD - z))
    const score =
      gap < 0
        ? gap - 20
        : Math.min(gap / scale, 2) - travel * 0.14 - Math.hypot(slot.x, slot.z) * 0.24 - edgePenalty
    if (score > bestScore) {
      bestScore = score
      best = slot
    }
  }
  // A moving contact can squeeze the current slot. Slide just enough to
  // clear it instead of stepping an entire sector on successive ticks.
  if (displaced && best !== ON_TARGET) {
    const dx = best.x - previous.x,
      dz = best.z - previous.z
    const length = Math.hypot(dx, dz)
    for (const step of [0.6, 1.2, 2.4]) {
      if (step >= length) break
      const slide = { x: previous.x + (dx * step) / length, z: previous.z + (dz * step) / length }
      if (Math.hypot(slide.x, slide.z) >= 9 && clearance(slide) >= 0) return slide
    }
  }
  return best
}

export class MinimapRenderer {
  private readonly fog: FogOfWar
  private readonly ctx: CanvasRenderingContext2D
  private lastTick = -1
  private markerScale = 1
  private lastLeader = -1
  private offset = ON_TARGET
  private lastCrowded = -Infinity
  private readonly landmarks
  private readonly floor = new Path2D()
  private readonly supplyPins = new WeakMap<Orb, Vec2>()
  private readonly miniIcons = new Map(POWER_KINDS.map(kind => [kind, new Path2D(smallIcons[kind])]))
  private readonly powers = new Map(POWER_KINDS.map((kind) => [kind, new Path2D(paths[kind])]))

  constructor(
    canvas: HTMLCanvasElement,
    private readonly game: GameSimulation,
  ) {
    this.fog = new FogOfWar(game.maze)
    this.landmarks = game.maze.plazas.map((index, i) => ({
      plaza:i,
      point: center(index),
      color: plazas[i].color,
      glyph: new Path2D(plazas[i].lines ?? plazas[i].solid),
      compact: new Path2D(plazas[i].compact),
      compactStroke: plazas[i].compactStroke,
      solid: !!plazas[i].solid,
    }))
    // The maze never changes during a round. Cache the entire walkable
    // footprint, independently of which parts have been visited.
    for (const i of game.maze.open) {
      this.floor.rect((i % SIZE) * CELL, Math.floor(i / SIZE) * CELL, CELL, CELL)
    }
    canvas.width = canvas.height = BUFFER_SIZE
    this.ctx = canvas.getContext('2d', { alpha: false })!
    // Draw in world coordinates. +Z points north and +X points east.
    const scale = BUFFER_SIZE / WORLD
    this.ctx.setTransform(scale, 0, 0, -scale, 0, BUFFER_SIZE)
    this.ctx.lineJoin = 'round'
  }

  render(leader: Actor, expanded = false, paint = true) {
    const player = this.game.actors[0]
    if (!paint) {
      // The quiet HUD retains explored ground. Don't submit a hidden
      // canvas or draw its markers until M or H makes it visible again.
      this.fog.update(player)
      this.lastTick = -1
      return
    }
    const scale = expanded ? 0.63 : 1
    if (this.lastTick === this.game.tick && scale === this.markerScale) return
    this.lastTick = this.game.tick
    this.markerScale = scale
    this.fog.update(player)
    this.terrain(player)
    this.markers(player, leader)
  }

  private terrain(player: Actor) {
    const ctx = this.ctx
    ctx.fillStyle = '#0a1423'
    ctx.fillRect(0, 0, WORLD, WORLD)
    // Ink the common outer edge first. The open cells then cover all
    // internal boundaries and retain one continuous walkable shape.
    ctx.lineWidth = .38
    ctx.strokeStyle = '#827969'
    ctx.stroke(this.floor)
    ctx.fillStyle = '#495a6b'
    ctx.fill(this.floor)
    ctx.fillStyle = '#8194a0'
    for (const i of this.game.maze.open) {
      if (this.fog.explored[i]) ctx.fillRect((i % SIZE) * CELL, Math.floor(i / SIZE) * CELL, CELL, CELL)
    }

    const { x, z } = player
    const light = ctx.createRadialGradient(x, z, 0, x, z, VISION)
    light.addColorStop(0, '#27877f')
    light.addColorStop(1, '#275c68')
    ctx.beginPath()
    for (const p of this.fog.polygon) ctx.lineTo(p.x, p.z)
    ctx.closePath()
    ctx.fillStyle = light
    ctx.fill()
    ctx.strokeStyle = '#63cabe'
    ctx.lineWidth = 0.35
    ctx.stroke()

    // Only the heading fan is clipped. Crystals still need line of sight.
    ctx.save()
    ctx.clip()
    const facing = Math.PI / 2 - player.yaw
    ctx.beginPath()
    ctx.moveTo(x, z)
    ctx.arc(x, z, 9, facing - 0.55, facing + 0.55)
    ctx.fillStyle = '#acfaff75'
    ctx.fill()
    ctx.restore()
  }

  private markers(player: Actor, leader: Actor) {
    const ctx = this.ctx
    const expanded = this.markerScale < 1
    for (const { point, color, glyph, compact, compactStroke, solid, plaza } of this.landmarks) {
      // Public symbols never react to nearby actors or collectibles. Paint
      // them under all other markers, including the crown and heading.
      ctx.beginPath()
      ctx.arc(point.x, point.z, expanded ? 3.05 : 3.28, 0, TURN)
      ctx.strokeStyle = '#112033'
      ctx.lineWidth = 1.14
      ctx.stroke()
      ctx.fillStyle = '#182942'
      ctx.fill()
      ctx.strokeStyle = color
      const elapsed = (this.game.tick - this.game.chimes.last[plaza]) * STEP
      if (expanded) {
        ctx.lineWidth = 0.39
        ctx.stroke()
      }
      const pulse = pulseRadius(elapsed)
      if (elapsed >= 0 && elapsed < bellCooldown && (expanded || pulse || elapsed < waveDelay)) {
        ctx.save()
        ctx.beginPath()
        if (pulse || elapsed < waveDelay) {
          // The pre-strike rim is stationary. Only the live wave advances,
          // at its actual world radius, beneath all arrows and contacts.
          ctx.globalAlpha = pulse ? .85 : .35 + .55 * elapsed / waveDelay
          ctx.arc(point.x, point.z, pulse || 3.89, 0, TURN)
          ctx.lineWidth = expanded ? .34 : .73
        } else {
          ctx.arc(point.x, point.z, 3.89, Math.PI / 2, Math.PI / 2 - TURN * (elapsed / bellCooldown), true)
          ctx.lineWidth = .38
        }
        ctx.stroke()
        ctx.restore()
      }
      ctx.save()
      ctx.transform(1, 0, 0, 1, point.x, point.z)
      ctx.fillStyle = color
      ctx.lineCap = 'round'
      if (expanded) {
        ctx.lineWidth = 0.44
        if (solid) ctx.fill(glyph)
        else ctx.stroke(glyph)
      } else if (compactStroke) {
        ctx.lineWidth = compactStroke
        ctx.stroke(compact)
      } else ctx.fill(compact, 'evenodd')
      ctx.restore()
    }
    ctx.strokeStyle = '#041422'
    for (const c of this.game.crystals) {
      if (!this.fog.visible(c)) continue
      const r = c.value > 1 ? 1.35 : 0.95
      ctx.beginPath()
      ctx.moveTo(c.x, c.z + r * 1.25)
      ctx.lineTo(c.x + r, c.z)
      ctx.lineTo(c.x, c.z - r * 1.25)
      ctx.lineTo(c.x - r, c.z)
      ctx.closePath()
      ctx.fillStyle = c.value > 1 ? '#ffdf67' : '#71faff'
      ctx.fill()
      ctx.lineWidth = 0.34
      ctx.stroke()
    }
    const enemies = this.game.actors.filter(
      (actor) => actor !== player && actor !== leader && actor.hp > 0,
    )
    const scale = this.markerScale
    if (leader.id !== this.lastLeader || !leader.hp) {
      this.offset = ON_TARGET
      this.lastCrowded = -Infinity
    }
    this.lastLeader = leader.id
    if (leader.hp > 0) {
      let next = crownOffset(leader, player, enemies, scale, this.offset)
      if (next !== ON_TARGET) this.lastCrowded = this.game.time
      else if (this.offset !== ON_TARGET && this.game.time - this.lastCrowded < 0.28) {
        // A one-frame LOS change at a corner should not recenter the badge.
        // Recheck the old slot because the leader may have reached an edge.
        next = crownOffset(leader, player, enemies, scale, this.offset, true)
      }
      this.offset = next
    }
    this.supplies(expanded, leader)
    if (leader.hp > 0) this.crown(leader)
    // The leader line runs beneath the local contacts, never across them.
    // Draw dimmed unseen dots first so bright in-sight dots always sit on top.
    ctx.strokeStyle = '#041422'
    const drawEnemy = (actor: Actor, seen: boolean) => {
      // Don't let a plaza star or a bright supply glyph shine through a
      // dim contact. Composite against the same slate as a fogged lane.
      if (!seen) {
        ctx.beginPath()
        ctx.arc(actor.x, actor.z, 1.43, 0, TURN)
        ctx.fillStyle = '#43516a'
        ctx.fill()
      }
      ctx.beginPath()
      ctx.arc(actor.x, actor.z, seen ? 1.7 : 1.3, 0, TURN)
      ctx.fillStyle = seen ? '#ff435a' : '#ff435a7a'
      ctx.fill()
      ctx.lineWidth = seen ? 0.55 : 0.4
      ctx.stroke()
    }
    const seenEnemies: Actor[] = []
    for (const actor of enemies) {
      if (this.fog.visible(actor)) seenEnemies.push(actor)
      else drawEnemy(actor, false)
    }
    for (const actor of seenEnemies) drawEnemy(actor, true)
    if (this.offset !== ON_TARGET && leader !== player) {
      let radius = 1.22 * scale
      for (const other of enemies) {
        radius = Math.min(radius, 0.45 * Math.hypot(other.x - leader.x, other.z - leader.z))
      }
      ctx.beginPath()
      ctx.arc(leader.x, leader.z, radius, 0, TURN)
      ctx.fillStyle = '#ffe267'
      ctx.fill()
      ctx.lineWidth = 0.38 * scale
      ctx.stroke()
    }
    ctx.save()
    ctx.translate(player.x, player.z)
    ctx.rotate(-player.yaw)
    ctx.scale(this.markerScale, this.markerScale)
    ctx.beginPath()
    ctx.moveTo(0, 3.95)
    ctx.lineTo(2.93, -2.85)
    ctx.lineTo(0, -1.63)
    ctx.lineTo(-2.93, -2.85)
    ctx.closePath()
    ctx.strokeStyle = '#001529'
    ctx.lineWidth = 1.82
    ctx.stroke()
    ctx.fillStyle = '#30f6ff'
    ctx.fill()
    ctx.strokeStyle = '#f3ffff'
    ctx.lineWidth = 0.55
    ctx.stroke()
    ctx.restore()
  }

  // All supplies are public, even beyond the current sight polygon.
  // Paint beneath every combat marker, including dimmed enemy dots.
  // In the large map keep an obscured glyph just outside the combat
  // marker. A fine tether still points to the exact pickup position.
  private supplyPin(orb: Orb, pins: Vec2[], crown?: Vec2): Vec2 {
    const clear = ({ x, z }: Vec2, pad = 0) => {
      if (x < 2.3 || z < 2.3 || x > WORLD - 2.3 || z > WORLD - 2.3) return false
      const overlaps = (p: Vec2, r: number) => (p.x - x) ** 2 + (p.z - z) ** 2 < (r + pad) ** 2
      if (crown && overlaps(crown, 5.05)) return false
      for (const a of this.game.actors) {
        if ((a.hp || !a.id) && overlaps(a, a.id ? 4.12 : 5.14)) return false
      }
      for (const { point } of this.landmarks) if (overlaps(point, 5.35)) return false
      for (const pin of pins) if (overlaps(pin, 4.36)) return false
      return true
    }
    const previous = this.supplyPins.get(orb)
    if (clear(orb, previous ? .55 : 0)) {
      if (previous) this.supplyPins.delete(orb)
      return orb
    }
    if (previous && clear(previous)) return previous
    for (const delta of supplySlots) {
      const pin = { x: orb.x + delta.x, z: orb.z + delta.z }
      if (!clear(pin, .12)) continue
      // Don't take the location of a supply yet to be drawn.
      if (this.game.orbs.some(other => other !== orb &&
        (other.x - pin.x) ** 2 + (other.z - pin.z) ** 2 < 4.36 ** 2)) continue
      this.supplyPins.set(orb, pin)
      return pin
    }
    return orb
  }

  private supplies(expanded: boolean, leader: Actor) {
    const ctx = this.ctx
    const pins: Vec2[] = []
    const crown = expanded && leader.hp ? {
      x: leader.x + this.offset.x * this.markerScale,
      z: leader.z + this.offset.z * this.markerScale,
    } : undefined
    for (const orb of this.game.orbs) {
      const color = POWERS[orb.kind].color
      // A round opens with a pickup at each plaza centre. Attach it to
      // the badge's upper right edge so the landmark remains identifiable.
      if (!expanded) {
        let { x, z } = orb
        if (this.landmarks.some(({ point }) => point.x === x && point.z === z)) {
          x += 3.6
          z += 3.6
        }
        ctx.fillStyle = '#091527'
        ctx.fillRect(x - 1.83, z - 1.83, 3.66, 3.66)
        ctx.save()
        ctx.transform(.125, 0, 0, -.125, x - 1.5, z + 1.5)
        ctx.fillStyle = color
        ctx.fill(this.miniIcons.get(orb.kind)!, 'evenodd')
        ctx.restore()
        continue
      }
      const pin = this.supplyPin(orb, pins, crown)
      pins.push(pin)
      const { x, z } = pin
      ctx.save()
      if (pin !== orb) {
        const inset = this.landmarks.some(({ point }) => point.x === orb.x && point.z === orb.z)
          ? 3.14 / Math.hypot(x - orb.x, z - orb.z) : 0
        ctx.beginPath()
        ctx.moveTo(orb.x + (x - orb.x) * inset, orb.z + (z - orb.z) * inset)
        ctx.lineTo(x, z)
        ctx.strokeStyle = color
        ctx.lineWidth = .32
        ctx.stroke()
      }
      ctx.beginPath()
      ctx.arc(x, z, 2.06, 0, TURN)
      ctx.fillStyle = '#071424'
      ctx.fill()
      ctx.strokeStyle = color
      ctx.lineWidth = 0.2
      ctx.stroke()
      // The 24-unit guide glyphs use screen-down Y; the map is north-up.
      const s = 0.137
      ctx.transform(s, 0, 0, -s, x - 12 * s, z + 12 * s)
      ctx.lineWidth = 2.15
      ctx.lineCap = 'round'
      ctx.stroke(this.powers.get(orb.kind)!)
      ctx.restore()
    }
  }

  private crown(leader: Actor) {
    const ctx = this.ctx
    const { x, z } = leader
    ctx.save()
    ctx.translate(x, z)
    ctx.scale(this.markerScale, this.markerScale)
    if (this.offset !== ON_TARGET) {
      ctx.beginPath()
      ctx.moveTo(0, 0)
      ctx.lineTo(this.offset.x, this.offset.z)
      ctx.strokeStyle = '#15101c'
      ctx.lineWidth = 1.08
      ctx.stroke()
      ctx.strokeStyle = '#ffdc72'
      ctx.lineWidth = 0.43
      ctx.stroke()
    }
    ctx.translate(this.offset.x, this.offset.z)
    ctx.beginPath()
    ctx.arc(0, 0, 3.89, 0, TURN)
    ctx.strokeStyle = '#15101c'
    ctx.lineWidth = 1.18
    ctx.stroke()
    ctx.lineWidth = 0.51
    ctx.strokeStyle = '#ffe77f'
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(0, 0, 3.63, 0, TURN)
    ctx.fillStyle = '#311b0d'
    ctx.fill()
    ctx.beginPath()
    ctx.moveTo(-2.78, 1.67)
    ctx.lineTo(-1.18, 0.33)
    ctx.lineTo(0, 2.56)
    ctx.lineTo(1.18, 0.33)
    ctx.lineTo(2.78, 1.67)
    ctx.lineTo(2.18, -1.92)
    ctx.lineTo(-2.18, -1.92)
    ctx.closePath()
    ctx.fillStyle = '#ffce38'
    ctx.fill()
    ctx.lineWidth = 0.28
    ctx.strokeStyle = '#fff5b9'
    ctx.stroke()
    ctx.restore()
  }
}

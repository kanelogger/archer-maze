import type { Scene } from '@babylonjs/core/scene'
import type { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import { Quaternion } from '@babylonjs/core/Maths/math.vector'
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder'
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder'
import {
  ARROW_RADIUS,
  ASSASSIN_ARC,
  ASSASSIN_RANGE,
  CELL,
  GRAVITY,
  MAX_CHARGE,
  POWERS,
  RESPAWN,
  SIZE,
  STEP,
} from '../config/balance'
import { sweep } from '../core/collision'
import type { GameSimulation } from '../core/GameSimulation'
import { clamp, distanceSq, rng } from '../core/math'
import type { Actor, Arrow, GameEvent, Maze, Vec3 } from '../core/types'
import { Batch, material } from './Batch'

const TAU = 2 * Math.PI
const UP = { x: 0, y: 1, z: 0 }
const GOLD = 0xffcc68,
  ICE = 0x83edff,
  FIRE = 0xff5336,
  JADE = 0x62ffc9

interface Fragment {
  p: Vec3
  v: Vec3
  batch: Batch
  color: number
  size: number
  spin: number
  born: number
  life: number
  bounces: number
}

interface Pulse {
  center: Vec3
  batch: Batch
  color: number
  radius: number
  born: number
  life: number
  rise: number
  actor?: number
}

interface Flash {
  origin: Vec3
  side: Vec3
  born: number
  lethal: boolean
}

interface SlashArc {
  actor: number
  origin: Vec3
  yaw: number
  pitch: number
  side: -1 | 1
  claw: boolean
  born: number
  life: number
  radius: number
}

function offset(p: Vec3, v: Vec3, d: number) {
  return { x: p.x + v.x * d, y: p.y + v.y * d, z: p.z + v.z * d }
}

// Collision reports the centre of the arrow at contact, just outside the actual wall.
export function contactNormal(maze: Maze, p: Vec3) {
  if (p.y < 1e-5) return UP
  const col = Math.floor(p.x / CELL),
    row = Math.floor(p.z / CELL)
  let nearest = Infinity,
    normal = UP
  for (let j = row - 1; j <= row + 1; j++) {
    for (let i = col - 1; i <= col + 1; i++) {
      if (!maze.walls[j * SIZE + i]) continue
      const x = p.x - clamp(p.x, i * CELL, (i + 1) * CELL)
      const z = p.z - clamp(p.z, j * CELL, (j + 1) * CELL)
      const d = Math.hypot(x, z)
      if (d > 0 && d < nearest) {
        normal = { x: x / d, y: 0, z: z / d }
        nearest = d
      }
    }
  }
  return normal
}

// Rewind the exact ballistic curve. No screen-space streaks or render-frame history.
export function trailPoint(arrow: Arrow, seconds: number) {
  const t = Math.min(arrow.age, seconds)
  const p = offset(arrow, arrow.velocity, -t)
  p.y -= 0.5 * GRAVITY * t * t
  return p
}

/** Reconstruct the fractional frame between the previous physics tick and
 * this one. Blend out the visible offset of the hand over the first 1.5 m,
 * never modifying the continuous hit test or taking a shortcut through stone. */
export function displayArrow(a: Arrow, alpha: number, maze: Maze, hand?: Vec3): Arrow {
  const lag = Math.min((1 - alpha) * STEP, a.age)
  const age = a.age - lag
  const p = trailPoint(a, lag)
  const velocity = { ...a.velocity, y: a.velocity.y + GRAVITY * lag }
  if (hand && age < 0.12) {
    const origin = trailPoint(a, a.age)
    const progress = Math.max(age / 0.12, Math.sqrt(distanceSq(origin, p)) / 1.5)
    if (progress < 1 && distanceSq(origin, hand) < 2.25) {
      const carry = 1 - progress * progress * (3 - 2 * progress)
      const projected = {
        x: p.x + (hand.x - origin.x) * carry,
        y: p.y + (hand.y - origin.y) * carry,
        z: p.z + (hand.z - origin.z) * carry,
      }
      if (!sweep(maze, p, projected, [], -1, 0.025)) Object.assign(p, projected)
    }
  }
  return { ...a, ...p, age, velocity }
}

// A close pass can straddle the near plane while both endpoints remain
// outside it. Limit apparent thickness using the closest point on each
// rendered segment. This does not touch the simulation or near-miss audio.
export function arrowScale(eye: Vec3 | undefined, a: Vec3, b: Vec3) {
  if (!eye) return 1
  const dx = b.x - a.x,
    dy = b.y - a.y,
    dz = b.z - a.z
  const x = eye.x - a.x,
    y = eye.y - a.y,
    z = eye.z - a.z
  const t = clamp((x * dx + y * dy + z * dz) / Math.max(1e-10, dx * dx + dy * dy + dz * dz), 0, 1)
  const d = Math.hypot(x - t * dx, y - t * dy, z - t * dz)
  const fade = clamp((d - 0.32) / 0.66, 0, 1)
  return fade * fade * (3 - 2 * fade) * Math.min(1, d / 2.8)
}

// Keep the colour of an arrow identifiable without a white-hot flash
// immediately in front of the bow. At normal range use the full palette.
function arrowTint(rgb: number, scale: number) {
  if (scale >= 1) return rgb
  const light = .43 + .57 * scale
  const component = (shift: number) => Math.round(((rgb >> shift) & 255) * light) << shift
  return component(16) | component(8) | component(0)
}

export class Effects {
  private readonly releaseTips = new WeakMap<Arrow, Vec3>()
  private readonly gold: Batch
  private readonly ice: Batch
  private readonly red: Batch
  private readonly shaft: Batch
  private readonly shards: Batch
  private readonly random = rng(0xcaf21)
  private readonly fragments: Fragment[] = []
  private readonly pulses: Pulse[] = []
  private readonly flashes: Flash[] = []
  private readonly slashes: SlashArc[] = []
  private readonly liveScale: number[]
  private lastTime = 0

  constructor(
    private scene: Scene,
    private game: GameSimulation,
    glow: GlowLayer,
  ) {
    this.liveScale = game.actors.map(a => a.scale)
    const bright = material(scene, 'fx-sparks', 0.95)
    bright.disableLighting = true
    const metal = material(scene, 'fx-metal', 0.16)
    metal.specularColor.set(0.32, 0.39, 0.45)
    metal.specularPower = 20
    this.gold = new Batch(CreateBox('fx-gold', {}, scene), bright, 256)
    this.ice = new Batch(CreateBox('fx-ice', {}, scene), bright, 256)
    this.red = new Batch(CreateBox('fx-red', {}, scene), bright, 128)
    this.shaft = new Batch(CreateCylinder('fx-shaft', { height: 1, tessellation: 8 }, scene), metal, 64)
    this.shards = new Batch(
      CreateCylinder(
        'fx-shards',
        {
          height: 1,
          diameterTop: 0,
          diameterBottom: 1,
          tessellation: 4,
        },
        scene,
      ),
      metal,
      128,
    )
    for (const b of [this.ice, this.red, this.gold]) glow.addIncludedOnlyMesh(b.mesh)
  }

  event(e: GameEvent, tip?: Vec3) {
    if (e.type === 'shot' && tip) {
      const a = this.game.arrows.find((a) => a.owner === e.actor && a.age <= STEP)
      if (a) this.releaseTips.set(a, tip)
    }
    if (distanceSq(this.game.actors[0], e) > 36 * 36) return
    const p = e.hit ?? { x: e.x, z: e.z, y: e.y ?? 1 }
    const floor = { x: e.x, z: e.z, y: 0.045 }
    switch (e.type) {
      case 'impact': {
        const n = contactNormal(this.game.maze, p)
        const start = offset(p, n, n.y ? 0.02 : 0.025 - ARROW_RADIUS)
        this.burst(start, n, this.gold, GOLD, 10, 5.6, 0.018)
        this.burst(start, n, this.shards, 0x758496, 6, 3.8, 0.07)
        break
      }
      case 'hurt': {
        const victim = this.game.actors[e.actor]
        const dx = p.x - victim.x,
          dz = p.z - victim.z
        const r = Math.hypot(dx, dz)
        const normal = r > 0.001 ? { x: dx / r, y: 0, z: dz / r } : { x: 0, y: 0, z: -1 }
        const lethal = !victim.hp
        if (lethal || e.armorBroken) {
          if (this.flashes.length === 12) this.flashes.shift()
          this.flashes.push({
            origin: p,
            side: { x: -normal.z, y: 0, z: normal.x },
            born: this.game.time,
            lethal,
          })
        }
        if (e.armorLost) {
          this.burst(p, normal, this.ice, JADE, 6, 3.4, 0.018)
          if (e.armorBroken) {
            this.burst(p, normal, this.shards, 0x4bfbdc, 10, 4.8, 0.083)
          }
        }
        if ((e.armorLost ?? 0) < (e.value ?? 1)) {
          this.burst(p, normal, this.red, FIRE, 6, 3.6, 0.022)
          if (!lethal) this.burst(p, normal, this.gold, 0xffecc6, 4, 4.8, 0.014)
        }
        break
      }
      case 'kill':
        this.burst(p, UP, this.gold, GOLD, 9, 4.6, 0.018)
        this.burst(p, UP, this.shards, 0x1e3045, 5, 3.8, 0.076)
        this.pulse(floor, this.gold, GOLD, 1.35, 0.48)
        break
      case 'level':
        this.pulse(floor, this.gold, GOLD, 1.25, 0.65)
        this.pulse(floor, this.gold, 0xffedb7, 0.84, 0.78, 2.4, e.actor)
        this.burst({ ...p, y: 0.1 }, UP, this.gold, GOLD, 15, 5.8, 0.019)
        break
      case 'xp':
        this.burst(p, UP, this.ice, ICE, 2, 2.3, 0.012)
        break
      case 'power': {
        if (!e.power || e.value) break
        const tint = Number.parseInt(POWERS[e.power].color.slice(1), 16)
        const batch =
          e.power === 'claw' || e.power === 'heal' ? this.red : e.power === 'leopard' ? this.gold : this.ice
        this.pulse(floor, batch, tint, 0.8, 0.56, 1.86, e.actor)
        this.burst(p, UP, batch, tint, 12, 3.6, 0.02)
        break
      }
      case 'respawn':
        this.pulse(floor, this.ice, ICE, 1.35, 0.6)
        break
      case 'slash': {
        const attacker = this.game.actors[e.actor]
        const yaw = e.yaw ?? attacker.yaw
        const side = e.side ?? 1
        if (this.slashes.length >= 16) this.slashes.shift()
        this.slashes.push({
          actor: e.actor,
          origin: { x: e.x, y: e.y ?? 1.24, z: e.z },
          yaw,
          pitch: attacker.pitch,
          side,
          claw: attacker.claw,
          born: this.game.time,
          life: 0.18,
          radius: ASSASSIN_RANGE * 0.72,
        })
        break
      }
    }
  }

  private pulse(
    center: Vec3,
    batch: Batch,
    color: number,
    radius: number,
    life: number,
    rise = 0,
    actor?: number,
  ) {
    if (this.pulses.length >= 24) this.pulses.shift()
    this.pulses.push({ center, batch, color, radius, life, rise, actor, born: this.game.time })
  }

  private burst(p: Vec3, n: Vec3, batch: Batch, color: number, count: number, speed: number, size: number) {
    const random = this.random
    for (let i = 0; i < count && this.fragments.length < 384; i++) {
      const angle = random() * TAU,
        side = Math.cos(angle) * random()
      const strength = speed * (0.45 + random() * 0.55)
      const outward = strength * (0.25 + random() * 0.6)
      const v = n.y
        ? {
            x: side * strength,
            y: outward,
            z: Math.sin(angle) * strength * random(),
          }
        : {
            x: n.x * outward - n.z * side * strength,
            y: (Math.sin(angle) + 0.24) * strength * 0.8,
            z: n.z * outward + n.x * side * strength,
          }
      this.fragments.push({
        p: { ...p },
        v,
        batch,
        color,
        size: size * (0.6 + random() * 0.8),
        spin: random() * TAU,
        born: this.game.time,
        life: (batch === this.shards ? 0.62 : 0.34) * (0.65 + random() * 0.7),
        bounces: 0,
      })
    }
  }

  private fragment(f: Fragment, time: number, dt: number) {
    const age = time - f.born
    if (age >= f.life) return false
    const step = Math.min(dt, age)
    const v = f.v
    if (step > 0) {
      const next = offset(f.p, v, step)
      next.y -= (GRAVITY * step * step) / 2
      v.y -= GRAVITY * step
      const impact = sweep(this.game.maze, f.p, next, [], -1, 0.008)
      if (impact) {
        if (f.bounces++ >= 2) return false
        const normal = contactNormal(this.game.maze, impact.point)
        const normalSpeed = v.x * normal.x + v.y * normal.y + v.z * normal.z
        f.v = offset({ x: v.x * 0.65, y: v.y * 0.65, z: v.z * 0.65 }, normal, -normalSpeed * 1.03)
        f.p = offset(impact.point, normal, 0.013)
      } else f.p = next
    }
    const fade = 1 - age / f.life
    const d = f.size * Math.sqrt(fade)
    if (f.batch === this.shards) {
      const spin = f.spin + age * 12
      this.shards.add(
        f.p,
        d,
        d * 1.72,
        d * 0.62,
        f.color,
        Quaternion.RotationYawPitchRoll(spin, spin * 2, f.spin),
      )
    } else {
      const tail = offset(f.p, f.v, -0.035 * fade)
      f.batch.link(f.p, tail, d, f.color)
    }
    return true
  }

  private wave(wave: Pulse, time: number) {
    const t = (time - wave.born) / wave.life
    if (t >= 1) return false
    const p = wave.actor === undefined ? wave.center : this.game.actors[wave.actor]
    const radius = wave.radius * (wave.rise ? 0.85 + 0.15 * Math.sin(t * Math.PI) : 1 - (1 - t) ** 3)
    const arc = (a: number) => ({
      x: p.x + radius * Math.sin(a),
      y: wave.center.y + t * wave.rise,
      z: p.z + radius * Math.cos(a),
    })
    // Three tapering crescents leave gaps so the ground and feet remain readable.
    for (let j = 0; j < 3; j++) {
      const angle = (j * TAU) / 3 + t * 3
      let prev = arc(angle)
      for (let k = 1; k <= 8; k++) {
        const next = arc(angle + k * 0.19)
        wave.batch.link(prev, next, (0.007 + k * 0.0015) * (1 - t), wave.color)
        prev = next
      }
    }
    return true
  }

  // Draw on the contact tangent, not the screen: a shield cracks into
  // branches while a finishing strike leaves one short, warm glint.
  private flash(f: Flash, time: number) {
    const t = (time - f.born) / (f.lethal ? 0.16 : 0.23)
    if (t >= 1) return false
    const size = 0.12 + 0.31 * (1 - (1 - t) ** 4)
    const width = 0.017 * (1 - t)
    const rays = f.lethal ? 4 : 6
    const radial = (angle: number, length: number) => {
      const point = offset(f.origin, f.side, Math.cos(angle) * length)
      point.y += Math.sin(angle) * length
      return point
    }
    for (let i = 0; i < rays; i++) {
      const angle = (TAU * i) / rays + 0.34
      if (f.lethal) {
        const end = radial(angle, size * (i % 2 ? 0.57 : 1))
        this.gold.link(f.origin, end, width, 0xffdd8a)
      } else {
        const kink = radial(angle + 0.22, size * 0.42)
        const joint = radial(angle, size * 0.68)
        this.ice.link(f.origin, kink, width, 0xd3fff5)
        this.ice.link(kink, joint, width * 0.72, JADE)
        this.ice.link(joint, radial(angle + 0.15, size), width * 0.48, 0x2fd8bd)
        if (i % 2) this.ice.link(kink, radial(angle + 0.52, size * 0.77), width * 0.5, JADE)
      }
    }
    return true
  }

  // Match Lighting's bottom-up dissolve. Stagger the sparks across the
  // kneeling silhouette; use actor time so a pause never spawns extra dust.
  private dissolve(a: Actor) {
    const elapsed = RESPAWN - a.respawn - .43
    if (elapsed <= 0 || elapsed >= .39 || distanceSq(this.game.actors[0], a) > 36 * 36) return
    const scale = this.liveScale[a.id]
    const sn = Math.sin(a.yaw), cs = Math.cos(a.yaw)
    for (let i = 0; i < 25; i++) {
      const birth = .26 * i / 24
      const u = (elapsed - birth) / .13
      if (u <= 0 || u >= 1) continue
      const angle = i * 2.4 + a.id
      const height = Math.max(.14, birth * 3.44 - .11)
      const side = Math.sin(angle) * (.16 + .13 * u)
      const front = .31 * height + .087 * Math.cos(angle)
      const p = {
        x: a.x + scale * (side * cs + front * sn),
        y: scale * (height + .135 * u),
        z: a.z + scale * (front * cs - side * sn),
      }
      const d = scale * (.009 + .003 * Math.sin(angle)) * Math.sin(Math.PI * u)
      this.gold.add(p, d, 1.9 * d, .7 * d, i % 3 ? 0xf3b34e : 0xffda92,
        Quaternion.RotationYawPitchRoll(angle, u * 3, angle + u))
    }
  }

  private arrow(a: Arrow) {
    const eye = this.scene.activeCamera?.position
    const v = a.velocity
    const speed = Math.hypot(v.x, v.y, v.z)
    if (!speed) return
    const behind = (d: number) => offset(a, v, -d / speed)
    const bright = a.damage > 1 ? this.red : this.ice
    const tint = a.damage > 1 ? FIRE : ICE
    const root = behind(0.13),
      nock = behind(0.86)
    if (arrowScale(eye, nock, root) === 1) {
      this.shaft.link(nock, root, 0.028, 0xbc7c3c)
    } else {
      // Leave the distant portion visible as an arrow exits the camera.
      let prev = nock
      for (let i = 1; i <= 4; i++) {
        const next = behind(0.86 - (0.73 * i) / 4)
        const s = arrowScale(eye, prev, next)
        if (s > 0.01) this.shaft.link(prev, next, 0.028 * s, 0xbc7c3c)
        prev = next
      }
    }
    const head = arrowScale(eye, root, a)
    if (head > 0.01) {
      this.shards.link(root, a, 0.104 * head, arrowTint(0xe4f7fe, head), 0.06 * head)
      this.gold.link(behind(0.16), root, 0.04 * head, arrowTint(GOLD, head))
    }
    const horizontal = Math.hypot(v.x, v.z) || 1
    const right = { x: v.z / horizontal, y: 0, z: -v.x / horizontal }
    const feather = behind(0.66)
    const fins = arrowScale(eye, nock, feather)
    if (fins > 0.01) {
      for (const sign of [-1, 1]) {
        this.shards.link(offset(nock, right, 0.039 * sign * fins), feather, 0.058 * fins, arrowTint(tint, fins))
      }
      bright.link(behind(0.83), behind(0.6), 0.032 * fins, arrowTint(tint, fins))
    }

    // The arrow is rigid and tangent to the arc. Its wake follows the previous
    // flight path, with a fine luminous core and a pair of drifting flecks.
    const nockTime = 0.86 / speed
    const clearance = eye ? clamp(Math.sqrt(distanceSq(eye, a)) / 4, 0.24, 1) : 1
    const lag = Math.min(a.age - nockTime, 0.073 * clearance)
    if (lag <= 0) return
    let last = nock
    for (let i = 1; i <= 6; i++) {
      const t = nockTime + (lag * i) / 6
      const p = trailPoint(a, t)
      const tail = arrowScale(eye, last, p)
      if (tail > 0.01) bright.link(last, p, (7 - i) * 0.0034 * tail, arrowTint(tint, tail))
      if (tail > 0.35 && (i === 2 || i === 4)) {
        const phase = a.age * 31 + a.id + i
        const ember = offset(p, right, 0.055 * Math.sin(phase))
        ember.y += 0.074 * Math.cos(phase * 1.3)
        bright.link(ember, offset(ember, v, -0.002), 0.013 * tail, arrowTint(tint, tail))
      }
      last = p
    }
  }

  private charged(tip: Vec3) {
    const a = this.game.actors[0]
    if (a.charge < MAX_CHARGE || !a.hp) return
    const phase = this.game.time * 5.2
    const light = arrowScale(this.scene.activeCamera?.position, tip, tip)
    const color = arrowTint(a.claw ? FIRE : 0xffefae, light)
    const batch = a.claw ? this.red : this.gold
    const side = { x: Math.cos(a.yaw), y: 0, z: -Math.sin(a.yaw) }
    const size = (0.069 + 0.011 * Math.cos(phase)) * light
    // Two crossed glints, tapering from the head to a fine point.
    for (let i = 0; i < 4; i++) {
      const angle = phase * 0.09 + (i * Math.PI) / 2
      const axis = { x: side.x * Math.sin(angle), y: Math.cos(angle), z: side.z * Math.sin(angle) }
      let start = tip
      for (let j = 1; j <= 3; j++) {
        const end = offset(tip, axis, (size * (i % 2 ? 0.7 : 1) * j) / 3)
        batch.link(start, end, 0.0042 * (4 - j) * light, color)
        start = end
      }
    }
    for (let i = 0; i < 4; i++) {
      const u = (phase / 3 + i / 4) % 1
      const angle = i * 2.4 + phase
      const r = 0.14 * (1 - u) * light
      const p = offset(tip, side, r * Math.sin(angle))
      p.y += r * Math.cos(angle)
      batch.link(p, offset(p, UP, 0.014 * light), 0.005 * light, color)
    }
  }

  private slashArc(s: SlashArc, time: number, closeMix = 0) {
    const u = (time - s.born) / s.life
    if (u >= 1) return false
    const fade = 1 - u
    const attacker = this.game.actors[s.actor]
    let ox = s.origin.x
    let oz = s.origin.z
    if (attacker && attacker.hp > 0) {
      // Follow living attacker horizontally so high-speed sprints don't outrun the slash.
      const follow = 0.9
      const dx = attacker.x - ox
      const dz = attacker.z - oz
      const dist = Math.hypot(dx, dz)
      const clampScale = dist > 3.5 ? 3.5 / dist : 1
      ox += dx * clampScale * follow
      oz += dz * clampScale * follow
    }
    const radius = s.radius * (0.86 + 0.18 * u)
    const span = ASSASSIN_ARC * 1.12
    const sweepHead = Math.min(1, u * 3.1)
    const sweepTail = Math.max(0, (u - 0.18) / 0.82) * 0.72
    if (sweepHead <= sweepTail) return true
    const batch = s.claw ? this.red : this.ice
    const outerTint = s.claw ? 0xff4c36 : 0xbcf6ff
    const midTint = s.claw ? 0xd92b21 : 0x62dcff
    const coreTint = s.claw ? 0xffd0a0 : 0xf4ffff
    const cs = Math.cos(s.yaw),
      sn = Math.sin(s.yaw)
    const firstPerson = s.actor === 0 && closeMix > 0.5
    const tilt = firstPerson ? 0.74 : 0.44
    const pointAt = (t: number, rScale: number) => {
      const a = s.side * (0.5 - t) * span
      const xLocal = Math.sin(a) * radius * rScale
      const zLocal = Math.cos(a) * radius * rScale
      const yLocal = (0.5 - t) * radius * Math.sin(tilt) + Math.sin(s.pitch) * zLocal * 0.45
      return {
        x: ox + xLocal * cs + zLocal * sn,
        y: s.origin.y + yLocal,
        z: oz + zLocal * cs - xLocal * sn,
      }
    }
    const steps = 14
    const eye = this.scene.activeCamera?.position
    // Tightly overlapped concentric bands form a solid tapered crescent blade
    // rather than separated thin rails. Thicken and tighten in 1P close view so
    // the arc stays readable with zero seam gaps at oblique angles.
    const layers = firstPerson
      ? [
          { inset: 0, width: 0.072, tint: outerTint },
          { inset: 0.022, width: 0.088, tint: outerTint },
          { inset: 0.046, width: 0.084, tint: midTint },
          { inset: 0.072, width: 0.068, tint: midTint },
        ]
      : [
          { inset: 0, width: 0.06, tint: outerTint },
          { inset: 0.028, width: 0.074, tint: outerTint },
          { inset: 0.058, width: 0.072, tint: midTint },
          { inset: 0.09, width: 0.054, tint: midTint },
        ]
    const prev = layers.map(() => pointAt(sweepTail, 1))
    let prevCore = pointAt(sweepTail, 1.006)
    for (let i = 1; i <= steps; i++) {
      const frac = i / steps
      const t = sweepTail + (sweepHead - sweepTail) * frac
      // Asymmetric crescent taper: needle tail, broad belly near the cutting head.
      const taper = Math.sin(Math.pow(frac, 0.72) * Math.PI) * fade
      const sample = pointAt(t, 1)
      const scale = eye ? clamp(arrowScale(eye, prev[0], sample), 0.38, 1) : 1
      for (let l = 0; l < layers.length; l++) {
        const layer = layers[l]
        const curr = pointAt(t, 1 - layer.inset * taper * scale)
        const thickness = (0.009 + layer.width * taper) * scale
        if (l === 0) {
          batch.link(prev[l], curr, thickness, arrowTint(layer.tint, scale))
        } else if (taper > 0.08) {
          batch.link(prev[l], curr, thickness, arrowTint(layer.tint, scale * (1 - l * 0.12)))
        }
        prev[l] = curr
      }
      const core = pointAt(t, 1 + 0.006 * scale)
      if (frac > 0.35 && taper > 0.06) {
        this.gold.link(prevCore, core, (0.008 + 0.024 * taper) * scale, arrowTint(coreTint, scale))
      }
      prevCore = core
    }
    return true
  }

  render(_dt: number, tip?: Vec3, alpha = 1, closeMix = 0) {
    // Use simulated time so pauses, slow frames and multiple ticks per frame
    // cannot stretch the trails or accelerate particle physics.
    const t = this.game.time
    const dt = t - this.lastTime
    this.lastTime = t
    let count = 0
    for (const f of this.fragments) if (this.fragment(f, t, dt)) this.fragments[count++] = f
    this.fragments.length = count
    count = 0
    for (const wave of this.pulses) if (this.wave(wave, t)) this.pulses[count++] = wave
    this.pulses.length = count
    count = 0
    for (const f of this.flashes) if (this.flash(f, t)) this.flashes[count++] = f
    this.flashes.length = count
    count = 0
    for (const s of this.slashes) if (this.slashArc(s, t, closeMix)) this.slashes[count++] = s
    this.slashes.length = count
    for (const actor of this.game.actors) {
      if (actor.hp) this.liveScale[actor.id] = actor.scale
      else this.dissolve(actor)
    }
    for (const a of this.game.arrows)
      this.arrow(displayArrow(a, alpha, this.game.maze, this.releaseTips.get(a)))
    if (tip) this.charged(tip)
    this.gold.flush()
    this.ice.flush()
    this.red.flush()
    this.shards.flush()
    this.shaft.flush()
  }
}

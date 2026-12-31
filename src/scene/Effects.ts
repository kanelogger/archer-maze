import type { Scene } from '@babylonjs/core/scene'
import type { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import type { ViewDaggers } from './ViewDaggers'
import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector'
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder'
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder'
import {
  ARROW_RADIUS,
  ASSASSIN_ARC,
  CELL,
  FULL_SPEED,
  GRAVITY,
  MAX_CHARGE,
  POWERS,
  RESPAWN,
  SIZE,
  STEP,
  VISION,
} from '../config/balance'
import { hasLineOfSight, sweep, wallFraction } from '../core/collision'
import type { GameSimulation } from '../core/GameSimulation'
import { clamp, distanceSq, rng } from '../core/math'
import type { Actor, Arrow, GameEvent, Maze, Vec3 } from '../core/types'
import { Batch, material } from './Batch'
import { Cinders } from './Cinders'
import { flyingArrow, type StrikeMaterial } from './Arrowcraft'
import type { Parts } from './Atelier'
import { ARC_STEPS, BladeWake, MAX_STROKES } from './BladeWake'
import { crystalPose } from './Crystal'
import { bladeStroke, contactLight, strokeContacts, type BladePath } from './BladeStroke'
import { strokeFraction } from '../core/slashTiming'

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
  advanced:number
  cinder:boolean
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

interface Absorption {
  actor: number
  start: ReturnType<typeof crystalPose>
  born: number
}

interface SlashArc extends ReturnType<typeof strokeContacts> {
  actor: number
  origin: Vec3
  yaw: number
  pitch: number
  side: -1 | 1
  claw: boolean
  connected: boolean
  contacts: Array<{ actor: number; at: number; offset: Vec3; locked?: Vec3 }>
  born: number
  life: number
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

// Normal energy ejects chips. A grazing shot carries sparks along the stone.
export function stoneStrike(n: Vec3, v?: Vec3) {
  if (!v) return { force: 1, drift: undefined }
  const dot = v.x * n.x + v.y * n.y + v.z * n.z
  const force = Math.sqrt(clamp(-dot / FULL_SPEED, 0, 1))
  const tangent = offset(v, n, -dot)
  const drift = { x: tangent.x * .12, y: tangent.y * .12, z: tangent.z * .12 }
  return { force, drift }
}

export interface Release { tip:Vec3; nock?:Vec3 }
// Film stores a fresh event per shot. Keep the last visible draw outside
// the simulation so a seek uses the same handoff as continuous playback.
const mounts=new WeakMap<GameEvent,Release>()
export function mountShot(event:GameEvent,tip?:Vec3,nock?:Vec3) {
  if(event.type!=='shot'||!tip)return
  mounts.set(event,{tip:{x:tip.x,y:tip.y,z:tip.z},nock:nock&&{x:nock.x,y:nock.y,z:nock.z}})
}
export const shotMount=(event:GameEvent)=>mounts.get(event)

// Rewind the exact ballistic curve. No screen-space streaks or render-frame history.
export function trailPoint(arrow: Arrow, seconds: number) {
  const t = Math.min(arrow.age, seconds)
  const p = offset(arrow, arrow.velocity, -t)
  p.y -= 0.5 * GRAVITY * t * t
  return p
}

/** Reconstruct the fractional frame between the previous physics tick and
 * this one. Blend out the visible offset of the hand over the opening arc,
 * never modifying the continuous hit test or taking a shortcut through stone. */
export function displayArrow(a: Arrow, alpha: number, maze: Maze, hand?: Vec3, nock?:Vec3): Arrow {
  return flightSample(a,(1-alpha)*STEP,maze,hand,nock)
}

export function flightSample(a:Arrow, secondsAgo:number, maze:Maze, hand?:Vec3, nock?:Vec3):Arrow {
  const lag = Math.min(secondsAgo, a.age)
  const age = a.age - lag
  const p = trailPoint(a, lag)
  const velocity = { ...a.velocity, y: a.velocity.y + GRAVITY * lag }
  if (hand && age < .4) {
    const origin = trailPoint(a, a.age)
    // At high levels the visible tip may start 1.3 m ahead of the
    // collision origin. A fixed 1.5 m fade can pull it backwards. The
    // maximum slope of smoothstep is 1.5, so allow more than that much
    // forward travel while recovering this longitudinal offset.
    const v = a.velocity, launchY = v.y + GRAVITY * a.age
    const lead = ((hand.x - origin.x) * v.x + (hand.z - origin.z) * v.z +
      (hand.y - origin.y) * launchY) / Math.max(1, v.x * v.x + v.z * v.z + launchY * launchY)
    const normal = Math.min(.12, 1.5 / Math.max(1, Math.hypot(v.x, v.z)))
    const progress = age / Math.max(normal, Math.min(.4, 1.92 * lead))
    if (progress < 1 && distanceSq(origin, hand) < 2.25) {
      const carry = 1 - progress * progress * (3 - 2 * progress)
      const projected = {
        x: p.x + (hand.x - origin.x) * carry,
        y: p.y + (hand.y - origin.y) * carry,
        z: p.z + (hand.z - origin.z) * carry,
      }
      if (!sweep(maze, p, projected, [], -1, 0.025)) {
        Object.assign(p,projected)
        if(nock) {
          // Keep the arrow on the canted shelf as the serving releases.
          // A guard tucked sideways under stone cannot redirect the shot.
          const dx=hand.x-nock.x,dy=hand.y-nock.y,dz=hand.z-nock.z
          const speed=Math.hypot(velocity.x,velocity.y,velocity.z)
          const span=Math.hypot(dx,dy,dz)
          if(span>.1 && speed>1 && dx*velocity.x+dy*velocity.y+dz*velocity.z>.62*span*speed) {
            const weight=carry*speed/span
            const x=dx*weight+velocity.x*(1-carry)
            const y=dy*weight+velocity.y*(1-carry)
            const z=dz*weight+velocity.z*(1-carry)
            const scale=speed/Math.hypot(x,y,z)
            velocity.x=x*scale
            velocity.y=y*scale
            velocity.z=z*scale
          }
        }
      }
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

// Read the physical pose only. Never reveal the bot's target or its
// release timer. Both archer and arrowhead must clear the same corner.
export function drawGlint(maze: Maze, viewer: Actor, archer: Actor, tip: Vec3) {
  if (!archer.charging || !archer.hp || !viewer.hp || archer.id === viewer.id) return 0
  const dx = viewer.x - archer.x, dz = viewer.z - archer.z
  const range = Math.hypot(dx, dz)
  if (range < 1 || range > VISION) return 0
  const alignment = (dx * Math.sin(archer.yaw) + dz * Math.cos(archer.yaw)) / range
  if (alignment < .88 || !hasLineOfSight(maze, viewer, archer) || !hasLineOfSight(maze, viewer, tip)) return 0
  const pull = clamp((archer.charge - .035) / .20, 0, 1)
  return (.07 + range * .006) * pull * pull * (3 - 2 * pull) * clamp((alignment - .88) / .10, 0, 1)
}

export class Effects {
  // A replay reconstructs a fresh Arrow object every tick. Its id, unlike
  // the JS object identity, survives the handoff and the terminal chord.
  private readonly releaseTips = new Map<number, Release>()
  private readonly gold: Batch
  private readonly ice: Batch
  private readonly red: Batch
  private readonly shaft: Batch
  private readonly shards: Batch
  private random = rng(0xcaf21)
  private readonly fragments: Fragment[] = []
  private readonly pulses: Pulse[] = []
  private readonly flashes: Flash[] = []
  private readonly gains: Absorption[] = []
  private readonly wake: BladeWake
  private readonly tip = new Vector3()
  private readonly bladeBase = new Vector3()
  private readonly slashes: SlashArc[] = []
  private readonly blades: BladePath[] = []
  private readonly liveScale: number[]
  private readonly cinders:Cinders
  private born=0
  private glowing=false

  constructor(
    private scene: Scene,
    private game: GameSimulation,
    glow: GlowLayer,
    private readonly kit?: Parts,
  ) {
    this.wake = new BladeWake(scene)
    this.cinders=new Cinders(scene)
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

  resetFilm() {
    this.releaseTips.clear()
    this.fragments.length = this.pulses.length = this.flashes.length = this.gains.length = this.slashes.length = 0
    this.born = this.game.time
    this.random = rng(0xcaf21)
    for (const actor of this.game.actors) this.liveScale[actor.id] = actor.scale
  }

  bindBlade(actor: number, path: BladePath) {
    this.blades[actor] = path
  }

  event(e: GameEvent, tip?: Vec3, surface?: StrikeMaterial,nock?:Vec3,at=this.game.time) {
    this.born=at
    this.glowing=e.type==='kick'||e.type==='evade'||e.type==='deflect'||e.type==='shatter'||
      (e.type==='impact'&&surface!==undefined)||e.type==='chime'
    // Base each burst on its own contact, not the number of absorptions
    // that happened before a replay's hidden lead-in.
    const salt=(e.flight?.id??e.actor)+Math.round(113*e.x)+Math.round(2357*e.z)
    this.random=rng(Math.round(at*48000)^Math.imul(salt,0x1e35a7bd))
    if (e.type === 'shot') {
      const mount=shotMount(e)??(tip?{tip,nock}:undefined)
      const a = this.game.arrows.find(a=>a.owner===e.actor && !a.returned && a.age<=STEP)
      if (mount && a) {
        if(this.releaseTips.size>=32)this.releaseTips.delete(this.releaseTips.keys().next().value!)
        this.releaseTips.set(a.id,mount)
      }
    }
    if (distanceSq(this.game.actors[0], e) > 36 * 36) return
    const p = e.hit ?? { x: e.x, z: e.z, y: e.y ?? 1 }
    const floor = { x: e.x, z: e.z, y: 0.045 }
    switch (e.type) {
      case 'kick': {
        const actor=this.game.actors[e.actor]
        const normal=new Vector3(e.x-p.x,0,e.z-p.z).normalize()
        const yaw=e.yaw??0
        const at=offset(p,normal,.026)
        const drift={x:-Math.sin(yaw)*1.65,y:.87,z:-Math.cos(yaw)*1.65}
        const metal=surface==='iron'
        const fibre=surface==='oak'||surface==='shield'
        this.burst(at,normal,this.shards,fibre?0xb77846:0x8c8581,metal?3:12,3.35,fibre?.022:.031,drift)
        this.burst(at,normal,actor.armor?this.ice:this.gold,actor.armor?0x9cffda:0xffdca1,metal?21:11,4.28,.013,drift)
        break
      }
      case 'evade': {
        const actor = this.game.actors[e.actor]
        const yaw = e.yaw ?? 0
        const back = { x: -Math.sin(yaw), y: .31, z: -Math.cos(yaw) }
        if (!actor.y && !actor.vy) this.burst(floor, back, this.shards, 0x726c60, 9, 3.5, .029)
        const heel = { ...floor, y: .21 * actor.scale + actor.y }
        this.burst(heel, back, actor.armor ? this.ice : this.gold, actor.armor ? 0x70ffd5 : 0xffda98, 14, 5.1, .011)
        break
      }
      case 'deflect': {
        const actor=this.game.actors[e.actor]
        this.burst(p,{x:Math.sin(actor.yaw),y:.3,z:Math.cos(actor.yaw)},this.gold,0xffefca,23,6.6,.017)
        if(this.flashes.length===12)this.flashes.shift()
        this.flashes.push({origin:p,side:{x:Math.cos(actor.yaw),y:0,z:-Math.sin(actor.yaw)},born:this.game.time,lethal:false})
        break
      }
      case 'shatter': {
        const wave = this.game.chimes.centres[e.plaza ?? 0]
        const dir = new Vector3(p.x-wave.x,.88,p.z-wave.z).normalize()
        const tone = [0xffdf91,0x8effda,0xe39aff][e.plaza ?? 0]
        this.burst(p, dir, e.plaza ? this.ice : this.gold, tone, 26, 5.26, .012)
        this.burst(p, dir, this.shards, 0xa6673a, 8, 3.7, .02)
        break
      }
      case 'chime': {
        const yaw = e.yaw ?? 0
        const facing = { x: Math.sin(yaw), y: .18, z: Math.cos(yaw) }
        this.burst(p, facing, this.gold, GOLD, 22, 5.3, .015)
        this.pulse(floor, this.gold, 0xffcd74, 1.42, .49)
        break
      }
      case 'impact': {
        const n = contactNormal(this.game.maze, p)
        const start = offset(p, n, n.y ? 0.02 : 0.025 - ARROW_RADIUS)
        const { force, drift } = stoneStrike(n, e.incoming)
        if (surface === 'oak' || surface === 'shield') {
          this.burst(p,n,this.shards,0xbd8651,4+Math.round(force*5),2.2+force,.025+.018*force,drift)
          break
        }
        if(surface==='glass'){
          this.burst(p,n,this.ice,0xc7eaff,11,3.81,.013,drift)
          this.burst(p,n,this.shards,0x9faba9,9,2.77,.019,drift)
          this.burst(p,n,this.gold,0xff8d26,27,5.05,.011,drift)
          break
        }
        if(surface==='iron'){
          this.burst(p,n,this.gold,0xffde91,8+Math.round(force*8),3.67+force,.011+.009*force,drift)
          this.burst(p,n,this.ice,0xc0daf7,3,2.9+force,.012)
          break
        }
        this.burst(start, n, this.gold, GOLD, 3 + Math.round(force * 9), 2 + 4 * force, .012 + .007 * force, drift)
        this.burst(start, n, this.shards, 0x758496, 1 + Math.round(force * 5), 1 + 3 * force, .035 + .035 * force)
        break
      }
      case 'hurt': {
        // WorldScene supplies the interpolated contact when the arm crosses
        // its target. Leave the cut in space as the victim recoils away.
        if (!e.incoming && e.hit && e.source !== undefined) {
          const hit = this.slashes.find(s => s.actor === e.source)?.contacts.find(h => h.actor === e.actor)
          if (hit) hit.locked = e.hit
        }
        const victim = this.game.actors[e.actor]
        const dx = p.x - e.x,
          dz = p.z - e.z
        const r = Math.hypot(dx, dz)
        const normal = r > 0.001 ? { x: dx / r, y: 0, z: dz / r } : { x: 0, y: 0, z: -1 }
        const lethal = e.lethal ?? !victim.hp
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
        if (e.charged) this.burst(p, normal, this.gold, GOLD, 8, 5.4, 0.02)
        break
      }
      case 'kill':
        this.burst(p, UP, this.gold, GOLD, 9, 4.6, 0.018)
        this.burst(p, UP, this.shards, 0x1e3045, 5, 3.8, 0.076)
        this.pulse(floor, this.gold, 0xce9348, 1.04, 0.37)
        break
      case 'level':
        this.pulse(floor, this.gold, GOLD, 1.25, 0.65)
        this.pulse(floor, this.gold, 0xffedb7, 0.84, 0.78, 2.4, e.actor)
        this.burst({ ...p, y: 0.1 }, UP, this.gold, GOLD, 15, 5.8, 0.019)
        break
      case 'xp':
        if (e.crystal) {
          if (this.gains.length === 24) this.gains.shift()
          this.gains.push({ actor: e.actor, start: crystalPose(e.crystal, this.game.time), born: this.game.time })
        } else this.burst(p, UP, this.ice, ICE, 2, 2.3, 0.012)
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
        const contacts: SlashArc['contacts'] = []
        for (const hit of this.game.events) {
          if (hit.type !== 'hurt' || hit.source !== e.actor || !hit.hit) continue
          contacts.push({
            actor: hit.actor,
            at: strokeFraction(e, yaw, side, hit),
            offset: { x: hit.hit.x - hit.x, y: hit.hit.y, z: hit.hit.z - hit.z },
          })
        }
        if (this.slashes.length >= MAX_STROKES) this.slashes.shift()
        this.slashes.push({
          actor: e.actor,
          origin: { x: e.x, y: e.y ?? 1.24, z: e.z },
          yaw,
          pitch: attacker.pitch,
          side,
          claw: attacker.claw,
          connected: contacts.length > 0,
          contacts,
          born: this.game.time,
          life: 0.18,
          ...strokeContacts(e, yaw, this.game.events),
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

  private burst(p: Vec3, n: Vec3, batch: Batch, color: number, count: number, speed: number, size: number, drift?: Vec3) {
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
        v: drift ? offset(v, drift, 1) : v,
        batch,
        color,
        size: size * (0.6 + random() * 0.8),
        spin: random() * TAU,
        born:this.born,advanced:0,cinder:this.glowing&&(batch===this.ice||batch===this.gold),
        life: (batch === this.shards ? 0.62 : 0.34) * (0.65 + random() * 0.7),
        bounces: 0,
      })
    }
  }

  private fragment(f:Fragment,time:number) {
    const age=time-f.born
    if(age>=f.life)return false
    if(age<0)return true
    // Integrate full chords on the fixed clock. Sample the last chord
    // at its actual fractional age without committing it. Even an eighth-
    // speed export now has distinct contact geometry on every frame.
    let position=f.p
    for(let remaining=age-f.advanced;remaining>1e-10;remaining-=STEP) {
      const step=Math.min(STEP,remaining)
      const v=f.v
      const next = offset(f.p, v, step)
      next.y -= (GRAVITY * step * step) / 2
      const impact = sweep(this.game.maze, f.p, next, [], -1, 0.008)
      if(remaining<STEP-1e-10) {
        position=impact?.point??next
        break
      }
      v.y -= GRAVITY * step
      f.advanced+=STEP
      if (impact) {
        if (f.bounces++ >= 2) return false
        const normal = contactNormal(this.game.maze, impact.point)
        const normalSpeed = v.x * normal.x + v.y * normal.y + v.z * normal.z
        f.v = offset({ x: v.x * 0.65, y: v.y * 0.65, z: v.z * 0.65 }, normal, -normalSpeed * 1.03)
        f.p = offset(impact.point, normal, 0.013)
      } else f.p = next
      position=f.p
    }
    const fade = 1 - age / f.life
    const d = f.size * Math.sqrt(fade)
    if(f.cinder){
      const pulse=.5+.5*Math.cos(f.spin+23*age)
      const warm=f.batch===this.gold
      const dt=Math.min(.004+age,(warm?.026:.015)*fade*(.74+.51*pulse))
      const tail=offset(position,f.v,-dt*(f.bounces?.42:1))
      const rate=warm?1.25*(.83+.17*pulse):1.52*(.23+.77*pulse**3)
      this.cinders.trail(position,tail,d*(warm?.67:.74),f.color,rate*Math.sqrt(fade))
    }else if (f.batch === this.shards) {
      const spin = f.spin + age * 12
      this.shards.add(
        position,
        d,
        d * 1.72,
        d * 0.62,
        f.color,
        Quaternion.RotationYawPitchRoll(spin, spin * 2, f.spin),
      )
    } else if (f.batch === this.red && f.color === FIRE) {
      // Hot contact point and a fine cooling tail. End the old streak
      // on a bounce rather than projecting it back into the stone.
      const exposure = Math.min(.032, age + .005) * fade
      const hot = offset(position, f.v, -.31 * exposure)
      const tail = offset(position, f.v, -exposure)
      const scale = arrowScale(this.scene.activeCamera?.position, position, tail)
      const width = d * scale
      if (width > .0005) {
        f.batch.link(position, hot, width, fade > .74 ? 0xffd481 : FIRE)
        if (!f.bounces) f.batch.link(hot, tail, width * .43, fade > .6 ? FIRE : 0xb43618)
      }
    } else {
      const tail = offset(position, f.v, -0.035 * fade)
      f.batch.link(position, tail, d, f.color)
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
    // A finishing glint can be almost inside the lens. Keep it below
    // the apparent size of a hand and taper away in the near plane.
    const eye = this.scene.activeCamera?.position
    const range = eye ? Math.hypot(eye.x-f.origin.x,eye.y-f.origin.y,eye.z-f.origin.z) : 4
    const taper = clamp((range-.36)/1.91,0,1)
    if (!taper) return true
    const size = (.071 + .218 * (1 - (1 - t) ** 4))*taper
    const width = .011 * (1 - t)*taper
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

  following?:number

  finalArc(a:Arrow,alpha:number) {
    this.presentArrow(a,alpha)
  }

  private presentArrow(raw:Arrow,alpha:number) {
    const mount=raw.age<.48 ? this.releaseTips.get(raw.id):undefined
    const a=displayArrow(raw,alpha,this.game.maze,mount?.tip,mount?.nock)
    const eye = this.scene.activeCamera?.position
    const v = a.velocity
    const speed = Math.hypot(v.x, v.y, v.z)
    if (!speed) return
    const behind = (d: number) => offset(a, v, -d / speed)
    const isClaw = a.claw ?? (!a.charged && a.damage > 1)
    const bright = isClaw ? this.red : a.charged ? this.gold : this.ice
    const tint = isClaw ? FIRE : a.charged ? GOLD : ICE
    const horizontal = Math.hypot(v.x, v.z) || 1
    const right = { x: v.z / horizontal, y: 0, z: -v.x / horizontal }
    const near = this.kit && eye && distanceSq(a,eye)<12**2
    const nock = behind(near ? .95 : .86)
    if (near && this.kit) {
      const scale = arrowScale(eye,nock,a)
      if (scale > .018) {
        const width = Math.min(1.23, scale*2.65)
        const macro=a.id===this.following
        Object.assign(nock,flyingArrow(this.kit,a,speed,macro?undefined:tint,width))
        if(!macro)bright.link(behind(.112),behind(.102),.021*width,arrowTint(tint,scale))
      }
    } else {
      const root = behind(.13)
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
      const feather = behind(0.66)
      const fins = arrowScale(eye, nock, feather)
      if (fins > 0.01) {
        for (const sign of [-1, 1]) {
          this.shards.link(offset(nock, right, 0.039 * sign * fins), feather, 0.058 * fins, arrowTint(tint, fins))
        }
        bright.link(behind(0.83), behind(0.6), 0.032 * fins, arrowTint(tint, fins))
      }

    }
    // A macro lens resolves individual vanes and the winding. The trail
    // is a distance cue in normal play and would obscure those details.
    if(a.id===this.following)return
    // The wake follows the actual ballistic path, always behind the vanes.
    const nockTime = (near ? .95 : .86) / speed
    const clearance = eye ? clamp(Math.sqrt(distanceSq(eye, a)) / 4, 0.24, 1) : 1
    const lag = Math.min(a.age - nockTime, (near ? .041 : .073) * clearance)
    if (lag <= 0) return
    let last = nock
    for (let i = 1; i <= 6; i++) {
      const t = nockTime + (lag * i) / 6
      // Reconstruct every historical point on the same visible arc as
      // the shaft. A straight extrapolation from the latest velocity can
      // otherwise draw the trail below the grip in a side-on photograph.
      const p = mount && a.age-t<.4
        ? flightSample(raw,t+raw.age-a.age,this.game.maze,mount.tip,mount.nock)
        : trailPoint(a,t)
      const tail = arrowScale(eye, last, p)
      if (tail > 0.01) bright.link(last, p, (7 - i) * (a.charged ? 0.0044 : 0.0034) * tail, arrowTint(tint, tail))
      if (tail > 0.35 && (i === 2 || i === 4)) {
        const phase = a.age * 31 + a.id + i
        const ember = offset(p, right, 0.055 * Math.sin(phase))
        ember.y += 0.074 * Math.cos(phase * 1.3)
        if (a.charged && isClaw) {
          this.gold.link(ember, offset(ember, v, -0.002), 0.013 * tail, arrowTint(GOLD, tail))
        } else {
          bright.link(ember, offset(ember, v, -0.002), 0.013 * tail, arrowTint(tint, tail))
        }
      }
      last = p
    }
  }

  private absorption({ actor, start, born }: Absorption, time: number) {
    const a = this.game.actors[actor]
    const age = (time - born) / .23
    if (age >= 1 || !a.hp || distanceSq(a, start) > 16) return false
    // Follow the collector even when sprinting. Only bend the last few
    // centimetres of the pickup path, leaving the simulation's LOS intact.
    const batch = start.color === 0xffba31 ? this.gold : this.ice
    const eye = this.scene.activeCamera?.position
    const sample = (u: number, phase: number) => {
      const lift = Math.sin(u * Math.PI)
      const r = lift * .19 * start.scale
      const spin = phase + u * 3.7
      return {
        x: start.x + (a.x - start.x) * u + Math.sin(spin) * r,
        y: start.y + (a.y + a.height * .58 - start.y) * u + lift * (.38 + .13 * Math.cos(phase)),
        z: start.z + (a.z - start.z) * u + Math.cos(spin) * r,
      }
    }
    for (let k = 0; k < 3; k++) {
      const phase = start.phase + k * TAU / 3
      const u = clamp((age - k * .07) * 1.2, 0, 1)
      let end = sample(u, phase)
      for (let i = 1; i <= 5; i++) {
        const tail = sample(Math.max(0, u - i * .058), phase)
        const scale = arrowScale(eye, end, tail)
        const width = .022 * start.scale * scale * (1 - i / 6) * (1 - u ** 3)
        if (width > .001) batch.link(end, tail, width, i === 1 ? 0xf7ffff : start.color)
        end = tail
      }
    }
    return true
  }

  sightGlint(viewer: Actor, archer: Actor, tip: Vec3) {
    const size = drawGlint(this.game.maze, viewer, archer, tip)
    if (size < .01) return
    const batch = archer.claw ? this.red : this.ice
    const tint = archer.claw ? 0xff8b54 : 0xa0eaff
    const across = { x: Math.cos(archer.yaw), y: .21, z: -Math.sin(archer.yaw) }
    const width = size * .13
    batch.link(offset(tip, across, -size), offset(tip, across, size), width, tint)
    batch.link(offset(tip, UP, -.44 * size), offset(tip, UP, .44 * size), width, 0xfff2ce)
    batch.add(tip, width * 2.3, width * 2.3, width * 2.3, 0xffffff)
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

  private slashArc(s: SlashArc, time: number, closeMix = 0, daggers?: ViewDaggers) {
    const u = (time - s.born) / s.life
    if (u >= 1) return false
    const sweepHead = bladeStroke(time - s.born).cut
    const sweepTail = Math.max(0, (u - 0.36) / 0.64) ** 1.4
    if (sweepHead <= sweepTail) return true
    const fade = 1 - u * u
    const attacker = this.game.actors[s.actor]
    if (s.actor === 0 && attacker.hp && closeMix > 0 && daggers) {
      for (let i = 0; i <= ARC_STEPS; i++) {
        const progress = sweepTail + (sweepHead - sweepTail) * (i / ARC_STEPS)
        daggers.traceTip(progress, this.tip, this.bladeBase)
        const intensity = s.connected ? .58 + .68 * contactLight(progress, s.first, s.last) : .57
        this.wake.edge(i, this.tip, fade * intensity, s.claw, 0, this.bladeBase)
      }
      return true
    }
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
    const radius = s.radius * (0.84 + 0.16 * Math.min(1, u / 0.4))
    const span = ASSASSIN_ARC
    const batch = s.claw ? this.red : this.ice
    const outerTint = s.claw ? 0xff4c36 : 0xbcf6ff
    const midTint = s.claw ? 0xd92b21 : 0x62dcff
    const coreTint = s.claw ? 0xffd0a0 : 0xf4ffff
    const cs = Math.cos(s.yaw),
      sn = Math.sin(s.yaw)
    // Let the wrist dip below the aim point before rolling back up.
    // Ease the profile as the camera closes rather than snapping it.
    const near = s.actor === 0 ? closeMix : 0
    const tilt = 0.41 + .32 * near
    const origin = { x: ox, z: oz }
    const path = attacker.hp ? this.blades[s.actor] : undefined
    const traced = path && path.sample(sweepTail, this.tip, this.bladeBase)
    const pointAt = (t: number) => {
      const a = s.side * (0.5 - t) * span
      const xLocal = Math.sin(a)
      const zLocal = Math.cos(a)
      let dx = (xLocal * cs + zLocal * sn) * radius
      let dz = (zLocal * cs - xLocal * sn) * radius
      const sweep = (0.5 - t) * Math.sin(tilt) + Math.sin(s.pitch) * zLocal * 0.45
      const curl = (.113 + near * .125) * Math.sin(t * Math.PI)
      let dy = (sweep - curl) * radius
      // Each contact draws the neighbouring arc towards the same place
      // as its material spark, even if the attacker has sprinted past it.
      let closest = .19
      let contact
      for (const hit of s.contacts) {
        const gap = Math.abs(t - hit.at)
        if (gap < closest) { closest = gap; contact = hit }
      }
      if (contact) {
        const target = this.game.actors[contact.actor]
        const w = 1 - closest / .19
        const pull = w * w * (3 - 2 * w)
        const x = contact.locked?.x ?? target.x + contact.offset.x
        const z = contact.locked?.z ?? target.z + contact.offset.z
        dx += (x - ox - dx) * pull
        dz += (z - oz - dz) * pull
        dy += (contact.offset.y - s.origin.y - dy) * pull
      }
      // Clip after pinning, including the thickness of the outer edge.
      const length = Math.max(.001, Math.hypot(dx, dz))
      const pad = 1 + .09 / length
      const wall = wallFraction(this.game.maze, origin, dx * pad, dz * pad)
      const reach = clamp(wall * pad - .09 / length, 0, 1)
      return {
        x: ox + dx * reach,
        y: Math.max(0.08, s.origin.y + dy * reach),
        z: oz + dz * reach,
      }
    }
    const band = (p: Vec3, scale: number) => ({ x: ox + (p.x - ox) * scale, y: p.y, z: oz + (p.z - oz) * scale })
    const steps = ARC_STEPS
    const eye = this.scene.activeCamera?.position
    // Narrow physical leading edge and specular line. The afterimage
    // trails upwards from it, losing intensity as the wrist recovers.
    const width = (.034 + .003 * near) * (s.connected ? 1 : .64)
    const brilliance = s.connected ? 1 : .72 - .23 * near
    const spanY = (.48 - near * .21) * Math.sqrt(sweepHead - sweepTail)
    const tail = pointAt(sweepTail)
    let prev = tail
    let prevCore = tail
    if (traced) this.wake.edge(0, tail, 0, s.claw, 0, this.tip, 'wind')
    else this.wake.edge(0, tail, 0, s.claw, spanY)
    for (let i = 1; i <= steps; i++) {
      const frac = i / steps
      const t = sweepTail + (sweepHead - sweepTail) * frac
      // Asymmetric crescent taper: needle tail, broad belly near the cutting head.
      const taper = Math.sin(Math.pow(frac, 0.72) * Math.PI) * fade
      const sample = pointAt(t)
      const scale = eye ? clamp(arrowScale(eye, prev, sample), 0.38, 1) : 1
      // Avoid painting the last few degrees like a second contact spark.
      const focus = contactLight(t, s.first, s.last)
      const feather = Math.min(1, (1 - t) * 9, t * 12)
      const thickness = (0.003 + width * taper) * scale * (.18 + .82 * feather) * focus
      if (traced) {
        path.sample(t, this.tip, this.bladeBase)
        const clear = hasLineOfSight(this.game.maze, sample, this.tip)
        const air = fade * scale * (s.connected ? .35 + .65 * focus : .4)
        this.wake.edge(i, sample, clear ? air : 0, s.claw, 0, clear ? this.tip : sample, 'wind')
      } else this.wake.edge(i, sample, fade * scale * brilliance * (.07 + .93 * focus), s.claw, spanY)
      if (thickness > .0004)
        batch.link(prev, sample, thickness, arrowTint(frac < .4 ? midTint : outerTint, scale * focus * brilliance))
      const core = band(sample, 1 + 0.003 * scale)
      if ((s.connected || !near) && frac > 0.19 && taper > 0.06 && thickness > .002)
        this.gold.link(prevCore, core, thickness * .59, arrowTint(coreTint, scale * focus))
      prev = sample
      prevCore = core
    }
    if (traced) {
      for (let i = 0; i <= steps; i++) {
        const t = sweepTail + (sweepHead - sweepTail) * (i / steps)
        path.sample(t, this.tip, this.bladeBase)
        this.wake.edge(i, this.tip, fade * .84, s.claw, 0, this.bladeBase, 'steel')
      }
    }
    return true
  }

  render(_dt: number, tip?: Vec3, alpha = 1, closeMix = 0, daggers?: ViewDaggers) {
    // Use simulated time so pauses, slow frames and multiple ticks per frame
    // cannot stretch the trails or accelerate particle physics.
    const t = this.game.time
    const sampled=Math.max(0,t-STEP*(1-alpha))
    let count = 0
    for (const f of this.fragments) if (this.fragment(f,sampled)) this.fragments[count++] = f
    this.fragments.length = count
    count = 0
    for (const wave of this.pulses) if (this.wave(wave, t)) this.pulses[count++] = wave
    this.pulses.length = count
    count = 0
    for (const f of this.flashes) if (this.flash(f, t)) this.flashes[count++] = f
    this.flashes.length = count
    count = 0
    for (const gain of this.gains) if (this.absorption(gain, t)) this.gains[count++] = gain
    this.gains.length = count
    count = 0
    const strokeTime = t - STEP * (1 - alpha)
    for (const s of this.slashes) if (this.slashArc(s, strokeTime, closeMix, daggers)) this.slashes[count++] = s
    this.slashes.length = count
    this.wake.flush()
    for (const actor of this.game.actors) {
      if (actor.hp) this.liveScale[actor.id] = actor.scale
      else this.dissolve(actor)
    }
    for (const a of this.game.arrows) {
      if(a.returned && !a.age && this.game.events.some(e=>
        e.type==='deflect'&&e.actor===a.owner&&alpha<(e.arrival??0)))continue
      this.presentArrow(a,alpha)
    }
    if (tip) this.charged(tip)
    this.cinders.flush()
    this.gold.flush()
    this.ice.flush()
    this.red.flush()
    this.shards.flush()
    this.shaft.flush()
  }
}

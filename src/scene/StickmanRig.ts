import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector'
import { ASSASSIN_COOLDOWN, COOLDOWN, JUMP_GRAVITY, MAX_CHARGE, MUZZLE_HEIGHT, RESPAWN, SPEEDS, STEP } from '../config/balance'
import { jumpSpeed, stepAge, stepLength, stepTicks, strideAt } from '../core/Footing'
import { wallGrace } from '../core/WallStep'
import { clamp } from '../core/math'
import type { Actor, GameEvent, Maze } from '../core/types'
import { launchCeiling, moveCircle, sweep } from '../core/collision'
import { pauldronRim, rivetSeats, type Parts } from './Atelier'
import { scarves, type Scarf, type ScarfFit } from './Scarf'
import { bowContact, bowHands, clearMasonry, drawBow, feathers } from './Bow'
import { drawCowl } from './Cowl'
import { Footwork, STILL_HANDS, clearKnees, guardElbow, guardHinge, hinge, reachable } from './Footwork'
import { WallPlant } from './WallPlant'
import { Balance } from './Balance'
import { bellPressure } from './BellWind'
import type { Limbs } from './Limbs'
import type { Lighting } from './Lighting'
import type { Coattails } from './Coattails'
import { Spine, patterns } from './Doublet'
import { perpendicular } from './LimbSkin'
import { actorSlot } from './Batch'
import { BladePath, bladeStroke, guardBlade } from './BladeStroke'
import { DaggerDrop } from './DaggerDrop'
import { fitHarness, scabbards } from './Scabbards'

const still = { x: 0, z: 0, turn: 0, wince: 0, buckle: 0, height: 0 }
const livery = [0xbdc1c6, 0xd297bf, 0x96ccd4, 0x9dcead, 0xf3d299, 0xdea2af, 0xe5ae93, 0xcddf96]
// Signed weight transfer and bow cant while waiting. Hunters favour a
// high guard or a bent-knee brace. Scouts carry the bow low.
const stance = [
  { weight: 0, bend: 0, cant: 0, cradle: 0, roll: 0 },
  { weight: .036, bend: 0, cant: -.17, cradle: .068, roll: -.18 },
  { weight: -.058, bend: .084, cant: .62, cradle: -.083, roll: .23 },
  { weight: .048, bend: .026, cant: .23, cradle: -.056, roll: -.09 },
  { weight: -.038, bend: 0, cant: -.43, cradle: .026, roll: .12 },
  { weight: .02, bend: .043, cant: .38, cradle: .09, roll: -.06 },
  { weight: -.045, bend: .03, cant: .11, cradle: -.12, roll: .32 },
  { weight: .041, bend: 0, cant: -.38, cradle: -.018, roll: -.3 },
]
const leather = 0x6d3925,
  dark = 0x432a23,
  gilt = 0xcba263,
  bronze = 0x98673c
// Differently tanned cases and metalwork help identify an opponent
// who has turned away. The five sockets and shaft lengths stay identical.
const cases = [
  { leather: 0xf3ddcc, trim: bronze, vane: 0xe1cdab },
  { leather: 0xaf87a4, trim: 0xeeae62, vane: 0xc5a0dd },
  { leather: 0x759bc9, trim: 0xa7bac7, vane: 0x83d6f2 },
  { leather: 0x8bc187, trim: 0xc58f55, vane: 0xb1dc9c },
  { leather: 0xf6c67d, trim: 0xa56435, vane: 0xf4bd65 },
  { leather: 0xd7919b, trim: 0xeb9771, vane: 0xe397b6 },
  { leather: 0xf49869, trim: 0x956540, vane: 0xff9a5a },
  { leather: 0xc7d076, trim: 0x97845f, vane: 0xc8d381 },
]
const lerp = Vector3.Lerp
// Exit points on the quiver rim, exposed shaft length, vane roll and dye.
// Alternate between the two sides so that neighbouring flights do not mesh.
const arrows = [
  [-0.045, -0.009, 0.236, 0.31, 0xb8c6d3],
  [-0.023, 0.029, 0.268, 1.32, 0xd8d6ca],
  [-0.01, -0.031, 0.249, 2.09, 0xe1cdab],
  [0.018, 0.024, 0.226, 3.51, 0xa8b6c6],
  [0.043, -0.017, 0.26, 5.62, 0xdfdacb],
]
const ease = (x: number) => {
  const v = clamp(x, 0, 1)
  return v * v * (3 - 2 * v)
}

// A slow change of support with unequal dwell times on each leg. The
// held action samples the same body clock as the idle pose, at any
// frame rate. Neither changes the facing used by the simulation.
function sway(t: number, id: number) {
  const phase = (1.13 + .027 * id) * t + 1.81 * id
  return Math.sin(phase + .62 * Math.sin(.53 * phase + .43))
}

export class StickmanRig {
  hurt = -1
  private impulseX = 0
  private impulseZ = -1
  private force = 1
  private torque = 0
  private hitHeight = 0
  private collapseSide = 1
  // Retain the current deflection when another hit arrives mid-recovery.
  private residual = still
  readonly carry = { ...STILL_HANDS }
  shot = -1
  arrowTip?: Vector3
  arrowNock?: Vector3
  private slashTime = -10
  private bladePath?: BladePath
  private readonly drops: DaggerDrop[] = []
  private slashSide: -1 | 1 = 1
  private resistance = 0
  private cutPlane = 0
  private contact?: number
  private walk: Footwork
  private readonly balance = new Balance()
  private wall?: WallPlant
  private prepareBow = false
  private readonly jamb = new Vector3()
  private plane = 0
  private readonly thighs: Vector3[] = []
  private readonly knees: Vector3[] = []
  private readonly ankles: Vector3[] = []
  private vx = 0
  private vz = 0
  private raised = 0
  private intent = 0
  private lastPull = 0
  private watch = 0
  private previousWatch = 0
  private scale = 1
  private tuck = 0
  private lastHeight = 0
  private lastVy = 0
  private hiddenFall = false
  constructor(
    private a: Actor,
    private maze?: Maze,
  ) {
    this.walk = new Footwork(a, maze)
    this.balance.update(a, this.walk)
  }

  get boots() {
    return this.walk.boots
  }

  restoreStride(phase:number) {
    this.walk.restore(phase)
  }

  wallKick(event: GameEvent, time: number, depth = 0) {
    if (event.type === 'kick' && event.hit && event.yaw !== undefined &&
      Math.hypot(event.hit.x - event.x, event.hit.z - event.z) > .01) {
      this.prepareBow = this.a.role === 'archer'
      this.wall = new WallPlant(this.a, event, time, depth)
      this.jamb.copyFrom(this.wall.normal)
      this.plane = this.jamb.x * event.hit.x + this.jamb.z * event.hit.z
    }
  }

  private reaction(age: number) {
    if (age >= .3) return still
    // Fast compression, a small counter-motion, then a return to guard.
    // The dip stays positive even while the shoulders spring back.
    const rise = ease(age / .046)
    const wince = this.force * rise * (1 - ease((age - .046) / .153))
    const check = .14 * this.force * ease((age - .136) / .078) * (1 - ease((age - .214) / .086))
    const push = wince - check
    const previous = 1 - rise
    const buckle = this.force * ease((age - .025) / .079) * (1 - ease((age - .104) / .174))
    return {
      x: this.impulseX * push + previous * this.residual.x,
      z: this.impulseZ * push + previous * this.residual.z,
      turn: this.torque * push + previous * this.residual.turn,
      wince: wince + previous * this.residual.wince,
      buckle: buckle + previous * this.residual.buckle,
      height: this.hitHeight * rise + previous * this.residual.height,
    }
  }

  impact(time: number, event: GameEvent, attacker?: Actor) {
    this.residual = this.reaction(time - this.hurt)
    this.hurt = time
    // An arrow transfers momentum along its flight, even when grazing a
    // shoulder. For a delayed cleave use the recorded contact normal.
    const hit = event.hit
    const from = hit && Math.hypot(event.x - hit.x, event.z - hit.z) > 0.001 ? hit : attacker
    const v = event.incoming
    const arrow = v && Math.hypot(v.x, v.z) > .001
    const x = arrow ? v.x : from ? event.x - from.x : -Math.sin(this.a.yaw)
    const z = arrow ? v.z : from ? event.z - from.z : -Math.cos(this.a.yaw)
    const distance = Math.max(0.001, Math.hypot(x, z))
    this.impulseX = x / distance
    this.impulseZ = z / distance
    const damage = event.value ?? 1
    const shielded = (event.armorLost ?? 0) >= damage && !event.armorBroken
    this.force = shielded ? 0.43 : Math.min(1.28, 0.76 + 0.16 * damage + (event.charged ? .15 : 0))
    this.hitHeight = hit ? clamp(((hit.y - this.lastHeight) / this.scale - 1.05) / .65, -1, 1) : 0
    const moment = hit ? (hit.z - event.z) * this.impulseX - (hit.x - event.x) * this.impulseZ : 0
    this.torque = .24 * clamp(moment / (.38 * this.scale), -1, 1)
    const across = this.impulseX * Math.cos(this.a.yaw) - this.impulseZ * Math.sin(this.a.yaw)
    this.collapseSide = Math.sign(across + this.torque) || (this.a.id % 2 ? -1 : 1)
  }

  slash(time: number, side: -1 | 1 = 1, resistance = 0, contact?: number) {
    // The trailing hand starts from its guard. A fast return cut has
    // to clear the first arm. Steel stopped on a guard leaves less room.
    // Latch the path on commitment. A turn during contact cannot swap it.
    const a = this.a
    const link = 1 - ease((time - this.slashTime - ASSASSIN_COOLDOWN) / .19)
    const across = this.vx * Math.cos(a.yaw) - this.vz * Math.sin(a.yaw)
    const lead = this.walk.supportAt(1) + .77 * sway(time, a.id)
    this.cutPlane = clamp(
      -.31 * side + .39 * lead + .32 * side * across + .32 * a.vy / jumpSpeed +
      link * (.37 * (this.slashSide === side ? -1 : 1) - .49 * this.resistance - .29 * this.cutPlane),
      -1, 1,
    )
    this.slashTime = time
    this.slashSide = side
    this.resistance = resistance
    this.contact = contact
    this.bladePath ??= new BladePath()
    this.bladePath.begin()
    return this.bladePath
  }

  step(alert = false) {
    const a = this.a
    if (a.hp) {
      this.hiddenFall = false
      this.lastHeight = a.y
      this.lastVy = a.vy
    }
    if (a.hp && this.drops.length) this.drops.length = 0
    const norm = a.role === 'assassin' ? SPEEDS[0] : a.speed
    this.vx += (a.vx / norm - this.vx) * 0.34
    this.vz += (a.vz / norm - this.vz) * 0.34
    const lifting = a.role === 'archer' && (a.charging || (!a.stagger && a.cooldown > .135))
    this.intent += (Number(lifting) - this.intent) * .43
    this.raised += (this.intent - this.raised) * .344
    if (a.charging) this.lastPull = a.charge / MAX_CHARGE
    else if (!a.cooldown || !a.hp) this.lastPull = 0
    this.previousWatch = this.watch
    if (!a.hp || a.role !== 'archer') this.watch = 0
    else if (alert || a.charging || a.cooldown) this.watch += (1 - this.watch) * 0.218
    else this.watch *= patterns[a.id].hunter ? 0.962 : 0.934
    if (a.hp) this.scale += 0.15 * (a.scale - this.scale)
    if (a.invulnerable > 2.96) this.scale = a.scale
    if (!a.hp || a.role !== 'archer' || !a.stepCooldown) this.prepareBow = false
    else {
      const age = stepAge(a)
      if (age === 0 && this.maze && a.stepYaw !== undefined) {
        // Read the landing lane once. A nearly head-on stop requires
        // enough room to lift the free knee through the lower bow limb.
        const x = Math.sin(a.stepYaw), z = Math.cos(a.stepYaw)
        const left = stepLength - strideAt(0)
        const end = moveCircle(this.maze, a, { x: left * x, z: left * z }, a.radius)
        const next = moveCircle(this.maze, end, { x: .32 * x, z: .32 * z }, a.radius)
        this.prepareBow = Math.hypot(end.x - a.x, end.z - a.z) < left - .008 &&
          Math.hypot(next.x - end.x, next.z - end.z) < .114
        if (this.prepareBow) {
          this.jamb.set(.32 * x + end.x - next.x, 0, .32 * z + end.z - next.z).normalize()
          this.plane = this.jamb.x * end.x + this.jamb.z * end.z + a.radius
        }
      }
      if (age > stepTicks + wallGrace + 10 && !a.y) this.prepareBow = false
    }
    this.walk.update(this.scale, this.raised)
    this.balance.update(a, this.walk)
  }

  render(
    b: Parts,
    t: number,
    dt: number,
    distance: number,
    scarf: Scarf,
    limbs: Limbs,
    coat: Coattails,
    a: Actor,
    alpha: number,
    closeMix: number,
    lighting?: Pick<Lighting, 'reflectStep' | 'reflectNeck'> & Partial<Pick<Lighting, 'castJoint'>>,
    visible = true,
  ) {
    // A charged impact can impose a short weapon lock without releasing
    // the arrow. Lower the string on the loaded bow through that interval.
    // Never play a shot from a cooldown alone or change the actual input.
    if (a.hp && a.role === 'archer' && a.cooldown > 0 && (this.shot < 0 || t - this.shot >= COOLDOWN)) {
      a = { ...a, cooldown: 0, charge: MAX_CHARGE * this.lastPull * ease(a.cooldown / .19) }
    }
    const leap = this.walk.leapAt(alpha)
    const jumpPose = leap.tuck
    const landing = leap.compression
    const death = a.hp ? 0 : Math.max(0, RESPAWN - a.respawn - STEP * (1 - alpha))
    // Death clears the simulation capsule immediately. Let an airborne
    // silhouette keep its vertical momentum until the knees reach stone.
    let elevation = a.y
    if (!a.hp && this.lastHeight > 0) {
      const fallTime = death + STEP
      const settleAt = Math.min(.41, Math.sqrt(2 * this.lastHeight / JUMP_GRAVITY))
      const carry = this.lastHeight + this.lastVy * fallTime - .5 * JUMP_GRAVITY * fallTime * fallTime
      elevation = Math.max(0, carry) * (1 - ease((fallTime - settleAt * .48) / .22))
    }
    const cs = Math.cos(a.yaw),
      sn = Math.sin(a.yaw)
    const { x, z, turn, wince, buckle, height } = this.reaction(t - this.hurt)
    const lateral = x * cs - z * sn
    const depth = x * sn + z * cs
    const balance = this.balance.sample(alpha)
    const evade = balance.evade
    const stop = balance.check * (a.y > 0 ? 0 : 1)
    const forwardStep = balance.dx * sn + balance.dz * cs
    const acrossStep = balance.dx * cs - balance.dz * sn
    const drive = evade * (1 - .5 * stop)
    const pace = Math.min(1, Math.hypot(this.vx, this.vz)) * (1 - .86 * jumpPose)
    const burden = clamp(Math.max(2.4 * evade, 1.19 * balance.torso, balance.coil), 0, 1)
    const moving = pace * (1 - .948 * burden)
    const stride = this.walk.phaseAt(alpha)
    if (!a.id) {
      this.carry.stride = stride
      this.carry.shotTime = this.shot
      this.carry.moving = pace * (1 - .82 * evade)
      this.carry.evade = evade
      this.carry.lateral = lateral - .32 * balance.roll - .16 * leap.support
      this.carry.depth = depth + .24 * leap.drive - .53 * landing
    }
    this.arrowTip = this.arrowNock = undefined
    // First person ends on the lethal tick. At a wall the resting boom
    // can be 12 cm long. Never replace the view hands with the inside of
    // a hood, even as the spectator camera starts to climb away from it.
    if (!a.id && !a.hp && distance < 1.08 * this.scale) this.hiddenFall = true
    const inside = !a.id && (a.hp ? closeMix > 0 : this.hiddenFall)
    if (!visible || death > 0.82 || inside) {
      if (!visible) this.tuck = 0
      scarf.update(a, { x: a.x, y: a.y, z: a.z }, scarves[a.id], dt, false)
      return
    }
    // The knees give first. The upper body follows, catches its weight
    // on the leading hand, then settles while the silhouette dissolves.
    const drop = ease((death - .066) / .341)
    const fall = ease((death - .121) / .37)
    const catchWeight = ease((death - .31) / .097) * (1 - ease((death - .407) / .119))
    const slump = this.collapseSide * fall
    const settle = ease((death - 0.43) / 0.39)
    const assassin = a.role === 'assassin'
    // Brace the shoulders into the passing air. Feet, position and weapon
    // controls never receive a hit response for the harmless pressure wave.
    const wave = scarf.front(a, t)
    const pressure = wave ? bellPressure(wave, a, elevation + a.height * .66) : 0
    const waveSide = wave ? ((a.x - wave.x) * cs - (a.z - wave.z) * sn) /
      Math.max(1, Math.hypot(a.x - wave.x, a.z - wave.z)) : 0
    const braceWind = pressure * (1 - .8 * this.raised)
    const strokeAge = assassin ? t - this.slashTime : -1
    const stroke = bladeStroke(strokeAge, this.resistance, this.contact)
    // The free wrist gathers for the opposite cut while the first arm
    // recovers. This only changes the guard, never queues another attack.
    const chamber = ease((strokeAge - .1) / .076) * (1 - ease((strokeAge - .179) / .071))
    const s = this.scale
    const plant = this.wall?.sample(t, a, this.walk.boots, alpha, s, this.maze)
    // Roll off the wall and lead with the free shoulder. The loaded arm
    // retains its aim while the hips and knees absorb the turn below it.
    const brace = plant ? plant.brace * (1 - .65 * this.raised) : 0
    const padding = plant?.depth ?? 0
    const wallSide = plant ? (plant.normal.x * cs - plant.normal.z * sn) * brace : 0
    const wallFront = plant ? (plant.normal.x * sn + plant.normal.z * cs) * brace : 0
    const redirect = plant ? (plant.exit.x * cs - plant.exit.z * sn) * brace : 0
    for (const part of Object.values(b)) {
      if (part !== b.shadows && part !== b.glints) part.slot = actorSlot(a.id)
    }
    const offset = (x: number, y: number, z: number) => new Vector3(x * cs + z * sn, y, z * cs - x * sn)
    const p = (x: number, y: number, z: number) =>
      offset(x, y, z).scaleInPlace(s).addInPlaceFromFloats(a.x, elevation, a.z)
    const rot = (yaw = 0, pitch = 0, roll = 0) => Quaternion.RotationYawPitchRoll(a.yaw + yaw, pitch, roll)
    const gait = 1 - .835 * burden
    const fwd = (this.vx * sn + this.vz * cs) * gait,
      side = (this.vx * cs - this.vz * sn) * gait
    const drift = (balance.x * cs - balance.z * sn) * (1 - .53 * burden)
    const surge = (balance.x * sn + balance.z * cs) * (1 - .53 * burden)
    const support = this.walk.supportAt(alpha) + leap.support
    const strafe = clamp(side, -1, 1)
    // Rotate the pelvis toward the leading leg. Transfer weight onto the
    // planted foot and let the centre of mass rise during the flight.
    const swing = Math.sin(stride) * clamp(-fwd + 0.32 * side, -1, 1) * (1 - jumpPose) * gait
    const weight = Math.sin(stride - 0.53) * moving
    const shoulder = assassin ? 0 : this.raised
    const reach = balance.swing * (1 - jumpPose) * (1 - shoulder) * (1 - stroke.brace) * (1 - fall) * gait
    // The braking heel carries the pelvis first. The chest continues
    // with the burst, the head stabilises, then the wrists catch up.
    const { torso, skull, glove, coil } = balance
    const free = 1 - .89 * shoulder
    const bank = acrossStep * (torso - .32 * stop - .51 * coil) * (1 - .54 * shoulder)
    const tail = (torso - drive) * free
    const lookAhead = (skull - torso) * free
    const charge = a.charge / MAX_CHARGE
    const fit = patterns[a.id]
    const watch = this.previousWatch + (this.watch - this.previousWatch) * alpha
    const supportShift = sway(t, a.id)
    const respiratory = (a.id ? 2.46 + a.id * .073 : 2.68) * t + a.id * 2.39 + .18 * supportShift
    const breath = Math.sin(respiratory)
    const breatheOut = Math.cos(respiratory)
    // Compression first transfers the weight between the soles. Chest,
    // head and the unloaded wrists counter-rotate, keeping the gaze stable.
    const stillness = (1 - .79 * moving) * (1 - .87 * burden) * (1 - jumpPose) *
      (1 - drop) * (1 - .84 * stroke.brace) * (1 - shoulder)
    const poise = supportShift * stillness
    const exhale = breatheOut * stillness
    // Hunters carry high, scavengers cradle the bow while looking for
    // supplies. Give up every idle offset as the string comes under load.
    const sight = a.id && a.charging ? Math.max(shoulder, ease(a.charge / 0.1)) : shoulder
    const ready = assassin ? 0 : (1 - sight) ** 2 * (1 - fall)
    const rest = ready * (1 - watch)
    const guard = ready * watch
    const pose = stance[a.id]
    const planted = ready * (1 - moving)
    const shift = pose.weight * planted
    const bend = pose.bend * planted
    const carriage = fit.hunter ? 1 : fit.scout ? -1 : 0
    const search = Math.sin(t * 1.27 + a.id * 2.12) * (fit.scout ? 0.225 : 0.103) * rest
    const follow = !assassin && a.cooldown ? Math.sin((Math.PI * a.cooldown) / COOLDOWN) : 0
    const releaseAge = t - this.shot
    const recoil = assassin ? 0 : ease(releaseAge / .04) *
      (1 - ease((releaseAge - .04) / .164)) * (.33 + .67 * this.lastPull)
    const lift = 0.042 * (moving - weight * weight) + 0.007 * breath
      - 0.085 * balance.dip * (1 - jumpPose) - 0.023 * Math.abs(support)
    const forwardGuard = assassin ? (1 - stroke.brace) * (1 - fall) : 0
    const drawTurn = 1.39 * shoulder + .46 * forwardGuard
    // Draw the cutting shoulder back, then drive it across the torso.
    const slashTwist = (0.17 * stroke.wind - 0.61 * stroke.arc + 0.07 * stroke.recoil - 0.084 * chamber) * this.slashSide
    const carryTurn = 2.4 * shift + 0.21 * guard + 0.082 * carriage * rest + 0.25 * search - 0.063 * follow
    const twist = 0.65 * drawTurn - 0.155 * swing + 0.165 * lateral + slashTwist + carryTurn + turn - .21 * slump
      + balance.twist * (0.32 - 0.23 * shoulder) * (1 - 0.7 * stroke.arc) + 0.1 * strafe * ready
      - .049 * reach - .057 * leap.support + .224 * bank - .042 * poise + .014 * exhale
      + .19 * redirect - .153 * wallSide
    const hipTurn = 0.18 * swing + .268 * shoulder + 0.35 * slashTwist + .23 * turn - .08 * slump
      + balance.twist * 0.85 + 0.6 * strafe + .15 * forwardGuard + .052 * poise
      + .236 * wallSide - .066 * redirect
    const crouch = bend + 0.013 * forwardGuard + 0.079 * stroke.brace + 0.019 * chamber + 0.027 * guard + (fit.scout ? 0.04 * rest : 0)
    // Bend the knees on a steep downhill aim so the new crown clears
    // the optical axis without steering the lens or the projectile.
    const lowAim = !assassin && a.hp ? ease((-a.pitch - .28) / .406) : 0
    const kneeDip = (.038 - .019 * height) * buckle + .085 * lowAim
    // Keep the hip and eye landmarks inside the 1.84 m capsule.
    // During a sprint the hips settle back over a bent supporting knee.
    let hips = .94 + lift - .106 * moving - .609 * drop - .032 * catchWeight - kneeDip - crouch
      - .113 * leap.drive - .109 * jumpPose - .223 * landing
      - .055 * (plant?.fold ?? 0)
      - ((assassin ? .205 : .168) * drive + .101 * stop) * (1 - .48 * shoulder) * (1 - .58 * jumpPose)
    let center = .094 * slump + shift + side * 0.033 + 0.024 * weight + 0.086 * lateral - 0.052 * stroke.arc * this.slashSide
      + 0.078 * drift + 0.068 * support - .024 * forwardGuard + .081 * balance.roll * (1 - shoulder) + .122 * bank
      + .033 * poise - .006 * exhale
      - (.125 + .62 * padding / s) * wallSide + .048 * redirect
    const impulse =
      0.74 * bend + .009 * exhale - .008 * poise - (.14 + .67 * padding / s) * wallFront +
      fwd * 0.105 +
      surge * 0.115 + .047 * forwardGuard +
      0.04 * shoulder -
      0.08 * recoil +
      (.095 + .027 * height) * depth +
      (.075 * torso + forwardStep * (.084 * torso - .032 * stop + .025 * coil)) * (1 - .64 * shoulder) +
      0.29 * fall +
      (assassin ? 0.09 * moving + 0.14 * stroke.brace + 0.082 * stroke.lift - 0.061 * stroke.recoil : 0)
    let lean = clamp(impulse, -0.3, 0.336)
    if (assassin && this.maze) ({ center, lean } = fitHarness(a, this.maze, center, lean))
    lean = clamp(
      lean +
        jumpPose * (.105 + .12 * Math.max(0, leap.ascent) + .06 * Math.max(0, -leap.ascent)) +
        .104 * leap.drive + .215 * landing,
      -0.32,
      0.4,
    )
    const phase = this.prepareBow ? stepAge(a) - (1 - alpha) : 0
    const liftOverKnee = this.prepareBow ? ease((phase + 1) / 4) *
      Math.max(ease(a.y / .5), 1 - ease((phase - stepTicks - wallGrace) / 10)) : 0
    const beforeCenter = center, beforeLean = lean
    const loaded = liftOverKnee * sight
    const wall = this.jamb
    const outside = loaded ? wall.x * cs - wall.z * sn : 0
    const front = loaded ? wall.x * sn + wall.z * cs : 0
    const leftWall = ease((-outside - .78) / .18)
    const bowLoad = loaded * ease((front + .65) / .55)
    if (bowLoad > 0) {
      const shift = (.052 + .216 * Math.max(0, front) + .1 * leftWall +
        .14 * Math.max(0, -outside * front)) * bowLoad
      center -= outside * shift
      lean = clamp(lean - front * shift, -.35, .38)
    }
    const pelvis = .46 * center - .062 * acrossStep * tail
    // Let the planted heel pull the pelvis down on a wide cut or stop.
    // A clamped knee alone would leave the shin stretching to the ankle.
    if (!death) {
      const hipX = Math.cos(a.yaw + hipTurn) * 0.108
      const hipZ = -Math.sin(a.yaw + hipTurn) * 0.108
      for (const foot of this.walk.boots) {
        const ankle = plant ? foot.side === plant.side ? plant.ankle : plant.free : foot.position(alpha)
        const dx = (ankle.x - a.x) / s - pelvis * cs - foot.side * hipX
        const dz = (ankle.z - a.z) / s + pelvis * sn - foot.side * hipZ
        const rise = Math.sqrt(Math.max(0.25, 0.87 ** 2 - dx * dx - dz * dz))
        hips = Math.min(hips, (ankle.y - elevation) / s + rise - 0.014 * foot.side * swing)
      }
    }
    const chest = hips + Math.min(.561 - .036 * moving - .241 * fall, Math.sqrt(.566 ** 2 - lean * lean))
      + .009 * braceWind - .043 * Math.max(-.21, tail) - .021 * coil * free
    const bandColor = !a.id && assassin ? 0x771a2c : scarves[a.id],
      dye = livery[a.id]

    const high = chest + 0.068
    const spine = new Spine(
      p(pelvis, hips, 0),
      p(center, chest, lean),
      s,
      a.yaw + hipTurn,
      a.yaw + twist,
      -.23 * slump - 1.32 * shift - side * 0.042 - 0.041 * swing + 0.053 * shoulder - 0.127 * lateral
        - 0.065 * support - 0.091 * drift - .082 * balance.roll * (1 - shoulder) - .161 * bank - .038 * poise - .012 * exhale +
        .034 * waveSide * braceWind + .157 * wallSide - .085 * redirect,
    )
    const belt = spine.at(0, 0.072, 0.01)
    // Send the posed silhouette to the local light. The left joint
    // of each pair occupies the odd slot, the right the next slot.
    lighting?.castJoint?.(a.id, 1, spine.upper)
    lighting?.castJoint?.(a.id, 2, belt)
    const arm = (j: number) => spine.at(j * fit.shoulder, .48, -j * .025 * shoulder)
    const againstWall = (point: Vector3, radius: number) => {
      const x = point.x - a.x,
        z = point.z - a.z
      if (this.maze && x * x + z * z > (a.radius - radius * s) ** 2) {
        const safe = moveCircle(this.maze, a, { x, z }, radius * s)
        point.x = safe.x
        point.z = safe.z
      }
      return point
    }
    const close = !a.id && distance < 0.45 * s

    const shadow = 1 - .55 * ease(elevation / 1.74)
    if (settle < 0.99)
      b.shadows.add(
        new Vector3(a.x, 0.008, a.z),
        1.13 * s * (1 - settle) * shadow,
        1,
        0.84 * s * (1 - settle) * shadow,
        0xffffff,
      )
    const { thighs, knees, ankles } = this
    for (let i = 0; i < 2; i++) {
      const foot = this.walk.boots[i]
      const j = foot.side
      const ground = plant ? j === plant.side ? plant.ankle : plant.free : foot.position(alpha)
      let ankle = ground
      if (!a.hp && this.lastHeight) ankle = new Vector3(ground.x, ground.y + elevation - this.lastHeight, ground.z)
      const trail = j !== this.collapseSide
      if (drop > 0) {
        const rest = p(0.142 * j, trail ? 0.193 : 0.103, trail ? -0.275 : 0.245)
        ankle = lerp(ankle, againstWall(rest, 0.2), drop)
      }
      const thigh = spine.at(j * 0.108, j * 0.014 * swing, 0)
      const pole = offset(side * 0.47 + j * 0.34 + Math.sin(hipTurn), 0.05, Math.cos(hipTurn) + 0.45 * jumpPose)
      if (plant) {
        pole.subtractInPlace(plant.normal.scale((j === plant.side ? .69 : .36) * plant.fold))
        pole.addInPlace(plant.exit.scale((j === plant.side ? -.24 : .39) * plant.fold))
      }
      const knee = hinge(thigh, ankle, pole, 0.445 * s, 0.429 * s)
      if (drop > 0) knee.y = Math.max(0.119 * s, knee.y)
      thighs[i] = thigh
      knees[i] = knee
      ankles[i] = ankle
    }
    if (!death) clearKnees(thighs, knees, ankles, s)
    if (plant && this.maze) {
      for (let i = 0; i < 2; i++) guardHinge(this.maze, a, thighs[i], knees[i], ankles[i], .113 * s + padding)
    }
    for (let i = 0; i < 2; i++) {
      const foot = this.walk.boots[i]
      const j = foot.side
      const trail = j !== this.collapseSide
      const ankle = ankles[i]
      const anklePitch = foot.pitch(alpha) * (1 - drop) + (trail ? 0.7 : 0) * drop
      const heading = foot.heading(alpha)
      const toe = plant && j === plant.side ? plant.toe : Quaternion.RotationYawPitchRoll(heading, anklePitch, 0)
      limbs.leg(a, j, thighs[i], knees[i], ankle, toe, s)
      lighting?.castJoint?.(a.id, 3 + i, thighs[i])
      lighting?.castJoint?.(a.id, 5 + i, knees[i])
      lighting?.castJoint?.(a.id, 7 + i, ankle)
      lighting?.reflectStep?.(a.id, j, ankle)
      const contact = (1 - settle) * (1 - ease((ankle.y / s - 0.1) / 0.172))
      if (contact > 0.01)
        b.shadows.add(
          { x: ankle.x + Math.sin(heading) * 0.042 * s, y: 0.009, z: ankle.z + Math.cos(heading) * 0.042 * s },
          0.39 * s * contact,
          1,
          0.53 * s * contact,
          0xffffff,
          Quaternion.RotationYawPitchRoll(heading, 0, 0),
        )
    }
    coat.drape(a, belt, knees, s, hipTurn, t, dt, this.maze, thighs)
    coat.doublet.skin(a.id, spine, 0.023 * breath, shoulder, wince, a.role)

    // Tie the two tails into the nape. Using the shoulder frame for
    // the knot would carry it in front of the eyes during a full draw.
    const neckRoot = assassin ? p(center - .098, high + .026, lean - .103) :
      p(center + .026 - .028 * shoulder, high + .014 - .006 * shoulder, lean - .112 - .014 * shoulder)
    limbs.waist(a, belt, hipTurn, s)
    const band = limbs.baldric(a, coat.doublet, spine)
    b.cut.add(spine.at(0.12, 0.089, -0.089), 0.063 * s, 0.057 * s, 0.017 * s, bronze, rot(hipTurn - 0.55))
    // A buckle follows the ellipse of the leather cinch. Offset the
    // latch by temperament so the scout's pouch leaves the clasp clear.
    if (!close) {
      const bias = fit.hunter ? -.021 : fit.scout ? .039 : .006
      const half = fit.hunter ? .054 : .043
      const metal = fit.scout ? 0xb58754 : bronze
      const cinch = rot(hipTurn)
      const seat = (x: number, y: number, raised = 0) => {
        const z = .137 * Math.sqrt(1 - ((x + bias) / .186) ** 2) + .004 + raised
        return new Vector3((x + bias) * s, y * s, z * s).applyRotationQuaternionInPlace(cinch).addInPlace(belt)
      }
      const l = seat(-half, 0), r = seat(half, 0)
      for (const sign of [-1, 1]) {
        const end = seat(half * sign, .037)
        const midpoint = seat(0, .037 * sign)
        b.brass.link(end, seat(half * sign, -.037), .009 * s, metal)
        b.brass.link(seat(-half, .037 * sign), midpoint, .008 * s, sign > 0 ? gilt : metal)
        b.brass.link(midpoint, seat(half, .037 * sign), .008 * s, metal)
        b.rivet.add(seat(sign * (half + .023), 0), .012*s, .012*s, .012*s, metal)
      }
      b.brass.link(l, seat(.012, .003, .008), .007*s, metal)
      b.brass.link(seat(.012, .003, .008), r, .007*s, gilt)

      const stud = seat(.012, .003, .011)
      b.rivet.add(stud, .011*s, .011*s, .008*s, metal, cinch)
      for (const d of [.093, .11, .127]) b.rivet.add(seat(d, .003), .007*s, .007*s, .006*s, dark, cinch)

      // Lace the actual front panel instead of drawing an emblem over
      // its folds. The hunters use short leather toggles over the opening.
      const eye = coat.doublet.mesh.getScene().activeCamera?.position
      if (eye && (eye.x - a.x) ** 2 + (eye.z - a.z) ** 2 < 64 &&
          (eye.x - a.x) * sn + (eye.z - a.z) * cs > -.3) {
        const slot = band.socket(10, 5)
        const axis = band.socket(11, 5).subtract(band.socket(9, 5)).normalize()
        const normal = Vector3.Cross(band.socket(10, 8).subtract(band.socket(10, 0)), axis).normalize()
        const cross = Vector3.Cross(axis, normal).normalize()
        const mount = (x: number, y: number) => slot.add(cross.scale(x*s)).addInPlace(axis.scale(y*s))
          .addInPlace(normal.scale(.008*s))
        const corners = [mount(-.027, -.026), mount(.027, -.026), mount(.027, .026), mount(-.027, .026)]
        for (let i = 0; i < 4; i++) b.brass.link(corners[i], corners[(i+1)%4], .006*s, bronze)
        b.brass.link(mount(0, -.026), mount(0, .012), .005*s, gilt)
        const point = (row: number, col: -1 | 0 | 1, h: number) => coat.doublet.fastening(a.id, row, col, spine, h)
        const cord = assassin ? 0x6e5650 : fit.scout ? 0xb49d73 : 0x927554
        for (let row = 1; row < 4; row++) {
          const left = point(row, -1, .004), right = point(row, 1, .004)
          for (const knot of [left, right]) b.rivet.add(knot, .009*s, .009*s, .009*s, metal)
          if (fit.hunter && !assassin) {
            const mid = point(row, 0, .009)
            b.hide.link(left, mid, .012 * s, dark)
            b.brass.link(mid, right, .007 * s, bronze)
          } else if (row < 3) {
            const mid = lerp(point(row, 0, .009), point(row + 1, 0, .009), .5)
            b.hide.link(left, mid, .0042 * s, cord)
            b.hide.link(mid, point(row + 1, 1, .004), .0042 * s, cord)
            mid.addInPlace(offset(0, 0, .004 * s))
            b.hide.link(right, mid, .0042 * s, cord)
            b.hide.link(mid, point(row + 1, -1, .004), .0042 * s, cord)
          }
        }
      }
    }
    const pouch = spine.at(-0.157, 0.048, -0.103)
    const flap = rot(hipTurn + 0.53, -0.09, 0.08)
    const atPouch = (x: number, y: number, z: number) =>
      new Vector3(x * s, y * s, z * s).applyRotationQuaternionInPlace(flap).addInPlace(pouch)
    b.glove.add(pouch, 0.136 * s, 0.166 * s, 0.099 * s, dark, flap)
    b.hide.add(atPouch(0, 0.033, -0.008), 0.14 * s, 0.048 * s, 0.104 * s, leather, flap)
    b.hide.add(atPouch(0, 0.007, -0.008), 0.142 * s, 0.009 * s, 0.108 * s, dark, flap)
    b.rivet.add(atPouch(0, 0.006, -0.063), 0.019 * s, 0.019 * s, 0.009 * s, bronze, flap)
    const nod = ease((death - .206) / .35)
    const head = p(
      center + .047 * slump + .047 * acrossStep * lookAhead - .012 * poise,
      high + .139 - .043 * nod - .045 * lookAhead,
      lean + .013 + .164 * nod + .041 * forwardStep * lookAhead - .005 * exhale,
    )
    lighting?.castJoint?.(a.id, 0, head)
    const look = rot(
      -.16 * slump + .38 * turn - 0.07 * shoulder + 0.105 * lateral + (a.id ? search : 0) +
        .034 * waveSide * braceWind,
      -a.pitch * 0.68 + 0.092 + 0.77 * nod + .094 * buckle + .155 * depth - 0.056 * carriage * rest
        - .05 * jumpPose * leap.ascent + .08 * landing + (.077 * skull + .134 * coil - .061 * stop) * (1 - shoulder) +
        .045 * braceWind - .013 * exhale,
      0.057 * side - 0.11 * lateral - shift - .19 * slump + .028 * balance.roll + .057 * bank + .016 * poise,
    )
    const fitScarf: ScarfFit = { hip: belt, chest: spine.upper, head, wave }
    let fasten: ((tilt: Quaternion) => void) | undefined
    if (!close) {
      drawCowl(b, a, head, look, s * (assassin ? .754 : .727), dye, bandColor)
      // Read a rival's play style at range, before their nameplate is legible.
      // Hunters wear a feathered crest and layered shoulder armour. Scavengers
      // carry a leather-bound travel roll and a second pouch at the hip.
      const hunter = fit.hunter && !assassin, scout = fit.scout && !assassin
      if (scout) {
        const pack = p(center + 0.17, hips + 0.05, -0.01)
        b.glove.add(pack, 0.153 * s, 0.221 * s, 0.196 * s, leather, rot(0.33))
        b.cut.add(p(center + 0.21, hips + 0.056, 0.067), 0.044 * s, 0.046 * s, 0.015 * s, bronze, rot(0.45))
        const left = againstWall(spine.at(-0.23, 0.04, -0.243), 0.084)
        const right = againstWall(spine.at(0.236, 0.04, -0.243), 0.084)
        const roll = (u: number) => lerp(left, right, (u + 0.23) / 0.466)
        b.hide.link(left, right, 0.145 * s, a.id === 6 ? 0x784332 : 0x655132)
        for (const side of [-1, 1]) {
          b.hide.link(roll(side * 0.135), roll(side * 0.159), 0.159 * s, dark)
          b.brass.link(roll(side * 0.134), roll(side * 0.142), 0.163 * s, bronze)
        }
      }
      // The rising bow arm pulls the collar away from the lower bowstring.
      // Compress the return against the neck before the nock reaches it.
      const collar = p(center - .041 * shoulder, high + (hunter ? .034 : .022) - .017 * shoulder, lean - .012 - .019 * shoulder)
      lighting?.reflectNeck?.(a.id, collar, s)
      const wrap = (assassin ? .688 : hunter ? .978 : scout ? .76 : .788) * (1 - .132 * shoulder)
      b.neck.add(
        collar,
        1.22 * s * wrap,
        (assassin ? .705 : hunter ? 1.08 : .816) * (1 - .093 * shoulder) * s,
        1.27 * s * wrap,
        bandColor,
        rot(-.176 + twist * .23, .073 + .55 * fall, -.14 - .042 * swing),
      )
      if (assassin) scabbards(b, spine, againstWall, wince)
      else {
      // Frame the quiver and its fittings from the same two sockets. The tube
      // spans a twisting torso, so neither hip yaw nor shoulder yaw is enough.
      const kit = cases[a.id]
      const base = againstWall(spine.at(0.146, 0.036, -0.212), 0.098)
      const lip = againstWall(spine.at(-0.132, 0.48, -0.274 - 0.024 * shoulder), 0.098)
      const axis = lip.subtract(base).normalize()
      const back = perpendicular(axis, offset(-Math.sin(twist * 0.6), 0, -Math.cos(twist * 0.6)))
      const across = Vector3.Cross(back, axis)
      const onTube = (t: number, angle: number, r: number) =>
        lerp(base, lip, t)
          .addInPlace(back.scale(Math.cos(angle) * r * s))
          .addInPlace(across.scale(Math.sin(angle) * r * s))
      const saddle = (angle: number) => onTube(0.5, angle, 0.094)
      // Attach after solving the right elbow. The shoulder plate and
      // the tongue of the sling must roll together during a release.
      fasten = (tilt: Quaternion) => {
        // A 68 mm leather sling rides around the cinch and turns over the
        // shoulder. Fix both halves to the cinch with a pair of brass studs.
        const shoulderPos = arm(1)
        // The sling stays taut across the back. Only its cut end follows
        // the moving cap. Rotating the whole saddle with a raised elbow
        // would pull the leather inside the shoulder blade.
        const saddleFrame = rot(twist, .1, -.25)
        const onCap = (x: number, y: number, z: number, frame = saddleFrame) =>
          new Vector3(x, y, z)
            .scaleInPlace(s * (scout ? .794 : .852))
            .applyRotationQuaternionInPlace(frame)
            .addInPlace(shoulderPos)
        const path = [
          spine.at(-0.15, 0.061, -0.078),
          spine.at(-0.144, 0.129, -0.137),
          spine.at(-0.1, 0.172, -0.236),
          saddle(-0.9),
          saddle(-0.46),
          saddle(0),
          saddle(0.46),
          saddle(0.9),
          spine.at(.124 * fit.chest, .374, -.212 - .035 * shoulder),
          onCap(-.044, .024, hunter ? -.14 : -.135),
          onCap(-.036, .084, -.091),
          // The last pair of rivets seats on the crown. Bury the full
          // width of the cut end inside the shell, including on scouts.
          onCap(-.034, .103, -.027),
          onCap(-.031, .036, .044, tilt),
        ]
        const towardNeck = new Vector3(-1, 0, 0).applyRotationQuaternionInPlace(saddleFrame)
        const { buckle, tongue, rivets } = limbs.harness(a, path, axis, towardNeck, s)
        for (let i = 0; i < 4; i++) {
          b.brass.link(buckle[i], buckle[(i + 1) % 4], 0.009 * s, i % 2 ? kit.trim : gilt)
          b.rivet.add(buckle[i], 0.011 * s, 0.011 * s, 0.011 * s, bronze)
        }
        b.brass.link(tongue[0], tongue[1], 0.006 * s, gilt)
        for (const stud of rivets) b.rivet.add(stud, 0.012 * s, 0.012 * s, 0.012 * s, gilt)
      }
      b.quiver.link(base, lip, 0.16 * s, kit.leather)
      b.hide.link(lerp(base, lip, 0.412), lerp(base, lip, 0.588), 0.174 * s, dark)
      for (const [r, width, diameter, tint] of [
        [0.012, hunter ? .059 : .021, 0.171, kit.trim],
        [hunter ? .081 : .042, 0.01, 0.167, scout ? leather : gilt],
        [0.094, 0.018, 0.168, dark],
        [0.41, 0.01, 0.18, bronze],
        [0.58, 0.01, 0.18, bronze],
        [0.855, hunter ? .036 : .018, 0.179, a.id ? kit.trim : gilt],
      ]) {
        b.brass.link(lerp(base, lip, r), lerp(base, lip, r + width), diameter * s, tint)
      }
      // Hunters wear a double chevron, travelling cases are laced shut.
      // Keep the inlay inside the existing rim clearance, even at a wall.
      if (hunter) {
        for (const height of [.675, .766]) {
          const tip = onTube(height + .057, 0, .087)
          for (const side of [-1, 1])
            b.brass.link(onTube(height - .018, side * .56, .087), tip, .011 * s, kit.trim)
        }
      } else if (scout) {
        for (const side of [-1, 1]) {
          const from = onTube(.63, side * .38, .086)
          const to = onTube(.82, -side * .38, .086)
          const mid = onTube(.725, 0, .087 + side * .003)
          b.hide.link(from, mid, .01 * s, 0xe5c397)
          b.hide.link(mid, to, .01 * s, 0xe5c397)
          for (const eyelet of [from, to]) b.rivet.add(eyelet, .016*s, .016*s, .016*s, kit.trim)
        }
      } else {
        const top = onTube(.805, 0, .087), bottom = onTube(.635, 0, .087)
        for (const sign of [-1, 1]) {
          const wing = onTube(.72, .38 * sign, .087)
          b.brass.link(top, wing, .005 * s, kit.trim)
          b.brass.link(bottom, wing, .005 * s, kit.trim)
        }
        b.rivet.add(onTube(.72, 0, .085), .022 * s, .022 * s, .022 * s, gilt)
      }
      for (const angle of [-1.46, -0.83, -0.21, 0.41, 1.04, 1.67])
        b.rivet.add(onTube(0.91, angle, 0.086), 0.009 * s, 0.009 * s, 0.009 * s, bronze)
      // Pack the shafts in the local plane of the mouth. The bundle tips
      // together at a wall, retaining the spacing between individual nocks.
      const guide = againstWall(lip.add(axis.scale(0.247 * s)), 0.121)
      // Let the bundle tilt upright as stone limits its horizontal reach.
      // Otherwise the shortest vanes can sink into the rim on a hard turn.
      const rise = (0.247 * s) ** 2 - (guide.x - lip.x) ** 2 - (guide.z - lip.z) ** 2
      if (rise > 0) guide.y = Math.max(guide.y, lip.y + Math.sqrt(rise))
      fitScarf.quiver = { foot: base, rim: lip, nock: guide }
      const depth = Vector3.Distance(lip, base) * 0.122
      for (const [x, z, exposed, roll, tint] of arrows) {
        const transverse = across.scale(x * s).addInPlace(back.scale(z * s))
        const exit = lip.add(transverse)
        const sway =
          (0.0055 * moving * Math.sin(stride * 2 + roll * 0.34) - 0.009 * wince + 0.004 * recoil
           - .012 * bank * exposed / .247) * s
        const nock = guide
          .add(axis.scale((exposed - 0.247) * s))
          .addInPlace(transverse.scale(1.46))
          .addInPlace(across.scale(sway))
        const along = nock.subtract(exit).normalize()
        const shaft = exit.subtract(along.scale(depth / Math.max(0.45, Vector3.Dot(axis, along))))
        b.timber.link(shaft, nock, 0.0094 * s, 0x9c622f)
        feathers(
          b,
          nock.subtract(along.scale(0.165 * s)),
          nock.subtract(along.scale(0.031 * s)),
          s,
          a.id && x < 0 ? kit.vane : tint,
          roll,
        )
        // Dark serving, a narrow brass binding and the split horn nock.
        b.hide.link(nock.subtract(along.scale(0.022 * s)), nock, 0.011 * s, dark)
        b.brass.link(
          nock.subtract(along.scale(0.012 * s)),
          nock.subtract(along.scale(0.008 * s)),
          0.012 * s,
          bronze,
        )
        const notch = across.scale(Math.cos(roll)).addInPlace(back.scale(Math.sin(roll)))
        for (const sign of [-1, 1]) {
          const side = notch.scale(sign * 0.0034 * s)
          b.timber.link(
            nock.add(side),
            nock.add(side).addInPlace(along.scale(0.009 * s)),
            0.0046 * s,
            0xb28754,
          )
        }
      }
      }
    }

    scarf.update(a, neckRoot, bandColor, dt, !close, s, assassin ? 0 : twist, fitScarf)

    // The second, thinner lame rides on the upper arm. The same shoulder
    // socket sets the position of the compressed fabric below its rim.
    const lowerGuard = !close && fit.hunter && !assassin
    const sleeve = (j: number, upper: Vector3, elbow: Vector3, hand: Vector3, axis: Vector3,
      forward?: Vector3, wrist?: Vector3) => {
      if (!close) {
        const hunter = fit.hunter && !assassin, scout = fit.scout && !assassin
        let tilt = rot(twist, 0.1, -j * 0.25)
        // Allow the wool a little movement inside the turned rim. Beyond
        // that clearance the arm carries the plate with it. A fixed cap
        // on the string side exposed the sleeve through the top on release.
        const resting = Vector3.Down().applyRotationQuaternionInPlace(tilt)
        const along = elbow.subtract(upper).normalize()
        const angle = Math.acos(clamp(Vector3.Dot(resting, along), -1, 1))
        const clearance = hunter ? .208 : .106
        if (angle > clearance) {
          const joint = Quaternion.Identity()
          Quaternion.FromUnitVectorsToRef(resting, along, joint)
          const turn = Quaternion.Slerp(Quaternion.Identity(), joint, 1 - clearance / angle)
          tilt = turn.multiply(tilt)
        }
        if (j === 1) fasten?.(tilt)
        const size = s * (assassin ? j > 0 ? .825 : .867 : scout ? .794 : .852)
        // Broader on the free arm, leaving the harness shoulder and
        // its rivet line in the original socket.
        const flare = j < 0 ? pose.roll * .35 + (a.id || assassin ? 0 : .107) : 0
        const width = size * (hunter ? 1.11 : 1) * (1 + flare)
        const depth = size * (hunter ? 1.045 : 1) * (1 - flare * .42)
        const base = assassin ? 0x36282e : hunter ? (a.id === 1 ? 0x62504c : 0x52565d) : scout ? 0x67472e : 0x39302e
        b.pauldron.add(upper, width, size, depth, base, tilt)
        for (const point of rivetSeats) {
          const centre = new Vector3(j * point.x * width, point.y * size, point.z * depth)
            .applyRotationQuaternionInPlace(tilt)
            .addInPlace(upper)
          const r = (point === rivetSeats[3] ? .014 : .0084) * size
          b.rivet.add(centre, r, r, r, bronze)
        }
        if (!a.id && (!assassin || j < 0)) {
          let previous: Vector3 | undefined
          for (const point of pauldronRim) {
            const lip = new Vector3(j * point.x * width * 1.013, point.y * size, point.z * depth * 1.013)
              .applyRotationQuaternionInPlace(tilt).addInPlace(upper)
            if (previous) b.brass.link(previous, lip, .0028 * s, gilt)
            previous = lip
          }
        }
        if (hunter) {
          const boss = upper.add(new Vector3(0, 0.093 * s, 0).applyRotationQuaternionInPlace(tilt))
          b.rivet.add(boss, 0.032 * s, 0.016 * s, 0.029 * s, bronze, tilt)
        }
      }
      if (lowerGuard) {
        const y = upper.subtract(elbow).normalize()
        const x = perpendicular(y, offset(Math.cos(twist), 0, -Math.sin(twist)))
        const q = Quaternion.RotationQuaternionFromAxis(x, y, Vector3.Cross(x, y))
        b.pauldron.add(lerp(upper, elbow, .242), .804 * s, .492 * s, .822 * s, 0x514135, q)
      }
      const easeGrip = assassin || j > 0 ? 0 : shoulder * (.28 + .72 * this.lastPull) *
        (1 - .52 * recoil) * (1 - .42 * evade)
      limbs.arm(a, j, upper, elbow, hand, axis, s, lowerGuard, forward, wrist, easeGrip)
      const side = j < 0 ? 0 : 1
      lighting?.castJoint?.(a.id, 9 + side, upper)
      lighting?.castJoint?.(a.id, 11 + side, elbow)
      lighting?.castJoint?.(a.id, 13 + side, hand)
    }
    const braceFall = (hand: Vector3, upper: Vector3, j: number) => {
      const leading = j === this.collapseSide
      const reach = leading ? .47 : .24
      const target = againstWall(p(j * .32, leading ? .092 : .213, reach), .1)
      const weight = leading ? ease((death - .14) / .26) : ease((death - .225) / .31)
      Vector3.LerpToRef(hand, reachable(upper, target, .666 * s), weight, hand)
    }
    if (assassin) {
      // Dual daggers stance with alternating left/right slash arcs and torso follow-through.
      const { wind, arc, lift, brace, recover, recoil } = stroke
      for (const j of [-1, 1]) {
        const upper = arm(j)
        // Match the forward left guard in the close camera.
        const parry = j < 0 ? 1 - brace : 0
        let hx = center + j * 0.405 + 0.035 * parry
        let hy = chest - 0.135 + 0.051 * j * weight - 0.046 * parry
        let hz = lean + 0.31 + j * 0.082 * swing + 0.083 * parry
        let dirX = j * 0.36 + 0.13 * parry
        let dirY = 0.61 - 0.12 * parry
        let dirZ = 0.72 + 0.09 * parry
        // The blade-carrying wrist counterbalances the driving knee. The
        // armed shoulder stops pumping as the stroke takes the load.
        hy -= j * .042 * reach
        hz += j * .075 * reach
        dirY -= j * .13 * reach
        dirZ += j * .104 * reach
        // Hold the parrying blade out front and keep the dominant wrist
        // high beside the ribs. Both arms release into the original cut.
        hx -= j * .043 * forwardGuard
        hy += (j > 0 ? .108 : -.068) * forwardGuard
        hz += (j > 0 ? -.077 : .105) * forwardGuard
        dirX += (j > 0 ? -.27 : .11) * forwardGuard
        dirY += (j > 0 ? .19 : -.12) * forwardGuard
        const breathLift = (j > 0 ? .011 : .017) * exhale
        hx += .016 * j * exhale - .021 * poise
        hy += .017 * j * poise + breathLift
        hz -= .024 * j * poise + breathLift
        dirX += .057 * poise - j * .028 * exhale
        dirY += .056 * j * exhale + .025 * poise
        if (j === this.slashSide) {
          hx += j * (0.128 * wind - 0.74 * arc + 0.037 * recoil)
          hy += 0.143 * wind + 0.058 * lift - 0.13 * arc + 0.034 * recoil - 0.061 * recover
          hz += -0.07 * wind + 0.21 * arc + 0.126 * lift - 0.078 * recoil - 0.036 * recover
          dirX += j * (0.18 * wind - 1.29 * arc + 0.14 * recoil - 0.17 * recover)
          dirY += 0.16 * wind - 0.61 * arc - 0.31 * lift + 0.18 * recoil
          dirZ += 0.2 * arc + 0.19 * lift
          // Change the plane of the cut without shifting the blade clock.
          const path = this.cutPlane
          hy += path * (.084 * arc + .036 * lift - .028 * recover)
          hz -= path * (.031 * wind + .027 * arc)
          dirY += path * (.12 * lift + .177 * arc - .062 * recover)
        } else {
          hx += j * (0.06 * brace + 0.061 * chamber)
          hy += -0.05 * brace + 0.078 * chamber + .024 * recoil - .029 * this.cutPlane * brace
          hz -= 0.09 * brace + 0.048 * chamber
          dirX += j * 0.124 * chamber
        }
        hx += j * 0.11 * jumpPose
        hy += 0.12 * jumpPose - 0.07 * landing
        hz += 0.02 * jumpPose + 0.04 * landing
        dirX += j * 0.12 * jumpPose
        dirY += 0.15 * jumpPose
        dirZ += 0.05 * jumpPose
        // Sweep both blades behind a lateral burst. The striking arm is
        // released the instant a slash begins, including a held chain.
        const armLoad = glove + j * .31 * (torso - glove)
        const trailing = armLoad * (1 - brace)
        const sweep = (armLoad - torso) * (1 - brace)
        const catchUp = coil * (1 - brace)
        hx -= .153 * bank * (1 - brace) + acrossStep * (.11 * sweep - .115 * catchUp)
        hy -= .115 * trailing + .068 * sweep + (.041 - .015 * j) * catchUp
        hz -= (.086 + .135 * forwardStep) * trailing - .083 * forwardStep * catchUp
        dirX -= .291 * acrossStep * (trailing - .78 * catchUp)
        dirY -= .31 * trailing + .14 * sweep - .12 * catchUp
        const intended = p(hx, hy, hz)
        if (this.maze) {
          const safe = moveCircle(this.maze, a, { x: intended.x - a.x, z: intended.z - a.z }, .12 * s + padding)
          intended.x = safe.x
          intended.z = safe.z
        }
        const hand = reachable(upper, intended, 0.65 * s)
        if (fall > 0) braceFall(hand, upper, j)
        const direction = offset(dirX, dirY, dirZ).normalize()
        const probe = padding && plant ? hand.add(plant.normal.scale(padding)) : hand
        let bladeDir = this.maze ? guardBlade(this.maze, probe, direction, 0.45 * s) : direction
        const gripForward = offset(0, -.8, 1)
        const transverse = Vector3.Cross(bladeDir, gripForward).normalize()
        const back = Vector3.Cross(transverse, bladeDir)
        const wrist = reachable(upper, hand.add(transverse.scale(.041 * j * s))
          .subtractInPlace(back.scale(.025 * s)), .666 * s)
        const pole = offset(j * 0.55, -0.85, -0.55)
        const elbow = hinge(upper, wrist, pole, 0.328 * s, 0.342 * s)
        if (this.maze && a.hp) guardElbow(this.maze, a, upper, elbow, wrist, s, padding)
        if (fall > 0) elbow.y = Math.max(elbow.y, 0.133 * s)
        sleeve(j, upper, elbow, hand, bladeDir, gripForward, wrist)
        if ((!close || !a.hp) && death <= .55) {
          let grip = hand
          let flat = 0
          const release = Math.max(j > 0 ? .034 : .053, j === this.slashSide ? .113 - (strokeAge - death) : 0)
          if (!a.hp && death >= release) {
            const drop = this.drops[Number(j > 0)] ??=
              new DaggerDrop(hand, bladeDir, a.yaw, j, release, this.vx, this.vz)
            drop.sample(death, a, this.maze)
            grip = drop.grip
            bladeDir = drop.axis
            flat = ease((death - release) / (drop.contact - release))
            const contact = (1 - ease((grip.y - .026) / .26)) * (1 - ease((death - .42) / .045))
            if (contact > .01) b.shadows.add(
              { x: grip.x + .159 * bladeDir.x, y: .008, z: grip.z + .159 * bladeDir.z },
              .124 * contact, 1, .62 * contact, 0xffffff,
              Quaternion.RotationYawPitchRoll(Math.atan2(bladeDir.x, bladeDir.z), 0, 0),
            )
          }
          const bladeSide = perpendicular(bladeDir, offset(j * 0.2 * (1 - flat), 1, -0.45 * (1 - flat)))
          const bladeUp = Vector3.Cross(bladeSide, bladeDir).normalize()
          const q = Quaternion.RotationQuaternionFromAxis(bladeSide, bladeDir, bladeUp)
          const hiltBase = grip.subtract(bladeDir.scale(0.11 * s))
          const guardPos = grip.add(bladeDir.scale(0.055 * s))
          const tipPos = grip.add(bladeDir.scale(0.45 * s))
          if (j === this.slashSide && strokeAge >= 0 && strokeAge < 0.18) {
            this.bladePath?.record(stroke.cut, tipPos, guardPos)
          }
          // Leather-wrapped hilt, brass pommel & crossguard, forged diamond blade.
          b.hide.link(hiltBase, guardPos, 0.026 * s, 0x4a291d)
          b.rivet.add(hiltBase, 0.017 * s, 0.017 * s, 0.017 * s, gilt, q)
          const wing = bladeUp.scale(0.068 * s)
          b.brass.link(guardPos.subtract(wing), guardPos.add(wing), 0.014 * s, gilt)
          b.brass.link(guardPos.subtract(bladeDir.scale(0.008 * s)), guardPos.add(bladeDir.scale(0.014 * s)), 0.03 * s, bronze)
          b.blade.add(guardPos, 1.0 * s, 0.395 * s, 1.0 * s, 0xeef5ff, q)
          if (a.claw) {
            b.glints.link(guardPos.add(bladeDir.scale(0.05 * s)), tipPos, 0.007 * s, 0xff4932)
            b.glints.add(tipPos, 0.016 * s, 0.022 * s, 0.016 * s, 0xff5a36)
          }
        }
      }
      return
    }

    // Tilt the bow in its own plane. The grip, nock and arrow share the same pitch.
    // Probe the volume occupied by the upper bow limb, not just the arrow
    // origin. Tuck the arm on approach, with a slower return in free space.
    if (this.maze) {
      const probe = p(0.59, 1.55, 1.02)
      const hit = sweep(this.maze, p(0, 1.55, 0), probe, [], -1, 0.08 * s)
      const proximity = hit ? 1 - ease(Math.hypot(hit.point.x - a.x, hit.point.z - a.z) / s - 0.2) : 0
      this.tuck = Math.max(proximity, this.tuck * Math.exp(-dt * 10))
    }
    // The same nock and grip drive both arms. Let the wrist settle
    // against the ribcage as the archer relaxes, then recover the exact
    // ballistic direction when drawing, including the short-shot pose.
    const loose = rest * (1 - this.tuck)
    const cradle = pose.cradle * loose
    const flex = a.id ? .038 * Math.sin(t * 1.8 + a.id * 1.71) * planted : -.018 * poise + .011 * exhale
    const liftBow = shift + 0.205 * guard + rest * (0.134 * carriage + 0.022 * breath)
    // Carry the lower horn out of the leg's path before contact, then
    // let the shooting stance take over as soon as the string loads.
    const loft = (1 - sight) * liftOverKnee
    const aim = (a.pitch * sight - .29 * (1 - sight) + liftBow - .05 * follow + 0.32 * loft) * (1 - this.tuck)
    const crestTuck = a.y > 0 ? ease((a.y + MUZZLE_HEIGHT * s - launchCeiling + 1.12) / 1.12) : 0
    const slope = aim - Math.max(0, aim) * crestTuck
    // Set the nock alongside the cheek. At high elevation the arrow
    // runs over the return of the scarf, so open the draw elbow out.
    const cheek = .19 - (.074 + .246 * Math.max(0, slope)) * shoulder
    const dir = offset(a.id ? (pose.roll - .32) * loose : cheek, Math.sin(slope), Math.cos(slope)).normalize()
    const contactSide = .055 + .104 * Math.abs(Math.sin(slope)) + (fit.hunter ? .019 : 0)
    const intendedGrip = p(
      beforeCenter + (a.id ? .096 : .217) + cradle + flex + (a.id ? contactSide : -.049) * shoulder - this.tuck * 0.16,
      chest - .263 + cradle * .64 - flex * .28 + .366 * shoulder + Math.sin(slope) * (.47 + .253 * sight) - this.tuck * 0.18 + 0.111 * guard,
      beforeLean - .047 * reach +
        0.356 + 0.1 * guard +
        shoulder * (.438 - (.29 + .346 * sight) * (1 - Math.cos(slope))) -
        this.tuck * (0.119 + 0.25 * shoulder),
    )
    intendedGrip.addInPlace(
      offset(.02 * jumpPose * s, (.16 * jumpPose - .05 * landing) * s, -.04 * jumpPose * s),
    )
    if (loft) intendedGrip.addInPlace(offset(-0.3, 0.24, 0.31).scale(loft * s))
    // Preserve the string and both wrist constraints. A loaded draw
    // damps this pendulum before the grip moves to its shooting line.
    if (ready && (glove || coil)) {
      intendedGrip.addInPlace(offset(
        acrossStep * (.084 * coil - .103 * (glove - torso)),
        -.068 * glove - .089 * (glove - torso) - .054 * coil,
        forwardStep * (.063 * coil - .081 * (glove - torso)),
      ).scale(ready * s))
    }
    // Extend through the heel of the hand instead of bending the elbow
    // under load. Shared wrist reach retains a small natural flexion.
    intendedGrip.addInPlace(dir.scale(.066 * s * shoulder * (1 - this.tuck)))
    if (this.maze) {
      const safe = moveCircle(this.maze, a, { x: intendedGrip.x - a.x, z: intendedGrip.z - a.z }, .165 * s + (plant?.weapon ?? 0))
      intendedGrip.x = safe.x
      intendedGrip.z = safe.z
    }
    const cant = 0.41 + 1.65 * flex + ready * pose.cant - 0.11 * shoulder - 0.19 * carriage * rest - 0.132 * guard + 0.071 * follow
      + (.148 * glove - .215 * bank - .111 * acrossStep * (glove - torso - coil)) * ready
    const bowUp = offset(
      (cant + 0.62 * loft) * (1 - this.tuck),
      Math.cos(slope),
      -Math.sin(slope),
    ).normalize()
    if (this.maze && a.hp) clearMasonry(this.maze, a, intendedGrip, dir, bowUp, s, charge, plant?.weapon ?? 0, plant?.normal, loft)
    // On a loaded bow roll around the shaft. Both the launch line and
    // the length of the draw are fixed by the existing sight solution.
    const depthLimit = this.plane - (plant?.weapon ?? 0)
    if (bowLoad > 0) {
      const axis = Vector3.Cross(bowUp, dir).normalize()
      Vector3.CrossToRef(dir, axis, bowUp)
      const roll = (.339 - .53 * leftWall - .9 * dir.y) * bowLoad
      bowUp.scaleInPlace(Math.cos(roll)).addInPlace(axis.scale(Math.sin(roll)))
      const across = .51 * leftWall - .42 + .584 * dir.y
      const ahead = .15 * leftWall + .146 + .384 * Math.min(0, dir.y)
      const lift = .093 - .056 * leftWall - .843 * dir.y
      intendedGrip.addInPlace(offset(across, lift, ahead).scale(bowLoad * s))
      const u = Vector3.Dot(bowUp, wall), d = Vector3.Dot(dir, wall)
      const along = .714 - .464 * charge
      const reach = Math.max(d * along + .067 * u + .094, Math.abs(u) * .77 + .086,
        d * (along - .95) + .067 * u + .123)
      const shift = Vector3.Dot(intendedGrip, wall) + reach * s - depthLimit
      if (shift > 0) intendedGrip.subtractInPlace(wall.scale(shift))
    }
    // Mount the arrow on the outside of the 24 mm leather wrap.
    // Use the canted grip frame so the 7 mm shaft cannot sink through
    // the handle when the archer lowers the bow or pitches up.
    const shelf = Vector3.Cross(bowUp, dir).normalize()
    Vector3.CrossToRef(dir, shelf, bowUp)
    // Lower the whole assembly rather than bending the flying arrow down
    // from the face. Both wrists and the serving are solved after the move.
    if (a.y > 0) {
      const tip = intendedGrip.y + s * ((.714 - .464 * charge) * dir.y + .067 * bowUp.y + .033 * shelf.y)
      intendedGrip.y -= Math.max(0, tip - launchCeiling + .058)
    }
    // Retain the actual draw length across release. A tap has no stored
    // half-metre draw, and a full draw keeps the fingers beside the cheek
    // while the string snaps forward. Jump lift was already applied to grip.
    // A long pull follows the string past the cheek. On a tap the wrist
    // begins its return sooner. The next nock always closes on the clock.
    const load = this.lastPull
    const releaseLine = follow ? sway(this.shot, a.id) : 0
    const looseAt = .034 + .03 * load + .01 * releaseLine
    const relax = a.cooldown ? 1 - ease((COOLDOWN - a.cooldown - looseAt) / (COOLDOWN - looseAt)) : 0
    const after = dir.scale(-(.464 * this.lastPull * relax + .044 * recoil) * s)
    if (follow) after.addInPlace(offset(
      .016 + .018 * load + .012 * releaseLine,
      -.037 + .018 * load + .022 * releaseLine,
      -.011 * (1 + releaseLine) * load,
    ).scale(follow * s))
    const left = arm(-1), right = arm(1)
    const { grip, nock, release: releaseHand, bowWrist, drawWrist } =
      bowHands(left, right, intendedGrip, dir, bowUp, shelf, s, charge, after,
        bowLoad > .05 ? { head, wall, plane: depthLimit } : undefined)
    for (const j of [-1, 1]) {
      const upper = j === -1 ? left : right
      const hand = j === -1 ? grip : releaseHand
      if (fall > 0) braceFall(hand, upper, j)
      const wrist = fall > 0 ? undefined : j === -1 ? bowWrist : drawWrist
      const pole = j === -1 ? offset(-0.38, -1, 0.32) : offset(.72 - .21 * shoulder, -.95 + .789 * shoulder, -1.15)
      const elbow = hinge(upper, wrist ?? hand, pole, 0.328 * s, 0.342 * s)
      if (this.maze && a.hp) guardElbow(this.maze, a, upper, elbow, wrist ?? hand, s, padding)
      if (fall > 0) elbow.y = Math.max(elbow.y, 0.133 * s)
      sleeve(j, upper, elbow, hand, bowUp, dir, wrist)
    }
    // By .55s the rising dissolve has passed the flat bow, including
    // the darkest fragments along the irregular edge.
    if (close || death > .55) return
    if (!a.hp) {
      // Slip the unloaded bow out of the glove as the hands brace. Roll
      // the limbs flat before the grip strikes stone, then let it bounce.
      const release = ease((death - .095) / .295)
      const roll = ease((death - .045) / .269)
      const rebound = ease((death - .39) / .04) * (1 - ease((death - .43) / .065))
      const landing = p(.03, .036 + .032 * rebound, .63 + .06 * rebound)
      const dropped = lerp(grip, landing, release)
      Vector3.LerpToRef(bowUp, offset(.98, 0, .2), roll, bowUp).normalize()
      Vector3.LerpToRef(dir, offset(-.2, 0, .98), roll, dir).normalize()
      // Keep the lower horn off the ground during a crouch. At a wall
      // slide the loose bow back rather than shortening either limb.
      dropped.y = Math.max(dropped.y, s * (.032 + .77 * bowUp.y))
      if (this.maze) {
        for (const end of [-1, 1]) {
          const tip = dropped.add(bowUp.scale(.76 * end * s))
          const safe = againstWall(tip.clone(), .12)
          dropped.addInPlace(safe.subtractInPlace(tip))
        }
      }
      nock.copyFrom(dropped).subtractInPlace(dir.scale(.236 * s)).addInPlace(bowUp.scale(.067 * s))
      bowContact(b, dropped, bowUp, dir, s, death, this.maze)
      drawBow(b, dropped, nock, dir, bowUp, a, s)
      return
    }
    this.arrowTip = drawBow(b, grip, nock, dir, bowUp, a, s)
    if(this.arrowTip)this.arrowNock=nock
  }
}

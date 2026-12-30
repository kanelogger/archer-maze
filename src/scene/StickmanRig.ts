import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector'
import { COOLDOWN, JUMP_HEIGHT, MAX_CHARGE, RESPAWN, SPEEDS, STEP } from '../config/balance'
import { clamp } from '../core/math'
import type { Actor, GameEvent, Maze } from '../core/types'
import { moveCircle, sweep } from '../core/collision'
import { pauldronRim, rivetSeats, type Parts } from './Atelier'
import { scarves, type Scarf } from './Scarf'
import { bowContact, drawBow, feathers } from './Bow'
import { drawCowl } from './Cowl'
import { jumpSpeed } from '../core/Footing'
import { Footwork, STILL_HANDS, clearKnees, hinge, reachable } from './Footwork'
import { Balance } from './Balance'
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
  private slashTime = -10
  private bladePath?: BladePath
  private readonly drops: DaggerDrop[] = []
  private slashSide: -1 | 1 = 1
  private resistance = 0
  private contact?: number
  private walk: Footwork
  private readonly balance = new Balance()
  private readonly thighs: Vector3[] = []
  private readonly knees: Vector3[] = []
  private readonly ankles: Vector3[] = []
  private vx = 0
  private vz = 0
  private raised = 0
  private watch = 0
  private previousWatch = 0
  private scale = 1
  private tuck = 0
  private airMix = 0
  private airVy = 0
  private landAge = -1
  private wasAirborne = false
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
    this.walk.phase=phase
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
    this.hitHeight = hit ? clamp((hit.y / this.scale - 1.05) / .65, -1, 1) : 0
    const moment = hit ? (hit.z - event.z) * this.impulseX - (hit.x - event.x) * this.impulseZ : 0
    this.torque = .24 * clamp(moment / (.38 * this.scale), -1, 1)
    const across = this.impulseX * Math.cos(this.a.yaw) - this.impulseZ * Math.sin(this.a.yaw)
    this.collapseSide = Math.sign(across + this.torque) || (this.a.id % 2 ? -1 : 1)
  }

  slash(time: number, side: -1 | 1 = 1, resistance = 0, contact?: number) {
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
    if (a.hp && this.drops.length) this.drops.length = 0
    const norm = a.role === 'assassin' ? SPEEDS[0] : a.speed
    this.vx += (a.vx / norm - this.vx) * 0.34
    this.vz += (a.vz / norm - this.vz) * 0.34
    this.raised +=
      ((a.role === 'archer' && (a.charging || a.cooldown > 0.135) ? 1 : 0) - this.raised) * 0.245
    this.previousWatch = this.watch
    if (!a.hp || a.role !== 'archer') this.watch = 0
    else if (alert || a.charging || a.cooldown) this.watch += (1 - this.watch) * 0.218
    else this.watch *= patterns[a.id].hunter ? 0.962 : 0.934
    if (a.hp) this.scale += 0.15 * (a.scale - this.scale)
    if (a.invulnerable > 2.96) this.scale = a.scale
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
    lighting?: Pick<Lighting, 'reflectStep' | 'reflectNeck'>,
    visible = true,
  ) {
    const airborne = a.y > 0.001 && a.hp > 0
    if (this.wasAirborne && !airborne && a.hp) this.landAge = 0
    this.wasAirborne = airborne
    if (!a.hp) {
      this.airMix = 0
      this.airVy = 0
      this.landAge = -1
      this.wasAirborne = false
    } else {
      const rate = airborne ? 30 : 16
      this.airMix += ((airborne ? 1 : 0) - this.airMix) * (1 - Math.exp(-dt * rate))
      if (airborne) this.airVy += (clamp(a.vy / jumpSpeed, -1, 1) - this.airVy) * (1 - Math.exp(-dt * 18))
      else this.airVy *= Math.exp(-dt * 12)
      if (this.landAge >= 0) {
        this.landAge += dt
        if (this.landAge >= .26) this.landAge = -1
      }
    }
    const jumpPose = this.airMix
    const landing = this.landAge < 0 ? 0 : ease(this.landAge / .045) * (1 - ease((this.landAge - .06) / .15))
    const death = a.hp ? 0 : Math.max(0, RESPAWN - a.respawn - STEP * (1 - alpha))
    const cs = Math.cos(a.yaw),
      sn = Math.sin(a.yaw)
    const { x, z, turn, wince, buckle, height } = this.reaction(t - this.hurt)
    const lateral = x * cs - z * sn
    const depth = x * sn + z * cs
    const moving = Math.min(1, Math.hypot(this.vx, this.vz))
    const stride = this.walk.phaseAt(alpha)
    if (!a.id) {
      this.carry.stride = stride
      this.carry.moving = moving
      this.carry.lateral = lateral
      this.carry.depth = depth
    }
    this.arrowTip = undefined
    if (!visible || death > 0.82 || (!a.id && closeMix > 0 && a.hp)) {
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
    const strokeAge = assassin ? t - this.slashTime : -1
    const stroke = bladeStroke(strokeAge, this.resistance, this.contact)
    // The free wrist gathers for the opposite cut while the first arm
    // recovers. This only changes the guard, never queues another attack.
    const chamber = ease((strokeAge - .1) / .076) * (1 - ease((strokeAge - .179) / .071))
    const s = this.scale
    for (const part of Object.values(b)) {
      if (part !== b.shadows && part !== b.glints) part.slot = actorSlot(a.id)
    }
    const offset = (x: number, y: number, z: number) => new Vector3(x * cs + z * sn, y, z * cs - x * sn)
    const p = (x: number, y: number, z: number) =>
      offset(x, y, z).scaleInPlace(s).addInPlaceFromFloats(a.x, a.y, a.z)
    const rot = (yaw = 0, pitch = 0, roll = 0) => Quaternion.RotationYawPitchRoll(a.yaw + yaw, pitch, roll)
    const fwd = this.vx * sn + this.vz * cs,
      side = this.vx * cs - this.vz * sn
    const balance = this.balance.sample(alpha)
    const drift = balance.x * cs - balance.z * sn
    const surge = balance.x * sn + balance.z * cs
    const support = this.walk.supportAt(alpha)
    const strafe = clamp(side, -1, 1)
    // Rotate the pelvis toward the leading leg. Transfer weight onto the
    // planted foot and let the centre of mass rise during the flight.
    const swing = Math.sin(stride) * clamp(-fwd + 0.32 * side, -1, 1)
    const weight = Math.sin(stride - 0.53) * moving
    const shoulder = assassin ? 0 : this.raised
    const charge = a.charge / MAX_CHARGE
    const fit = patterns[a.id]
    const watch = this.previousWatch + (this.watch - this.previousWatch) * alpha
    const breath = Math.sin((a.id ? 2.46 + a.id * 0.073 : 2.68) * t + a.id * 2.39)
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
    const recoil = assassin ? 0 : clamp(1 - (t - this.shot) * 5, 0, 1)
    const lift = 0.042 * (moving - weight * weight) + 0.007 * breath
      - 0.085 * balance.dip - 0.023 * Math.abs(support)
    const forwardGuard = assassin ? (1 - stroke.brace) * (1 - fall) : 0
    const drawTurn = 1.39 * shoulder + .46 * forwardGuard
    // Draw the cutting shoulder back, then drive it across the torso.
    const slashTwist = (0.17 * stroke.wind - 0.61 * stroke.arc + 0.07 * stroke.recoil - 0.084 * chamber) * this.slashSide
    const carryTurn = 2.4 * shift + 0.21 * guard + 0.082 * carriage * rest + 0.25 * search - 0.063 * follow
    const twist = 0.65 * drawTurn - 0.155 * swing + 0.165 * lateral + slashTwist + carryTurn + turn - .21 * slump
      + balance.twist * (0.32 - 0.23 * shoulder) * (1 - 0.7 * stroke.arc) + 0.1 * strafe * ready
    const hipTurn = 0.18 * swing + .268 * shoulder + 0.35 * slashTwist + .23 * turn - .08 * slump
      + balance.twist * 0.85 + 0.6 * strafe + .15 * forwardGuard
    const crouch = bend + 0.013 * forwardGuard + 0.079 * stroke.brace + 0.019 * chamber + 0.027 * guard + (fit.scout ? 0.04 * rest : 0)
    // Bend the knees on a steep downhill aim so the new crown clears
    // the optical axis without steering the lens or the projectile.
    const lowAim = !assassin && a.hp ? ease((-a.pitch - .28) / .406) : 0
    const kneeDip = (.038 - .019 * height) * buckle + .085 * lowAim
    // Keep the hip and eye landmarks inside the 1.84 m capsule.
    // During a sprint the hips settle back over a bent supporting knee.
    let hips = .94 + lift - .106 * moving - .609 * drop - .032 * catchWeight - kneeDip - crouch
      - .16 * jumpPose - .24 * landing
    let center = .094 * slump + shift + side * 0.033 + 0.024 * weight + 0.086 * lateral - 0.052 * stroke.arc * this.slashSide
      + 0.078 * drift + 0.068 * support - .024 * forwardGuard
    const impulse =
      0.74 * bend +
      fwd * 0.105 +
      surge * 0.115 + .047 * forwardGuard +
      0.04 * shoulder -
      0.08 * recoil +
      (.095 + .027 * height) * depth +
      0.29 * fall +
      (assassin ? 0.09 * moving + 0.14 * stroke.brace + 0.082 * stroke.lift - 0.061 * stroke.recoil : 0)
    let lean = clamp(impulse, -0.3, 0.336)
    if (assassin && this.maze) ({ center, lean } = fitHarness(a, this.maze, center, lean))
    lean = clamp(
      lean +
        jumpPose * (.12 + .18 * Math.max(0, this.airVy) + .08 * Math.max(0, -this.airVy)) +
        .24 * landing,
      -0.32,
      0.4,
    )
    // Let the planted heel pull the pelvis down on a wide cut or stop.
    // A clamped knee alone would leave the shin stretching to the ankle.
    if (!death) {
      const hipX = Math.cos(a.yaw + hipTurn) * 0.108
      const hipZ = -Math.sin(a.yaw + hipTurn) * 0.108
      for (const foot of this.walk.boots) {
        const ankle = foot.position(alpha)
        const dx = (ankle.x - a.x) / s - 0.46 * center * cs - foot.side * hipX
        const dz = (ankle.z - a.z) / s + 0.46 * center * sn - foot.side * hipZ
        const rise = Math.sqrt(Math.max(0.25, 0.87 ** 2 - dx * dx - dz * dz))
        hips = Math.min(hips, ankle.y / s + rise - 0.014 * foot.side * swing)
      }
    }
    const chest = hips + Math.min(.561 - .036 * moving - .241 * fall, Math.sqrt(.566 ** 2 - lean * lean))
    const bandColor = !a.id && assassin ? 0x771a2c : scarves[a.id],
      dye = livery[a.id]

    const high = chest + 0.068
    const spine = new Spine(
      p(center * 0.46, hips, 0),
      p(center, chest, lean),
      s,
      a.yaw + hipTurn,
      a.yaw + twist,
      -.23 * slump - 1.32 * shift - side * 0.042 - 0.041 * swing + 0.053 * shoulder - 0.127 * lateral
        - 0.065 * support - 0.091 * drift,
    )
    const belt = spine.at(0, 0.072, 0.01)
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

    const shadow = 1 - .38 * jumpPose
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
      const ground = foot.position(alpha)
      let ankle = ground
      if (a.y > 0) {
        const localX = (ground.x - a.x) / s
        const localZ = (ground.z - a.z) / s
        const localY = ground.y / s
        const restX = j * (0.154 + 0.029 * this.raised)
        const restZ = j * (0.082 - 0.235 * this.raised)
        const airFrac = clamp(a.y / JUMP_HEIGHT, 0, 1)
        const tuck = this.airMix * (0.5 + 0.5 * ease(airFrac))
        const stance = offset(
          restX - j * 0.03 * tuck + 0.014 * this.airVy * tuck,
          0,
          restZ + (0.07 - 0.1 * this.airVy) * tuck,
        )
        const stanceX = stance.x
        const stanceZ = stance.z
        const liftY =
          0.103 + 0.14 * this.airMix + 0.17 * tuck + (j > 0 ? 0.04 : -0.018) * tuck * this.airVy
        const blend = this.airMix
        ankle = new Vector3(
          a.x + (localX + (stanceX - localX) * blend) * s,
          a.y + (localY + (liftY - localY) * blend) * s,
          a.z + (localZ + (stanceZ - localZ) * blend) * s,
        )
      } else if (a.y) ankle = ankle.add(new Vector3(0, a.y, 0))
      const trail = j !== this.collapseSide
      if (drop > 0) {
        const rest = p(0.142 * j, trail ? 0.193 : 0.103, trail ? -0.275 : 0.245)
        ankle = lerp(ankle, againstWall(rest, 0.2), drop)
      }
      const thigh = spine.at(j * 0.108, j * 0.014 * swing, 0)
      const knee = hinge(thigh, ankle,
        offset(side * 0.47 + j * 0.34 + Math.sin(hipTurn), 0.05, Math.cos(hipTurn) + 0.45 * jumpPose), 0.445 * s, 0.429 * s)
      if (drop > 0) knee.y = Math.max(0.119 * s, knee.y)
      thighs[i] = thigh
      knees[i] = knee
      ankles[i] = ankle
    }
    if (!death) clearKnees(thighs, knees, ankles, s)
    for (let i = 0; i < 2; i++) {
      const foot = this.walk.boots[i]
      const j = foot.side
      const trail = j !== this.collapseSide
      const ankle = ankles[i]
      const anklePitch = foot.pitch(alpha) * (1 - drop) + (trail ? 0.7 : 0) * drop
      const heading = foot.heading(alpha)
      const toe = Quaternion.RotationYawPitchRoll(heading, anklePitch, 0)
      limbs.leg(a, j, thighs[i], knees[i], ankle, toe, s)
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
    coat.drape(a, belt, knees, s, hipTurn, t, dt, this.maze)
    coat.doublet.skin(a.id, spine, 0.023 * breath, shoulder, wince, a.role)

    // As the draw shoulder turns inward the knot rides forward on the collar.
    // This gives the vanes clearance above the quiver without detaching the tails.
    const neckRoot = assassin ? p(center - .098, high + .026, lean - .103) : spine.at(-.098, .584, -.094)
    scarf.update(a, neckRoot, bandColor, dt, !close, s, assassin ? 0 : twist)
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
    const head = p(center + .047 * slump, high + .139 - .043 * nod, lean + .013 + .164 * nod)
    const look = rot(
      -.16 * slump + .38 * turn - 0.07 * shoulder + 0.105 * lateral + (a.id ? search : 0),
      -a.pitch * 0.68 + 0.092 + 0.77 * nod + .094 * buckle + .155 * depth - 0.056 * carriage * rest
        - .05 * jumpPose * this.airVy + .08 * landing,
      0.057 * side - 0.11 * lateral - shift - .19 * slump,
    )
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
      // A 68 mm leather sling rides around the cinch and turns over the
      // shoulder. Fix both halves to the cinch with a pair of brass studs.
      const shoulderPos = arm(1)
      const onCap = (x: number, y: number, z: number) =>
        new Vector3(x, y, z)
          .scaleInPlace(s * (scout ? .794 : .852))
          .applyRotationQuaternionInPlace(rot(twist, 0.1, -0.25))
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
        spine.at(0.124 * fit.chest, 0.374, -0.199 - 0.031 * shoulder),
        onCap(-0.044, 0.024, hunter ? -0.124 : -0.114),
        onCap(-0.036, 0.078, -0.067),
        // The last pair of rivets seats on the crown. Bury the full
        // width of the cut end inside the shell, including on scouts.
        onCap(-0.034, 0.094, -0.005),
        onCap(-0.031, 0.036, 0.044),
      ]
      const towardNeck = offset(-Math.cos(twist), 0, Math.sin(twist))
      const { buckle, tongue, rivets } = limbs.harness(a, path, axis, towardNeck, s)
      for (let i = 0; i < 4; i++) {
        b.brass.link(buckle[i], buckle[(i + 1) % 4], 0.009 * s, i % 2 ? kit.trim : gilt)
        b.rivet.add(buckle[i], 0.011 * s, 0.011 * s, 0.011 * s, bronze)
      }
      b.brass.link(tongue[0], tongue[1], 0.006 * s, gilt)
      for (const stud of rivets) b.rivet.add(stud, 0.012 * s, 0.012 * s, 0.012 * s, gilt)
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
      const depth = Vector3.Distance(lip, base) * 0.122
      for (const [x, z, exposed, roll, tint] of arrows) {
        const transverse = across.scale(x * s).addInPlace(back.scale(z * s))
        const exit = lip.add(transverse)
        const sway =
          (0.0055 * moving * Math.sin(stride * 2 + roll * 0.34) - 0.009 * wince + 0.004 * recoil) * s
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

    // The second, thinner lame rides on the upper arm. The same shoulder
    // socket sets the position of the compressed fabric below its rim.
    const lowerGuard = !close && fit.hunter && !assassin
    const sleeve = (j: number, upper: Vector3, elbow: Vector3, hand: Vector3, axis: Vector3) => {
      if (!close) {
        const hunter = fit.hunter && !assassin, scout = fit.scout && !assassin
        let tilt = rot(twist, 0.1, -j * 0.25)
        if (assassin || j < 0) {
          // Let the loose plate ride up and out with the extended arm.
          // The opposite plate is held against the archer by the sling.
          const resting = Vector3.Down().applyRotationQuaternionInPlace(tilt)
          const along = elbow.subtract(upper).normalize()
          const lift = ease((0.94 - Vector3.Dot(resting, along)) / 0.59)
          const opening = lerp(resting, along, lift * (hunter ? 0.42 : 0.73)).normalize()
          const turn = Quaternion.Identity()
          Quaternion.FromUnitVectorsToRef(resting, opening, turn)
          tilt = turn.multiply(tilt)
        }
        const size = s * (assassin ? j > 0 ? .694 : .82 : scout ? .794 : .852)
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
      limbs.arm(a, j, upper, elbow, hand, axis, s, lowerGuard)
    }
    const braceFall = (hand: Vector3, upper: Vector3, j: number) => {
      const leading = j === this.collapseSide
      const reach = leading ? .47 : .24
      const target = againstWall(p(j * .32, leading ? .092 : .17, reach), .1)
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
        // Hold the parrying blade out front and keep the dominant wrist
        // high beside the ribs. Both arms release into the original cut.
        hx -= j * .043 * forwardGuard
        hy += (j > 0 ? .108 : -.068) * forwardGuard
        hz += (j > 0 ? -.077 : .105) * forwardGuard
        dirX += (j > 0 ? -.27 : .11) * forwardGuard
        dirY += (j > 0 ? .19 : -.12) * forwardGuard
        if (j === this.slashSide) {
          hx += j * (0.128 * wind - 0.74 * arc + 0.037 * recoil)
          hy += 0.143 * wind + 0.058 * lift - 0.13 * arc + 0.034 * recoil - 0.061 * recover
          hz += -0.07 * wind + 0.21 * arc + 0.126 * lift - 0.078 * recoil - 0.036 * recover
          dirX += j * (0.18 * wind - 1.29 * arc + 0.14 * recoil - 0.17 * recover)
          dirY += 0.16 * wind - 0.61 * arc - 0.31 * lift + 0.18 * recoil
          dirZ += 0.2 * arc + 0.19 * lift
        } else {
          hx += j * (0.06 * brace + 0.061 * chamber)
          hy += -0.05 * brace + 0.078 * chamber
          hz -= 0.09 * brace + 0.048 * chamber
          dirX += j * 0.124 * chamber
        }
        hx += j * 0.11 * jumpPose
        hy += 0.12 * jumpPose - 0.07 * landing
        hz += 0.02 * jumpPose + 0.04 * landing
        dirX += j * 0.12 * jumpPose
        dirY += 0.15 * jumpPose
        dirZ += 0.05 * jumpPose
        const intended = p(hx, hy, hz)
        if (this.maze) {
          const safe = moveCircle(this.maze, a, { x: intended.x - a.x, z: intended.z - a.z }, 0.12 * s)
          intended.x = safe.x
          intended.z = safe.z
        }
        const hand = reachable(upper, intended, 0.65 * s)
        if (fall > 0) braceFall(hand, upper, j)
        const pole = offset(j * 0.55, -0.85, -0.55)
        const elbow = hinge(upper, hand, pole, 0.328 * s, 0.342 * s)
        if (fall > 0) elbow.y = Math.max(elbow.y, 0.133 * s)
        const direction = offset(dirX, dirY, dirZ).normalize()
        let bladeDir = this.maze ? guardBlade(this.maze, hand, direction, 0.45 * s) : direction
        sleeve(j, upper, elbow, hand, bladeDir)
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
    const flex = a.id ? .038 * Math.sin(t * 1.8 + a.id * 1.71) * planted : 0
    const liftBow = shift + 0.205 * guard + rest * (0.134 * carriage + 0.022 * breath)
    const slope = (a.pitch * sight - 0.29 * (1 - sight) + liftBow - 0.05 * follow) * (1 - this.tuck)
    // Set the nock alongside the cheek. At high elevation the arrow
    // runs over the return of the scarf, so open the draw elbow out.
    const cheek = .19 - (.074 + .246 * Math.max(0, slope)) * shoulder
    const dir = offset(a.id ? (pose.roll - .32) * loose : cheek, Math.sin(slope), Math.cos(slope)).normalize()
    const contactSide = .055 + .104 * Math.abs(Math.sin(slope)) + (fit.hunter ? .019 : 0)
    const intendedGrip = p(
      center + (a.id ? .096 : .318) + cradle + flex + (a.id ? contactSide : -.15) * shoulder - this.tuck * 0.16,
      chest - .263 + cradle * .64 - flex * .28 + .366 * shoulder + Math.sin(slope) * (.47 + .253 * sight) - this.tuck * 0.18 + 0.111 * guard,
      lean +
        0.356 + 0.1 * guard +
        shoulder * (.438 - (.29 + .346 * sight) * (1 - Math.cos(slope))) -
        this.tuck * (0.119 + 0.25 * shoulder),
    )
    intendedGrip.addInPlace(
      offset(0.02 * jumpPose, (0.16 * jumpPose - 0.05 * landing) * s, -0.04 * jumpPose * s),
    )
    if (this.maze) {
      const safe = moveCircle(this.maze, a, { x: intendedGrip.x - a.x, z: intendedGrip.z - a.z }, 0.165 * s)
      intendedGrip.x = safe.x
      intendedGrip.z = safe.z
    }
    const grip = reachable(arm(-1), intendedGrip, 0.666 * s)
    const cant = 0.41 + 1.65 * flex + ready * pose.cant - 0.11 * shoulder - 0.19 * carriage * rest - 0.132 * guard + 0.071 * follow
    const bowUp = offset(
      cant * (1 - this.tuck),
      Math.cos(slope),
      -Math.sin(slope),
    ).normalize()
    // Mount the arrow on the outside of the 24 mm leather wrap.
    // Use the canted grip frame so the 7 mm shaft cannot sink through
    // the handle when the archer lowers the bow or pitches up.
    const shelf = Vector3.Cross(bowUp, dir).normalize()
    Vector3.CrossToRef(dir, shelf, bowUp)
    const nock = grip
      .subtract(dir.scale((0.236 + 0.464 * charge) * s))
      .addInPlace(bowUp.scale(.067 * s))
      .addInPlace(shelf.scale(.033 * s))
    const drawTarget = nock.subtract(dir.scale(0.495 * recoil * s))
    if (follow) drawTarget.addInPlace(offset(0.052, -0.043, 0).scale(follow * s))
    drawTarget.addInPlace(
      offset(0.02 * jumpPose, (0.14 * jumpPose - 0.04 * landing) * s, -0.03 * jumpPose * s),
    )
    const releaseHand = reachable(arm(1), drawTarget, 0.665 * s)
    for (const j of [-1, 1]) {
      const upper = arm(j)
      const hand = j === -1 ? grip : releaseHand
      if (fall > 0) braceFall(hand, upper, j)
      const pole = j === -1 ? offset(-0.38, -1, 0.32) : offset(.72 - .21 * shoulder, -.95 + .789 * shoulder, -1.15)
      const elbow = hinge(upper, hand, pole, 0.328 * s, 0.342 * s)
      if (fall > 0) elbow.y = Math.max(elbow.y, 0.133 * s)
      sleeve(j, upper, elbow, hand, bowUp)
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
  }
}

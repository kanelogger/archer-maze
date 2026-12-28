import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector'
import { COOLDOWN, MAX_CHARGE, RESPAWN, SPEEDS } from '../config/balance'
import { clamp } from '../core/math'
import type { Actor, GameEvent, Maze } from '../core/types'
import { moveCircle, sweep } from '../core/collision'
import { rivetSeats, type Parts } from './Atelier'
import { scarves, type Scarf } from './Scarf'
import { drawBow, feathers } from './Bow'
import { drawCowl } from './Cowl'
import { Footwork, STILL_HANDS, hinge, reachable } from './Footwork'
import type { Limbs } from './Limbs'
import type { Coattails } from './Coattails'
import { Spine, patterns } from './Doublet'
import { perpendicular } from './LimbSkin'
import { actorSlot } from './Batch'
import { bladeStroke, guardBlade } from './BladeStroke'
import { fitHarness, scabbards } from './Scabbards'

const livery = [0xe4e2d8, 0xd297bf, 0x96ccd4, 0x9dcead, 0xf3d299, 0xdea2af, 0xe5ae93, 0xcddf96]
const leather = 0x6d3925,
  dark = 0x432a23,
  gilt = 0xe7a74a,
  bronze = 0xaf732f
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
  readonly carry = { ...STILL_HANDS }
  shot = -1
  arrowTip?: Vector3
  private slashTime = -10
  private slashSide: -1 | 1 = 1
  private resistance = 0
  private walk: Footwork
  private vx = 0
  private vz = 0
  private raised = 0
  private watch = 0
  private previousWatch = 0
  private scale = 1
  private tuck = 0
  constructor(
    private a: Actor,
    private maze?: Maze,
  ) {
    this.walk = new Footwork(a, maze)
  }

  impact(time: number, event: GameEvent, attacker?: Actor) {
    this.hurt = time
    // Both arrows and blades record the capsule contact. The centre-to-hit
    // offset survives a delayed cleave even if the attacker has run past.
    // Only fall back to the source for a missing or degenerate contact.
    const hit = event.hit
    const from = hit && Math.hypot(event.x - hit.x, event.z - hit.z) > 0.001 ? hit : attacker
    const x = from ? event.x - from.x : -Math.sin(this.a.yaw)
    const z = from ? event.z - from.z : -Math.cos(this.a.yaw)
    const distance = Math.max(0.001, Math.hypot(x, z))
    this.impulseX = x / distance
    this.impulseZ = z / distance
    const damage = event.value ?? 1
    const shielded = (event.armorLost ?? 0) >= damage && !event.armorBroken
    this.force = shielded ? 0.43 : Math.min(1.2, 0.76 + 0.16 * damage)
  }

  slash(time: number, side: -1 | 1 = 1, resistance = 0) {
    this.slashTime = time
    this.slashSide = side
    this.resistance = resistance
  }

  step(alert = false) {
    const a = this.a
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
  ) {
    const death = a.hp ? 0 : RESPAWN - a.respawn
    const cs = Math.cos(a.yaw),
      sn = Math.sin(a.yaw)
    const age = t - this.hurt
    const wince = this.force * ease(age / 0.046) * (1 - ease((age - 0.046) / 0.197))
    const lateral = (this.impulseX * cs - this.impulseZ * sn) * wince
    const depth = (this.impulseX * sn + this.impulseZ * cs) * wince
    const moving = Math.min(1, Math.hypot(this.vx, this.vz))
    const stride = this.walk.phaseAt(alpha)
    if (!a.id) {
      this.carry.stride = stride
      this.carry.moving = moving
      this.carry.lateral = lateral
      this.carry.depth = depth
    }
    this.arrowTip = undefined
    if (death > 0.82 || (!a.id && closeMix > 0 && a.hp)) {
      scarf.update(a, { x: a.x, y: 0, z: a.z }, scarves[a.id], dt, false)
      return
    }
    const fall = ease(death / 0.53)
    const settle = ease((death - 0.43) / 0.39)
    const assassin = a.role === 'assassin'
    const stroke = bladeStroke(assassin ? t - this.slashTime : -1, this.resistance)
    const s = this.scale
    for (const part of Object.values(b)) {
      if (part !== b.shadows && part !== b.glints) part.slot = actorSlot(a.id)
    }
    const offset = (x: number, y: number, z: number) => new Vector3(x * cs + z * sn, y, z * cs - x * sn)
    const p = (x: number, y: number, z: number) =>
      offset(x, y, z).scaleInPlace(s).addInPlaceFromFloats(a.x, 0, a.z)
    const rot = (yaw = 0, pitch = 0, roll = 0) => Quaternion.RotationYawPitchRoll(a.yaw + yaw, pitch, roll)
    const fwd = this.vx * sn + this.vz * cs,
      side = this.vx * cs - this.vz * sn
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
    const carriage = fit.hunter ? 1 : fit.scout ? -1 : 0
    const search = Math.sin(t * 1.27 + a.id * 2.12) * (fit.scout ? 0.225 : 0.103) * rest
    const follow = !assassin && a.cooldown ? Math.sin((Math.PI * a.cooldown) / COOLDOWN) : 0
    const recoil = assassin ? 0 : clamp(1 - (t - this.shot) * 5, 0, 1)
    const lift = 0.042 * (moving - weight * weight) + 0.007 * breath
    const drawTurn = 0.96 * shoulder
    // Draw the cutting shoulder back, then drive it across the torso.
    const slashTwist = (0.13 * stroke.wind - 0.52 * stroke.arc + 0.07 * stroke.recoil) * this.slashSide
    const carryTurn = 0.21 * guard + 0.082 * carriage * rest + 0.25 * search - 0.063 * follow
    const twist = 0.65 * drawTurn - 0.155 * swing + 0.165 * lateral + slashTwist + carryTurn
    const hipTurn = 0.18 * swing + 0.115 * shoulder + 0.35 * slashTwist
    const crouch = 0.062 * stroke.brace + 0.027 * guard + (fit.scout ? 0.04 * rest : 0)
    const hips = 0.871 + lift - 0.081 * moving - 0.54 * fall - 0.041 * wince - crouch
    let center = -side * 0.055 + 0.024 * weight + 0.086 * lateral - 0.052 * stroke.arc * this.slashSide
    const impulse =
      fwd * 0.105 +
      0.04 * shoulder -
      0.08 * recoil +
      0.095 * depth +
      0.29 * fall +
      (assassin ? 0.09 * moving + 0.12 * stroke.brace - 0.04 * stroke.recoil : 0)
    let lean = clamp(impulse, -0.3, 0.336)
    if (assassin && this.maze) ({ center, lean } = fitHarness(a, this.maze, center, lean))
    const chest = hips + Math.min(0.48 - 0.053 * moving - 0.166 * fall, Math.sqrt(0.25 - lean * lean))
    const bandColor = scarves[a.id],
      dye = livery[a.id]

    const high = chest + 0.068
    const spine = new Spine(
      p(center * 0.46, hips, 0),
      p(center, chest, lean),
      s,
      a.yaw + hipTurn,
      a.yaw + twist,
      side * 0.07 - 0.041 * swing + 0.053 * shoulder - 0.127 * lateral,
    )
    const belt = spine.at(0, 0.072, 0.01)
    const arm = (j: number) => spine.at(j * fit.shoulder, 0.48, -j * 0.041 * shoulder)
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

    if (settle < 0.99)
      b.shadows.add(p(0, 0.008, 0), 1.13 * s * (1 - settle), 1, 0.84 * s * (1 - settle), 0xffffff)
    const knees: Vector3[] = []
    for (const foot of this.walk.boots) {
      const j = foot.side
      let ankle = foot.position(alpha)
      if (fall > 0) {
        const rest = p(0.142 * j, j < 0 ? 0.193 : 0.103, j < 0 ? -0.275 : 0.245)
        ankle = lerp(ankle, againstWall(rest, 0.2), fall)
      }
      const thigh = spine.at(j * 0.108, j * 0.014 * swing, 0)
      const knee = hinge(thigh, ankle, offset(side * 0.47 + j * 0.2, 0.05, 1), 0.445 * s, 0.429 * s)
      if (fall > 0) knee.y = Math.max(0.119 * s, knee.y)
      knees.push(knee)
      const anklePitch = foot.pitch(alpha) * (1 - fall) + (j < 0 ? 0.7 : 0) * fall
      const toe = Quaternion.RotationYawPitchRoll(foot.heading(alpha), anklePitch, 0)
      limbs.leg(a, j, thigh, knee, ankle, toe, s)
      const contact = (1 - settle) * (1 - ease((ankle.y / s - 0.1) / 0.172))
      if (contact > 0.01)
        b.shadows.add(
          { x: ankle.x + sn * 0.042, y: 0.009, z: ankle.z + cs * 0.042 },
          0.39 * s * contact,
          1,
          0.53 * s * contact,
          0xffffff,
          rot(j * 0.14),
        )
    }
    coat.drape(a, belt, knees, s, hipTurn, t, dt, this.maze)
    coat.doublet.skin(a.id, spine, 0.023 * breath, shoulder, wince)

    // As the draw shoulder turns inward the knot rides forward on the collar.
    // This gives the vanes clearance above the quiver without detaching the tails.
    const neckRoot = p(center - 0.126 - 0.038 * shoulder, high + 0.028, lean - 0.142 + 0.086 * shoulder)
    scarf.update(a, neckRoot, bandColor, dt, !close, s)
    b.hide.add(belt, 0.367 * s, 0.112 * s, 0.265 * s, dark, rot(hipTurn))
    for (const h of [-0.043, 0.043])
      b.hide.add(spine.at(0, 0.072 + h, 0.011), 0.371 * s, 0.009 * s, 0.275 * s, leather, rot(hipTurn))
    b.cut.add(spine.at(0.12, 0.089, -0.089), 0.063 * s, 0.057 * s, 0.017 * s, bronze, rot(hipTurn - 0.55))
    const pouch = spine.at(-0.157, 0.048, -0.103)
    const flap = rot(hipTurn + 0.53, -0.09, 0.08)
    const atPouch = (x: number, y: number, z: number) =>
      new Vector3(x * s, y * s, z * s).applyRotationQuaternionInPlace(flap).addInPlace(pouch)
    b.glove.add(pouch, 0.136 * s, 0.166 * s, 0.099 * s, dark, flap)
    b.hide.add(atPouch(0, 0.033, -0.008), 0.14 * s, 0.048 * s, 0.104 * s, leather, flap)
    b.hide.add(atPouch(0, 0.007, -0.008), 0.142 * s, 0.009 * s, 0.108 * s, dark, flap)
    b.rivet.add(atPouch(0, 0.006, -0.063), 0.019 * s, 0.019 * s, 0.009 * s, bronze, flap)
    const head = p(center, high + 0.206 - 0.049 * fall, lean + 0.013 + 0.164 * fall)
    const look = rot(
      -0.07 * shoulder + 0.105 * lateral + (a.id ? search : 0),
      -a.pitch * 0.68 + 0.092 + 0.64 * fall + 0.155 * depth - 0.056 * carriage * rest,
      0.057 * side - 0.11 * lateral,
    )
    if (!close) {
      drawCowl(b, a, head, look, s, dye, bandColor)
      // Read a rival's play style at range, before their nameplate is legible.
      // Hunters wear a feathered crest and layered shoulder armour. Scavengers
      // carry a leather-bound travel roll and a second pouch at the hip.
      const { hunter, scout } = fit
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
      b.neck.add(
        p(center, high + 0.036, lean - 0.018),
        1.22 * s,
        1.15 * s,
        1.27 * s,
        bandColor,
        rot(0.06, 0.16 + 0.55 * fall, -0.087),
      )
      b.cap.add(neckRoot, 0.115 * s, 0.114 * s, 0.085 * s, bandColor, rot(0.35))
      if (assassin) scabbards(b, spine, againstWall, wince)
      else {
      // Frame the quiver and its fittings from the same two sockets. The tube
      // spans a twisting torso, so neither hip yaw nor shoulder yaw is enough.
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
          .scaleInPlace(s * (scout ? 0.86 : 1))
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
        b.brass.link(buckle[i], buckle[(i + 1) % 4], 0.009 * s, i % 2 ? bronze : gilt)
        b.rivet.add(buckle[i], 0.011 * s, 0.011 * s, 0.011 * s, bronze)
      }
      b.brass.link(tongue[0], tongue[1], 0.006 * s, gilt)
      for (const stud of rivets) b.rivet.add(stud, 0.012 * s, 0.012 * s, 0.012 * s, gilt)
      b.quiver.link(base, lip, 0.16 * s, 0xf3ddcc)
      b.hide.link(lerp(base, lip, 0.412), lerp(base, lip, 0.588), 0.174 * s, dark)
      for (const [r, width, diameter, tint] of [
        [0.012, 0.021, 0.171, bronze],
        [0.042, 0.01, 0.167, gilt],
        [0.094, 0.018, 0.168, dark],
        [0.41, 0.01, 0.18, bronze],
        [0.58, 0.01, 0.18, bronze],
        [0.855, 0.018, 0.179, gilt],
      ]) {
        b.brass.link(lerp(base, lip, r), lerp(base, lip, r + width), diameter * s, tint)
      }
      // A flush, four-sided badge on the barrel follows the curve in profile.
      const top = onTube(0.805, 0, 0.087),
        bottom = onTube(0.635, 0, 0.087)
      for (const sign of [-1, 1]) {
        const wing = onTube(0.72, 0.38 * sign, 0.087)
        b.brass.link(top, wing, 0.005 * s, bronze)
        b.brass.link(bottom, wing, 0.005 * s, bronze)
      }
      const face = onTube(0.72, 0, 0.085)
      b.rivet.add(face, 0.022 * s, 0.022 * s, 0.022 * s, gilt)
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
          tint,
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
    const lowerGuard = !close && fit.hunter
    const sleeve = (j: number, upper: Vector3, elbow: Vector3, hand: Vector3, axis: Vector3) => {
      if (!close) {
        const { hunter, scout } = fit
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
        const size = s * (scout ? 0.86 : 1)
        const width = size * (hunter ? 1.11 : 1)
        const depth = size * (hunter ? 1.045 : 1)
        const base = hunter ? (a.id === 1 ? 0x62504c : 0x52565d) : scout ? 0x613a22 : 0x523228
        b.pauldron.add(upper, width, size, depth, base, tilt)
        for (const point of rivetSeats) {
          const centre = new Vector3(j * point.x * width, point.y * size, point.z * depth)
            .applyRotationQuaternionInPlace(tilt)
            .addInPlace(upper)
          const r = (point === rivetSeats[3] ? 0.017 : 0.0115) * size
          b.rivet.add(centre, r, r, r, bronze)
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
        b.pauldron.add(lerp(upper, elbow, 0.294), 0.864 * s, 0.582 * s, 0.931 * s, 0x473934, q)
      }
      limbs.arm(a, j, upper, elbow, hand, axis, s, lowerGuard)
    }
    if (assassin) {
      // Dual daggers stance with alternating left/right slash arcs and torso follow-through.
      const { wind, arc, lift, brace, recoil } = stroke
      for (const j of [-1, 1]) {
        const upper = arm(j)
        let hx = center + j * 0.405
        let hy = chest - 0.135 + 0.051 * j * weight
        let hz = lean + 0.31 + j * 0.082 * swing
        let dirX = j * 0.36
        let dirY = 0.61
        let dirZ = 0.72
        if (j === this.slashSide) {
          hx += j * (0.128 * wind - 0.74 * arc + 0.037 * recoil)
          hy += 0.143 * wind + 0.058 * lift - 0.13 * arc + 0.034 * recoil
          hz += -0.07 * wind + 0.21 * arc + 0.126 * lift - 0.078 * recoil
          dirX += j * (0.18 * wind - 1.29 * arc + 0.14 * recoil)
          dirY += 0.16 * wind - 0.61 * arc + 0.18 * recoil
          dirZ += 0.2 * arc
        } else {
          hx += j * 0.06 * brace
          hy -= 0.05 * brace
          hz -= 0.09 * brace
        }
        const intended = p(hx, hy, hz)
        if (this.maze) {
          const safe = moveCircle(this.maze, a, { x: intended.x - a.x, z: intended.z - a.z }, 0.12 * s)
          intended.x = safe.x
          intended.z = safe.z
        }
        const hand = reachable(upper, intended, 0.65 * s)
        if (fall > 0) Vector3.LerpToRef(hand, p(j * 0.28, 0.14, 0.44 + j * 0.08), fall, hand)
        const pole = offset(j * 0.55, -0.85, -0.55)
        const elbow = hinge(upper, hand, pole, 0.328 * s, 0.342 * s)
        if (fall > 0) elbow.y = Math.max(elbow.y, 0.133 * s)
        const direction = offset(dirX, dirY, dirZ).normalize()
        const bladeDir = this.maze ? guardBlade(this.maze, hand, direction, 0.45 * s) : direction
        sleeve(j, upper, elbow, hand, bladeDir)
        if (!close && a.hp) {
          const bladeSide = perpendicular(bladeDir, offset(j * 0.2, 1, -0.45))
          const bladeUp = Vector3.Cross(bladeSide, bladeDir).normalize()
          const q = Quaternion.RotationQuaternionFromAxis(bladeSide, bladeDir, bladeUp)
          const hiltBase = hand.subtract(bladeDir.scale(0.11 * s))
          const guardPos = hand.add(bladeDir.scale(0.055 * s))
          const tipPos = hand.add(bladeDir.scale(0.45 * s))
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
    const liftBow = 0.205 * guard + rest * (0.134 * carriage + 0.022 * breath)
    const slope = (a.pitch * sight - 0.29 * (1 - sight) + liftBow - 0.05 * follow) * (1 - this.tuck)
    const dir = offset(0.225 * (a.id ? rest : 1), Math.sin(slope), Math.cos(slope)).normalize()
    const intendedGrip = p(
      center + 0.38 - 0.028 * shoulder - this.tuck * 0.16,
      chest - 0.233 + 0.32 * shoulder + Math.sin(slope) * 0.47 - this.tuck * 0.18 + 0.111 * guard,
      lean +
        0.356 + 0.1 * guard +
        shoulder * (0.355 - 0.29 * (1 - Math.cos(slope))) -
        this.tuck * (0.119 + 0.25 * shoulder),
    )
    if (this.maze) {
      const safe = moveCircle(this.maze, a, { x: intendedGrip.x - a.x, z: intendedGrip.z - a.z }, 0.165 * s)
      intendedGrip.x = safe.x
      intendedGrip.z = safe.z
    }
    const grip = reachable(arm(-1), intendedGrip, 0.666 * s)
    const nock = grip
      .subtract(dir.scale((0.236 + 0.464 * charge) * s))
      .addInPlace(offset(0.009, 0.067, 0).scale(s))
    const drawTarget = nock.subtract(dir.scale(0.495 * recoil * s))
    if (follow) drawTarget.addInPlace(offset(0.052, -0.043, 0).scale(follow * s))
    const releaseHand = reachable(arm(1), drawTarget, 0.665 * s)
    const bowUp = offset(
      (0.41 - 0.11 * shoulder - 0.19 * carriage * rest - 0.132 * guard + 0.071 * follow) * (1 - this.tuck),
      Math.cos(slope),
      -Math.sin(slope),
    ).normalize()
    for (const j of [-1, 1]) {
      const upper = arm(j)
      const hand = j === -1 ? grip : releaseHand
      if (fall > 0) Vector3.LerpToRef(hand, p(j * 0.26, 0.14, 0.46 + j * 0.083), fall, hand)
      const pole = j === -1 ? offset(-0.38, -1, 0.32) : offset(0.7, -0.95 + 0.48 * shoulder, -1.1)
      const elbow = hinge(upper, hand, pole, 0.328 * s, 0.342 * s)
      if (fall > 0) elbow.y = Math.max(elbow.y, 0.133 * s)
      sleeve(j, upper, elbow, hand, bowUp)
    }
    if (close || !a.hp) return
    this.arrowTip = drawBow(b, grip, nock, dir, bowUp, a, s)
  }
}

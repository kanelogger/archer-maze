import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { JUMP_GRAVITY, JUMP_HEIGHT, SPEEDS, STEP } from '../config/balance'
import { moveCircle } from '../core/collision'
import { jumpSpeed, stepIndex, stepTicks } from '../core/Footing'
import { cadence } from '../core/gait'
import { clamp } from '../core/math'
import type { Actor, Maze } from '../core/types'

export const MAX_STRIDE_SCALE = 2
export const STILL_HANDS: {
  stride: number; moving: number; lateral: number; depth: number; evade?: number; shotTime?: number
} = { stride: 0, moving: 0, lateral: 0, depth: 0, evade: 0 }
export const strideSpeed = (a: Actor) =>
  a.hp ? clamp(Math.hypot(a.vx, a.vz) / SPEEDS[0], 0, MAX_STRIDE_SCALE) : 0

const TAU = 2 * Math.PI
const SOLE = 0.103
const TOE_OUT = 0.105
const flight = (t: number) => t * t * (3 - 2 * t)
const turn = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle))
const smooth = (u: number) => flight(clamp(u, 0, 1))
const standing = { drive: 0, tuck: 0, ascent: 0, compression: 0, support: 0 }

/** The ankle is measured in world space. Only a new plant emits a contact,
 * never a spawn or a second presentation of the same simulation step. */
export class Boot {
  readonly ankle = new Vector3()
  private readonly last = new Vector3()
  private readonly visual = new Vector3()
  readonly rest = new Vector3()
  grounded = false
  landed = false
  pivoted = false
  // A drop has one downward impulse, even when both boots leave prints.
  impact = 0
  paired = false
  private hold = 0
  angle = 0
  yaw = 0
  private previousYaw = 0
  private previousAngle = 0
  private lastCycle = 0
  private pending = false
  constructor(readonly side: number) {}

  begin() {
    this.last.copyFrom(this.ankle)
    this.previousYaw = this.yaw
    this.previousAngle = this.angle
    this.landed = this.pivoted = this.paired = false
    this.impact = 0
  }

  private constrain(a: Actor, scale: number, maze?: Maze) {
    if (!maze) return
    const x = this.ankle.x - a.x
    const z = this.ankle.z - a.z
    const radius = 0.2 * scale
    if (x * x + z * z <= (a.radius - radius) ** 2) return
    const safe = moveCircle(maze, a, { x, z }, radius)
    this.ankle.x = safe.x
    this.ankle.z = safe.z
  }

  sidestep(a: Actor, scale: number, x: number, z: number, maze?: Maze) {
    this.ankle.x += x
    this.ankle.z += z
    this.constrain(a, scale, maze)
  }

  setRest(a: Actor, scale: number, raised: number, yaw: number) {
    const x = Math.sin(yaw), z = Math.cos(yaw)
    const across = this.side * (0.154 + 0.029 * raised)
    const along = this.side * (0.082 - 0.235 * raised)
    this.rest.set(
      a.x + (x * along + z * across) * scale,
      SOLE * scale,
      a.z + (z * along - x * across) * scale,
    )
  }

  place(a: Actor, scale: number, raised: number, maze?: Maze) {
    this.setRest(a, scale, raised, a.yaw)
    this.ankle.copyFrom(this.rest)
    this.constrain(a, scale, maze)
    this.yaw = a.yaw + this.side * TOE_OUT
    this.angle = 0
    this.grounded = true
    this.hold = 0
    this.lastCycle = 0
    this.pending = false
    this.begin()
  }

  /** Keep the knee and trailing toe apart in flight. Drive the ankle back
   * towards the landing pose before ground contact, not on the frame after
   * it. Vertical travel is bounded in the moving frame of the pelvis. */
  leap(
    a: Actor, scale: number, raised: number, lead: number, previousY: number | undefined,
    pose: typeof standing, impact: number, maze?: Maze,
  ) {
    const { drive, tuck, ascent } = pose
    const front = this.side === lead
    const sn = Math.sin(a.yaw), cs = Math.cos(a.yaw)
    const speed = Math.hypot(a.vx, a.vz)
    const travel = smooth(speed / 3)
    const weight = travel / Math.max(speed, .01)
    const lateral = (cs * a.vx - sn * a.vz) * weight
    const reach = front ? .247 - .086 * tuck : -.206 - .085 * tuck
    const along = this.side * (.082 - .235 * raised) * (1 - travel) +
      (front ? .07 : -.138) * tuck * (1 - travel) - this.side * .117 * lateral
    const across = this.side * (.154 + .029 * raised - .023 * travel)
    const dx = a.x - this.ankle.x + (sn * along + cs * across + a.vx * weight * reach) * scale
    const dz = a.z - this.ankle.z + (cs * along - sn * across + a.vz * weight * reach) * scale
    const blend = previousY === undefined ? 1 :
      Math.min(1, (.095 * scale + speed * STEP) / Math.max(.001, Math.hypot(dx, dz)))
    this.ankle.x += dx * blend
    this.ankle.z += dz * blend
    this.constrain(a, scale, maze)
    const raisedToe = (front ? .166 + .041 * ascent : .124 - .04 * ascent) * tuck
    const trailing = front ? 0 : .13 * travel * (1 - .55 * tuck)
    const target = scale * (SOLE + raisedToe + trailing - (front ? .057 : .083) * drive)
    const previous = previousY === undefined ? target : this.last.y - previousY
    this.ankle.y = a.y + previous + clamp(target - previous, -.075 * scale, .075 * scale)
    const pitch = (.21 + (front ? 0 : .29)) * tuck + .19 * drive + trailing
    this.angle += clamp(pitch - this.angle, -.18, .18)
    this.yaw += clamp(turn(a.yaw + this.side * TOE_OUT + .47 * lateral - this.yaw), -.48, .48)
    this.pending = false
    this.grounded = this.landed = impact > 0 && (front || this.ankle.y <= (SOLE + .001) * scale)
    this.hold = 0
    if (this.landed) {
      this.ankle.y = SOLE * scale
      this.angle = 0
      this.paired = !front
      this.impact = front ? impact : 0
      this.hold = 4
    }
  }

  /** One driving toe, a low bound, then one braking heel. Use the actual
   * direction of travel so a wall can deflect the step along its face. */
  bound(a: Actor, scale: number, tick: number, lead: number, stop: boolean, maze?: Maze) {
    const front = this.side === lead
    const speed = Math.hypot(a.vx, a.vz)
    const yaw = speed > 1 ? Math.atan2(a.vx, a.vz) : a.stepYaw ?? a.yaw
    const sn = Math.sin(a.yaw), cs = Math.cos(a.yaw)
    const side = Math.sin(yaw - a.yaw)
    const u = stop ? 1 : (tick + 1) / stepTicks
    const rise = Math.sin(Math.PI * u)
    const stride = front ? .205 + .108 * u : -.31 + .107 * u
    const across = this.side * .124
    const along = -this.side * .124 * side
    const dx = a.x - this.ankle.x + scale * (sn * along + cs * across + Math.sin(yaw) * stride)
    const dz = a.z - this.ankle.z + scale * (cs * along - sn * across + Math.cos(yaw) * stride)
    // A supporting toe may stay behind on the initial push. A fast start
    // must never lock an ankle out of reach on the following step.
    const planted = !front && tick === 0 && this.grounded &&
      Math.hypot(this.ankle.x - a.x, this.ankle.z - a.z) < .44 * scale
    const blend = planted ? 0 : Math.min(1, (speed * STEP + .169 * scale) / Math.max(.001, Math.hypot(dx, dz)))
    this.ankle.x += dx * blend
    this.ankle.z += dz * blend
    this.constrain(a, scale, maze)
    const lift = front ? .078 * rise : .164 * rise + .062 * u
    const height = (SOLE + (planted ? 0 : lift)) * scale
    this.ankle.y += clamp(height - this.ankle.y, -.078 * scale, .078 * scale)
    const pitch = front ? -.09 * rise : .36 * rise + .13 * u
    this.angle += clamp(pitch - this.angle, -.19, .19)
    this.yaw += clamp(turn(a.yaw + this.side * TOE_OUT + .59 * side - this.yaw), -.42, .42)
    this.grounded = planted || (front && stop)
    this.landed = front && stop
    this.pending = false
    this.hold = 0
    if (this.landed) {
      this.ankle.y = SOLE * scale
      this.angle = 0
      this.hold = 4
    }
  }

  settle(scale: number) {
    // The supporting sole never translates across stone during a pivot.
    const y = SOLE * scale
    this.ankle.y += clamp(y - this.ankle.y, -0.078 * scale, 0.078 * scale)
    this.angle += clamp(-this.angle, -0.18, 0.18)
    this.grounded = this.ankle.y <= y + 0.001
    this.pending = false
    this.hold = 0
  }

  pivot(a: Actor, scale: number, start: Vector3, yaw: number, delta: number, u: number, maze?: Maze) {
    this.hold = 0
    const t = flight(u)
    const arc = Math.sin(Math.PI * u)
    this.rest.y = SOLE * scale
    Vector3.LerpToRef(start, this.rest, t, this.ankle)
    this.ankle.y += arc * arc * (0.065 + 0.032 * Math.abs(delta)) * scale
    this.ankle.y = clamp(this.ankle.y, this.last.y - 0.078 * scale, this.last.y + 0.078 * scale)
    this.yaw = yaw + delta * t
    this.angle += clamp(-0.16 * arc - this.angle, -0.18, 0.18)
    this.constrain(a, scale, maze)
    // A stop can begin near the apex of a running stride. Wait for the
    // sole to finish descending before advertising the next contact.
    this.grounded = this.landed = this.pivoted = u === 1 && this.ankle.y <= SOLE * scale + 1e-6
    this.pending = false
  }

  run(a: Actor, phase: number, scale: number, speed: number, strideLength: number, maze?: Maze) {
    const x = Math.sin(a.yaw), z = Math.cos(a.yaw)
    const progress = (phase + TAU + (this.side === 1 ? 0 : Math.PI) - Math.PI / 2) % TAU
    // Keep the first load-bearing heel stationary until the hips pass it.
    // Do not wait for a running cycle to come around to register the drop.
    if (this.hold > 0) {
      this.hold--
      if (this.grounded && Math.hypot(this.ankle.x - a.x, this.ankle.z - a.z) < .46 * scale) {
        this.lastCycle = progress
        return
      }
      this.hold = 0
    }
    const stance = 0.656 + 0.21 * clamp(speed - 1, 0, 0.6)
    const span = clamp(stance / strideLength, 0.68, Math.PI * 0.91)
    const contact = progress <= span
    const tangent = speed < MAX_STRIDE_SCALE ? speed * SPEEDS[0] : Math.hypot(a.vx, a.vz)
    const forward = (a.vx * x + a.vz * z) / tangent
    const lateral = (a.vx * z - a.vz * x) / tangent
    const half = (span * strideLength) / 2
    const u = clamp((progress - span) / (TAU - span), 0, 1)
    const swing = Math.sin(Math.PI * u)
    const d = contact ? half - strideLength * progress : (2 * flight(u) - 1) * half - 0.116 * Math.sin(u * TAU)
    const across = this.side * 0.122 + d * lateral
    // Stagger the feet when strafing so that the shins can pass one another.
    const along = d * forward - this.side * 0.105 * lateral
    const targetX = a.x + (x * along + z * across) * scale
    const targetZ = a.z + (z * along - x * across) * scale
    const distance = Math.hypot(this.ankle.x - a.x, this.ankle.z - a.z)
    const plant = contact && distance <= 0.51 * scale
    const fresh = progress < this.lastCycle
    if (fresh) this.pending = !this.grounded
    if (!contact) this.pending = false
    if (!plant || !this.grounded) {
      const dx = targetX - this.ankle.x
      const dz = targetZ - this.ankle.z
      const maxTravel = 0.205 * scale + 0.76 * STEP * tangent
      const blend = Math.min(plant ? 1 : 0.76, maxTravel / Math.max(0.001, Math.hypot(dx, dz)))
      this.ankle.x += dx * blend
      this.ankle.z += dz * blend
      const y = scale * (SOLE + 0.267 * swing ** 1.6)
      this.ankle.y += clamp(y - this.ankle.y, -0.078 * scale, 0.078 * scale)
      const direction = a.yaw + this.side * TOE_OUT + lateral * 0.65
      this.yaw += clamp(turn(direction - this.yaw), -0.6, 0.6)
      const tilt = 0.63 * swing * Math.cos(Math.PI * u) * forward
      this.angle += clamp(tilt - this.angle, -0.18, 0.18)
      this.constrain(a, scale, maze)
      this.grounded = plant && blend === 1 && this.ankle.y <= SOLE * scale + 1e-6
      if (this.pending && this.grounded) {
        this.landed = true
        this.pending = false
      }
    } else this.ankle.y = SOLE * scale
    this.lastCycle = progress
  }

  position(alpha: number) {
    // A fast step can carry the pelvis 43 cm plus local ankle travel.
    // Teleports already reset the two pose buffers in place().
    return Vector3.LerpToRef(this.last, this.ankle, alpha, this.visual)
  }

  heading(alpha: number) {
    return this.previousYaw + (this.yaw - this.previousYaw) * alpha
  }

  pitch(alpha: number) {
    return this.previousAngle + (this.angle - this.previousAngle) * alpha
  }
}

export class Footwork {
  readonly boots = [new Boot(-1), new Boot(1)]
  phase = 0
  private previous = 0
  private planted = false
  private lastX = 0
  private lastZ = 0
  private lastYaw = 0
  private shifting?: Boot
  private readonly departure = new Vector3()
  private stepYaw = 0
  private stepTurn = 0
  private ticks = 0
  private duration = 0
  private previousWeight = 0
  private weight = 0
  private lastY = 0
  private lastVy = 0
  private lead = 1
  private bounding = false
  private leadingHeel = 1
  private load = 0
  private sinceLanding = 1
  private readonly previousPose = { ...standing }
  private readonly pose = { ...standing }
  private readonly shown = { ...standing }

  constructor(
    private actor: Actor,
    private readonly maze?: Maze,
  ) {
    this.update(actor.scale, 0)
  }

  phaseAt(alpha: number) {
    return this.previous + (this.phase - this.previous) * alpha
  }

  restore(phase: number) {
    this.phase = phase
    if (this.actor.y > 0) this.planted = false
  }

  supportAt(alpha: number) {
    return this.previousWeight + (this.weight - this.previousWeight) * alpha
  }

  /** Drive, flight and compression share the 60 Hz ankle clock. A frozen
   * frame, a slow-motion render and a full-speed replay see the same pose. */
  leapAt(alpha: number) {
    const a = this.previousPose, b = this.pose, out = this.shown
    out.drive = a.drive + alpha * (b.drive - a.drive)
    out.tuck = a.tuck + alpha * (b.tuck - a.tuck)
    out.ascent = a.ascent + alpha * (b.ascent - a.ascent)
    out.compression = a.compression + alpha * (b.compression - a.compression)
    out.support = a.support + alpha * (b.support - a.support)
    return out
  }

  private lift(a: Actor, speed: number, rate: number, relocate: boolean) {
    if (a.y === 0 && this.lastY === 0 && this.sinceLanding >= .35) return 0
    const pose = this.pose
    Object.assign(this.previousPose, pose)
    const airborne = a.y > 0 && a.hp > 0
    const landed = !relocate && a.hp > 0 && !airborne && this.lastY > 0 && this.lastVy < 0
    if (!a.hp || relocate || airborne) this.sinceLanding = 1
    if (airborne) {
      const elapsed = (jumpSpeed - a.vy) / JUMP_GRAVITY
      const left = (a.vy + Math.sqrt(a.vy * a.vy + 2 * JUMP_GRAVITY * a.y)) / JUMP_GRAVITY
      // Pick one leading knee on departure. A midair change of course
      // should redirect the feet without switching them in a single tick.
      if (relocate || !this.lastY) {
        const touchdown = this.phase + Math.ceil(left / STEP) * STEP * rate
        this.lead = !speed || Math.cos(touchdown) < 0 ? 1 : -1
      }
      pose.drive = smooth(elapsed / .035) * (1 - smooth((elapsed - .035) / .082))
      pose.tuck = smooth(elapsed / .163) * smooth(left / .172) * (.44 + .56 * smooth(a.y / JUMP_HEIGHT))
      pose.ascent = clamp(a.vy / jumpSpeed, -1, 1)
    } else {
      pose.drive = pose.tuck = pose.ascent = 0
    }
    if (landed) {
      this.load = clamp((-this.lastVy + STEP * JUMP_GRAVITY) / jumpSpeed, .15, 1.22)
      this.sinceLanding = 0
    } else if (this.sinceLanding < .35) this.sinceLanding += STEP
    const age = this.sinceLanding
    const absorb = smooth(age / .076) * (1 - smooth((age - .083) / .184))
    pose.compression = this.load * absorb * (1 - .32 * Math.min(1, speed))
    pose.support = this.lead * (pose.tuck * .56 + pose.compression * Math.min(1, speed))
    if (!a.hp || relocate) Object.assign(this.previousPose, pose)
    return landed ? this.load : 0
  }

  private stand(a: Actor, scale: number, raised: number, angularStep: number) {
    // A small aim correction twists the waist. Only a large change of
    // heading or stance asks for a new foot placement, one boot at a time.
    if (!this.shifting) {
      let need = 1
      for (const boot of this.boots) {
        boot.setRest(a, scale, raised, a.yaw)
        const error = turn(a.yaw + TOE_OUT * boot.side - boot.yaw)
        const distance = Math.hypot(boot.rest.x - boot.ankle.x, boot.rest.z - boot.ankle.z)
        const lead = boot.side * error > 0 ? 1.02 : 1
        const urgency = Math.max(Math.abs(error) / 0.41, distance / (0.103 * scale)) * lead
        if (urgency <= need) continue
        need = urgency
        this.shifting = boot
        // Lead a sustained pan by a few ticks so the foot lands under the
        // travelling hip. A mouse flick cannot wind one knee through 180°.
        this.stepTurn = clamp(error + clamp(angularStep * 3, -0.35, 0.35), -1.48, 1.48)
      }
      if (this.shifting) {
        const foot = this.shifting
        this.departure.copyFrom(foot.ankle)
        this.stepYaw = foot.yaw
        foot.setRest(a, scale, raised, foot.yaw + this.stepTurn - TOE_OUT * foot.side)
        this.duration = Math.abs(this.stepTurn) > 1.2 ? 5 : Math.abs(this.stepTurn) > 0.8 ? 7 : 9
        this.ticks = 0
      }
    }
    for (const boot of this.boots) {
      if (boot !== this.shifting) {
        boot.settle(scale)
        continue
      }
      const u = Math.min(1, ++this.ticks / this.duration)
      this.weight = -boot.side * Math.sin(Math.PI * u)
      boot.pivot(a, scale, this.departure, this.stepYaw, this.stepTurn, u, this.maze)
      if (boot.grounded) this.shifting = undefined
    }
  }

  private clearSoles(a: Actor, scale: number) {
    const [left, right] = this.boots
    const width = 0.18 * scale
    if (Vector3.DistanceSquared(left.ankle, right.ankle) >= width * width) return
    const movingLeft = !left.grounded || left.landed
    const movingRight = !right.grounded || right.landed
    if (!movingLeft && !movingRight) return
    const x = right.ankle.x - left.ankle.x
    const y = right.ankle.y - left.ankle.y
    const z = right.ankle.z - left.ankle.z
    const separation = Math.hypot(x, z)
    const distance = Math.sqrt(width * width - y * y) - separation
    const share = movingLeft && movingRight ? 0.5 : 1
    const dx = (separation > 1e-5 ? x / separation : Math.cos(a.yaw)) * distance * share
    const dz = (separation > 1e-5 ? z / separation : -Math.sin(a.yaw)) * distance * share
    if (movingLeft) left.sidestep(a, scale, -dx, -dz, this.maze)
    if (movingRight) right.sidestep(a, scale, dx, dz, this.maze)
  }

  update(scale: number, raised: number) {
    const a = this.actor
    const speed = strideSpeed(a)
    const rate = cadence(speed)
    this.previous = a.hp ? this.phase : 0
    this.phase = this.previous + STEP * rate
    this.previousWeight = this.weight
    this.weight = 0
    const relocate = !this.planted || Math.hypot(a.x - this.lastX, a.z - this.lastZ) > 0.5 * scale
    const angularStep = turn(a.yaw - this.lastYaw)
    this.lastX = a.x
    this.lastZ = a.z
    this.lastYaw = a.yaw
    this.planted = !!a.hp
    const previousY = this.lastY
    const impact = this.lift(a, speed, rate, relocate)
    this.lastY = a.y
    this.lastVy = a.vy
    if (!a.hp || relocate) {
      this.shifting = undefined
      this.bounding = false
      this.previousWeight = 0
      for (const boot of this.boots) {
        // Keep the last step for the fall, place both feet on respawn.
        if (a.hp) {
          boot.place(a, scale, raised, this.maze)
          if (a.y > 0) {
            boot.leap(a, scale, raised, this.lead, undefined, this.pose, 0, this.maze)
            boot.begin()
          }
        } else {
          boot.begin()
          boot.grounded = false
        }
      }
      return
    }
    for (const boot of this.boots) boot.begin()
    const step = stepIndex(a)
    const travelling = step >= 0 && speed > .18 && !a.y && !impact
    const brake = (this.bounding && !travelling) || (travelling && step === stepTicks - 1)
    if (travelling && !this.bounding) {
      const across = a.vx * Math.cos(a.yaw) - a.vz * Math.sin(a.yaw)
      this.leadingHeel = Math.abs(across) > .7 ? Math.sign(across) : Math.sin(this.phase) < 0 ? 1 : -1
    }
    this.bounding = travelling && !brake
    if (a.y > 0 || impact > 0) {
      this.shifting = undefined
      for (const boot of this.boots) boot.leap(a, scale, raised, this.lead, previousY, this.pose, impact, this.maze)
    } else if (travelling || brake) {
      this.shifting = undefined
      for (const boot of this.boots) boot.bound(a, scale, step, this.leadingHeel, brake, this.maze)
    } else if (speed <= 0.06) {
      this.stand(a, scale, raised > 0.5 ? 1 : 0, angularStep)
    } else {
      this.shifting = undefined
      const strideLength = (SPEEDS[0] * speed) / (rate * scale)
      for (const boot of this.boots) boot.run(a, this.phase, scale, speed, strideLength, this.maze)
    }
    this.clearSoles(a, scale)
  }
}

export function reachable(from: Vector3, goal: Vector3, span: number) {
  const v = goal.subtract(from)
  const d = v.length()
  return d <= span ? goal : from.add(v.scale(span / d))
}

// Analytical two-link solution. Project the elbow/knee pole on the bend plane.
export function hinge(from: Vector3, to: Vector3, pole: Vector3, upper: number, lower: number) {
  const axis = to.subtract(from)
  const distance = Math.max(0.0001, axis.length())
  axis.scaleInPlace(1 / distance)
  const span = clamp(distance, Math.abs(upper - lower) + 0.001, upper + lower - 0.00001)
  const along = (upper * upper - lower * lower + span * span) / (2 * span)
  const radius = Math.sqrt(Math.max(0, upper * upper - along * along))
  const bend = pole.subtract(axis.scale(Vector3.Dot(axis, pole)))
  if (bend.lengthSquared() < 1e-7)
    Vector3.CrossToRef(axis, Math.abs(axis.y) > 0.98 ? Vector3.Right() : Vector3.Up(), bend)
  return from.add(axis.scale(along)).addInPlace(bend.normalize().scaleInPlace(radius))
}

/** Rotate a loaded elbow around its shoulder-to-wrist axis. Simply moving
 * the joint out of stone would lengthen one bone and shorten the other. */
export function guardElbow(
  maze: Maze, a: Actor, shoulder: Vector3, elbow: Vector3, wrist: Vector3, scale: number, depth = 0,
) {
  guardHinge(maze, a, shoulder, elbow, wrist, .081 * scale + depth)
}

export function guardHinge(maze: Maze, a: Actor, start: Vector3, joint: Vector3, end: Vector3, radius: number) {
  const dx = joint.x - a.x, dz = joint.z - a.z
  if (dx * dx + dz * dz <= (a.radius - radius) ** 2) return
  const safe = moveCircle(maze, a, { x: dx, z: dz }, radius)
  const normal = new Vector3(safe.x - joint.x, 0, safe.z - joint.z)
  const shift = normal.length()
  if (shift < 1e-6) return
  const axis = end.subtract(start).normalize()
  const centre = start.add(axis.scale(Vector3.Dot(joint.subtract(start), axis)))
  const radial = joint.subtract(centre)
  const span = radial.length()
  if (span < .0001) return
  normal.scaleInPlace(1 / shift)
  normal.subtractInPlace(axis.scale(Vector3.Dot(normal, axis)))
  const freedom = normal.length()
  if (freedom < .0001) return
  normal.scaleInPlace(1 / freedom)
  const tangent = Vector3.Cross(axis, normal)
  const reach = Math.min(span, Vector3.Dot(radial, normal) + shift / freedom)
  const across = Math.sqrt(Math.max(0, span * span - reach * reach))
  joint.copyFrom(centre).addInPlace(normal.scale(reach))
    .addInPlace(tangent.scale(Vector3.Dot(radial, tangent) > 0 ? across : -across))
}

/** Turn the two bend planes apart if the knees meet during a crossover.
 * Only change the poles. A direct shove would stretch both leg segments. */
export function clearKnees(thighs: Vector3[], knees: Vector3[], ankles: Vector3[], scale: number) {
  const width = 0.156 * scale
  if (Vector3.DistanceSquared(knees[0], knees[1]) >= width * width) return
  for (let pass = 0; pass < 3; pass++) {
    const separation = knees[1].subtract(knees[0])
    const gap = separation.length()
    if (gap >= width - 0.001) break
    if (gap < 1e-6) thighs[1].subtractToRef(thighs[0], separation)
    separation.normalize().scaleInPlace((width - gap) * 0.85)
    for (let i = 0; i < 2; i++) {
      const pole = knees[i].subtract(thighs[i])
      if (i) pole.addInPlace(separation)
      else pole.subtractInPlace(separation)
      knees[i] = hinge(thighs[i], ankles[i], pole, 0.445 * scale, 0.429 * scale)
    }
  }
}
